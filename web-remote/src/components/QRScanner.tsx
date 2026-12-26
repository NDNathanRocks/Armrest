import { useState } from "react";
import { APP_NAME, GET_URL, PRIVACY_URL, TAGLINE, TERMS_URL } from "../brand";
import { normalizeCode, type PairParams } from "../connection/roomConnection";
import type { Connection } from "../state/roomReducer";
import { thisDevice } from "../utils/thisDevice";
import { Room } from "./Room";
import { PairPanel } from "./PairPanel";

const ROOM_RE = /^[A-Za-z0-9_-]{8,64}$/;
const SECRET_RE = /^[A-Za-z0-9_-]{16,128}$/;

/** Read ?room=...&secret=... from a QR deep link. Returns null unless both look valid. */
export function readPairParams(search: string): PairParams | null {
  const q = new URLSearchParams(search);
  const roomId = q.get("room");
  const secret = q.get("secret");
  if (!roomId || !secret || !ROOM_RE.test(roomId) || !SECRET_RE.test(secret)) return null;
  return { roomId, secret };
}

/** A friend's invite link (?code=K7QM4XPA, see InviteSheet): the TV's one-use pairing code. */
export function readPairCode(search: string): string | null {
  const code = new URLSearchParams(search).get("code");
  return code ? normalizeCode(code) : null;
}

/** It was a link to a TV once, and part of it is missing. */
export function isBrokenLink(search: string): boolean {
  const q = new URLSearchParams(search);
  return ((q.has("room") || q.has("secret")) && !readPairParams(search)) || (!!q.get("code") && !readPairCode(search));
}

/** Remove the room secret (or invite code) from the address bar/history once it has been used. */
export function stripPairParams(win: Pick<Window, "location" | "history"> = window): void {
  const url = new URL(win.location.href);
  if (!url.searchParams.has("secret") && !url.searchParams.has("room") && !url.searchParams.has("code")) return;
  url.searchParams.delete("secret");
  url.searchParams.delete("room");
  url.searchParams.delete("code");
  win.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
}

interface Props {
  /** The page was opened with a link that says no TV. */
  badLink?: boolean;
  connection: Connection;
  hasPairParams: boolean;
  paired: boolean;
  /** Pairing from inside the app (scan or typed code) is under way. */
  pairing?: boolean;
  onScan: (params: PairParams) => void;
  /** ``invite``: from a friend's link or QR, not typed. */
  onCode: (code: string, invite: boolean) => void;
  /** The last code that has not worked (yet). */
  tried?: { code: string; invite: boolean } | null;
  /** Why the last code did not work. */
  problem?: string | null;
  /** The phone itself says it has no network. */
  phoneOffline?: boolean;
  /** Try to reach the TV now instead of waiting for the next try. */
  onRetry?: () => void;
}

const INVITE_USED = "This invite no longer works: each one lets in one phone, for 10 minutes. Ask your friend for a new one, or type the code on the TV.";

/**
 * Explains pairing. The phone's own camera app can open the QR (it lands here with the secret in
 * the URL), or the app scans it itself / takes the typed code: the only ways into an iPhone
 * home-screen app, which never sees a pairing made in Safari.
 */
export function QRScanner({ connection, hasPairParams, paired, pairing = false, onScan, onCode, tried = null, problem: reason = null, onRetry, phoneOffline = false, badLink = false }: Props) {
  const [repair, setRepair] = useState(false);
  // a refused code goes back into the field; one from an invite only once it is refused
  const refused = tried && !(pairing && tried.invite) ? tried.code : null;
  const problem = reason ?? (tried?.invite ? INVITE_USED : null);
  if (repair && (connection === "online" || connection === "rejected")) setRepair(false);
  // While someone pairs again the sheet stays through each new try in the background: it must not
  // take the half-typed code, or the camera, away.
  if (connection === "unreachable" || (repair && connection !== "online" && connection !== "rejected")) {
    // Soft failure: the remote stays on screen (disabled) and we keep retrying in the background.
    return (
      // over the page, not in it: the controls stay where the thumb knows them
      <aside className="rise fixed inset-x-0 bottom-0 z-40 mx-auto max-h-[90dvh] max-w-md overflow-y-auto px-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)]">
        <div className="rounded-card bg-key-2 p-4 shadow-float">
          <div role="status">
            <h2 className="text-base font-semibold">{phoneOffline ? "This phone is offline" : "Can't reach your TV"}</h2>
            <p className="mt-1 text-sm text-fg-2">
              {phoneOffline
                ? "Turn on Wi-Fi or mobile data. The remote connects again by itself."
                : "Is the PC awake? We'll keep trying. If this phone was removed from the TV, pair it again."}
            </p>
          </div>
          {repair ? (
            <PairPanel onScan={onScan} onCode={onCode} busy={pairing} refused={pairing ? null : refused} problem={problem} />
          ) : (
            <div className="mt-3 flex gap-2">
              {!phoneOffline && (
                <button type="button" onClick={() => setRepair(true)} className="press keycap min-h-11 flex-1 text-sm font-medium">
                  Pair again
                </button>
              )}
              {onRetry && (
                <button type="button" onClick={onRetry} className="press keycap keycap-lit min-h-11 flex-[2] text-sm font-semibold">
                  Try now
                </button>
              )}
            </div>
          )}
        </div>
      </aside>
    );
  }
  if (paired && connection !== "rejected") return null;
  if (connection === "rejected") {
    return (
      <section className="mx-auto w-full max-w-xl rounded-card border border-warn/40 bg-warn/10 p-5 text-center" role="alert">
        <h2 className="text-lg font-semibold">{paired ? "This phone is no longer paired" : "This link doesn't work any more"}</h2>
        <p className="mt-2 text-sm text-fg-2">
          {paired ? "An owner may have taken it off the TV, or the TV has a new code. Scan the QR code on the TV again, or type the code under it." : "Ask for a new one, scan the QR code on the TV, or type the code under it."}
        </p>
        <PairPanel onScan={onScan} onCode={onCode} busy={pairing} refused={refused} problem={problem} />
      </section>
    );
  }
  // after a refused code the form stays where it is, and says "Pairing…" in its own button
  if (hasPairParams || (pairing && refused === null)) {
    return (
      <section className="mx-auto w-full max-w-xl rounded-card border border-accent/40 bg-accent/10 p-5 text-center" role="status">
        <h2 className="text-lg font-semibold">Pairing with your TV…</h2>
        <p className="mt-2 text-sm text-fg-2">This only takes a moment.</p>
      </section>
    );
  }
  return (
    <Landing
      onScan={onScan}
      onCode={onCode}
      refused={refused}
      problem={problem}
      busy={pairing}
      badLink={badLink}
    />
  );
}

/** A visitor with no pairing and no QR link: say what this is and how to start. */
function Landing({ onScan, onCode, refused, problem, busy, badLink }: Pick<Props, "onScan" | "onCode" | "problem" | "badLink"> & { refused: string | null; busy: boolean }) {
  const [typing, setTyping] = useState(refused !== null); // then the form is all that matters
  const steps = [
    { title: `Open ${APP_NAME} on the PC`, text: "The Windows PC that is plugged into your TV. A code appears." },
    { title: "Scan the code, or type it", text: `This ${thisDevice()} then remembers your TV.` },
  ];
  return (
    <section className="card-surface rise mx-auto w-full max-w-xl overflow-hidden rounded-card md:max-w-3xl" aria-labelledby="landing-title">
      {/* side by side where there is room; the code form has the card to itself. On a phone on its
          side the picture gives way: words left, buttons right, both on the first screen */}
      <div className={typing ? "p-6" : "md:grid md:grid-cols-2 md:items-center short:block"}>
      {!typing && (
        <div className="px-6 pt-5 md:px-7 md:py-6 short:hidden">
          <Room />
        </div>
      )}
      <div className={typing ? "" : "px-6 pb-5 pt-4 md:py-7 md:pl-1 short:grid short:grid-cols-2 short:items-center short:gap-6 short:px-6 short:py-4"}>
      <div>
      <h2 id="landing-title" className="text-2xl font-bold tracking-tight">
        {typing ? "Type the code" : `${TAGLINE}.`}
      </h2>
      {!typing && badLink && (
        <p role="alert" className="mt-3 rounded-key bg-warn/10 px-3 py-2.5 text-sm font-medium text-fg ring-1 ring-warn/40">
          Part of that link is missing. Ask for it again, or scan the code on the TV.
        </p>
      )}
      {!typing && (
      <>
      <p className="mt-2 text-sm text-fg-2">
        Your phone becomes the remote for the PC on your TV: voice, buttons, a touchpad and a keyboard. No accounts, no
        Wi-Fi setup.
      </p>
      <ol className="mt-4 space-y-3">
        {steps.map((s, i) => (
          <li key={s.title} className="flex gap-3">
            <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-sm bg-key text-accent shadow-key font-semibold">
              {i + 1}
            </span>
            <span>
              <span className="block font-semibold">{s.title}</span>
              <span className="block text-sm text-muted">{s.text}</span>
            </span>
          </li>
        ))}
      </ol>
      </>
      )}
      </div>
      <div>
      <PairPanel onScan={onScan} onCode={onCode} busy={busy} refused={refused} problem={problem} onTyping={setTyping} />
      {!typing && (
        <a href={GET_URL} className="press keycap mt-2 flex min-h-12 items-center justify-center rounded-key font-semibold">
          Get {APP_NAME} for Windows
        </a>
      )}
      <p className="mt-4 text-center text-xs text-muted">
        <a href={PRIVACY_URL} className="underline underline-offset-2">Privacy</a>
        {" · "}
        <a href={TERMS_URL} className="underline underline-offset-2">Terms</a>
      </p>
      </div>
      </div>
      </div>
    </section>
  );
}
