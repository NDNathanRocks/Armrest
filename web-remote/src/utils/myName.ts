/** What the person with this phone is called: one name for every TV it is a remote for. */
const KEY = "cj.myName";
export const NAME_MAX = 24;

export const tidyName = (name: string): string => name.replace(/\p{C}/gu, "").trim().replace(/\s+/g, " ").slice(0, NAME_MAX).trim();

export function loadMyName(): string {
  try {
    return tidyName(localStorage.getItem(KEY) ?? "");
  } catch {
    return ""; // blocked storage
  }
}

export function saveMyName(name: string): string {
  const mine = tidyName(name);
  try {
    if (mine) localStorage.setItem(KEY, mine);
    else localStorage.removeItem(KEY);
  } catch {
    /* it holds until the page is closed */
  }
  return mine;
}

/** The TV already calls it that; a second Nick is "Nick 2" there. */
export function isCalled(label: string, name: string): boolean {
  return label === name || (label.startsWith(name) && /^ (?:\d+|\(\d+\))$/.test(label.slice(name.length)));
}
