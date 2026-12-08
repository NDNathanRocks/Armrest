/**
 * Injected into the TV's tab on demand (chrome.scripting, the extension's isolated world; the
 * page cannot see or call it). It answers the service worker's calls by name through
 * globalThis.__armrest. The site knowledge (which video, YouTube's buttons, subtitle menus,
 * search boxes) is the desktop app's own, from snippets.gen.js.
 */
import * as S from "./snippets.gen.js";
import { type Lib, LIB_VERSION } from "./lib";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const visible = (el: Element): boolean => {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
};
async function waitFor<T>(find: () => T | null | undefined, ms: number): Promise<T | null> {
  const end = Date.now() + ms;
  for (;;) {
    const hit = find();
    if (hit) return hit;
    if (Date.now() > end) return null;
    await sleep(150);
  }
}

// ------------------------------------------------------------------ the pointer the phone moves
const CURSOR_ID = "armrest-cursor";
function cursor(): HTMLElement {
  let el = document.getElementById(CURSOR_ID);
  if (!el) {
    el = document.createElement("div");
    el.id = CURSOR_ID;
    el.setAttribute("aria-hidden", "true");
    el.style.cssText =
      "position:fixed;left:0;top:0;width:22px;height:22px;margin:-3px 0 0 -3px;z-index:2147483647;pointer-events:none;" +
      "transition:opacity .4s;opacity:0;filter:drop-shadow(0 1px 2px rgba(0,0,0,.6))";
    // built node by node: some sites (YouTube) enforce Trusted Types for innerHTML
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "22");
    svg.setAttribute("height", "22");
    const path = document.createElementNS(ns, "path");
    for (const [k, v] of Object.entries({ d: "M4 2l15 10-7 1.5L8.5 21z", fill: "#fff", stroke: "#0b0d12", "stroke-width": "1.5", "stroke-linejoin": "round" })) {
      path.setAttribute(k, v);
    }
    svg.appendChild(path);
    el.appendChild(svg);
    (document.body ?? document.documentElement).appendChild(el);
  }
  return el;
}
let hideTimer: ReturnType<typeof setTimeout> | undefined;

// ------------------------------------------------------------------ fullscreen without a gesture
// Element fullscreen needs a real click; the service worker makes the window fullscreen and
// this makes the player fill it, like a TV app does.
const FILL_ATTR = "data-armrest-fill";
function playerElement(): HTMLElement | null {
  const yt = document.querySelector<HTMLElement>("#movie_player");
  if (yt) return yt;
  const area = (e: Element) => {
    const r = e.getBoundingClientRect();
    return r.width * r.height;
  };
  const video = [...document.querySelectorAll("video")].sort((a, b) => area(b) - area(a))[0];
  if (!video) return [...document.querySelectorAll<HTMLElement>("iframe")].filter((f) => area(f) > 300 * 150).sort((a, b) => area(b) - area(a))[0] ?? null;
  let el: HTMLElement = video;
  const va = area(video);
  while (el.parentElement && el.parentElement !== document.body && area(el.parentElement) <= va * 1.25) el = el.parentElement;
  return el;
}
function fillStyle(): void {
  if (document.getElementById("armrest-fill-style")) return;
  const style = document.createElement("style");
  style.id = "armrest-fill-style";
  style.textContent =
    `[${FILL_ATTR}]{position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;` +
    `max-width:none!important;max-height:none!important;margin:0!important;z-index:2147483646!important;background:#000!important}` +
    `[${FILL_ATTR}] video{width:100%!important;height:100%!important;object-fit:contain!important;left:0!important;top:0!important}` +
    `html[${FILL_ATTR}-root],html[${FILL_ATTR}-root] body{overflow:hidden!important}`;
  document.documentElement.appendChild(style);
}

const lib: Lib = {
  version: LIB_VERSION,

  snapshot() {
    const s = S.snapshot();
    const m = S.pickMedia();
    return { ...s, volume: m ? Math.round(m.volume * 100) : null, muted: m ? m.muted : null, filled: !!document.querySelector(`[${FILL_ATTR}]`) };
  },

  async media(action) {
    const m = S.pickMedia();
    if (!m) return { ok: false, reason: "no_media" };
    const wantPlay = action === "play" || (action === "toggle" && m.paused);
    try {
      if (wantPlay) await m.play();
      else m.pause();
    } catch {
      return { ok: false, reason: "blocked" }; // autoplay rules: a person must press play once
    }
    return { ok: true, playing: !m.paused };
  },

  next: () => S.allow_next(),
  prev: () => S.allow_prev(),
  skipAd: () => S.allow_skip_ad(),
  seek: (a) => S.seek(a),
  speed: (a) => S.speed(a),

  volume(a) {
    const m = S.pickMedia();
    if (!m) return null;
    if (a.set !== undefined) {
      m.volume = Math.max(0, Math.min(1, a.set / 100));
      m.muted = false;
    }
    if (a.by !== undefined) m.volume = Math.max(0, Math.min(1, m.volume + a.by / 100));
    if (a.mute === "on") m.muted = true;
    else if (a.mute === "off") m.muted = false;
    else if (a.mute === "toggle") m.muted = !m.muted;
    return { volume: Math.round(m.volume * 100), muted: m.muted };
  },

  fill(on) {
    fillStyle();
    document.querySelectorAll(`[${FILL_ATTR}]`).forEach((el) => el.removeAttribute(FILL_ATTR));
    document.documentElement.removeAttribute(`${FILL_ATTR}-root`);
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    if (!on) return true;
    const el = playerElement();
    if (!el) return false;
    el.setAttribute(FILL_ATTR, "");
    document.documentElement.setAttribute(`${FILL_ATTR}-root`, "");
    window.dispatchEvent(new Event("resize")); // players lay themselves out again
    return true;
  },

  async subtitles(a) {
    const tracks = S.textTracks({ state: a.state, names: a.names });
    if (tracks && tracks.state !== "no_match") return { ok: true, state: tracks.state };
    // YouTube's CC button says whether captions are on
    const cc = document.querySelector<HTMLElement>(".ytp-subtitles-button");
    if (cc && visible(cc)) {
      const on = cc.getAttribute("aria-pressed") === "true";
      if (a.state === "toggle" || (a.state === "on") !== on) cc.click();
      return { ok: true, state: a.state === "toggle" ? (on ? "off" : "on") : a.state };
    }
    // any player whose control is labelled subtitles/captions, then its menu entry
    const control = [...document.querySelectorAll<HTMLElement>(S.SUBTITLE_CONTROLS)].find(
      (el) => visible(el) && !S.NOT_THE_SUBTITLE_CONTROL.test(`${el.getAttribute("aria-label") ?? ""} ${el.title}`),
    );
    if (!control) return { ok: false, state: "none" };
    control.click();
    if (a.state === "toggle" && !a.names.length) return { ok: true, state: "toggle" };
    const names = a.state === "off" ? S.OFF_NAMES : a.names;
    const entry = await waitFor(() => S.menuEntry(names), 1500);
    if (!entry) return { ok: false, state: "no_entry" };
    entry.click();
    return { ok: true, state: a.state };
  },

  async pageSearch(query) {
    const find = () => [...document.querySelectorAll<HTMLInputElement>(S.SEARCH_INPUTS)].find((el) => visible(el) && !el.disabled && !el.readOnly);
    let box = find();
    if (!box) {
      const opener = [...document.querySelectorAll<HTMLElement>(S.SEARCH_OPENERS)].find(visible);
      if (!opener) return { ok: false };
      opener.click();
      box = (await waitFor(find, 1500)) ?? undefined;
      if (!box) return { ok: false };
    }
    box.focus();
    // React and friends watch the native setter, not .value
    const proto = box instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(box, query);
    box.dispatchEvent(new Event("input", { bubbles: true }));
    box.dispatchEvent(new Event("change", { bubbles: true }));
    const enter = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true };
    box.dispatchEvent(new KeyboardEvent("keydown", enter));
    box.dispatchEvent(new KeyboardEvent("keypress", enter));
    box.dispatchEvent(new KeyboardEvent("keyup", enter));
    const form = box.form;
    if (form) {
      await sleep(300);
      if (document.contains(box) && box.value === query) form.requestSubmit?.();
    }
    return { ok: true };
  },

  items: (cap) => S.collectItems(cap),

  clickItem(index) {
    const items = (globalThis as unknown as { __cjItems?: Element[] }).__cjItems ?? [];
    const el = items[index];
    if (!el || !document.contains(el)) return false;
    const target = S.playTarget(el);
    target.scrollIntoView({ block: "center" });
    target.click();
    return true;
  },

  async playFirstResult() {
    const link = await waitFor(
      () =>
        document.querySelector<HTMLAnchorElement>("ytd-video-renderer a#video-title[href*='watch'], ytd-rich-item-renderer a#video-title-link[href*='watch']") ??
        document.querySelector<HTMLAnchorElement>("ytmusic-shelf-renderer ytmusic-responsive-list-item-renderer a[href^='watch']"),
      10_000,
    );
    if (!link) return false;
    location.assign(link.href);
    return true;
  },

  scroll(dir) {
    window.scrollBy({ top: (dir === "down" ? 1 : -1) * innerHeight * 0.8, behavior: "smooth" });
    return true;
  },

  exitFullscreen() {
    const was = S.exitFullscreen();
    return lib.fill(false) || was;
  },

  viewport: () => ({ w: innerWidth, h: innerHeight }),

  showCursor(x, y) {
    const el = cursor();
    el.style.transform = `translate(${x}px, ${y}px)`;
    el.style.opacity = "1";
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => (el.style.opacity = "0"), 4000);
    return true;
  },
};

(globalThis as unknown as { __armrest: Lib }).__armrest = lib;
