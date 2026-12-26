/**
 * What the extension tells the phone it can do (RoomState.agent). It drives one browser, so the
 * whole-computer features (system touchpad and volume, other apps, power, the AI assistant)
 * are absent and the phone points to the Armrest app for them. The touchpad and keyboard work
 * inside the TV's tab once "Typing and clicks" is allowed.
 */
import type { AgentInfo, Capability } from "../protocol";

export const EXTENSION_CAPABILITIES: Capability[] = [
  "media",
  "sliders",
  "apps",
  "tabs",
  "fullscreen",
  "subtitles",
  "speed",
  "skip_ad",
  "scroll",
  "share",
  "tv_qr",
  "invite",
  "remove_guests",
  "tab_list",
  "tab_reopen",
  "shared_buttons",
  "phone_remove",
  "phone_names",
  "phone_roles",
  "bookmarks",
  "timers",
  "timer_cancel",
  "timer_back",
  "timer_seen",
  "panic",
];

export function browserLabel(ua: string = typeof navigator === "undefined" ? "" : navigator.userAgent): string {
  if (/Edg\//.test(ua)) return "Edge";
  if (/OPR\//.test(ua)) return "Opera";
  if (/Brave/i.test(ua) || (typeof navigator !== "undefined" && "brave" in navigator)) return "Brave";
  if (/Arc\//.test(ua)) return "Arc";
  if (/CrOS/.test(ua)) return "ChromeOS";
  return "Chrome";
}

export function capabilities(pageInput: boolean, ua?: string): AgentInfo {
  return {
    kind: "extension",
    name: `${browserLabel(ua)} extension`,
    capabilities: pageInput ? [...EXTENSION_CAPABILITIES, "page_pointer", "page_keyboard", "ordered_typing"] : [...EXTENSION_CAPABILITIES],
  };
}
