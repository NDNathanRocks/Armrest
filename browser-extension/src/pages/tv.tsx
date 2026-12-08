import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Qr } from "./Qr";
import { useStatus } from "./useStatus";

/**
 * The QR code full screen, for the TV (like the desktop app's TV overlay). It closes itself a
 * few seconds after a new phone pairs, and with Escape.
 */
async function closeThisTab(): Promise<void> {
  const tab = await chrome.tabs.getCurrent();
  if (tab?.id) await chrome.tabs.remove(tab.id);
}

function Tv() {
  const { status } = useStatus();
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
    if (!status) return;
    const ids = new Set(status.devices.map((d) => d.device_id));
    if (seen.current) {
      const fresh = status.devices.find((d) => !seen.current!.has(d.device_id));
      if (fresh) {
        setPaired(fresh.name);
        setTimeout(() => void closeThisTab(), 4000);
      }
    }
    seen.current = ids;
  }, [status]);

  if (!status) return null;
  const host = status.appUrl.replace(/^https?:\/\//, "");
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-8 p-8 text-center">
      <h1 className="text-4xl font-bold tracking-tight">{paired ? `${paired} is paired` : "Scan to use your phone as the remote"}</h1>
      {paired ? (
        <p role="status" className="text-2xl text-emerald-300">
          You&apos;re all set. This screen closes by itself.
        </p>
      ) : (
        <>
          <div className="h-[min(60vh,60vw)] w-[min(60vh,60vw)]">
            <Qr text={status.pairingUrl} label="Pairing QR code" />
          </div>
          <p className="text-2xl text-zinc-300" role="status" aria-live="polite">
            {status.relay !== "up" ? (
              "Connecting…"
            ) : status.code ? (
              <>
                Or open <b className="text-white">{host}</b> and type <b className="font-mono tracking-widest text-white">{status.code}</b>
              </>
            ) : (
              <>
                Open your phone&apos;s camera and point it at the code. Or open <b className="text-white">{host}</b>.
              </>
            )}
          </p>
          <p className="text-base text-muted">Press Esc to close.</p>
        </>
      )}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Tv />);
