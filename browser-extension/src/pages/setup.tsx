import { type ReactNode, useEffect, useId, useState } from "react";
import { createRoot } from "react-dom/client";
import { browserLabel } from "../agent/capabilities";
import type { UiStatus } from "../background/ui";
import { Qr } from "./Qr";
import { requestPageAccess, useStatus } from "./useStatus";

function Switch({ label, checked, onChange, describedBy }: { label: string; checked: boolean; onChange: (on: boolean) => void; describedBy?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-describedby={describedBy}
      onClick={() => onChange(!checked)}
      className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${checked ? "bg-accent" : "bg-surface-2"}`}
    >
      <span aria-hidden className={`absolute left-0 top-1 h-5 w-5 rounded-full bg-white shadow transition-transform ${checked ? "translate-x-6" : "translate-x-1"}`} />
    </button>
  );
}

function Step({ n, title, done, children, id }: { n: number; title: string; done?: boolean; children: ReactNode; id: string }) {
  return (
    <section aria-labelledby={id} className="glass rounded-3xl p-6">
      <h2 id={id} className="flex items-center gap-3 text-lg font-semibold">
        <span
          aria-hidden
          className={`grid h-8 w-8 place-items-center rounded-full text-sm font-bold ${done ? "bg-emerald-400 text-ink" : "bg-accent/20 text-accent"}`}
        >
          {done ? "✓" : n}
        </span>
        {title}
        {done && <span className="sr-only">(done)</span>}
      </h2>
      <div className="mt-3 space-y-3 text-[15px] leading-relaxed text-zinc-300">{children}</div>
    </section>
  );
}

function Connection({ status }: { status: UiStatus }) {
  const text = !status.relayConfigured ? "Not set up for a relay" : status.relay === "up" ? "Online" : status.relay === "connecting" ? "Connecting…" : "Offline, retrying";
  const dot = status.relay === "up" ? "bg-emerald-400" : status.relay === "connecting" ? "bg-amber-300 animate-pulse" : "bg-rose-400";
  return (
    <p role="status" aria-live="polite" className="glass flex items-center gap-2 rounded-full px-3 py-1.5 text-sm">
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
          Can&apos;t scan? Open <b className="text-white">{host}</b> on your phone and type{" "}
          {status.code ? (
            <b className="font-mono text-lg tracking-widest text-white" aria-label={`the code ${status.code.split("").join(" ")}`}>
              {status.code}
            </b>
          ) : (
            <span className="text-muted">the code shown here once you&apos;re online</span>
          )}
          .
        </p>
        <button type="button" onClick={onShow} className="min-h-11 rounded-full bg-surface-2 px-5 text-sm font-semibold text-white">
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
          <span aria-hidden className={`h-2.5 w-2.5 rounded-full ${d.online ? "bg-emerald-400" : "bg-zinc-600"}`} />
          <span className="min-w-0 flex-1 truncate font-medium text-white">
            {d.name} <span className="sr-only">{d.online ? "(online)" : "(offline)"}</span>
          </span>
          <label className="flex items-center gap-2 text-sm">
            <span className="text-muted">Role</span>
            <select
              value={d.role ?? "owner"}
              onChange={(e) => send({ do: "role", id: d.device_id, role: e.target.value as "owner" | "guest" })}
              className="min-h-10 rounded-lg bg-surface-2 px-2 text-white"
            >
              <option value="owner">Owner</option>
              <option value="guest">Guest</option>
            </select>
          </label>
          <button
            type="button"
            onClick={() => window.confirm(`Remove ${d.name}? It will need to scan the QR code again.`) && send({ do: "revoke", id: d.device_id })}
            className="min-h-10 rounded-lg px-3 text-sm text-rose-300 ring-1 ring-line"
          >
            Remove
          </button>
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
            className="min-h-11 min-w-0 flex-1 rounded-xl bg-surface-2 px-3 font-mono text-sm text-white"
            autoComplete="off"
            spellCheck={false}
          />
          <button type="submit" className="min-h-11 rounded-xl bg-accent px-4 font-semibold text-ink">
            Add key
          </button>
          <a href={`${status.appUrl}/get.html`} target="_blank" rel="noopener noreferrer" className="min-h-11 content-center rounded-xl px-4 text-accent ring-1 ring-line">
            Buy
          </a>
          {keyResult && (
            <p role="alert" className={keyResult === "ok" ? "w-full text-emerald-300" : "w-full text-rose-300"}>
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
    <main className="mx-auto flex max-w-2xl flex-col gap-5 px-5 py-10">
      <header className="flex flex-wrap items-center gap-4">
        <img src="icons/icon-128.png" alt="" className="h-14 w-14" />
        <div className="flex-1">
          <h1 className="bg-gradient-to-r from-white to-accent bg-clip-text text-3xl font-bold tracking-tight text-transparent">Armrest</h1>
          <p className="text-muted">Your phone is the remote for {browser}.</p>
        </div>
        <Connection status={status} />
      </header>

      <Step n={1} id="step-pages" title="Let Armrest control your videos" done={status.pageAccess}>
        <p>
          To play, pause, skip and turn the sound up on what you&apos;re watching, Armrest needs to work on the pages you open. It acts only when
          one of your paired phones asks, and it never collects or sends what&apos;s on the page.
        </p>
        {status.pageAccess ? (
          <p className="text-emerald-300">Allowed.</p>
        ) : (
          <button type="button" onClick={() => void requestPageAccess()} className="min-h-12 rounded-full bg-accent px-6 font-bold text-ink">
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
            Lets your phone&apos;s touchpad and keyboard work inside the TV&apos;s tab: sign in, type a search, click anything. While you use them,{" "}
            {browser} shows a bar saying Armrest &quot;started debugging this browser&quot;: that is this feature, and it goes away a minute after you
            stop. On a page where another extension has added something of its own, {browser} doesn&apos;t allow that, so Armrest taps and types
            through its page helper instead (no bar). Armrest only sends taps and keys; it never reads the page.
          </p>
          <Switch
            label="Typing and clicks"
            describedBy={inputNote}
            checked={status.pageInput}
            onChange={(on) => send({ do: "input", on })}
          />
        </div>
      </Step>

      <section aria-labelledby="phones-h" className="glass rounded-3xl p-6">
        <h2 id="phones-h" className="text-lg font-semibold">
          Phones
        </h2>
        <p className="mt-1 text-sm text-muted">The first phone is the owner; phones paired after it join as guests: play, pause, volume and search, not the keyboard or settings. A new QR code removes every guest.</p>
        <div className="mt-3">
          <Phones status={status} send={send} />
        </div>
      </section>

      <section aria-labelledby="app-h" className="glass rounded-3xl p-6">
        <h2 id="app-h" className="text-lg font-semibold">
          Want the whole computer?
        </h2>
        <p className="mt-2 text-[15px] text-zinc-300">
          The extension controls this browser. The Armrest app for Windows and Mac also moves the mouse anywhere, sets the computer&apos;s volume,
          controls Spotify and other apps, locks or sleeps the computer, and understands anything you say.
        </p>
        <a href={`${status.appUrl}/get.html`} target="_blank" rel="noopener noreferrer" className="mt-3 inline-flex min-h-11 items-center rounded-full bg-surface-2 px-5 font-semibold text-white">
          Get the Armrest app
        </a>
      </section>

      <section aria-labelledby="licence-h" className="glass rounded-3xl p-6">
        <h2 id="licence-h" className="text-lg font-semibold">
          Licence
        </h2>
        <div className="mt-2 text-[15px] text-zinc-300">
          <Licence status={status} send={send} keyResult={keyResult} />
        </div>
      </section>

      <section aria-labelledby="privacy-h" className="glass rounded-3xl p-6">
        <h2 id="privacy-h" className="text-lg font-semibold">
          Privacy
        </h2>
        <div className="mt-3 flex items-start gap-4">
          <p id={crashNote} className="flex-1 text-[15px] text-zinc-300">
            Send crash reports. Off by default. When on, an error report holds the error and where in Armrest&apos;s code it happened, never web
            addresses, what you watch, or anything about you.
          </p>
          <Switch label="Send crash reports" describedBy={crashNote} checked={status.crashReports} onChange={(on) => send({ do: "crash", on })} />
        </div>
        <p className="mt-3 text-sm">
          <a href={`${status.appUrl}/privacy.html`} target="_blank" rel="noopener noreferrer" className="text-accent underline underline-offset-2">
            Privacy policy
          </a>
        </p>
      </section>

      <section aria-labelledby="reset-h" className="rounded-3xl p-6 ring-1 ring-line">
        <h2 id="reset-h" className="text-lg font-semibold">
          Start over
        </h2>
        <div className="mt-3 flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => window.confirm("Make a new QR code? Old QR codes stop working and guest phones are removed. Owners' phones keep working.") && send({ do: "reset-qr" })}
            className="min-h-11 rounded-xl px-4 text-sm ring-1 ring-line"
          >
            New QR code · remove guests
          </button>
          <button
            type="button"
            onClick={() => window.confirm("Forget this browser? Every phone will need to pair again.") && send({ do: "forget" })}
            className="min-h-11 rounded-xl px-4 text-sm text-rose-300 ring-1 ring-line"
          >
            Forget this browser
          </button>
        </div>
      </section>

      <footer className="pb-6 text-center text-xs text-muted">Armrest {status.version}</footer>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Setup />);
