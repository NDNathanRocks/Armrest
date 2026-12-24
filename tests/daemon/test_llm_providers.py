from __future__ import annotations

import base64
import json

import httpx
import pytest

from llm.base import LLMError
from llm.gemini import GeminiClient
from llm.groq import GroqClient
from llm.ollama import OllamaClient


def ollama(handler: httpx.MockTransport) -> OllamaClient:
    return OllamaClient(
        "http://ollama:11434/", "qwen2.5vl:7b", client=httpx.AsyncClient(transport=handler)
    )


async def test_ollama_text_request_and_usage() -> None:
    seen: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"], seen["body"] = str(request.url), json.loads(request.content)
        return httpx.Response(
            200,
            json={"message": {"content": '{"a":1}'}, "prompt_eval_count": 120, "eval_count": 7},
        )

    reply = await ollama(httpx.MockTransport(handler)).complete("sys", "hi")
    assert reply.text == '{"a":1}' and (reply.input_tokens, reply.output_tokens) == (120, 7)
    assert reply.system == "ollama" and reply.model == "qwen2.5vl:7b"
    body = seen["body"]
    assert seen["url"] == "http://ollama:11434/api/chat"
    assert isinstance(body, dict) and body["format"] == "json" and body["stream"] is False
    assert body["options"] == {"temperature": 0}


async def test_ollama_sends_image_base64() -> None:
    seen: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, json={"message": {"content": "{}"}})

    await ollama(httpx.MockTransport(handler)).complete_with_image("s", "u", b"\x89PNG")
    body = seen["body"]
    assert isinstance(body, dict)
    assert body["messages"][1]["images"] == [base64.b64encode(b"\x89PNG").decode()]


@pytest.mark.parametrize(
    "response", [httpx.Response(500), httpx.Response(200, content=b"not json")]
)
async def test_ollama_errors_become_llmerror(response: httpx.Response) -> None:
    with pytest.raises(LLMError):
        await ollama(httpx.MockTransport(lambda r: response)).complete("s", "u")


async def test_ollama_connection_failure_becomes_llmerror() -> None:
    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused")

    with pytest.raises(LLMError, match="ConnectError"):
        await ollama(httpx.MockTransport(refuse)).complete("s", "u")


def gemini(handler: httpx.MockTransport, sleeps: list[float]) -> GeminiClient:
    async def sleep(s: float) -> None:
        sleeps.append(s)

    return GeminiClient("key123", client=httpx.AsyncClient(transport=handler), sleep=sleep)


GEMINI_OK = {
    "candidates": [{"content": {"parts": [{"text": '{"ok":true}'}]}}],
    "usageMetadata": {"promptTokenCount": 33, "candidatesTokenCount": 4},
}


async def test_gemini_request_shape_and_parse() -> None:
    seen: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["key"] = request.headers["x-goog-api-key"]
        seen["url"] = str(request.url)
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, json=GEMINI_OK)

    reply = await gemini(httpx.MockTransport(handler), []).complete_with_image(
        "sys", "find it", b"img"
    )
    assert reply.text == '{"ok":true}' and (reply.input_tokens, reply.output_tokens) == (33, 4)
    assert seen["key"] == "key123" and "key123" not in str(seen["url"])  # key only in the header
    assert str(seen["url"]).endswith("gemini-3.5-flash-lite:generateContent")
    body = seen["body"]
    assert isinstance(body, dict)
    parts = body["contents"][0]["parts"]
    assert parts[1]["inline_data"]["mime_type"] == "image/png"
    # temperature is deprecated for Gemini 3.5 and later: Google says to leave it out
    assert body["generationConfig"] == {"responseMimeType": "application/json"}


async def test_gemini_thoughts_are_not_part_of_the_answer() -> None:
    parts = [{"text": "Let me think", "thought": True}, {"text": '{"ok":'}, {"text": "true}"}]
    data = {"candidates": [{"content": {"parts": parts}}]}
    transport = httpx.MockTransport(lambda r: httpx.Response(200, json=data))
    assert (await gemini(transport, []).complete("s", "u")).text == '{"ok":true}'


async def test_gemini_names_a_wrong_key_and_a_retired_model() -> None:
    """Google answers 400, not 401, for a key it does not know."""
    bad = {"error": {"code": 400, "details": [{"reason": "API_KEY_INVALID"}]}}
    for response, kind in (
        (httpx.Response(400, json=bad), "bad_key"),
        (httpx.Response(400, json={"error": {"code": 400}}), "unavailable"),
        (httpx.Response(404), "model_retired"),
    ):
        with pytest.raises(LLMError) as err:
            await gemini(httpx.MockTransport(lambda r, a=response: a), []).complete("s", "u")
        assert err.value.kind == kind


async def test_an_unreadable_answer_moves_on_to_the_next_brain() -> None:
    page = httpx.MockTransport(lambda r: httpx.Response(200, text="<html>proxy</html>"))
    for client in (gemini(page, []), groq(page, [])):
        with pytest.raises(LLMError) as err:
            await client.complete("s", "u")
        assert err.value.kind == "bad_reply"


async def test_gemini_retries_rate_limits_with_backoff() -> None:
    calls = [0]
    sleeps: list[float] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls[0] += 1
        return httpx.Response(429) if calls[0] < 3 else httpx.Response(200, json=GEMINI_OK)

    reply = await gemini(httpx.MockTransport(handler), sleeps).complete("s", "u")
    assert reply.text and calls[0] == 3 and sleeps == [1.0, 2.0]


async def test_gemini_gives_up_and_does_not_retry_auth_errors() -> None:
    sleeps: list[float] = []
    with pytest.raises(LLMError, match="HTTP 429"):
        await gemini(httpx.MockTransport(lambda r: httpx.Response(429)), sleeps).complete("s", "u")
    assert len(sleeps) == 2  # the last try is not followed by a wait
    calls = [0]

    def forbidden(request: httpx.Request) -> httpx.Response:
        calls[0] += 1
        return httpx.Response(403)

    with pytest.raises(LLMError, match="HTTP 403"):
        await gemini(httpx.MockTransport(forbidden), []).complete("s", "u")
    assert calls[0] == 1


async def test_gemini_empty_candidates_is_an_error() -> None:
    with pytest.raises(LLMError, match="no candidate"):
        await gemini(
            httpx.MockTransport(lambda r: httpx.Response(200, json={"candidates": []})), []
        ).complete("s", "u")


def groq(handler: httpx.MockTransport, sleeps: list[float]) -> GroqClient:
    async def sleep(s: float) -> None:
        sleeps.append(s)

    return GroqClient("gsk_abc", client=httpx.AsyncClient(transport=handler), sleep=sleep)


GROQ_OK = {
    "choices": [{"message": {"content": '{"ok":true}'}}],
    "usage": {"prompt_tokens": 50, "completion_tokens": 6},
}


async def test_groq_request_shape_and_parse() -> None:
    seen: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["auth"] = request.headers["authorization"]
        seen["url"] = str(request.url)
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, json=GROQ_OK)

    reply = await groq(httpx.MockTransport(handler), []).complete("sys", "pause it")
    assert reply.text == '{"ok":true}' and (reply.input_tokens, reply.output_tokens) == (50, 6)
    assert reply.system == "groq" and reply.model == "openai/gpt-oss-120b"
    assert seen["auth"] == "Bearer gsk_abc" and "gsk_abc" not in str(seen["url"])
    assert seen["url"] == "https://api.groq.com/openai/v1/chat/completions"
    body = seen["body"]
    assert isinstance(body, dict)
    assert body["messages"] == [
        {"role": "system", "content": "sys"},
        {"role": "user", "content": "pause it"},
    ]
    assert body["response_format"] == {"type": "json_object"} and body["temperature"] == 0
    assert body["reasoning_effort"] == "low" and body["include_reasoning"] is False


@pytest.mark.parametrize(
    ("status", "code"), [(400, "model_decommissioned"), (404, "model_not_found")]
)
async def test_groq_replaces_a_model_that_was_switched_off(status: int, code: str) -> None:
    """Settings saved with a model Groq has since retired keep working."""
    asked: list[dict[str, object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        asked.append(body)
        if body["model"] == "llama-3.3-70b-versatile":
            return httpx.Response(status, json={"error": {"code": code}})
        return httpx.Response(200, json=GROQ_OK)

    client = GroqClient(
        "gsk_abc",
        "llama-3.3-70b-versatile",
        client=httpx.AsyncClient(transport=httpx.MockTransport(handler)),
    )
    first = await client.complete("s", "u")
    assert first.model == "openai/gpt-oss-120b"
    assert "reasoning_effort" not in asked[0]  # only the gpt-oss models take it
    await client.complete("s", "u")
    assert [a["model"] for a in asked].count("llama-3.3-70b-versatile") == 1  # remembered


async def test_groq_says_so_when_its_own_default_is_gone() -> None:
    gone = httpx.Response(404, json={"error": {"code": "model_not_found"}})
    with pytest.raises(LLMError) as err:
        await groq(httpx.MockTransport(lambda r: gone), []).complete("s", "u")
    assert err.value.kind == "model_retired"


async def test_groq_backs_off_once_then_hands_over_quickly() -> None:
    """A backup brain must fail fast: the next provider is waiting."""
    sleeps: list[float] = []
    with pytest.raises(LLMError, match="HTTP 429") as err:
        await groq(httpx.MockTransport(lambda r: httpx.Response(429)), sleeps).complete("s", "u")
    assert err.value.kind == "rate_limited" and sleeps == [1.0]


@pytest.mark.parametrize(
    ("status", "kind"), [(401, "bad_key"), (403, "bad_key"), (400, "unavailable")]
)
async def test_groq_does_not_retry_client_errors(status: int, kind: str) -> None:
    calls = [0]

    def handler(request: httpx.Request) -> httpx.Response:
        calls[0] += 1
        return httpx.Response(status)

    with pytest.raises(LLMError) as err:
        await groq(httpx.MockTransport(handler), []).complete("s", "u")
    assert err.value.kind == kind and calls[0] == 1


async def test_an_empty_answer_moves_on_to_the_next_brain() -> None:
    def answers(doc: object) -> httpx.MockTransport:
        return httpx.MockTransport(lambda r: httpx.Response(200, json=doc))

    thought = [{"text": "Let me think", "thought": True}]
    clients = [
        gemini(answers({"candidates": [{"content": {"parts": parts}}]}), [])
        for parts in ([], thought)
    ] + [groq(answers({"choices": [{"message": {"content": c}}]}), []) for c in ("", None)]
    for client in clients:
        with pytest.raises(LLMError) as err:
            await client.complete("s", "u")
        assert err.value.kind == "bad_reply"


async def test_groq_reply_without_choices_is_an_error() -> None:
    with pytest.raises(LLMError, match="no choice") as err:
        await groq(
            httpx.MockTransport(lambda r: httpx.Response(200, json={"choices": []})), []
        ).complete("s", "u")
    assert err.value.kind == "bad_reply"
