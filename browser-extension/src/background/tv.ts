/**
 * "The TV": the active tab of the browser window shown last (like the desktop app, commands
 * follow manual tab switches). The page library is injected on demand and called by name.
 */
import type { Lib, LibCall, LibResult, PageSnapshot } from "../site/lib";
import { LIB_VERSION } from "../site/lib";
import { choosePlayers, type MediaAction } from "./players";
import { allow_next as allowNext, allow_prev as allowPrev, netflixSeek as netflixSeekInPage } from "../site/snippets.gen.js";

export class NoPageError extends Error {
  constructor(public readonly reason: "no_tab" | "no_access" | "restricted") {
    super(reason);
  }
}

let tvWindow: number | null = null;

export function watchWindows(): void {
  chrome.windows.onFocusChanged.addListener((id) => {
    if (id !== chrome.windows.WINDOW_ID_NONE) tvWindow = id;
  });
}

export async function tvTab(): Promise<chrome.tabs.Tab | null> {
  const query: chrome.tabs.QueryInfo = tvWindow !== null ? { active: true, windowId: tvWindow } : { active: true, lastFocusedWindow: true };
  let [tab] = await chrome.tabs.query(query);
  if (!tab) [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab ?? null;
}

/** The TV window's tabs for the phone's tab list, the one on screen first, then the most
 * recently used (as the desktop app lists them). The browser's own pages are left out, a new
 * tab page is kept. */
export async function windowTabs(): Promise<chrome.tabs.Tab[]> {
  const shown = await tvTab();
  if (!shown) return [];
  const all = await chrome.tabs.query({ windowId: shown.windowId });
  const ours = chrome.runtime.getURL("");
  return all
    .filter((t) => t.id !== undefined && !t.url?.startsWith(ours) && (/^https?:/i.test(t.url ?? "") || isNewTab(t.url)))
    .sort((a, b) => Number(b.active) - Number(a.active) || (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
}

export function isNewTab(url: string | undefined): boolean {
  return !url || /^(chrome|edge|brave):\/\/(newtab|new-tab-page)/i.test(url) || url === "about:blank";
}

/** Pages no extension may script (the browser's own, the stores). */
export function restricted(url: string | undefined): boolean {
  if (!url) return false;
  return (
    /^(chrome|edge|brave|about|chrome-extension|extension|devtools|view-source|arc):/i.test(url) ||
    /^https:\/\/(chrome\.google\.com\/webstore|chromewebstore\.google\.com|microsoftedge\.microsoft\.com\/addons)/i.test(url)
  );
}

export async function hasPageAccess(): Promise<boolean> {
  return chrome.permissions.contains({ origins: ["<all_urls>"] });
}

async function ensureLib(tabId: number, allFrames: boolean): Promise<void> {
  const [probe] = await chrome.scripting.executeScript({
    target: { tabId, allFrames: false },
    func: () => (globalThis as unknown as { __armrest?: { version: number } }).__armrest?.version ?? 0,
  });
  if (!allFrames && probe?.result === LIB_VERSION) return;
  await chrome.scripting.executeScript({ target: { tabId, allFrames }, files: ["site.js"] });
}

function runner(name: string, args: unknown[]): unknown {
  const lib = (globalThis as unknown as { __armrest?: Record<string, (...a: unknown[]) => unknown> }).__armrest;
  return lib ? lib[name]!(...args) : null;
}

async function targetTab(): Promise<chrome.tabs.Tab> {
  const tab = await tvTab();
  if (!tab?.id) throw new NoPageError("no_tab");
  if (restricted(tab.url)) throw new NoPageError("restricted");
  if (!(await hasPageAccess())) throw new NoPageError("no_access");
  return tab;
}

/** Call the page library in the TV tab's top frame. */
export async function call<K extends keyof Lib>(...[name, ...args]: Extract<LibCall, [K, ...unknown[]]>): Promise<LibResult<K>> {
  const tab = await targetTab();
  await ensureLib(tab.id!, false);
  const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id! }, func: runner, args: [name, args] });
  return res?.result as LibResult<K>;
}

/**
 * Call it in every frame and keep the first useful answer: players often live in a child frame.
 * Top frame first.
 */
export async function callAnyFrame<K extends keyof Lib>(
  useful: (r: LibResult<K>) => boolean,
  ...[name, ...args]: Extract<LibCall, [K, ...unknown[]]>
): Promise<LibResult<K> | null> {
  const tab = await targetTab();
  const tabId = tab.id!;
  await ensureLib(tabId, true);
  let target: chrome.scripting.InjectionTarget = { tabId, allFrames: true };
  let given: unknown[] = args;
  if (name === "media") {
    const shots = await chrome.scripting.executeScript({ target, func: runner, args: ["snapshot", []] });
    const players = shots.flatMap(({ frameId, result }) => {
      const shot = result as PageSnapshot | null | undefined;
      return shot && shot.is_playing !== null ? [{ frameId, playing: shot.is_playing, durationS: shot.duration_s || 0 }] : [];
    });
    const chosen = choosePlayers(players, args[0] as MediaAction);
    if (chosen) {
      target = { tabId, frameIds: chosen.frameIds };
      given = [chosen.action];
    }
  }
  const results = await chrome.scripting.executeScript({ target, func: runner, args: [name, given] });
  results.sort((a, b) => (a.frameId === 0 ? -1 : b.frameId === 0 ? 1 : 0));
  for (const r of results) if (r.result !== null && r.result !== undefined && useful(r.result as LibResult<K>)) return r.result as LibResult<K>;
  return null;
}

/**
 * Next / previous track, in the page's own world: that is where the site's media-key handlers
 * (remembered by media-hook.js) live. The top frame first; an embedded player's frame only when
 * the top frame had nothing to press, so one tap never skips twice.
 */
export async function track(dir: "next" | "prev"): Promise<boolean> {
  const tab = await targetTab();
  const func = dir === "next" ? allowNext : allowPrev;
  const [top] = await chrome.scripting.executeScript({ target: { tabId: tab.id! }, world: "MAIN", func });
  if (top?.result === true) return true;
  const all = await chrome.scripting.executeScript({ target: { tabId: tab.id!, allFrames: true }, world: "MAIN", func });
  return all.some((r) => r.frameId !== 0 && r.result === true);
}

const MEDIA_HOOK_ID = "armrest-media-hook";

/** Every page, from its first script on, remembers the handlers it gives its media keys (see
 * mediaSessionHook). Needs page access; registering twice is harmless. */
export async function registerMediaHook(): Promise<void> {
  if (!(await hasPageAccess())) return;
  const known = await chrome.scripting.getRegisteredContentScripts({ ids: [MEDIA_HOOK_ID] });
  if (known.length) return;
  await chrome.scripting.registerContentScripts([
    { id: MEDIA_HOOK_ID, matches: ["<all_urls>"], js: ["media-hook.js"], runAt: "document_start", allFrames: true, world: "MAIN", persistAcrossSessions: true },
  ]);
}

/** Netflix's own player API lives in the page's world, not ours. */
export async function netflixSeek(a: { to?: number; by?: number }): Promise<boolean> {
  const tab = await targetTab();
  const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id! }, world: "MAIN", func: netflixSeekInPage, args: [a] });
  return res?.result === true;
}
