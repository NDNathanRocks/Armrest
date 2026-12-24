import { describe, expect, it, vi } from "vitest";
import { ACTIONS, LockScreenPlayer, MIN_LOCK_SCREEN_MEDIA_S, drawArtwork, loadLockScreen, lockScreenSupported, lookFor, saveLockScreen, silentWav } from "../utils/lockScreen";

type Handler = (details: { seekTime?: number }) => void;

class FakeSession {
  metadata: unknown = null;
  playbackState = "none";
  handlers = new Map<string, Handler | null>();
  positions: { duration: number; playbackRate: number; position: number }[] = [];
  constructor(private readonly refuse: string[] = []) {}
  setActionHandler(action: string, handler: Handler | null) {
    if (this.refuse.includes(action)) throw new TypeError("not supported here");
    this.handlers.set(action, handler);
  }
  setPositionState(state: { duration: number; playbackRate: number; position: number }) {
    this.positions.push(state);
  }
}

/** An audio element whose play() resolves and which knows whether it is paused. */
const fakeAudio = () => {
  const audio = {
    paused: true,
    loop: false,
    src: "",
    play: vi.fn(() => {
      audio.paused = false;
      return Promise.resolve();
    }),
    pause: vi.fn(() => {
      audio.paused = true;
    }),
  };
  return audio;
};
const settle = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};

const setup = (refuse: string[] = []) => {
  const session = new FakeSession(refuse);
  const audio = fakeAudio();
  const send = vi.fn();
  const artwork = vi.fn(() => "data:image/png;base64,ART");
  const player = new LockScreenPlayer({ session, audio, metadata: (init) => ({ ...init }), send, artwork });
  return { session, audio, send, player, artwork };
};

describe("lock-screen controls", () => {
  it("is on until switched off, and remembers the choice", () => {
    localStorage.clear();
    expect(loadLockScreen()).toBe(true);
    saveLockScreen(false);
    expect(loadLockScreen()).toBe(false);
    saveLockScreen(true);
    expect(loadLockScreen()).toBe(true);
    expect(lockScreenSupported({ mediaSession: {} })).toBe(true);
    expect(lockScreenSupported({})).toBe(false);
  });

  it("the silent loop is a valid 8-bit WAV, long enough for Android's lock screen", () => {
    const uri = silentWav();
    expect(uri.startsWith("data:audio/wav;base64,")).toBe(true);
    const bytes = Uint8Array.from(atob(uri.split(",")[1]!), (c) => c.charCodeAt(0));
    expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe("RIFF");
    expect(String.fromCharCode(...bytes.subarray(36, 40))).toBe("data");
    const seconds = (bytes.length - 44) / 8000;
    expect(seconds).toBeGreaterThanOrEqual(MIN_LOCK_SCREEN_MEDIA_S); // shorter never reaches the lock screen
    expect(new DataView(bytes.buffer).getUint32(40, true)).toBe(bytes.length - 44);
    expect(bytes[44]).toBe(128); // silence, not a click
  });

  it("starts the silent loop, mirrors the TV and sends lock-screen taps as commands", () => {
    const { session, audio, send, player } = setup();
    player.start();
    expect(audio.loop).toBe(true);
    expect(audio.src.startsWith("data:audio/wav")).toBe(true);
    expect(audio.play).toHaveBeenCalledTimes(1);
    expect([...session.handlers.keys()].sort()).toEqual([...ACTIONS].sort());

    player.update({ title: "Lofi Girl", source: "youtube", is_playing: true, position_s: 30, duration_s: 300, thumbnail_url: "https://i.ytimg.com/x.jpg" });
    expect(session.metadata).toEqual({ title: "Lofi Girl", artist: "YouTube", album: "On the TV · Armrest", artwork: [{ src: "https://i.ytimg.com/x.jpg" }] });
    expect(session.playbackState).toBe("playing");
    expect(session.positions.at(-1)).toEqual({ duration: 300, playbackRate: 1, position: 30 });

    session.handlers.get("pause")!({});
    expect(session.playbackState).toBe("paused"); // at once, before the TV answers
    session.handlers.get("nexttrack")!({});
    session.handlers.get("previoustrack")!({});
    expect(send.mock.calls.map((c) => c[0])).toEqual(["play_pause", "next", "prev"]);

    player.update({ title: "Blinding Lights", app: "Spotify", is_playing: false });
    expect(session.metadata).toMatchObject({ artist: "Spotify", artwork: [{ src: "data:image/png;base64,ART", sizes: "512x512" }] });
    expect(session.playbackState).toBe("paused");
    player.update(null);
    expect(session.metadata).toMatchObject({ title: "Nothing playing", artist: "TV", album: "Armrest" });
  });

  it("the lock screen's play / pause button matches the TV, and never does the opposite", async () => {
    const { session, audio, send, player } = setup();
    player.start();
    await settle(); // the loop played once: the phone has its lock-screen player
    player.update({ title: "Film", source: "youtube", is_playing: false, position_s: 5, duration_s: 600 });
    // Chrome shows "pause" while the page's audio plays, whatever playbackState says: so the
    // silent loop pauses with the TV and the lock screen offers "play".
    expect(audio.paused).toBe(true);

    session.handlers.get("play")!({});
    expect(audio.paused).toBe(false); // the button flips at once
    expect(send.mock.calls).toEqual([["play_pause"]]);
    session.handlers.get("play")!({}); // already playing: nothing to toggle
    expect(send.mock.calls).toEqual([["play_pause"]]);

    session.handlers.get("pause")!({});
    expect(audio.paused).toBe(true);
    expect(send.mock.calls).toEqual([["play_pause"], ["play_pause"]]);

    player.update({ title: "Film", source: "youtube", is_playing: true, position_s: 9, duration_s: 600 });
    expect(audio.paused).toBe(false); // played from the TV or the app: the lock screen follows
    player.update(null);
    expect(audio.paused).toBe(true);
  });

  it("when the TV is paused at the start, the loop still plays once, then pauses", async () => {
    const { audio, player } = setup();
    player.start();
    player.update({ title: "Film", is_playing: false });
    expect(audio.play).toHaveBeenCalledTimes(1);
    await settle();
    expect(audio.paused).toBe(true);
  });

  it("seeks from the lock screen: the buttons jump 10 s and the timeline drags anywhere", () => {
    const { session, send, player } = setup();
    player.start();
    player.update({ title: "Film", source: "youtube", is_playing: false, position_s: 100, duration_s: 600 });
    session.handlers.get("seekforward")!({});
    expect(session.positions.at(-1)).toMatchObject({ position: 110 }); // the bar moves at once
    session.handlers.get("seekbackward")!({});
    session.handlers.get("seekbackward")!({});
    expect(session.positions.at(-1)).toMatchObject({ position: 90 });
    session.handlers.get("seekto")!({ seekTime: 421.6 });
    expect(session.positions.at(-1)).toMatchObject({ position: 421.6 });
    session.handlers.get("seekto")!({}); // no time: ignored
    expect(send.mock.calls).toEqual([["seek_fwd_10"], ["seek_back_10"], ["seek_back_10"], ["seek_to", { position_s: 422 }]]);
  });

  it("skips actions a phone does not offer and keeps the rest", () => {
    const { session, player } = setup(["seekto", "seekbackward"]);
    player.start();
    expect([...session.handlers.keys()].sort()).toEqual(["nexttrack", "pause", "play", "previoustrack", "seekforward", "skipad"]);
  });

  it("skips an ad from the lock screen", () => {
    const { session, send, player } = setup();
    player.start();
    session.handlers.get("skipad")!({});
    expect(send.mock.calls).toEqual([["skip_ad"]]);
  });

  it("with nothing playing it shows the TV's page; with the TV off or the phone reconnecting, says so", async () => {
    const { session, audio, player } = setup();
    player.start();
    await settle();
    player.update(null, "TV", { page: { title: "Stranger Things | Netflix", url: "https://www.netflix.com/watch/80057281" } });
    expect(session.metadata).toMatchObject({ title: "Stranger Things | Netflix", artist: "Netflix", album: "Armrest" });
    player.update(null, "TV", { page: { url: "https://example.org/a/b" } });
    expect(session.metadata).toMatchObject({ title: "Nothing playing", artist: "example.org" }); // the site, never the path
    const film = { title: "Film", source: "youtube" as const, is_playing: true, position_s: 3, duration_s: 600 };
    player.update(film, "TV", { offline: true });
    expect(session.metadata).toMatchObject({ title: "TV is off", artist: "Armrest" });
    expect(audio.paused).toBe(true); // stale "playing" would show a pause button that does nothing
    player.update(film, "TV", { reconnecting: true });
    expect(session.metadata).toMatchObject({ title: "Reconnecting…" });
    player.update(film, "TV", {});
    expect(session.metadata).toMatchObject({ title: "Film" });
    expect(audio.paused).toBe(false);
  });

  it("colours the cover art by app, and falls back to the TV's name", () => {
    expect(lookFor({ title: "x", app: "Spotify" })).toEqual({ label: "Spotify", tint: "#1ed760" });
    expect(lookFor({ title: "x", source: "ytmusic" }).label).toBe("YouTube Music");
    expect(lookFor({ title: "x", app: "Some player" })).toEqual({ label: "Some player", tint: "#ffc65c" });
    expect(lookFor(null, "Living room")).toEqual({ label: "Living room", tint: "#ffc65c" });
    expect(drawArtwork({ label: "x", tint: "#000000" }, { createElement: () => ({}) } as unknown as Document)).toBeNull(); // no canvas: no art
  });

  it("stop gives the phone its audio back and clears the lock screen", () => {
    const { session, audio, player } = setup();
    player.start();
    player.stop();
    expect(audio.pause).toHaveBeenCalled();
    expect(audio.src).toBe("");
    expect([...session.handlers.values()].every((h) => h === null)).toBe(true);
    expect(session.metadata).toBeNull();
    expect(session.playbackState).toBe("none");
    player.update({ title: "x" }); // after stop: nothing happens
    expect(session.metadata).toBeNull();
  });

  it("a refused start (no tap yet) plays on the next tap, and stop cancels the wait", async () => {
    const session = new FakeSession();
    const play = vi.fn((): Promise<void> => Promise.reject(new Error("NotAllowedError")));
    const audio = { play, pause: vi.fn(), loop: false, src: "", paused: true };
    let retry: (() => void) | null = null;
    const unlisten = vi.fn();
    const onNextGesture = vi.fn((cb: () => void) => {
      retry = cb;
      return unlisten;
    });
    const player = new LockScreenPlayer({ session, audio, metadata: (i) => i, send: vi.fn(), onNextGesture });
    player.start();
    await Promise.resolve();
    await Promise.resolve();
    expect(onNextGesture).toHaveBeenCalledTimes(1);
    play.mockImplementation(() => Promise.resolve());
    retry!();
    expect(play).toHaveBeenCalledTimes(2);

    play.mockImplementation(() => Promise.reject(new Error("again")));
    player.stop();
    player.start();
    await Promise.resolve();
    await Promise.resolve();
    player.stop();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });
});
