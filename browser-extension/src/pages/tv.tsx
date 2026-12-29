import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Qr } from "./Qr";
import { Resting } from "./Resting";
import { useStatus } from "./useStatus";

/**
 * The QR code full screen, for the TV (like the desktop app's TV overlay). It closes itself a
 * few seconds after a new phone pairs, and with Escape.
 */
async function closeThisTab(): Promise<void> {
  const tab = await chrome.tabs.getCurrent();
  if (!tab?.id) return;
  // never the window with it: without a window the browser ends, and Armrest too
  const left = await chrome.tabs.query({ windowId: tab.windowId });
  if (left.length < 2) await chrome.tabs.create({ windowId: tab.windowId, active: true });
  await chrome.tabs.remove(tab.id);
}

function Tv() {
  const { status, send } = useStatus();
  const [paired, setPaired] = useState<string | null>(null);
  const seen = useRef<Set<string> | null>(null);

  useEffect(() => {
    document.title = "Pair a phone with Armrest";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") void closeThisTab();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!status?.devicesKnown) return; // Chrome restarted the worker: an empty list means nothing
    const ids = new Set([...(seen.current ?? []), ...status.devices.map((d) => d.device_id)]);
    if (seen.current) {
      const fresh = status.devices.find((d) => !seen.current!.has(d.device_id));
      if (fresh) {
        setPaired(fresh.name);
        setTimeout(() => void closeThisTab(), 4000);
      }
    }
    seen.current = ids;
  }, [status]);

  if (!status) return <p className="flex min-h-screen items-center justify-center text-3xl text-muted" role="status"><span className="waiting">Loading…</span></p>;
  const host = status.appUrl.replace(/^https?:\/\//, "");
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-10 p-12 text-center">
      {/* a phone pairs and the lamp comes on */}
      <div className="lamp" data-lights={paired ? "up" : "low"} aria-hidden />
      <h1 key={paired ?? String(status.awake)} className="fade text-4xl font-bold tracking-tight">{paired ? `${paired} is paired` : status.awake ? "Scan to use your phone as the remote" : "Armrest is resting"}</h1>
      {paired ? (
        <p role="status" className="text-3xl text-good">
          You&apos;re all set. This screen closes by itself.
        </p>
      ) : !status.awake ? (
        <>
          <Resting status={status} label="Show the code" onConnect={() => send({ do: "connect" })} big />
          <p className="text-2xl text-muted">Press Esc to close.</p>
        </>
      ) : (
        <>
          <div className="h-[min(54vh,54vw)] w-[min(54vh,54vw)]">
            <Qr text={status.pairingUrl} label="Pairing QR code" />
          </div>
          <p className="max-w-5xl text-3xl text-fg-2" role="status" aria-live="polite">
            {status.relay !== "up" ? (
              "Connecting…"
            ) : status.code ? (
              <>
                Or open <b className="text-fg">{host}</b> and type <b className="tabular-nums tracking-[0.08em] text-fg">{status.code}</b>
              </>
            ) : (
              <>
                Open your phone&apos;s camera and point it at the code. Or open <b className="text-fg">{host}</b>.
              </>
            )}
          </p>
          <p className="text-2xl text-muted">Press Esc to close.</p>
        </>
      )}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Tv />);
