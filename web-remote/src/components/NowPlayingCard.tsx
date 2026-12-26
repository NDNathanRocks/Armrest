import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { NowPlaying } from "../protocol";
import { lookFor } from "../utils/lockScreen";
import { siteLetter } from "../utils/siteLetter";
import { createThrottle } from "../utils/throttle";
import { usePlayClock } from "../hooks/usePlayClock";
import { Icon } from "./Icon";
import { Room } from "./Room";
import { Slider } from "./Slider";
import { Still } from "./Still";
import { Track } from "./Track";

export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

const SOURCES: Record<NowPlaying["source"] & string, string> = {
  youtube: "YouTube",
  ytmusic: "YouTube Music",
  other: "Browser",
};

/** A jump further than this can be taken back for a while. */
const FAR_S = 60;
const BACK_MS = 8000;
/** The seek bar's knob (h-4 w-4 below): it stays inside the bar's ends. */
const KNOB = 16;

interface Props {
  playing: NowPlaying | null;
  /** The TV tab's address, for the colour of a site that names no app. */
  pageUrl?: string | null;
  pending: string | null;
  /** The ±10 s keys: each press (n) moves the time at once, until the TV reports. */
  jump?: { by: number; n: number };
  /** Jump to this many seconds. Undefined: the PC cannot seek, so the bar only shows progress. */
  onSeek?: (seconds: number) => void;
  /** The TV cannot be reached: this is what it played last, so nothing may look live. */
  stale?: boolean;
  /** This phone has just got its TV: the lamp in the room goes on. */
  fresh?: boolean;
  /** Results of a search are on the TV: how this phone picks one. */
  pick?: string | null;
}

/** A picture's address, or the frame of film drawn in its place. */
interface Art {
  url?: string | null;
  tint: string;
  letter: string;
}

function artOf(playing: NowPlaying, pageUrl?: string | null): Art {
  const { tint, label } = lookFor(playing, "", pageUrl);
  return { url: playing.thumbnail_url, tint, letter: label.includes(".") ? siteLetter(label) : label.charAt(0) };
}

function Picture({ art, className }: { art: Art; className: string }) {
  const [broken, setBroken] = useState<string | null>(null); // one that would not load
  return art.url && art.url !== broken ? (
    // most sites' pictures are not allowed here (public/_headers), or have expired
    <img src={art.url} onError={() => setBroken(art.url ?? null)} alt="" className={className} referrerPolicy="no-referrer" />
  ) : (
    <Still tint={art.tint} letter={art.letter} className={className} />
  );
}

/** What this page showed last: a film opens its curtain when it starts, not each time you come back
 * to the tab. (undefined: the page has just been opened, and the film was on already.) */
let lastShown: string | null | undefined;
const remember = (title: string | null | undefined) => {
  if (title !== undefined) lastShown = title;
};

export function NowPlayingCard({ playing, pageUrl, pending, jump, onSeek, stale = false, fresh = false, pick = null }: Props) {
  const title = playing?.title ?? (stale ? undefined : null); // undefined: not known yet
  const [seen, setSeen] = useState(lastShown);
  const [starts, setStarts] = useState<string | null>(null);
  const [shown, setShown] = useState<Art | null>(null); // the picture on the card
  const [before, setBefore] = useState<Art | null>(null); // ...and the one it took the place of
  if (title !== undefined && title !== seen) {
    setSeen(title);
    setBefore(seen && title ? shown : null);
    if (seen !== undefined) setStarts(title);
  }
  const art = playing && artOf(playing, pageUrl);
  if (art?.url !== shown?.url || art?.tint !== shown?.tint || art?.letter !== shown?.letter) setShown(art);
  useEffect(() => remember(title), [title]);
  if (!playing) {
    return (
      // as tall as the playing card (one title line), so the keys below stay put when something starts
      <section className="card-surface flex min-h-43 flex-col justify-center rounded-card p-4 short:min-h-0 short:p-3" aria-label="Now playing">
        <div className="relative mb-2 min-h-12 flex-1 short:hidden">
          <Room resting={stale ? "dark" : fresh ? "waking" : "lit"} />
        </div>
        <div className="flex items-center gap-3.5">
          <div className="hidden size-11 flex-none items-center justify-center rounded-key bg-key text-accent shadow-key short:flex" aria-hidden>
            <Icon name="lamp" size={24} />
          </div>
          <div className="min-w-0 flex-1 text-center short:text-left">
            <p key={pick ? "pick" : "idle"} className="swap text-lg font-semibold leading-snug">{pick ? "The results are on the TV" : "Nothing playing"}</p>
            <p className={`text-sm ${pending ? "text-accent" : "text-muted"}`}>{pending ?? pick ?? "Say what you want to watch, or type it below."}</p>
          </div>
        </div>
      </section>
    );
  }
  // A new title starts afresh. Position reports must NOT remount the body: that would cut short
  // a finger still dragging the seek bar (each seek makes the PC report a new position).
  return <PlayingBody key={playing.title} starts={starts === playing.title} art={art!} before={before} jump={jump} playing={playing} pending={pending} onSeek={onSeek} stale={stale} />;
}

function PlayingBody({ playing, starts, art, before, pending, jump, onSeek, stale }: { starts: boolean; art: Art; before: Art | null; jump?: { by: number; n: number }; playing: NowPlaying; pending: string | null; onSeek?: (s: number) => void; stale: boolean }) {
  const [held, setHeld] = useState<number | null>(null); // where the finger is
  const [left, setLeft] = useState<number | null>(null); // where a far jump started, to go back to
  const from = useRef<number | null>(null);
  const isPlaying = playing.is_playing && !stale;
  const [since, jumpTo] = usePlayClock(playing.position_s ?? 0, !!playing.is_playing, stale);
  useEffect(() => {
    if (held === null) return;
    const id = setTimeout(() => setHeld(null), 2500); // the page took the finger to scroll
    return () => clearTimeout(id);
  }, [held]);
  useEffect(() => {
    if (left === null) return;
    const id = setTimeout(() => setLeft(null), BACK_MS);
    return () => clearTimeout(id);
  }, [left]);

  // A drag can pass many positions: send a few while moving, and the final one on release.
  const throttle = useMemo(() => createThrottle(() => undefined, 250), []);
  useEffect(() => {
    throttle.setSend((v) => onSeek?.(v));
  });
  useEffect(() => () => throttle.cancel(), [throttle]);

  const duration = playing.duration_s ?? 0;
  const known = Number.isFinite(duration) && duration > 0;
  const clock = Math.min(known ? duration : Infinity, since);
  const now = held ?? clock;
  const jumped = useRef(jump?.n ?? 0);
  const skipped = jump?.n ?? 0;
  const target = Math.max(0, Math.min(known ? duration : Infinity, now + (jump?.by ?? 0)));
  useLayoutEffect(() => {
    if (skipped === jumped.current) return;
    jumped.current = skipped;
    jumpTo(target);
  }, [skipped, target, jumpTo]);
  const wideArt = playing.source === "youtube" && !playing.app; // video stills are 16:9, covers are square
  // one film after another: the new picture comes up over the old one, in the same frame
  const artSize = `${before ? "fade relative" : starts ? "curtain" : ""} h-[72px] flex-none rounded-key object-cover shadow-key short:h-11 ${wideArt ? "w-32 max-[350px]:w-24 short:w-20" : "w-[72px] short:w-11"}`;
  const pct = known ? Math.min(100, (now / duration) * 100) : 0;

  return (
    <section className={`card-surface ${before ? "" : "rise"} group relative rounded-card p-4 short:p-3`} aria-label="Now playing">
      {starts && <i className="film-light" aria-hidden />}
      {/* the time over the finger is read, not the title behind it */}
      <div className="relative flex gap-3.5 transition-opacity duration-150 group-has-[[data-dragging]]:opacity-30">
        <div className="relative flex-none self-start">
          {before && <Picture art={before} className="absolute inset-0 size-full rounded-key object-cover" />}
          <Picture art={art} className={artSize} />
        </div>
        <div className="min-w-0 flex-1">
          <p key={playing.title} className="swap line-clamp-2 break-words text-lg font-semibold leading-snug text-fg short:line-clamp-1 short:text-base">{playing.title}</p>
          <p className="mt-1 flex items-center gap-2 text-sm text-fg-2 short:mt-0">
            <span className={`eq text-accent ${isPlaying ? "eq-on" : ""}`} aria-hidden>
              <i />
              <i />
              <i />
            </span>
            {/* app: Spotify, VLC... playing on the PC itself, outside the TV browser (PC 0.6.0+) */}
            <span className={`min-w-0 truncate ${known && !stale ? "short:hidden" : ""}`}>
              {playing.app ?? SOURCES[playing.source ?? "other"]} · {stale ? `Last seen ${playing.is_playing ? "playing" : "paused"}` : isPlaying ? "Playing" : "Paused"}
            </span>
            {/* on its side there is room for the times or for the word; the bars move while it plays */}
            {known && !stale && <span className="hidden min-w-0 truncate short:inline">{playing.app ?? SOURCES[playing.source ?? "other"]}</span>}
            {known && <span className="hidden flex-none tabular-nums short:inline">{`${formatClock(now)} / ${formatClock(duration)}`}</span>}
          </p>
          {pending && <p className="late mt-1 text-xs text-accent">{pending}</p>}
        </div>
      </div>

      {/* with or without a bar to drag, the same height */}
      <div className={known && onSeek ? "mt-2 short:-mb-3 short:mt-0" : "mt-[27px] short:hidden"}>
        {known && onSeek ? (
          <Slider
            label="Seek"
            value={now}
            max={duration}
            step={10}
            disabled={stale}
            valueText={`${formatClock(now)} of ${formatClock(duration)}`}
            onChange={(v) => {
              from.current ??= now;
              setHeld(v);
              throttle.push(v);
            }}
            onCommit={(v) => {
              const start = from.current ?? now;
              from.current = null;
              setLeft(Math.abs(v - start) >= FAR_S ? start : null);
              setHeld(null);
              jumpTo(v);
              throttle.flush(v);
            }}
            className="relative h-11 cursor-pointer"
          >
            {({ fraction, dragging }) => (
              <>
                <Track fraction={fraction} dragging={dragging} height={10} rest={2} knob={KNOB} glide="1s linear" />
                {/* the moving layer is as wide as the bar: cut off just past its end, or the page grows wider */}
                <div aria-hidden className="pointer-events-none absolute inset-y-0 -inset-x-4 overflow-x-clip">
                  <div className="absolute inset-x-6 inset-y-0" style={{ transform: `translateX(${fraction * 100}%)`, transition: dragging ? "none" : "transform 1s linear" }}>
                    <div className={`absolute left-0 top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full bg-accent shadow-key transition-transform duration-150 ${dragging ? "scale-150" : ""}`} />
                  </div>
                </div>
                {dragging && (
                  <div aria-hidden className="pop absolute -top-7 -translate-x-1/2 rounded-sm bg-key-2 px-2 py-0.5 text-xs font-semibold tabular-nums text-fg shadow-key" style={{ left: `${Math.max(8, Math.min(92, fraction * 100))}%` }}>
                    {formatClock(now)}
                  </div>
                )}
              </>
            )}
          </Slider>
        ) : (
          <div className="well h-1.5 overflow-hidden rounded-full" role="progressbar" aria-label="Progress" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full rounded-full bg-accent transition-transform duration-1000 ease-linear" style={{ transform: `translateX(${pct - 100}%)` }} />
          </div>
        )}
        <p className={`${known && onSeek ? "-mt-1" : "mt-[15px]"} flex items-center justify-between text-sm tabular-nums text-fg-2 short:hidden`}>
          <span>{formatClock(now)}</span>
          {left !== null && onSeek && (
            <button
              type="button"
              onClick={() => {
                jumpTo(left);
                setLeft(null);
                throttle.flush(left);
              }}
              className="press pop -my-3 flex min-h-11 items-center gap-1.5 rounded-key px-3 font-semibold text-accent"
            >
              <Icon name="undo" size={14} />
              Back to {formatClock(left)}
            </button>
          )}
          <span>{known ? `-${formatClock(Math.max(0, duration - now))}` : "--:--"}</span>
        </p>
      </div>
    </section>
  );
}
