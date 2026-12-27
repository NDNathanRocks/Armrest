import { useEffect, useMemo, useRef, useState } from "react";
import { encode } from "uqr";
import { APP_NAME } from "../brand";
import type { DevicePresence } from "../protocol";
import type { InviteView } from "../state/roomReducer";
import { Icon } from "./Icon";
import { Sheet } from "./Sheet";

interface Props {
  invite: InviteView | null;
  /** No code can come (the PC refused, or this phone is offline): say why and stop asking. */
  blocked?: string | null;
  /** Ask the PC for its code (again): on open, on expiry, and after a friend used it. */
  onRequest: () => void;
  /** Phones in the room now: one more means the code was just used, so a fresh one is needed. */
  deviceCount: number;
  /** The phones in the room, so the one that just joined can be greeted by name. */
  devices?: readonly DevicePresence[];
  /** A new QR code cuts guests off (the TV lists "remove_guests"). */
  canRemoveGuests?: boolean;
  /** The PC makes newly paired phones guests. */
  guestsByDefault?: boolean;
  /** This phone can make a guest an owner (the TV lists "phone_roles"). */
  rolesHere?: boolean;
  onClose: () => void;
}

/** How long to wait before asking again when the PC had no code ready (the relay confirms it). */
const RETRY_MS = 1500;
/** How long the "Sam joined" card covers the used code. */
const JOINED_MS = 3000;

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
export function InviteSheet({ invite, blocked = null, onRequest, deviceCount, devices, canRemoveGuests = false, guestsByDefault = false, rolesHere = false, onClose }: Props) {
  // refs: App passes new functions on every render, and asking must happen once per reason
  const ask = useRef(onRequest);
  useEffect(() => {
    ask.current = onRequest;
  });
  const [now, setNow] = useState(() => Date.now());
  // when the current answer arrived, by this phone's clock (the PC's may differ)
  const [arrived, setArrived] = useState<{ id: string; at: number } | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    ask.current();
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
  const known = useRef(new Set(devices?.map((d) => d.device_id)));
  const [joined, setJoined] = useState<string | null>(null);
  useEffect(() => {
    if (deviceCount > seen.current) {
      ask.current();
      setJoined(devices?.find((d) => !known.current.has(d.device_id))?.name || "Your friend");
    }
    seen.current = deviceCount;
    known.current = new Set(devices?.map((d) => d.device_id));
  }, [deviceCount, devices]);
  useEffect(() => {
    if (joined === null) return;
    const id = setTimeout(() => setJoined(null), JOINED_MS);
    return () => clearTimeout(id);
  }, [joined]);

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
    <Sheet label="Invite a friend" title="Invite a friend" onClose={onClose}>
        <p className="mb-4 text-sm text-muted">
          Let them scan this with their phone camera, or send them the link. Nothing to install and no account.
        </p>
        <div className="relative mx-auto flex aspect-square w-full max-w-72 items-center justify-center rounded-card bg-[#fff] p-3 text-[#35453e]">
          {joined && (
            <div className="joined absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 rounded-card bg-accent px-5 text-center text-ink" role="status">
              <Icon name="check" size={56} />
              <p className="line-clamp-2 break-words text-xl font-semibold">{joined} joined</p>
            </div>
          )}
          {link ? (
            <QrCode text={link} />
          ) : blocked ? (
            <p className="px-4 text-center text-sm" role="alert">
              {blocked}
            </p>
          ) : (
            <p className="waiting text-sm" role="status">
              Getting a code…
            </p>
          )}
        </div>
        {live && (
          <>
            <p className="mt-4 text-center text-sm text-muted">Or type this code in {APP_NAME}</p>
            <p className="mt-1 select-text pl-[0.12em] text-center text-4xl font-bold tabular-nums tracking-[0.12em]" data-testid="invite-code">
              {displayCode(invite.code)}
            </p>
            <p className="mt-1 text-balance text-center text-sm text-muted">
              Works once, for {formatLeft(secondsLeft)}. A new one appears after each friend joins.
            </p>
          </>
        )}
        <button
          type="button"
          disabled={!link}
          onClick={() => void share()}
          className="press mt-4 flex min-h-12 w-full items-center justify-center gap-2 rounded-key bg-accent shadow-key font-semibold text-ink disabled:opacity-40"
        >
          <Icon name="share" size={18} />
          {copied ? "Link copied" : "Share link"}
        </button>
        <p className="mt-3 text-xs text-muted">
          {guestsByDefault
            ? `A friend who joins is a guest: playback, volume, tabs and voice, no touchpad or keyboard. To give them the full remote, ${rolesHere ? "tap their name under Connected" : `press Make owner in ${APP_NAME} on the PC`}.${canRemoveGuests ? " A new QR code in Settings removes every guest." : ""}`
            : `A friend who joins gets the full remote, touchpad included. To limit them to playback, volume, tabs and voice, make them a guest in ${APP_NAME} on the PC.`}{" "}
          Anyone who sees this code in time can join, so only show it to people you trust.
        </p>
    </Sheet>
  );
}

/** Whole minutes until the last one: a number that changes every second is only noise. */
export function formatLeft(s: number): string {
  if (s <= 60) return `${s} s`;
  return `${Math.ceil(s / 60)} min`;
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
      <path d={path} fill="#14211c" />
    </svg>
  );
}
