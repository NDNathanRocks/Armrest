import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useVoice } from "../hooks/useVoice";

/** A phone that asks for the microphone, and answers when the test says so. */
class FakeRecorder {
  static isTypeSupported = () => true;
  static all: FakeRecorder[] = [];
  state = "inactive";
  mimeType = "audio/webm";
  ondataavailable: unknown = null;
  onstop: ((e: Event) => void) | null = null;
  constructor() {
    FakeRecorder.all.push(this);
  }
  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    this.onstop?.(new Event("stop"));
  }
}

describe("letting go while the phone still asks for the microphone", () => {
  let allow: () => void;
  const track = { stop: vi.fn() };
  beforeEach(() => {
    vi.useFakeTimers();
    FakeRecorder.all = [];
    track.stop.mockClear();
    vi.stubGlobal("MediaRecorder", FakeRecorder);
    vi.stubGlobal("isSecureContext", true);
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: () => new Promise((resolve) => (allow = () => resolve({ getTracks: () => [track] }))) },
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: undefined });
  });
  const setup = () => {
    const onRecording = vi.fn();
    const onProblem = vi.fn();
    const hook = renderHook(() => useVoice({ mode: "hold", disabled: false, onRecording, onProblem }));
    return { ...hook, onRecording, onProblem };
  };

  it("nothing is recorded or sent, and the phone says to hold", async () => {
    const { result, onRecording, onProblem } = setup();
    act(() => result.current.holdStart());
    act(() => result.current.holdEnd());
    expect(onProblem).not.toHaveBeenCalled(); // not "Voice isn't available"
    await act(async () => allow());
    await act(async () => vi.advanceTimersByTimeAsync(20_000)); // past the 15 s limit
    expect(result.current.active).toBe(false);
    expect(track.stop).toHaveBeenCalled(); // the microphone is off again
    expect(onRecording).not.toHaveBeenCalled();
    expect(onProblem.mock.calls).toEqual([["Hold the button while you speak."]]);
  });

  it("held again before the phone has asked, it records", async () => {
    const { result, onProblem } = setup();
    act(() => result.current.holdStart());
    act(() => result.current.holdEnd());
    act(() => result.current.holdStart());
    await act(async () => allow());
    expect(result.current.active).toBe(true);
    expect(onProblem).not.toHaveBeenCalled();
  });

  it("cancelling meanwhile is silent, and the next hold records", async () => {
    const { result, onProblem } = setup();
    act(() => result.current.holdStart());
    act(() => result.current.cancel());
    await act(async () => allow());
    expect(track.stop).toHaveBeenCalled();
    expect(onProblem).not.toHaveBeenCalled();
    act(() => result.current.holdStart());
    await act(async () => allow());
    expect(result.current.active).toBe(true);
  });
});
