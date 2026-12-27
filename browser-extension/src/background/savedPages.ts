/**
 * "Save this page", with the desktop app's limits (pc-daemon/bookmarks.py): every phone gets the
 * list inside one relay frame. Pure, so the rules are tested without Chrome.
 */
import type { Bookmark } from "../protocol";

export const MAX_BOOKMARKS = 100;
export const MAX_TOTAL_BYTES = 16 * 1024;
const MAX_URL = 2000;

/** Why a page was not saved, in words for the person who asked. */
export class CannotSave extends Error {}

export function byteLength(value: unknown): number {
  return new TextEncoder().encode(typeof value === "string" ? value : JSON.stringify(value)).length;
}

export function savePage(list: Bookmark[], page: { title: string; url: string }, id: string): Bookmark[] {
  if (page.url.length > MAX_URL) throw new CannotSave("That page's address is too long to save."); // cut short, it would open something else
  const next = [...list, { id, title: page.title.slice(0, 120), url: page.url }].slice(-MAX_BOOKMARKS);
  if (byteLength(next) > MAX_TOTAL_BYTES) throw new CannotSave("There's no room for another saved page. Remove one first.");
  return next;
}
