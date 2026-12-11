/** What the injected page library (inject.ts) offers the service worker, by name. */
import type { Item, Snapshot } from "./snippets.gen.js";

/** Bumped when the library changes, so a tab holding an older copy gets the new one. */
export const LIB_VERSION = 2;

export interface PageSnapshot extends Snapshot {
  volume: number | null;
  muted: boolean | null;
  filled: boolean;
}

export interface Lib {
  version: number;
  snapshot(): PageSnapshot;
  media(action: "play" | "pause" | "toggle"): Promise<{ ok: boolean; playing?: boolean; reason?: string }>;
  next(): boolean;
  prev(): boolean;
  skipAd(): boolean;
  seek(a: { to?: number; by?: number }): boolean;
  speed(a: { rate?: number; by?: number }): number | false;
  volume(a: { set?: number; by?: number; mute?: "on" | "off" | "toggle" }): { volume: number; muted: boolean } | null;
  fill(on: boolean): boolean;
  subtitles(a: { state: string; names: string[] }): Promise<{ ok: boolean; state: string }>;
  pageSearch(query: string): Promise<{ ok: boolean }>;
  items(cap: number): Item[];
  clickItem(index: number): boolean;
  playFirstResult(): Promise<boolean>;
  scroll(dir: "up" | "down"): boolean;
  exitFullscreen(): boolean;
  viewport(): { w: number; h: number };
  showCursor(x: number, y: number): boolean;
  /** Typing and clicks without the debugger (a tab Chrome will not let it attach to). */
  synthClick(x: number, y: number, button: "left" | "right" | "middle", count: number): boolean;
  synthScroll(x: number, y: number, dy: number): boolean;
  synthText(text: string): boolean;
  synthKey(name: string, mods: string[]): boolean;
}

export type LibCall = {
  [K in keyof Lib]: Lib[K] extends (...args: infer A) => unknown ? [K, ...A] : never;
}[keyof Lib];
export type LibResult<K extends keyof Lib> = Lib[K] extends (...args: never[]) => infer R ? Awaited<R> : never;
