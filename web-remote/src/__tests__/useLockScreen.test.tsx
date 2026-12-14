import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RECONNECT_GRACE_MS, useLockScreen } from "../hooks/useLockScreen";
import type { LockScreenPlayer } from "../utils/lockScreen";

function fakePlayer() {
  return { start: vi.fn(), stop: vi.fn(), update: vi.fn() };
}

describe("lock-screen player through a lost connection", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(navigator, "mediaSession", { value: {}, configurable: true });
    localStorage.clear();
  });
  afterEach(() => vi.useRealTimers());

  const render = (made: ReturnType<typeof fakePlayer>[]) =>
    renderHook((props: { connected: boolean }) =>
      useLockScreen({
        playing: null,
        connected: props.connected,
        pcOnline: true,
        page: null,
        send: vi.fn(),
        makePlayer: () => {
          const p = fakePlayer();
          made.push(p);
          return p as unknown as LockScreenPlayer;
        },
      }),
    { initialProps: { connected: true } });

  it("keeps the player through a short drop, so the lock screen never loses it", () => {
    const made: ReturnType<typeof fakePlayer>[] = [];
    const hook = render(made);
    expect(made).toHaveLength(1);
    hook.rerender({ connected: false });
    expect(made[0]!.update).toHaveBeenLastCalledWith(null, "TV", expect.objectContaining({ reconnecting: true }));
    act(() => vi.advanceTimersByTime(RECONNECT_GRACE_MS - 1000));
    hook.rerender({ connected: true });
    act(() => vi.advanceTimersByTime(RECONNECT_GRACE_MS));
    expect(made).toHaveLength(1); // the same player all along
    expect(made[0]!.stop).not.toHaveBeenCalled();
  });

  it("gives the phone its audio back after a long time offline", () => {
    const made: ReturnType<typeof fakePlayer>[] = [];
    const hook = render(made);
    hook.rerender({ connected: false });
    act(() => vi.advanceTimersByTime(RECONNECT_GRACE_MS + 1));
    expect(made[0]!.stop).toHaveBeenCalledTimes(1);
    hook.rerender({ connected: true }); // back: a fresh player
    expect(made).toHaveLength(2);
    hook.unmount();
    expect(made[1]!.stop).toHaveBeenCalledTimes(1);
  });
});
