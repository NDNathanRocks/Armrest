// Types for snippets.gen.js (generated from pc-daemon/executors/edge_cdp.py).
export declare const SKIP_AD_SELECTORS: string;
export declare const FULLSCREEN_SELECTORS: string;
export declare const SUBTITLE_CONTROLS: string;
export declare const SEARCH_INPUTS: string;
export declare const SEARCH_OPENERS: string;
export declare const NOT_THE_SUBTITLE_CONTROL: RegExp;
export declare const OFF_NAMES: string[];
export declare const pickMedia: () => HTMLMediaElement | null;
export interface Snapshot {
  url: string;
  title: string;
  host: string;
  is_playing: boolean | null;
  is_fullscreen: boolean;
  ad_showing: boolean;
  position_s: number;
  duration_s: number;
  thumbnail_url: string | null;
}
export interface Item {
  index: number;
  text: string;
  group: string;
  onscreen: boolean;
}
export declare const snapshot: () => Snapshot;
export declare const playerBox: () => { x: number; y: number; w: number; h: number };
export declare const collectItems: (cap: number) => Item[];
export declare const playTarget: (el: Element) => HTMLElement;
export declare const textTracks: (a: { state: string; names: string[] }) => { state: string; language?: string; available?: string[] } | null;
export declare const menuEntry: (names: string[]) => HTMLElement | null;
export declare const videoState: () => { is_playing: boolean; position_s: number; duration_s: number } | null;
export declare const seek: (a: { to?: number; by?: number }) => boolean;
export declare const netflixSeek: (a: { to?: number; by?: number }) => boolean;
export declare const speed: (a: { rate?: number; by?: number }) => number | false;
export declare const exitFullscreen: () => boolean;
export declare const mediaSessionHook: () => void;
export declare const allow_play: () => boolean;
export declare const allow_pause: () => boolean;
export declare const allow_skip_ad: () => boolean;
export declare const allow_request_fullscreen: () => boolean;
export declare const allow_next: () => boolean;
export declare const allow_prev: () => boolean;
