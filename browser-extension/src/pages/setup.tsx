import { type ReactNode, useEffect, useId, useState } from "react";
import { createRoot } from "react-dom/client";
import { browserLabel } from "../agent/capabilities";
import type { UiStatus } from "../background/ui";
import { AskFirst } from "./AskFirst";
import { Qr } from "./Qr";
import { requestPageAccess, useStatus } from "./useStatus";

function Tick() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
}

function Switch({ label, checked, onChange, describedBy }: { label: string; checked: boolean; onChange: (on: boolean) => void; describedBy?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-describedby={describedBy}
      onClick={() => onChange(!checked)}
      className="relative flex h-11 w-14 shrink-0 items-center"
    >
      <span aria-hidden className={`h-8 w-14 rounded-full transition-colors duration-150 ${checked ? "bg-accent" : "well ring-2 ring-inset ring-muted"}`} />
      <span
        aria-hidden
        className={`absolute left-1 grid size-6 place-items-center rounded-full shadow-key transition-transform duration-200 ease-out ${checked ? "translate-x-6 bg-ink text-accent" : "bg-muted text-transparent"}`}
      >
        <Tick />
      </span>
    </button>
  );
}

function Step({ n, title, done, children, id }: { n: number; title: string; done?: boolean; children: ReactNode; id: string }) {
  return (
    <section aria-labelledby={id} className="card-surface rounded-card p-6">
      <h2 id={id} className="flex items-center gap-3 text-xl font-semibold tracking-tight">
        <span
          aria-hidden
          className={`grid size-9 place-items-center rounded-sm text-base font-semibold shadow-key ${done ? "bg-key text-good" : "bg-accent text-ink"}`}
        >
          {done ? <Tick /> : n}
        </span>
        {title}
        {done && <span className="sr-only">(done)</span>}
      </h2>
      <div className="mt-3 space-y-3 text-base leading-relaxed text-fg-2">{children}</div>
    </section>
  );
}

function Connection({ status }: { status: UiStatus }) {
  const text = !status.relayConfigured ? "Not set up for a relay" : status.relay === "up" ? "Online" : status.relay === "connecting" ? "Connecting…" : "Offline, retrying";
  const dot = status.relay === "up" ? "bg-good" : status.relay === "connecting" ? "bg-warn breathe" : "bg-bad";
  return (
    <p role="status" aria-live="polite" className="flex items-center gap-2 text-sm font-medium">
      <span aria-hidden className={`h-2.5 w-2.5 rounded-full ${dot}`} />
      {text}
    </p>
  );
}

function Pairing({ status, onShow }: { status: UiStatus; onShow: () => void }) {
  const host = status.appUrl.replace(/^https?:\/\//, "");
  return (
    <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
      <div className="mx-auto h-48 w-48 shrink-0 sm:mx-0">
        <Qr text={status.pairingUrl} label="Pairing QR code: scan it with your phone's camera" />
      </div>
      <div className="space-y-3">
        <p>Scan this with your phone&apos;s camera. It opens the Armrest remote and pairs it with this browser. No account needed.</p>
        <p>
          Can&apos;t scan? Open <b className="text-fg">{host}</b> on your phone and type{" "}
          {status.code ? (
            <b className="whitespace-nowrap text-xl font-semibold tabular-nums tracking-[0.08em] text-fg" aria-label={`the code ${status.code.split("").join(" ")}`}>
              {status.code}
            </b>
          ) : (
            <span className="text-muted">the code shown here once you&apos;re online</span>
          )}
          .
        </p>
        <button type="button" onClick={onShow} className="press keycap min-h-11 px-5 text-sm font-semibold">
          Show it full screen on the TV
        </button>
      </div>
    </div>
  );
}

function Phones({ status, send }: { status: UiStatus; send: ReturnType<typeof useStatus>["send"] }) {
  if (!status.devices.length) return <p className="text-muted">No phones yet. Pair one above.</p>;
  return (
    <ul className="divide-y divide-line">
      {status.devices.map((d) => (
        <li key={d.device_id} className="flex flex-wrap items-center gap-3 py-3">
          <span aria-hidden className={`h-2.5 w-2.5 rounded-full ${d.online ? "bg-good" : "bg-muted"}`} />
          <span className="min-w-0 flex-1 truncate font-medium text-fg">
            {d.name} <span className="sr-only">{d.online ? "(online)" : "(offline)"}</span>
          </span>
          <label className="flex items-center gap-2 text-sm">
            <span className="text-muted">Role</span>
            <select
              value={d.role ?? "owner"}
              onChange={(e) => send({ do: "role", id: d.device_id, role: e.target.value as "owner" | "guest" })}
              className="field text-sm"
            >
              <option value="owner">Owner</option>
              <option value="guest">Guest</option>
            </select>
          </label>
          <AskFirst
            label="Remove"
            name={`Remove ${d.name}`}
            question={`Remove ${d.name}? It will need to scan the QR code again.`}
            confirm="Remove"
            danger
            onConfirm={() => send({ do: "revoke", id: d.device_id })}
          />
        </li>
      ))}
    </ul>
  );
}

function Licence({ status, send, keyResult }: { status: UiStatus; send: ReturnType<typeof useStatus>["send"]; keyResult: "ok" | "bad" | null }) {
  const [key, setKey] = useState("");
  const id = useId();
  const l = status.licence;
  if (l.source === "preview") return <p>This is the free preview of Armrest. Everything is unlocked.</p>;
  return (
    <div className="space-y-3">
      <p>
        {l.status === "active"
          ? `Licensed${l.holder ? ` to ${l.holder}` : ""}. Thank you!`
          : l.status === "trial"
            ? `Free trial: ${l.daysLeft} ${l.daysLeft === 1 ? "day" : "days"} left.`
            : "Your free trial has ended."}{" "}
        One licence key works with the Armrest app and this extension.
      </p>
      {l.status !== "active" && (
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            send({ do: "key", key });
          }}
        >
          <label htmlFor={id} className="sr-only">
            Licence key
          </label>
          <input
            id={id}
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder="ARMREST1.…"
            className="field min-w-0 flex-1 text-base"
            autoComplete="off"
            spellCheck={false}
          />
          <button type="submit" className="press keycap keycap-lit min-h-11 px-4 font-semibold">
            Add key
          </button>
          <a href={`${status.appUrl}/get.html`} target="_blank" rel="noopener noreferrer" className="press keycap min-h-11 px-4 font-semibold">
            Buy
          </a>
          {keyResult && (
            <p role="alert" className={keyResult === "ok" ? "w-full text-good" : "w-full text-bad"}>
              {keyResult === "ok" ? "Key added." : "That key isn't valid. Check it was copied in full."}
            </p>
          )}
        </form>
      )}
    </div>
  );
}

function Setup() {
  const { status, send, keyResult } = useStatus();
  const inputNote = useId();
  const crashNote = useId();
  useEffect(() => {
    document.title = "Armrest setup";
  }, []);
  if (!status) return <p className="p-10 text-muted">Loading…</p>;
  const browser = browserLabel();
  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-5 px-5 py-10 lg:max-w-5xl">
      <div className="lamp" data-lights={status.relay === "up" ? "up" : "low"} aria-hidden />
      <header className="flex flex-wrap items-center gap-4">
        <img src="icons/icon-128.png" alt="" className="h-14 w-14" />
        <div className="flex-1">
          <h1 className="text-3xl font-bold tracking-tight">Armrest</h1>
          <p className="text-muted">Your phone is the remote for {browser}.</p>
        </div>
        <Connection status={status} />
      </header>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)] lg:items-start">
      <div className="grid gap-5">
      <Step n={1} id="step-pages" title="Let Armrest control your videos" done={status.pageAccess}>
        <p>
          {status.pageAccess ? "Allowed. " : "So your phone can play, pause and skip what you're watching. "}
          Armrest acts only when one of your phones asks, and never collects or sends what&apos;s on a page.
        </p>
        {!status.pageAccess && (
          <button type="button" onClick={() => void requestPageAccess()} className="press keycap keycap-lit min-h-12 px-8 font-semibold">
            Allow
          </button>
        )}
      </Step>

      <Step n={2} id="step-pair" title="Pair your phone" done={status.devices.length > 0}>
        {status.relayConfigured ? <Pairing status={status} onShow={() => send({ do: "show-qr" })} /> : <p>This build has no relay address, so phones can&apos;t reach it.</p>}
      </Step>

      <Step n={3} id="step-input" title="Typing and clicks (optional)" done={status.pageInput}>
        <div className="flex items-start gap-4">
          <p id={inputNote} className="flex-1">
            Your phone&apos;s touchpad and keyboard work inside the TV&apos;s tab: sign in, search, click anything. While you use them, {browser} puts a
            bar at the top: &quot;Armrest started debugging this browser&quot;. That is only its name for this kind of control. It goes by itself a
            minute after you stop.
          </p>
          <Switch
            label="Typing and clicks"
            describedBy={inputNote}
            checked={status.pageInput}
            onChange={(on) => send({ do: "input", on })}
          />
        </div>
        <details className="text-sm">
          <summary className="flex min-h-11 cursor-pointer items-center font-medium text-accent">More about this</summary>
          <p>
            Armrest only sends taps and keys; it never reads the page. Where another extension has added something of its own to a page, {browser}{" "}
            doesn&apos;t allow the usual way, so Armrest taps and types through its page helper instead, and no bar shows.
          </p>
        </details>
      </Step>

      <section aria-labelledby="phones-h" className="card-surface rounded-card p-6">
        <h2 id="phones-h" className="text-xl font-semibold tracking-tight">
          Phones
        </h2>
        <p className="mt-1 text-sm text-muted">The first phone is the owner. Later ones join as guests: playback, volume, tabs and voice, no touchpad or keyboard. A new QR code removes every guest.</p>
        <div className="mt-3">
          <Phones status={status} send={send} />
        </div>
      </section>

      </div>
      <div className="grid gap-5">
      <section aria-labelledby="app-h" className="card-surface rounded-card p-6">
        <h2 id="app-h" className="text-xl font-semibold tracking-tight">
          Want the whole computer?
        </h2>
        <p className="mt-2 text-base text-fg-2">
          This extension controls the browser. The Armrest app for Windows controls everything on the PC: mouse, volume, Spotify and other apps,
          sleep, and commands in your own words.
        </p>
        <a href={`${status.appUrl}/get.html`} target="_blank" rel="noopener noreferrer" className="press keycap mt-3 inline-flex min-h-11 px-5 font-semibold">
          Get the Armrest app
        </a>
      </section>

      <section aria-labelledby="licence-h" className="card-surface rounded-card p-6">
        <h2 id="licence-h" className="text-xl font-semibold tracking-tight">
          Licence
        </h2>
        <div className="mt-2 text-base text-fg-2">
          <Licence status={status} send={send} keyResult={keyResult} />
        </div>
      </section>

      <section aria-labelledby="privacy-h" className="card-surface rounded-card p-6">
        <h2 id="privacy-h" className="text-xl font-semibold tracking-tight">
          Privacy
        </h2>
        <div className="mt-3 flex items-start gap-4">
          <p id={crashNote} className="flex-1 text-base text-fg-2">
            Send crash reports: the error and where in Armrest&apos;s code it happened, never web addresses, what you watch or who you are.
          </p>
          <Switch label="Send crash reports" describedBy={crashNote} checked={status.crashReports} onChange={(on) => send({ do: "crash", on })} />
        </div>
        <p className="mt-3 text-sm">
          <a href={`${status.appUrl}/privacy.html`} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2">
            Privacy policy
          </a>
        </p>
      </section>

      <section aria-labelledby="reset-h" className="rounded-card p-6 ring-1 ring-line">
        <h2 id="reset-h" className="text-xl font-semibold tracking-tight">
          Start over
        </h2>
        <div className="mt-3 flex flex-wrap gap-3">
          <AskFirst
            label="New QR code · remove guests"
            question="Make a new QR code? Old QR codes stop working and guest phones are removed. Owners' phones keep working."
            confirm="New QR code"
            onConfirm={() => send({ do: "reset-qr" })}
          />
          <AskFirst
            label="Forget this browser"
            question="Forget this browser? Every phone will need to pair again."
            confirm="Forget"
            danger
            disabled={status.relayConfigured && status.relay !== "up"}
            onConfirm={() => send({ do: "forget" })}
          />
        </div>
        {status.relayConfigured && status.relay !== "up" && (
          <p className="mt-3 text-sm text-muted">Forgetting this browser needs the internet, so the relay can forget your phones too.</p>
        )}
      </section>

      </div>
      </div>

      <footer className="pb-6 text-center text-sm text-muted">Armrest {status.version}</footer>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Setup />);
