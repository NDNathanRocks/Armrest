import { useEffect, useRef, useState } from "react";
import type { NowPlaying } from "../protocol";
import { browserLockScreenPlayer, loadLockScreen, lockScreenSupported, saveLockScreen, type LockScreenPlayer, type LockSend, type TvScene } from "../utils/lockScreen";

/**
 * How long the lock-screen player outlives a lost connection. A phone drops Wi-Fi for a moment, or
 * the relay reconnects: stopping at once would take the player off the lock screen, and the
 * browser only lets it back after a tap in the app. Past this, the phone gets its audio back.
 */
export const RECONNECT_GRACE_MS = 2 * 60_000;

interface Options {
  playing: NowPlaying | null;
  connected: boolean;
  /** A guest's phone, as the TV says; null: not known yet. */
  guest: boolean | null;
  /** The TV's PC is on (room.pc_online). */
  pcOnline: boolean;
  /** The page on the TV, shown when nothing is playing. */
  page: { title?: string; url: string } | null;
  send: LockSend;
  /** Replaceable in tests. */
  makePlayer?: (send: LockSend) => LockScreenPlayer | null;
}

/** The lock-screen player setting, and the player itself while it is on and connected. */
export function useLockScreen({ playing, connected, guest, pcOnline, page, send, makePlayer = browserLockScreenPlayer }: Options) {
  const [chosen, setChosen] = useState(loadLockScreen);
  // It stops the phone's own music, so a guest has to ask for it. Not known yet: wait.
  const enabled = chosen ?? guest === false;
  const supported = lockScreenSupported();
  const player = useRef<LockScreenPlayer | null>(null);
  const stopTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ send, playing, scene: {} as TvScene });
  const scene: TvScene = { page, offline: connected && !pcOnline, reconnecting: !connected };
  useEffect(() => {
    latest.current = { send, playing, scene };
  });

  useEffect(() => {
    const cancelStop = () => {
      if (stopTimer.current) clearTimeout(stopTimer.current);
      stopTimer.current = null;
    };
    const stopNow = () => {
      cancelStop();
      player.current?.stop();
      player.current = null;
    };
    if (!enabled || !supported) {
      stopNow();
      return;
    }
    if (connected) {
      cancelStop();
      if (!player.current) {
        const p = makePlayer((a, args) => latest.current.send(a, args));
        if (!p) return;
        player.current = p;
        p.start();
        p.update(latest.current.playing, "TV", latest.current.scene); // what is on now
      }
      return;
    }
    // Lost the connection: keep the player (it says "Reconnecting…") for a while.
    if (player.current && !stopTimer.current) stopTimer.current = setTimeout(stopNow, RECONNECT_GRACE_MS);
  }, [enabled, supported, connected, makePlayer]);

  useEffect(
    () => () => {
      if (stopTimer.current) clearTimeout(stopTimer.current);
      player.current?.stop();
      player.current = null;
    },
    [],
  );

  useEffect(() => {
    player.current?.update(playing, "TV", { page, offline: connected && !pcOnline, reconnecting: !connected });
  }, [playing, page?.title, page?.url, connected, pcOnline]); // eslint-disable-line react-hooks/exhaustive-deps

  const choose = (on: boolean) => {
    setChosen(on);
    saveLockScreen(on);
  };
  return { enabled, supported, choose };
}
