import { createRoot } from "react-dom/client";
import { Qr } from "./Qr";
import { useStatus } from "./useStatus";

/** The toolbar button: are we online, pair a phone, open setup. */
function Popup() {
  const { status, send } = useStatus();
  if (!status) return <p className="breathe w-[340px] p-6 text-muted" role="status">Loading…</p>;
  const online = status.relay === "up";
  const phones = status.devices.filter((d) => d.online).length;
  const setup = () => void chrome.runtime.openOptionsPage();
  return (
    <main className="flex w-[340px] flex-col gap-4 p-5">
      <header className="flex items-center gap-3">
        <img src="icons/icon-48.png" alt="" className="h-9 w-9" />
        <h1 className="flex-1 text-lg font-bold">Armrest</h1>
        <p role="status" className="flex items-center gap-2 text-sm text-fg-2">
          <span aria-hidden className={`h-2.5 w-2.5 rounded-full ${online ? "bg-good" : "breathe bg-warn"}`} />
          {online ? (phones ? `${phones} ${phones === 1 ? "phone" : "phones"} connected` : "Online") : "Connecting…"}
        </p>
      </header>
      {!status.pageAccess ? (
        <section className="card-surface rounded-card p-4 text-sm text-fg-2">
          <p>Armrest needs your OK to control videos on web pages.</p>
          <button type="button" onClick={setup} className="press keycap keycap-lit mt-3 min-h-11 w-full font-semibold">
            Finish setup
          </button>
        </section>
      ) : (
        <section className="card-surface flex items-center gap-4 rounded-card p-4" aria-label="Pair a phone">
          <div className="h-28 w-28 shrink-0">
            <Qr text={status.pairingUrl} label="Pairing QR code" />
          </div>
          <div className="space-y-2 text-sm text-fg-2">
            <p>Scan with your phone&apos;s camera to pair.</p>
            {status.code && <p className="text-lg font-semibold tabular-nums tracking-[0.08em] text-fg">{status.code}</p>}
          </div>
        </section>
      )}
      <div className="grid grid-cols-2 gap-2">
        <button type="button" onClick={() => send({ do: "show-qr" })} className="press keycap min-h-11 text-sm font-semibold">
          Show on the TV
        </button>
        <button type="button" onClick={setup} className="press keycap min-h-11 text-sm font-semibold">
          Settings
        </button>
      </div>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Popup />);
