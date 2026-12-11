import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "../App";
import { TypeBox } from "../components/TypeBox";
import { ECHO_CHARS, echoAfterKey } from "../components/TypeMode";
import { applyDelta, diffComposition } from "../utils/composition";
import { resetHapticsSupport, tap } from "../utils/haptics";
import { loadTab, saveTab } from "../utils/layout";
import { readLaunchAction } from "../utils/launch";
import { SLOW_LINK_MS, linkNote } from "../utils/linkQuality";
import type { Pairing } from "../utils/storage";
import { rememberTv } from "../utils/tvs";
import { typeModeOff, typeModeReducer, type TypeModeState } from "../utils/typeMode";
import { FakeSocket, incoming } from "./helpers";

const SENTINEL = "​";

describe("composition diffing (Gboard sends whole words)", () => {
  it("adds letters as the word grows", () => {
    expect(diffComposition("", "h")).toEqual({ backspaces: 0, insert: "h" });
    expect(diffComposition("hel", "help")).toEqual({ backspaces: 0, insert: "p" });
  });

  it("backspaces over what changed, then types the rest (autocorrect)", () => {
    expect(diffComposition("teh", "the")).toEqual({ backspaces: 2, insert: "he" });
    expect(diffComposition("helo", "hello")).toEqual({ backspaces: 1, insert: "lo" }); // "hel" is shared
  });

  it("shrinks when letters are deleted mid-word, and clears", () => {
    expect(diffComposition("help", "hel")).toEqual({ backspaces: 1, insert: "" });
    expect(diffComposition("word", "")).toEqual({ backspaces: 4, insert: "" });
    expect(diffComposition("same", "same")).toEqual({ backspaces: 0, insert: "" });
  });

  it("counts an emoji as one character", () => {
    expect(diffComposition("hi👍", "hi")).toEqual({ backspaces: 1, insert: "" });
  });

  it("applying every delta in turn leaves the TV with the final word", () => {
    const steps = ["t", "te", "teh", "the", "ther", "there"];
    let tv = "";
    let sent = "";
    for (const s of steps) {
      tv = applyDelta(tv, diffComposition(sent, s));
      sent = s;
    }
    expect(tv).toBe("there");
  });
});

describe("TypeBox follows a composed word live", () => {
  function setup() {
    const onKey = vi.fn();
    const onText = vi.fn();
    render(<TypeBox onKey={onKey} onText={onText} disabled={false} />);
    const box = screen.getByRole("textbox", { name: "Type on the TV" }) as HTMLTextAreaElement;
    const compose = (word: string) =>
      fireEvent.input(box, { target: { value: SENTINEL + word }, inputType: "insertCompositionText", isComposing: true, data: word });
    return { onKey, onText, box, compose };
  }

  it("sends each new letter as it is composed, not at the end of the word", () => {
    const { onText, onKey, box, compose } = setup();
    fireEvent.compositionStart(box);
    compose("h");
    compose("he");
    compose("hel");
    expect(onText.mock.calls.map((c) => c[0])).toEqual(["h", "e", "l"]);
    fireEvent.compositionEnd(box, { data: "hel" });
    expect(onText).toHaveBeenCalledTimes(3); // the end adds nothing new
    expect(onKey).not.toHaveBeenCalled();
    expect(box.value).toBe(SENTINEL); // emptied for the next word
  });

  it("an autocorrected word becomes backspaces and the corrected letters", () => {
    const { onText, onKey, box, compose } = setup();
    fireEvent.compositionStart(box);
    compose("teh");
    onText.mockClear();
    compose("the");
    expect(onKey.mock.calls.map((c) => c[0])).toEqual(["backspace", "backspace"]);
    expect(onText.mock.calls.map((c) => c[0])).toEqual(["he"]);
    fireEvent.compositionEnd(box, { data: "the" });
  });

  it("does not send the word twice when Safari repeats it after compositionend", () => {
    const { onText, box, compose } = setup();
    fireEvent.compositionStart(box);
    compose("o");
    compose("ok");
    fireEvent.compositionEnd(box, { data: "ok" });
    fireEvent.input(box, { target: { value: SENTINEL + "ok" }, inputType: "insertText", data: "ok" });
    expect(onText.mock.calls.map((c) => c[0])).toEqual(["o", "k"]);
  });
});

describe("Type mode state", () => {
  const enter = (vvh = 800, wide = false) => typeModeReducer(typeModeOff, { type: "enter", vvh, wide });
  const vp = (s: TypeModeState, vvh: number, kb = 0, wide = false) => typeModeReducer(s, { type: "viewport", vvh, kb, wide });

  it("stays on while the keyboard opens, and ends when it closes (iOS inset)", () => {
    let s = enter();
    s = vp(s, 800); // keyboard not up yet: still on
    expect(s.on).toBe(true);
    s = vp(s, 460, 340);
    expect(s).toMatchObject({ on: true, sawKeyboard: true });
    s = vp(s, 800, 0);
    expect(s.on).toBe(false);
  });

  it("reads Android's resized page (no inset) by the drop in visible height", () => {
    let s = enter(780);
    s = vp(s, 430, 0);
    expect(s.sawKeyboard).toBe(true);
    s = vp(s, 780, 0);
    expect(s.on).toBe(false);
  });

  it("ignores small wobbles (a browser toolbar), and rotation ends it", () => {
    let s = enter();
    s = vp(s, 450, 350);
    s = vp(s, 420, 380);
    expect(s.on).toBe(true);
    expect(vp(s, 380, 0, true).on).toBe(false);
  });

  it("Done leaves; leaving twice is harmless", () => {
    const s = typeModeReducer(enter(), { type: "leave" });
    expect(s).toEqual(typeModeOff);
    expect(typeModeReducer(s, { type: "leave" })).toBe(s);
  });

  it("the echo eats a character on Backspace and marks Enter", () => {
    expect(echoAfterKey("hello", "backspace")).toBe("hell");
    expect(echoAfterKey("hi", "enter")).toBe("hi⏎");
    expect(echoAfterKey("x".repeat(ECHO_CHARS), "enter")).toHaveLength(ECHO_CHARS);
    expect(echoAfterKey("hi", "tab")).toBe("hi");
  });
});

describe("small helpers", () => {
  it("remembers the last tab, and opens the old Touchpad tab as Remote (where the pad is now)", () => {
    expect(loadTab()).toBe("remote");
    saveTab("saved");
    expect(loadTab()).toBe("saved");
    localStorage.setItem("cj.tab", "touchpad");
    expect(loadTab()).toBe("remote");
    saveTab("keys");
    expect(loadTab()).toBe("keys");
    localStorage.setItem("cj.tab", "nonsense");
    expect(loadTab()).toBe("remote");
  });

  it("explains a slow cloud link only", () => {
    expect(linkNote("cloud", null)).toBeNull();
    expect(linkNote("cloud", SLOW_LINK_MS - 1)).toBeNull();
    expect(linkNote("lan", 900)).toBeNull();
    expect(linkNote("cloud", 248)).toMatch(/~250 ms/);
  });

  it("reads Android app shortcuts from ?do=", () => {
    expect(readLaunchAction({ search: "?do=play_pause" })).toEqual({ kind: "button", action: "play_pause" });
    expect(readLaunchAction({ search: "?do=mute" })).toEqual({ kind: "button", action: "mute" });
    expect(readLaunchAction({ search: "?do=voice" })).toEqual({ kind: "voice" });
    expect(readLaunchAction({ search: "?do=pc_shutdown" })).toBeNull(); // only the listed ones
    expect(readLaunchAction({ search: "" })).toBeNull();
  });

  it("on an iPhone (no vibrate, Safari 18 switch) a tap toggles a hidden switch for a haptic tick", () => {
    const vibrate = Object.getOwnPropertyDescriptor(Navigator.prototype, "vibrate");
    // jsdom has no vibrate; make sure, and pretend to be a touch screen with the switch attribute
    if (vibrate) delete (Navigator.prototype as unknown as Record<string, unknown>)["vibrate"];
    Object.defineProperty(HTMLInputElement.prototype, "switch", { configurable: true, value: false, writable: true });
    Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 5 });
    const click = vi.spyOn(HTMLLabelElement.prototype, "click");
    resetHapticsSupport();
    tap();
    expect(click).toHaveBeenCalledOnce();
    expect(document.head.querySelector("label input[switch]")).not.toBeNull();
    click.mockRestore();
    delete (HTMLInputElement.prototype as unknown as Record<string, unknown>)["switch"];
    Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: 0 });
    if (vibrate) Object.defineProperty(Navigator.prototype, "vibrate", vibrate);
    resetHapticsSupport();
  });

  it("uses navigator.vibrate where there is one", () => {
    const vibrate = vi.fn();
    Object.defineProperty(navigator, "vibrate", { configurable: true, value: vibrate });
    resetHapticsSupport();
    tap(20);
    expect(vibrate).toHaveBeenCalledWith(20);
    delete (navigator as unknown as Record<string, unknown>)["vibrate"];
  });
});

const pairing = (roomId: string, token = "tok"): Pairing => ({
  roomId,
  deviceId: "dev-7",
  deviceToken: token,
  expiresAt: 2_000_000_000,
  deviceName: "Phone",
});

describe("the app", () => {
  beforeEach(() => {
    localStorage.clear();
    FakeSocket.reset();
    vi.stubGlobal("WebSocket", FakeSocket);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
  });

  async function connected(version = "0.7.0") {
    const view = render(<App />);
    await waitFor(() => expect(FakeSocket.instances.length).toBe(1));
    const sock = FakeSocket.last;
    await act(async () => sock.open());
    await act(async () => {
      sock.receive(
        incoming("state.snapshot", {
          pc_online: true,
          rev: 1,
          daemon_version: version,
          devices: [{ device_id: "dev-7", name: "Pixel", online: true, last_seen: 1 }],
        }),
      );
    });
    await screen.findByRole("tablist");
    return { sock, ...view };
  }

  it("Type mode: keyboard button, live echo, sticky Ctrl, pad keeps the keyboard, Done brings the command bar back", async () => {
    localStorage.setItem("cj.pairing", JSON.stringify(pairing("living-room1")));
    const { sock } = await connected();
    fireEvent.click(screen.getByRole("button", { name: "Type with the keyboard" })); // on the Remote tab's pad

    const panel = screen.getByRole("dialog", { name: "Type mode" });
    const field = screen.getByRole("textbox", { name: "Type on the TV" });
    expect(document.activeElement).toBe(field); // focused inside the tap: the keyboard opens

    fireEvent.input(field, { target: { value: SENTINEL + "hi" }, inputType: "insertText", data: "hi" });
    expect(sock.sent.at(-1)).toMatchObject({ type: "input.text", payload: { text: "hi" } });
    expect(screen.getByTestId("echo")).toHaveTextContent("hi");

    // Ctrl is sticky: it applies to the next letter, which goes as a shortcut, then lets go
    fireEvent.pointerDown(within(panel).getByRole("button", { name: "Ctrl" }));
    expect(within(panel).getByRole("button", { name: "Ctrl" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.input(field, { target: { value: SENTINEL + "c" }, inputType: "insertText", data: "c" });
    expect(sock.sent.at(-1)).toMatchObject({ type: "input.key", payload: { key: "c", mods: ["ctrl"] } });
    expect(within(panel).getByRole("button", { name: "Ctrl" })).toHaveAttribute("aria-pressed", "false");

    fireEvent.pointerDown(within(panel).getByRole("button", { name: "Esc" }));
    expect(sock.sent.at(-1)).toMatchObject({ type: "input.key", payload: { key: "esc" } });

    // touching the pad strip puts focus back on the field instead of closing the keyboard
    field.blur();
    const strip = panel.querySelector("[data-testid=touchpad]") as HTMLElement;
    fireEvent.pointerDown(strip, { pointerId: 1, clientX: 10, clientY: 10 });
    expect(document.activeElement).toBe(field);
    fireEvent.pointerUp(strip, { pointerId: 1 });

    // while typing there is one text field: the command bar stays hidden
    expect(screen.queryByTestId("command-pill")).not.toBeInTheDocument();
    fireEvent.pointerDown(within(panel).getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("dialog", { name: "Type mode" })).not.toBeInTheDocument();
    expect(screen.getByTestId("command-pill")).toBeInTheDocument();
  });

  it("Type mode ends by itself when the keyboard closes", async () => {
    class VV extends EventTarget {
      height = 800;
      offsetTop = 0;
    }
    const vv = new VV();
    Object.defineProperty(window, "visualViewport", { configurable: true, value: vv });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
    localStorage.setItem("cj.pairing", JSON.stringify(pairing("living-room1")));
    localStorage.setItem("cj.tab", "keys");
    await connected();
    fireEvent.click(screen.getByRole("button", { name: /Tap here to type on the TV/ }));
    expect(screen.getByRole("dialog", { name: "Type mode" })).toBeInTheDocument();
    act(() => {
      vv.height = 460;
      vv.dispatchEvent(new Event("resize"));
    });
    expect(screen.getByRole("dialog", { name: "Type mode" })).toBeInTheDocument();
    act(() => {
      vv.height = 800;
      vv.dispatchEvent(new Event("resize"));
    });
    expect(screen.queryByRole("dialog", { name: "Type mode" })).not.toBeInTheDocument();
    Object.defineProperty(window, "visualViewport", { configurable: true, value: null });
  });

  it("opens on the tab it was left on", async () => {
    localStorage.setItem("cj.pairing", JSON.stringify(pairing("living-room1")));
    const first = await connected();
    fireEvent.click(screen.getByRole("tab", { name: /^Browse/ }));
    first.unmount();
    FakeSocket.reset();
    await connected();
    expect(screen.getByRole("tab", { name: /^Browse/ })).toHaveAttribute("aria-selected", "true");
  });

  it("switches TV in place, with a short 'Switching to' note, instead of reloading the page", async () => {
    localStorage.setItem("cj.pairing", JSON.stringify(pairing("living-room1")));
    rememberTv(pairing("living-room1"));
    rememberTv(pairing("bedroom-tv1", "bedroom-token"));
    await connected();
    fireEvent.change(screen.getByRole("combobox", { name: "TV" }), { target: { value: "bedroom-tv1" } });
    expect(await screen.findByRole("status", { name: "Switching TV" })).toHaveTextContent("Switching to TV 2…");
    await waitFor(() => expect(FakeSocket.instances.length).toBe(2));
    const next = FakeSocket.last;
    expect(next.url).toContain("bedroom-token");
    expect(FakeSocket.instances[0]!.closedWith).toBe(1000);
    await act(async () => next.open());
    await act(async () => next.receive(incoming("state.snapshot", { pc_online: true, rev: 1 })));
    await waitFor(() => expect(screen.queryByRole("status", { name: "Switching TV" })).not.toBeInTheDocument());
    expect(screen.getByRole("combobox", { name: "TV" })).toHaveValue("bedroom-tv1");
  });

  it("tells a phone in plain words when the owner turned the touchpad off", async () => {
    localStorage.setItem("cj.pairing", JSON.stringify(pairing("living-room1")));
    const { sock } = await connected();
    await act(async () => sock.receive(incoming("state.patch", { rev: 2, remote_input: false })));
    expect(screen.queryByTestId("touchpad")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Keys & shortcuts" }));
    expect(screen.getByText("The TV owner turned off the touchpad and keyboard in Armrest on the PC.")).toBeInTheDocument();
    expect(screen.queryByText(/CJ_REMOTE_INPUT/)).not.toBeInTheDocument();
  });

  it("the touchpad hint is readable, and goes once the cursor has moved", async () => {
    localStorage.setItem("cj.pairing", JSON.stringify(pairing("living-room1")));
    localStorage.setItem("cj.tab", "touchpad");
    const { sock } = await connected();
    const hint = screen.getByText(/Drag to move/);
    expect(hint.className).toContain("text-zinc-400");
    const pad = screen.getByTestId("touchpad");
    fireEvent.pointerDown(pad, { pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(pad, { pointerId: 1, clientX: 60, clientY: 40 });
    fireEvent.pointerUp(pad, { pointerId: 1 });
    await waitFor(() => expect(sock.sent.some((m) => m["type"] === "input.pointer")).toBe(true));
    expect(screen.queryByText(/Drag to move/)).not.toBeInTheDocument();
    expect(localStorage.getItem("cj.touchpad.hinted")).toBe("1");
  });

  it("an Android shortcut (?do=play_pause) presses its button once connected, then forgets it", async () => {
    localStorage.setItem("cj.pairing", JSON.stringify(pairing("living-room1")));
    window.history.replaceState(null, "", "/?do=play_pause");
    const { sock } = await connected();
    await waitFor(() => expect(sock.sent.some((m) => m["type"] === "cmd.button")).toBe(true));
    expect(sock.sent.filter((m) => m["type"] === "cmd.button")).toHaveLength(1);
    expect(sock.sent.find((m) => m["type"] === "cmd.button")).toMatchObject({ payload: { action: "play_pause" } });
    expect(window.location.search).toBe("");
  });

  it("on its side the phone gets two columns: the pad on the left, the remote on the right", async () => {
    const mq = (matches: boolean) => ({ matches, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal("matchMedia", vi.fn(() => mq(true)));
    localStorage.setItem("cj.pairing", JSON.stringify(pairing("living-room1")));
    await connected();
    expect(screen.getByRole("main")).toHaveAttribute("data-layout", "landscape");
    expect(screen.getByTestId("pad-column")).toContainElement(screen.getByTestId("touchpad"));
    expect(screen.getAllByTestId("touchpad")).toHaveLength(1); // not a second pad in the right column
    expect(screen.getByTestId("command-pill")).toBeInTheDocument();

    // "Lock to portrait" keeps the upright layout
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("button", { name: /This phone/ }));
    fireEvent.click(screen.getByRole("switch", { name: "Lock to portrait" }));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByRole("main")).toHaveAttribute("data-layout", "portrait");
    expect(screen.getAllByTestId("touchpad")).toHaveLength(1); // back on the Remote tab, under the player
    expect(localStorage.getItem("cj.layout.portrait")).toBe("1");
  });
});
