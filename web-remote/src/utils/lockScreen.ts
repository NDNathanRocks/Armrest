import type { NowPlaying } from "../protocol";
import { LAMP, THEME_COLOR } from "./tokens.gen";

/**
 * Lock-screen controls through the Media Session API. A web page only gets the phone's lock-screen
 * player while it is itself playing audio, so this plays a silent loop and tells the phone what
 * the TV is playing; the lock screen's play / pause / next / previous then send TV commands.
 *
 * Chrome on Android only gives a page the lock-screen player for media at least 5 seconds long, so
 * the loop is 10 seconds (a shorter one plays but never reaches the lock screen). Browsers only
 * start audio from a tap: if the first play() is refused (the setting was on when the page
 * loaded), the next tap anywhere on the page starts it.
 *
 * On by default (it is what people expect of a remote), and switchable off in Settings: the
 * silent track takes the phone's audio focus (it pauses music playing on the phone) and keeps the
 * page awake, which costs some battery. It only runs while the phone is connected to a TV. iPhone
 * Live Activities need a native app, so this is the closest a web app gets.
 *
 * What a web page can put there (the OS draws it, so no custom layout or animation): title,
 * artist, album and cover art; play / pause, previous, next, seek back / forward, skip ad and a
 * draggable timeline. With nothing playing it shows the TV's page; with the TV off, says so. Android 13+ tints its player from the cover art and animates the timeline while
 * playing, so the art below is drawn per app in its own colour.
 */
const KEY = "cj.lockScreen";
export type LockAction = "play_pause" | "next" | "prev" | "seek_back_10" | "seek_fwd_10" | "seek_to" | "skip_ad";
export type LockSend = (action: LockAction, args?: { position_s: number }) => void;
/** How far the lock screen's seek buttons jump: the TV's seek_back_10 / seek_fwd_10. */
export const SEEK_STEP_S = 10;

/** What was chosen on this phone; null: nothing yet. */
export function loadLockScreen(): boolean | null {
  try {
    const saved = localStorage.getItem(KEY);
    return saved === null ? null : saved !== "0";
  } catch {
    return null;
  }
}

export function saveLockScreen(on: boolean): void {
  try {
    localStorage.setItem(KEY, on ? "1" : "0");
  } catch {
    /* private mode: lasts until the page closes */
  }
}

export const lockScreenSupported = (nav: unknown = typeof navigator === "undefined" ? undefined : navigator): boolean =>
  typeof (nav as { mediaSession?: unknown } | undefined)?.mediaSession === "object" && typeof Audio !== "undefined";

/** Chrome for Android shows media controls only for media at least this long (seconds). */
export const MIN_LOCK_SCREEN_MEDIA_S = 5;
export const SILENCE_S = 10;

/** ``seconds`` of silence (8 kHz, 8-bit, mono) as a WAV data URI: 8 kB a second, loops forever. */
export function silentWav(seconds = SILENCE_S): string {
  const rate = 8000;
  const samples = rate * seconds;
  const bytes = new Uint8Array(44 + samples);
  const view = new DataView(bytes.buffer);
  const ascii = (at: number, text: string) => {
    for (let i = 0; i < text.length; i++) bytes[at + i] = text.charCodeAt(i);
  };
  ascii(0, "RIFF");
  view.setUint32(4, 36 + samples, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, rate, true);
  view.setUint32(28, rate, true); // byte rate
  view.setUint16(32, 1, true); // block align
  view.setUint16(34, 8, true); // bits per sample
  ascii(36, "data");
  view.setUint32(40, samples, true);
  bytes.fill(128, 44); // 8-bit PCM silence is 128, not 0
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:audio/wav;base64,${btoa(binary)}`;
}

interface ActionDetails {
  seekTime?: number;
}

interface MediaSessionLike {
  metadata: unknown;
  playbackState?: string;
  setActionHandler(action: string, handler: ((details: ActionDetails) => void) | null): void;
  setPositionState?(state: { duration: number; playbackRate: number; position: number }): void;
}

interface Deps {
  session: MediaSessionLike;
  audio: Pick<HTMLAudioElement, "play" | "pause" | "loop" | "src" | "paused">;
  metadata: (init: { title: string; artist: string; album: string; artwork: Artwork[] }) => unknown;
  send: LockSend;
  /** Cover art for when the TV gives no thumbnail (an app's colours); null where it cannot draw. */
  artwork?: (look: ArtLook) => string | null;
  /** Calls ``retry`` on the user's next tap or key; returns a function that stops listening. */
  onNextGesture?: (retry: () => void) => () => void;
}

interface Artwork {
  src: string;
  sizes?: string;
  type?: string;
}

export const ACTIONS = ["play", "pause", "nexttrack", "previoustrack", "seekbackward", "seekforward", "seekto", "skipad"] as const;
type MediaAction = (typeof ACTIONS)[number];

/** What the generated cover art shows: the app's name on its colour. */
export interface ArtLook {
  label: string;
  tint: string;
}

const LOOKS: readonly { match: RegExp; look: ArtLook }[] = [
  { match: /youtube music|ytmusic/i, look: { label: "YouTube Music", tint: "#ff2d55" } },
  { match: /youtube/i, look: { label: "YouTube", tint: "#ff3b30" } },
  { match: /spotify/i, look: { label: "Spotify", tint: "#1ed760" } },
  { match: /netflix/i, look: { label: "Netflix", tint: "#e50914" } },
  { match: /prime|amazon/i, look: { label: "Prime Video", tint: "#1a98ff" } },
  { match: /disney/i, look: { label: "Disney+", tint: "#3d6bff" } },
  { match: /twitch/i, look: { label: "Twitch", tint: "#a970ff" } },
  { match: /apple/i, look: { label: "Apple", tint: "#fa2d48" } },
  { match: /plex/i, look: { label: "Plex", tint: "#e5a00d" } },
  { match: /crunchyroll/i, look: { label: "Crunchyroll", tint: "#f47521" } },
];

/** A site's own colour, the same wherever it is drawn; one made from its name when it is not known. */
export function siteTint(name: string): string {
  const known = LOOKS.find((l) => l.match.test(name.replace(/^music\./, "youtube music ")));
  if (known) return known.look.tint;
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return `hsl(${hash % 360} 55% 52%)`;
}

/** Two sites with the same letter and nearly the same red: a sign tells them apart. */
export function siteSign(name: string): "note" | "play" | null {
  const known = LOOKS.find((l) => l.match.test(name.replace(/^music\./, "youtube music ")))?.look.label;
  return known === "YouTube Music" ? "note" : known === "YouTube" ? "play" : null;
}

/** The art's background: the same dark room as the app. */
const NIGHT = THEME_COLOR.dark;

/** Who is playing (or, with nothing playing, which site the TV shows), as the lock screen's
 * artist line and the cover art's colours. */
export function lookFor(playing: NowPlaying | null, tvName = "TV", pageUrl?: string | null): ArtLook {
  const name = playing?.app ?? (playing?.source === "ytmusic" ? "YouTube Music" : playing?.source === "youtube" ? "YouTube" : "");
  const known = name ? LOOKS.find((l) => l.match.test(name)) : undefined;
  if (known) return { ...known.look, label: name || known.look.label };
  if (name) return { label: name, tint: LAMP };
  const host = siteOf(pageUrl);
  const site = host ? LOOKS.find((l) => l.match.test(host.replace(/\.(com|tv|net|org)$/, "").replace(/^music\./, "youtube music "))) : undefined;
  return site ? site.look : { label: host || tvName, tint: LAMP };
}

/** "www.netflix.com/watch/1" -> "netflix.com" (no path: nothing of what is watched). */
function siteOf(url?: string | null): string {
  try {
    return url ? new URL(url).hostname.replace(/^www\./, "") : "";
  } catch {
    return "";
  }
}

/** What else the lock screen shows besides the TV's media. */
export interface TvScene {
  /** The page on the TV (title and address), for when nothing is playing. */
  page?: { title?: string; url: string } | null;
  /** The TV's PC is off or asleep. */
  offline?: boolean;
  /** This phone lost its connection for a moment and is reconnecting. */
  reconnecting?: boolean;
}

/** Holds the lock-screen player while on. `update` mirrors the TV's state; `stop` gives it back. */
export class LockScreenPlayer {
  private running = false;
  private stopListening: (() => void) | null = null;
  /** The TV's state as last shown, and when (for where the timeline is between reports). */
  private shown: (NowPlaying & { since: number }) | null = null;
  /** The loop has played once: the phone has its lock-screen player, so it may now pause. */
  private primed = false;

  constructor(private readonly deps: Deps) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    const { audio, session } = this.deps;
    audio.loop = true;
    audio.src = silentWav();
    this.play();
    for (const a of ACTIONS) {
      try {
        session.setActionHandler(a, (details) => this.act(a, details));
      } catch {
        /* an action this phone does not offer */
      }
    }
  }

  /** A lock-screen tap: show its effect at once (the TV confirms a moment later), then send it. */
  private act(action: MediaAction, details: ActionDetails): void {
    const { session, send } = this.deps;
    const at = this.position();
    switch (action) {
      case "play":
      case "pause": {
        // The TV has one toggle: send it only when it changes something, so a button that is a
        // moment out of date can never do the opposite of what it shows.
        const want = action === "play";
        const changes = !this.shown || this.shown.is_playing !== want;
        if (this.shown) this.shown = { ...this.shown, is_playing: want, position_s: at, since: Date.now() };
        if ("playbackState" in session) session.playbackState = want ? "playing" : "paused";
        this.syncAudio(want);
        if (changes) send("play_pause");
        return;
      }
      case "nexttrack":
        return send("next");
      case "previoustrack":
        return send("prev");
      case "skipad":
        return send("skip_ad");
      case "seekbackward":
        this.showPosition(at - SEEK_STEP_S);
        return send("seek_back_10");
      case "seekforward":
        this.showPosition(at + SEEK_STEP_S);
        return send("seek_fwd_10");
      case "seekto": {
        const to = details.seekTime;
        if (typeof to !== "number" || !Number.isFinite(to)) return;
        this.showPosition(to);
        return send("seek_to", { position_s: Math.max(0, Math.round(to)) });
      }
    }
  }

  /** Where the TV is now, by the clock since its last report. */
  private position(): number {
    const s = this.shown;
    if (!s) return 0;
    const run = s.is_playing ? (Date.now() - s.since) / 1000 : 0;
    return Math.min(s.duration_s || Infinity, (s.position_s ?? 0) + run);
  }

  private showPosition(position: number): void {
    const s = this.shown;
    if (!s?.duration_s) return;
    this.shown = { ...s, position_s: Math.min(s.duration_s, Math.max(0, position)), since: Date.now() };
    this.pushPosition();
  }

  private pushPosition(): void {
    const { session } = this.deps;
    const s = this.shown;
    const duration = s?.duration_s ?? 0;
    if (!session.setPositionState || !s || duration <= 0) return;
    try {
      session.setPositionState({ duration, playbackRate: 1, position: Math.min(duration, Math.max(0, s.position_s ?? 0)) });
    } catch {
      /* a position past the end during a seek: skip this update */
    }
  }

  /**
   * Chrome draws the lock screen's play / pause button from whether this page's audio is playing
   * (it ignores playbackState "paused" while audio plays), so the silent loop follows the TV: it
   * plays while the TV plays and pauses with it. It must play once first, or there is no
   * lock-screen player at all.
   */
  private syncAudio(tvPlaying: boolean): void {
    if (!this.running || !this.primed) return;
    const { audio } = this.deps;
    if (tvPlaying && audio.paused) this.play();
    else if (!tvPlaying && !audio.paused) audio.pause();
  }

  /** Start the loop; refused without a recent tap, so then try again on the next one. */
  private play(): void {
    const started = this.deps.audio.play();
    void started?.then?.(
      () => {
        if (!this.running) return;
        this.primed = true;
        this.syncAudio(this.shown?.is_playing ?? false);
      },
      () => {
        if (!this.running || !this.deps.onNextGesture || this.stopListening) return;
        this.stopListening = this.deps.onNextGesture(() => {
          this.stopListening = null;
          if (this.running) this.play();
        });
      },
    );
  }

  update(playing: NowPlaying | null, tvName = "TV", scene: TvScene = {}): void {
    if (!this.running) return;
    const { session, metadata, artwork } = this.deps;
    if (scene.offline || scene.reconnecting) playing = null; // what it showed is no longer true
    const page = !playing && !scene.offline && !scene.reconnecting ? scene.page : null;
    const look = lookFor(playing, tvName, page?.url);
    const drawn = playing?.thumbnail_url ? null : artwork?.(look);
    const title = scene.reconnecting
      ? "Reconnecting…"
      : scene.offline
        ? `${tvName} is off`
        : (playing?.title ?? (page?.title || "Nothing playing"));
    session.metadata = metadata({
      title,
      artist: scene.offline || scene.reconnecting ? "Armrest" : look.label,
      album: playing ? "On the TV · Armrest" : "Armrest",
      artwork: playing?.thumbnail_url
        ? [{ src: playing.thumbnail_url }]
        : drawn
          ? [{ src: drawn, sizes: `${ART_PX}x${ART_PX}`, type: "image/png" }]
          : [],
    });
    if ("playbackState" in session) session.playbackState = playing?.is_playing ? "playing" : "paused";
    this.shown = playing ? { ...playing, since: Date.now() } : null;
    this.pushPosition();
    this.syncAudio(playing?.is_playing ?? false);
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.primed = false;
    this.stopListening?.();
    this.stopListening = null;
    const { audio, session } = this.deps;
    audio.pause();
    audio.src = "";
    this.shown = null;
    for (const a of ACTIONS) {
      try {
        session.setActionHandler(a, null);
      } catch {
        /* ignore */
      }
    }
    session.metadata = null;
    if ("playbackState" in session) session.playbackState = "none";
  }
}

/** The real thing in a browser, or null where the API is missing. */
export const ART_PX = 512;

/**
 * Cover art drawn on the phone: a glow of the app's colour on the night background, a TV with a
 * play mark, and the app's name. Android 13+ tints its whole lock-screen player from it.
 */
export function drawArtwork(look: ArtLook, doc: Document = document): string | null {
  const canvas = doc.createElement("canvas");
  canvas.width = canvas.height = ART_PX;
  const g = canvas.getContext?.("2d");
  if (!g) return null;
  const S = ART_PX;
  g.fillStyle = NIGHT;
  g.fillRect(0, 0, S, S);
  const glow = g.createRadialGradient(S * 0.25, S * 0.2, 0, S * 0.25, S * 0.2, S * 0.95);
  glow.addColorStop(0, look.tint);
  glow.addColorStop(0.55, `${look.tint}55`);
  glow.addColorStop(1, `${NIGHT}00`);
  g.fillStyle = glow;
  g.fillRect(0, 0, S, S);
  const shade = g.createLinearGradient(0, S * 0.45, 0, S);
  shade.addColorStop(0, `${NIGHT}00`);
  shade.addColorStop(1, `${NIGHT}cc`);
  g.fillStyle = shade;
  g.fillRect(0, 0, S, S);
  // the TV: a rounded screen on a short stand, with a play mark
  const w = S * 0.5, h = S * 0.31, x = (S - w) / 2, y = S * 0.27, r = S * 0.04;
  g.lineWidth = S * 0.028;
  g.strokeStyle = "#ffffffee";
  g.lineJoin = g.lineCap = "round";
  g.beginPath();
  if (g.roundRect) g.roundRect(x, y, w, h, r);
  else g.rect(x, y, w, h);
  g.stroke();
  g.beginPath();
  g.moveTo(S * 0.4, y + h + S * 0.07);
  g.lineTo(S * 0.6, y + h + S * 0.07);
  g.stroke();
  const cx = S / 2, cy = y + h / 2, t = S * 0.055;
  g.fillStyle = "#ffffff";
  g.beginPath();
  g.moveTo(cx - t * 0.7, cy - t);
  g.lineTo(cx + t, cy);
  g.lineTo(cx - t * 0.7, cy + t);
  g.closePath();
  g.fill();
  g.textAlign = "center";
  g.textBaseline = "alphabetic";
  g.font = `600 ${Math.round(S * 0.075)}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
  g.fillText(look.label.length > 18 ? `${look.label.slice(0, 17)}…` : look.label, cx, S * 0.83, S * 0.86);
  g.font = `500 ${Math.round(S * 0.042)}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
  g.fillStyle = "#ffffffaa";
  g.fillText("ARMREST", cx, S * 0.9);
  try {
    return canvas.toDataURL("image/png");
  } catch {
    return null;
  }
}

/** drawArtwork, remembered per look: the art is redrawn only when the app changes. */
function cachedArtwork(): (look: ArtLook) => string | null {
  const cache = new Map<string, string | null>();
  return (look) => {
    const key = `${look.label}|${look.tint}`;
    if (!cache.has(key)) cache.set(key, drawArtwork(look));
    return cache.get(key) ?? null;
  };
}

export function browserLockScreenPlayer(send: LockSend): LockScreenPlayer | null {
  if (!lockScreenSupported()) return null;
  const Meta = (window as unknown as { MediaMetadata?: new (init: unknown) => unknown }).MediaMetadata;
  if (!Meta) return null;
  return new LockScreenPlayer({
    session: navigator.mediaSession as unknown as MediaSessionLike,
    audio: new Audio(),
    metadata: (init) => new Meta(init),
    send,
    artwork: cachedArtwork(),
    onNextGesture: (retry) => {
      const events = ["pointerdown", "keydown"] as const;
      const once = () => {
        stop();
        retry();
      };
      const stop = () => {
        for (const e of events) document.removeEventListener(e, once, true);
      };
      for (const e of events) document.addEventListener(e, once, true);
      return stop;
    },
  });
}
