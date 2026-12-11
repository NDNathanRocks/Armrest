import { useEffect, useMemo, useRef, useState } from "react";
import { useScrollLock } from "../hooks/useScrollLock";
import { encode } from "uqr";
import { APP_NAME } from "../brand";
import type { InviteView } from "../state/roomReducer";
import { Icon } from "./Icon";

interface Props {
  invite: InviteView | null;
  /** The PC refused (a guest phone is connected): say why and stop asking. */
  blocked?: string | null;
  /** Ask the PC for its code (again): on open, on expiry, and after a friend used it. */
  onRequest: () => void;
  /** Phones in the room now: one more means the code was just used, so a fresh one is needed. */
  deviceCount: number;
  /** The PC makes newly paired phones guests (it lists "remove_guests"). */
  guestsByDefault?: boolean;
  onClose: () => void;
}

/** How long to wait before asking again when the PC had no code ready (the relay confirms it). */
const RETRY_MS = 1500;

/** "K7QM4XPA" -> "K7QM-4XPA", as the TV shows it. */
export function displayCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** The link a friend opens: this same app, which pairs by itself (?code=, see App). */
export function inviteLink(code: string, origin: string = window.location.origin): string {
  return `${origin}/?code=${code}`;
}

/**
 * Hand the remote to a friend: the TV's pairing code as a QR on this phone, so friends can scan
 * it from across the sofa, or send it as a link. The code works once and for a few minutes; when
 * a friend pairs, or it runs out, a fresh one is fetched and shown.
 */
export function InviteSheet({ invite, blocked = null, onRequest, deviceCount, guestsByDefault = false, onClose }: Props) {
  useScrollLock();
  // refs: App passes new functions on every render, and asking must happen once per reason
  const ask = useRef(onRequest);
  const close = useRef(onClose);
  useEffect(() => {
    ask.current = onRequest;
    close.current = onClose;
  });
  const closeRef = useRef<HTMLButtonElement>(null);
  const [now, setNow] = useState(() => Date.now());
  // when the current answer arrived, by this phone's clock (the PC's may differ)
  const [arrived, setArrived] = useState<{ id: string; at: number } | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    closeRef.current?.focus();
    ask.current();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close.current();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // `now` is at most a second old: close enough for a countdown in minutes
  if (invite && invite.id !== arrived?.id) setArrived({ id: invite.id, at: now });
  const expiresAt = invite && arrived ? arrived.at + invite.expiresS * 1000 : 0;
  const secondsLeft = Math.max(0, Math.ceil((expiresAt - now) / 1000));
  const live = invite !== null && secondsLeft > 0;

  // nothing yet (the PC is getting the relay to confirm a code), or it ran out: ask again
  useEffect(() => {
    if (live || blocked) return;
    const id = setInterval(() => ask.current(), RETRY_MS);
    return () => clearInterval(id);
  }, [live, blocked]);

  // a friend just paired with this code, so it no longer works: fetch the next one
  const seen = useRef(deviceCount);
  useEffect(() => {
    if (deviceCount > seen.current) ask.current();
    seen.current = deviceCount;
  }, [deviceCount]);

  const link = live ? inviteLink(invite.code) : null;
  const share = async () => {
    if (!link) return;
    const text = `Join my TV remote on ${APP_NAME}: open this link within a few minutes.`;
    try {
      if (navigator.share) {
        await navigator.share({ title: APP_NAME, text, url: link });
        return;
      }
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* share sheet cancelled */
    }
  };

  return (
    <div role="dialog" aria-modal="true" aria-label="Invite a friend" className="fixed inset-0 z-50 flex flex-col justify-end bg-black/60">
      <button type="button" aria-label="Close invite" tabIndex={-1} className="flex-1 cursor-default touch-none" onClick={onClose} />
      <div className="sheet mx-auto max-h-[92%] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-3xl bg-canvas px-4 pb-[calc(env(safe-area-inset-bottom)+1.25rem)] pt-3 ring-1 ring-line">
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-line" aria-hidden />
        <header className="mb-3 flex items-center gap-2">
          <h2 className="flex-1 text-lg font-semibold">Hand the remote to a friend</h2>
          <button ref={closeRef} type="button" onClick={onClose} className="min-h-11 rounded-full bg-line px-5 text-sm font-medium text-zinc-100">
            Done
          </button>
        </header>
        <p className="mb-4 text-sm text-zinc-400">
          Let them scan this with their phone camera, or send them the link. Nothing to install and no account.
        </p>
        <div className="mx-auto flex aspect-square w-full max-w-72 items-center justify-center rounded-3xl bg-[#fff] p-3">
          {link ? (
            <QrCode text={link} />
          ) : blocked ? (
            <p className="px-4 text-center text-sm text-zinc-700" role="alert">
              {blocked}
            </p>
          ) : (
            <p className="text-sm text-zinc-500" role="status">
              Getting a code…
            </p>
          )}
        </div>
        {live && (
          <>
            <p className="mt-4 text-center text-xs uppercase tracking-widest text-muted">Or type this code in {APP_NAME}</p>
            <p className="mt-1 text-center font-mono text-3xl font-bold tracking-[0.2em]" data-testid="invite-code">
              {displayCode(invite.code)}
            </p>
            <p className="mt-1 text-center text-xs text-muted" aria-live="polite">
              Works once, for {formatLeft(secondsLeft)}. A new one appears after each friend joins.
            </p>
          </>
        )}
        <button
          type="button"
          disabled={!link}
          onClick={() => void share()}
          className="press mt-4 flex min-h-12 w-full items-center justify-center gap-2 rounded-full bg-accent font-semibold text-ink disabled:opacity-40"
        >
          <Icon name="share" size={18} />
          {copied ? "Link copied" : "Share link"}
        </button>
        <p className="mt-3 px-1 text-xs text-muted">
          {guestsByDefault
            ? `A friend who joins is a guest: playback, volume and voice, no touchpad or keyboard. To give them the full remote, untick Guest in ${APP_NAME} on the PC. A new QR code in Settings removes every guest.`
            : `A friend who joins gets the full remote, touchpad included. To limit them to playback, volume and voice, make them a guest in ${APP_NAME} on the PC.`}{" "}
          Anyone who sees this code in time can join, so only show it to people you trust.
        </p>
      </div>
    </div>
  );
}

function formatLeft(s: number): string {
  const m = Math.floor(s / 60);
  return m > 0 ? `${m} min ${String(s % 60).padStart(2, "0")} s` : `${s} s`;
}

/** The QR as SVG squares: no image URL, so the page's CSP needs nothing new. */
function QrCode({ text }: { text: string }) {
  const qr = useMemo(() => encode(text, { ecc: "M", border: 2 }), [text]);
  const path = useMemo(() => {
    let d = "";
    qr.data.forEach((row, y) =>
      row.forEach((on, x) => {
        if (on) d += `M${x} ${y}h1v1h-1z`;
      }),
    );
    return d;
  }, [qr]);
  return (
    <svg viewBox={`0 0 ${qr.size} ${qr.size}`} className="h-full w-full" role="img" aria-label="Invite QR code" shapeRendering="crispEdges">
      <path d={path} fill="#0b0c10" />
    </svg>
  );
}
