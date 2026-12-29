"""The real relay Lambdas behind a local WebSocket server, for end-to-end tests and offline work.

API Gateway is replaced by a `websockets` server: $connect runs connect_handler on the
handshake (its status code decides it, and a subprotocol it names is echoed, as API Gateway
does), every frame runs relay_router, a closed socket runs disconnect_handler. DynamoDB is moto,
in memory. So a phone, the desktop agent and the browser extension pair and talk through exactly
the code that runs in AWS.

    python tests/local_relay.py --port 18790          # by hand (Ctrl+C to stop)
    with LocalRelay() as relay: ... relay.url          # from a test (runs in its own thread)
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import os
import sys
import threading
import uuid
from collections.abc import Iterator
from pathlib import Path
from types import TracebackType
from typing import Any
from urllib.parse import parse_qsl, urlsplit

ROOT = Path(__file__).resolve().parents[1]
for extra in (ROOT / "infra" / "lambdas", ROOT / "pc-daemon"):
    if str(extra) not in sys.path:
        sys.path.insert(0, str(extra))

from botocore.exceptions import ClientError  # noqa: E402
from websockets.asyncio.server import ServerConnection, serve  # noqa: E402
from websockets.exceptions import ConnectionClosed  # noqa: E402
from websockets.http11 import Request, Response  # noqa: E402

SUBPROTOCOL = "armrest.v1"


def create_tables(resource: Any) -> None:
    """The relay's five tables, as template.yaml declares them."""
    resource.create_table(
        TableName="rooms",
        KeySchema=[{"AttributeName": "room_id", "KeyType": "HASH"}],
        AttributeDefinitions=[{"AttributeName": "room_id", "AttributeType": "S"}],
        BillingMode="PAY_PER_REQUEST",
    )
    resource.create_table(
        TableName="connections",
        KeySchema=[{"AttributeName": "connection_id", "KeyType": "HASH"}],
        AttributeDefinitions=[
            {"AttributeName": "connection_id", "AttributeType": "S"},
            {"AttributeName": "room_id", "AttributeType": "S"},
        ],
        GlobalSecondaryIndexes=[
            {
                "IndexName": "room-index",
                "KeySchema": [{"AttributeName": "room_id", "KeyType": "HASH"}],
                "Projection": {"ProjectionType": "ALL"},
            }
        ],
        BillingMode="PAY_PER_REQUEST",
    )
    resource.create_table(
        TableName="devices",
        KeySchema=[
            {"AttributeName": "room_id", "KeyType": "HASH"},
            {"AttributeName": "device_id", "KeyType": "RANGE"},
        ],
        AttributeDefinitions=[
            {"AttributeName": "room_id", "AttributeType": "S"},
            {"AttributeName": "device_id", "AttributeType": "S"},
        ],
        BillingMode="PAY_PER_REQUEST",
    )
    for name in ("idempotency", "config"):
        resource.create_table(
            TableName=name,
            KeySchema=[{"AttributeName": "pk", "KeyType": "HASH"}],
            AttributeDefinitions=[{"AttributeName": "pk", "AttributeType": "S"}],
            BillingMode="PAY_PER_REQUEST",
        )


class _Sockets:
    """Stands in for the API Gateway management API: post to / close live sockets."""

    def __init__(self, loop: asyncio.AbstractEventLoop) -> None:
        self.loop = loop
        self.live: dict[str, ServerConnection] = {}
        self.queues: dict[str, asyncio.Queue[str | None]] = {}

    def post_to_connection(self, ConnectionId: str, Data: bytes) -> None:  # noqa: N803
        queue = self.queues.get(ConnectionId)
        if queue is None:
            raise ClientError({"Error": {"Code": "GoneException"}}, "PostToConnection")
        queue.put_nowait(Data.decode("utf-8"))

    def delete_connection(self, ConnectionId: str) -> None:  # noqa: N803
        queue = self.queues.get(ConnectionId)
        if queue is not None:
            queue.put_nowait(None)  # the writer closes the socket after what is queued


# Every phone, PC and test here connects from 127.0.0.1, so the per-IP limits of a real relay
# (a few new rooms an hour) would refuse a whole test module. connect_handler reads them once,
# at import, which may already have happened (tests/infra imports it while collecting), so they
# are set on the module itself, and put back after: the infra tests check the real limits.
GENEROUS_LIMITS = {
    "CONNECTS_PER_MINUTE": 100_000,
    "NEW_ROOMS_PER_HOUR": 100_000,
    "CODE_TRIES_PER_10_MIN": 100_000,
}


@contextlib.contextmanager
def _generous_limits() -> Iterator[None]:
    import connect_handler
    from common import budget

    saved = {name: getattr(connect_handler, name) for name in GENEROUS_LIMITS}
    share, budget.MESSAGES_PER_SOURCE_PER_DAY = budget.MESSAGES_PER_SOURCE_PER_DAY, 0
    for name, value in GENEROUS_LIMITS.items():
        setattr(connect_handler, name, value)
    try:
        yield
    finally:
        budget.MESSAGES_PER_SOURCE_PER_DAY = share
        for name, value in saved.items():
            setattr(connect_handler, name, value)


class LocalRelay:
    def __init__(self, port: int = 0, host: str = "127.0.0.1") -> None:
        self.host, self.port = host, port
        self.url = ""
        self.frames: list[tuple[str, dict[str, Any]]] = []  # (connection id, message) seen
        self._ready = threading.Event()
        self._stop: asyncio.Future[None] | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._thread: threading.Thread | None = None
        self._error: BaseException | None = None

    # ------------------------------------------------------------------ lifecycle
    def __enter__(self) -> LocalRelay:
        self.start()
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        self.stop()

    def start(self) -> None:
        self._thread = threading.Thread(target=self._run, name="local-relay", daemon=True)
        self._thread.start()
        if not self._ready.wait(20):
            raise RuntimeError("local relay did not start")
        if self._error is not None:
            raise RuntimeError("local relay failed") from self._error

    def stop(self) -> None:
        if self._loop is not None and self._stop is not None:
            self._loop.call_soon_threadsafe(self._stop.set_result, None)
        if self._thread is not None:
            self._thread.join(10)

    def _run(self) -> None:
        try:
            asyncio.run(self._main())
        except BaseException as exc:  # surfaced by start()
            self._error = exc
            self._ready.set()

    async def _main(self) -> None:
        for name, value in {
            "AWS_ACCESS_KEY_ID": "local",
            "AWS_SECRET_ACCESS_KEY": "local",
            "AWS_DEFAULT_REGION": "us-east-1",
        }.items():
            os.environ.setdefault(name, value)
        import boto3
        from moto import mock_aws

        from common import runtime
        from common.apigw import Gateway
        from common.ddb import Store, TableNames

        self._loop = asyncio.get_running_loop()
        self._stop = self._loop.create_future()
        sockets = _Sockets(self._loop)
        with mock_aws():
            resource = boto3.resource("dynamodb")
            create_tables(resource)
            store = Store(
                resource, TableNames("rooms", "connections", "devices", "idempotency", "config")
            )
            runtime.override(store, lambda _event, s: Gateway(sockets, s))
            try:
                with _generous_limits():
                    await self._serve(sockets)
            finally:
                runtime.override(None, None)

    # ------------------------------------------------------------------ API Gateway's part
    def _event(self, cid: str, ip: str, **extra: Any) -> dict[str, Any]:
        return {
            "requestContext": {
                "connectionId": cid,
                "domainName": f"{self.host}:{self.port}",
                "stage": "prod",
                "identity": {"sourceIp": ip},
            },
            **extra,
        }

    async def _serve(self, sockets: _Sockets) -> None:
        import connect_handler
        import disconnect_handler
        import relay_router

        accepted: dict[int, str] = {}  # id(connection) -> connection id

        def gate(connection: ServerConnection, request: Request) -> Response | None:
            cid = uuid.uuid4().hex[:16] + "="
            query = dict(parse_qsl(urlsplit(request.path).query))
            headers = {k: v for k, v in request.headers.raw_items()}
            ip = str(connection.remote_address[0]) if connection.remote_address else "127.0.0.1"
            # $connect may already post to this connection (presence): queue it for after the
            # handshake, as API Gateway does
            sockets.queues[cid] = asyncio.Queue()
            result = connect_handler.handler(
                self._event(cid, ip, queryStringParameters=query, headers=headers)
            )
            if result.get("statusCode") != 200:
                sockets.queues.pop(cid, None)
                return connection.respond(int(result["statusCode"]), f"{result.get('body', '')}\n")
            accepted[id(connection)] = cid
            return None

        def choose(connection: ServerConnection, offered: Any) -> str | None:
            return SUBPROTOCOL if SUBPROTOCOL in offered else None  # API Gateway echoes ours

        async def handler(ws: ServerConnection) -> None:
            cid = accepted.pop(id(ws))
            queue = sockets.queues[cid]
            sockets.live[cid] = ws
            ip = str(ws.remote_address[0]) if ws.remote_address else "127.0.0.1"

            async def writer() -> None:
                while (data := await queue.get()) is not None:
                    try:
                        await ws.send(data)
                    except ConnectionClosed:
                        return
                await ws.close()

            writing = asyncio.create_task(writer())
            try:
                async for raw in ws:
                    text = raw if isinstance(raw, str) else raw.decode("utf-8")
                    with contextlib.suppress(ValueError):
                        self.frames.append((cid, json.loads(text)))
                    if '"type":"keepalive"' in text.replace(" ", ""):
                        continue  # template.yaml's MOCK route: API Gateway answers, no Lambda
                    relay_router.handler(self._event(cid, ip, body=text))
                    await asyncio.sleep(0)  # let the writers flush in order
            except ConnectionClosed:
                pass
            finally:
                sockets.queues.pop(cid, None)
                sockets.live.pop(cid, None)
                disconnect_handler.handler(self._event(cid, ip))
                writing.cancel()

        async with serve(
            handler,
            self.host,
            self.port,
            process_request=gate,
            select_subprotocol=choose,
            max_size=64 * 1024,
        ) as server:
            self.port = next(iter(server.sockets)).getsockname()[1]
            self.url = f"ws://{self.host}:{self.port}/prod"
            self._ready.set()
            assert self._stop is not None
            await self._stop


def main() -> None:
    import argparse

    parser = argparse.ArgumentParser(description="Run the relay locally (moto DynamoDB).")
    parser.add_argument("--port", type=int, default=18790)
    args = parser.parse_args()
    with LocalRelay(port=args.port) as relay:
        print(f"local relay on {relay.url}  (Ctrl+C to stop)", flush=True)
        with contextlib.suppress(KeyboardInterrupt):
            threading.Event().wait()


if __name__ == "__main__":
    main()
