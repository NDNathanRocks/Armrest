/**
 * "Typing and clicks": the phone's touchpad and keyboard inside the TV's browser tab, through
 * the browser's own input pipeline (chrome.debugger, Input.* commands). Pages see real,
 * trusted input, so it works where synthetic events do not (players, sign-in boxes, games).
 *
 * Off until the person turns it on in setup. Chrome does not let "debugger" be an optional
 * permission (permissions.request refuses it), so the extension holds it from install and this
 * switch, kept in storage, decides whether it is ever used. The browser shows a "started
 * debugging this browser" bar while it is attached, so it attaches only while the touchpad or
 * keyboard is in use and lets go after a minute without input. It only ever sends input events;
 * it never reads the page.
 */
import { keyComboAllowed, sanitizeTypedText } from "../agent/policy";
import { call, tvTab } from "./tv";

export const IDLE_DETACH_MS = 60_000;
/** A drag this long without a word from the phone is over: it locked, or lost its connection. */
export const DRAG_SILENCE_MS = 20_000;
/** One step that takes longer (a page that never finishes loading, an open alert) is left behind,
 * so it cannot hold up every later key and move, perhaps in another tab. */
export const STEP_LIMIT_MS = 3_000;
const PROTOCOL = "1.3";

async function within<T>(ms: number, run: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("page_busy")), ms);
  });
  try {
    return await Promise.race([run(), late]);
  } finally {
    clearTimeout(timer);
  }
}

export const INPUT_KEY = "input.v1";

export async function inputAllowed(): Promise<boolean> {
  if (!chrome.debugger) return false; // an install from before the permission was required
  return (await chrome.storage.local.get(INPUT_KEY))[INPUT_KEY] === true;
}

export async function setInputAllowed(on: boolean): Promise<void> {
  await chrome.storage.local.set({ [INPUT_KEY]: on });
}

interface NamedKey {
  key: string;
  code: string;
  vk: number;
}
const NAMED: Record<string, NamedKey> = {
  enter: { key: "Enter", code: "Enter", vk: 13 },
  backspace: { key: "Backspace", code: "Backspace", vk: 8 },
  delete: { key: "Delete", code: "Delete", vk: 46 },
  tab: { key: "Tab", code: "Tab", vk: 9 },
  esc: { key: "Escape", code: "Escape", vk: 27 },
  space: { key: " ", code: "Space", vk: 32 },
  left: { key: "ArrowLeft", code: "ArrowLeft", vk: 37 },
  up: { key: "ArrowUp", code: "ArrowUp", vk: 38 },
  right: { key: "ArrowRight", code: "ArrowRight", vk: 39 },
  down: { key: "ArrowDown", code: "ArrowDown", vk: 40 },
  home: { key: "Home", code: "Home", vk: 36 },
  end: { key: "End", code: "End", vk: 35 },
  pageup: { key: "PageUp", code: "PageUp", vk: 33 },
  pagedown: { key: "PageDown", code: "PageDown", vk: 34 },
  "=": { key: "=", code: "Equal", vk: 187 },
  "-": { key: "-", code: "Minus", vk: 189 },
};

/** The CDP description of a remote key ("a", "f5", "enter"). */
export function describeKey(name: string, shift: boolean): NamedKey & { text?: string } {
  const named = NAMED[name];
  if (named) return name === "space" ? { ...named, text: " " } : name.length === 1 ? { ...named, text: named.key } : named;
  const f = /^f([1-9]|1[0-2])$/.exec(name);
  if (f) return { key: `F${f[1]}`, code: `F${f[1]}`, vk: 111 + Number(f[1]) };
  if (/^[a-z]$/.test(name)) {
    const key = shift ? name.toUpperCase() : name;
    return { key, code: `Key${name.toUpperCase()}`, vk: name.toUpperCase().charCodeAt(0), text: key };
  }
  if (/^[0-9]$/.test(name)) return { key: name, code: `Digit${name}`, vk: name.charCodeAt(0), text: name };
  return { key: name, code: "", vk: 0 };
}

const MOD_BITS: Record<string, number> = { alt: 1, ctrl: 2, shift: 8 };
const modifiers = (mods: readonly string[]): number => mods.reduce((n, m) => n | (MOD_BITS[m] ?? 0), 0);

interface Pointer {
  dx?: number;
  dy?: number;
  scroll?: number;
  action?: string | null;
}

/** Chrome's refusals to attach (another extension's frame in the tab, a protected page). */
const REFUSED = /Cannot access|Cannot attach|different extension|not allowed|Detached while handling/i;

export class PageInput {
  private attached: number | null = null;
  /** A tab Chrome would not let the debugger into: input goes through the page script there. */
  private scripted: number | null = null;
  private idle: ReturnType<typeof setTimeout> | null = null;
  private x = 0;
  private y = 0;
  private dragging = false;
  private dragSilence: ReturnType<typeof setTimeout> | null = null;
  private listening = false;
  /** Input runs one at a time, in the order it was sent: two moves must not both attach the
   * debugger, and a click must land where the moves before it ended. */
  private line: Promise<unknown> = Promise.resolve();
  /** A move still waiting its turn: later moves join it, so a slow page never builds a backlog. */
  private waiting: Pointer | null = null;

  private listen(): void {
    if (this.listening || !chrome.debugger) return;
    this.listening = true;
    chrome.debugger.onDetach.addListener((source) => {
      if (source.tabId !== this.attached) return;
      this.attached = null; // the person cancelled the bar, or the tab closed
      this.dragOver();
    });
  }

  /** The TV's tab, with the debugger attached if Chrome allows it; else the page-script way. */
  private async target(): Promise<{ tabId: number; trusted: boolean }> {
    if (!(await inputAllowed())) throw new Error("input_off");
    const tab = await tvTab();
    if (!tab?.id) throw new Error("no_tab");
    if (this.attached !== tab.id && this.scripted !== tab.id) {
      await this.detach();
      this.listen();
      try {
        await chrome.debugger.attach({ tabId: tab.id }, PROTOCOL);
        this.attached = tab.id;
      } catch (err) {
        if (!REFUSED.test(String((err as Error)?.message ?? err))) throw err;
        this.scripted = tab.id;
      }
      const vp = await call("viewport");
      if (this.attached !== tab.id && this.scripted !== tab.id) throw new Error("page_busy"); // moved on meanwhile
      this.x = Math.round(vp.w / 2);
      this.y = Math.round(vp.h / 2);
    }
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => void this.detach(), IDLE_DETACH_MS);
    return { tabId: tab.id, trusted: this.attached === tab.id };
  }

  /** Run with the debugger; if Chrome takes it away mid-way, carry on through the page script. */
  private async either(trusted: () => Promise<unknown>, scripted: () => Promise<unknown>): Promise<void> {
    const { tabId, trusted: ok } = await this.target();
    if (ok) {
      try {
        await trusted();
        return;
      } catch (err) {
        if (!REFUSED.test(String((err as Error)?.message ?? err))) throw err;
        await this.detach();
        this.scripted = tabId;
      }
    }
    await scripted();
  }

  private inTurn<T>(run: () => Promise<T>): Promise<T> {
    this.waiting = null; // a later move must not jump ahead of this
    const mine = this.line.then(() => within(STEP_LIMIT_MS, run));
    this.line = mine.catch(() => undefined);
    return mine;
  }

  private dragOver(): void {
    this.dragging = false;
    if (this.dragSilence) clearTimeout(this.dragSilence);
    this.dragSilence = null;
  }

  async detach(): Promise<void> {
    if (this.dragging && this.attached !== null) {
      // never leave the page with the button held down
      await this.mouse(this.attached, "mouseReleased", { button: "left", clickCount: 1 }).catch(() => undefined);
    }
    this.dragOver();
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    this.scripted = null;
    const tabId = this.attached;
    this.attached = null;
    if (tabId !== null && chrome.debugger) await chrome.debugger.detach({ tabId }).catch(() => undefined);
  }

  private send(tabId: number, method: string, params: Record<string, unknown>): Promise<unknown> {
    return chrome.debugger.sendCommand({ tabId }, method, params);
  }

  private mouse(tabId: number, type: string, extra: Record<string, unknown> = {}): Promise<unknown> {
    return this.send(tabId, "Input.dispatchMouseEvent", { type, x: this.x, y: this.y, ...extra });
  }

  pointer(p: Pointer): Promise<void> {
    if (!p.action && this.waiting) {
      this.waiting.dx = (this.waiting.dx ?? 0) + (p.dx ?? 0);
      this.waiting.dy = (this.waiting.dy ?? 0) + (p.dy ?? 0);
      this.waiting.scroll = (this.waiting.scroll ?? 0) + (p.scroll ?? 0);
      return Promise.resolve();
    }
    const mine = { ...p };
    const done = this.inTurn(() => {
      if (this.waiting === mine) this.waiting = null;
      return this.point(mine);
    });
    if (!p.action) this.waiting = mine;
    return done;
  }

  private async point(p: Pointer): Promise<void> {
    const { tabId } = await this.target();
    if (this.dragging) this.watchDrag();
    if (p.dx || p.dy) {
      const vp = await call("viewport");
      this.x = Math.max(0, Math.min(vp.w - 1, this.x + (p.dx ?? 0)));
      this.y = Math.max(0, Math.min(vp.h - 1, this.y + (p.dy ?? 0)));
      await this.either(
        () => this.mouse(tabId, "mouseMoved", this.dragging ? { button: "left", buttons: 1 } : {}),
        async () => undefined, // the drawn cursor is all a page script can move
      );
      await call("showCursor", this.x, this.y);
    }
    if (p.scroll) {
      const dy = p.scroll * 100;
      await this.either(
        () => this.mouse(tabId, "mouseWheel", { deltaX: 0, deltaY: dy }),
        () => call("synthScroll", this.x, this.y, dy),
      );
    }
    switch (p.action) {
      case "click":
      case "right_click":
      case "middle_click": {
        const button = p.action === "click" ? "left" : p.action === "right_click" ? "right" : "middle";
        await this.either(
          async () => {
            await this.mouse(tabId, "mousePressed", { button, clickCount: 1 });
            await this.mouse(tabId, "mouseReleased", { button, clickCount: 1 });
          },
          () => call("synthClick", this.x, this.y, button, 1),
        );
        await call("showCursor", this.x, this.y);
        break;
      }
      case "double_click":
        await this.either(
          async () => {
            for (const clickCount of [1, 2]) {
              await this.mouse(tabId, "mousePressed", { button: "left", clickCount });
              await this.mouse(tabId, "mouseReleased", { button: "left", clickCount });
            }
          },
          () => call("synthClick", this.x, this.y, "left", 2),
        );
        break;
      case "drag_start":
        this.dragging = true;
        this.watchDrag();
        await this.either(() => this.mouse(tabId, "mousePressed", { button: "left", clickCount: 1 }), async () => undefined);
        break;
      case "drag_end":
        if (!this.dragging) break; // already let go
        this.dragOver();
        await this.either(
          () => this.mouse(tabId, "mouseReleased", { button: "left", clickCount: 1 }),
          () => call("synthClick", this.x, this.y, "left", 1), // a page script can't drag: a tap where it ended
        );
        break;
      default:
        break;
    }
  }

  private watchDrag(): void {
    if (this.dragSilence) clearTimeout(this.dragSilence);
    this.dragSilence = setTimeout(() => void this.inTurn(() => this.letGo()).catch(() => undefined), DRAG_SILENCE_MS);
  }

  /** The dragging phone is gone. Only release: where a page script stands in for the mouse, the
   * phone's own drag_end taps the spot, and nobody asked for that tap. */
  private async letGo(): Promise<void> {
    if (!this.dragging) return;
    this.dragOver();
    if (this.attached !== null) await this.mouse(this.attached, "mouseReleased", { button: "left", clickCount: 1 });
  }

  /** One key or chord; refused chords (contracts' pattern, policy) never reach the page. */
  key(name: string, mods: readonly string[]): Promise<boolean> {
    return this.inTurn(() => this.press(name, mods));
  }

  private async press(name: string, mods: readonly string[]): Promise<boolean> {
    if (!keyComboAllowed(name, mods)) return false;
    const { tabId } = await this.target();
    const k = describeKey(name, mods.includes("shift"));
    const bits = modifiers(mods);
    const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk, modifiers: bits };
    // text only for plain typing: a chord (Ctrl+T) must not also type a "t"
    const text = k.text && !(bits & 3) ? { text: k.text, unmodifiedText: k.text } : {};
    await this.either(
      async () => {
        await this.send(tabId, "Input.dispatchKeyEvent", { type: text.text ? "keyDown" : "rawKeyDown", ...base, ...text });
        await this.send(tabId, "Input.dispatchKeyEvent", { type: "keyUp", ...base });
      },
      () => call("synthKey", name, [...mods]),
    );
    return true;
  }

  text(raw: string): Promise<void> {
    return this.inTurn(() => this.type(raw));
  }

  private async type(raw: string): Promise<void> {
    const text = sanitizeTypedText(raw);
    if (!text) return;
    const { tabId } = await this.target();
    const lines = text.split("\n");
    for (const [i, line] of lines.entries()) {
      if (line) {
        await this.either(
          () => this.send(tabId, "Input.insertText", { text: line }),
          async () => {
            if (!(await call("synthText", line))) throw new Error("no_box");
          },
        );
      }
      if (i < lines.length - 1) await this.press("enter", []);
    }
  }
}
