/** What the person with this phone is called: one name for every TV it is a remote for. */
const KEY = "cj.myName";
/** Names this phone had: a TV that was off when one was changed or cleared still calls it that. */
const HAD = "cj.myName.had";
const HAD_MAX = 6;
export const NAME_MAX = 24;

/** Control and direction marks go; the joiner that emoji are made with stays, and so does a sign too new to be known here. */
const UNWRITTEN = /[\p{Cc}\p{Cs}\p{Co}\p{Zl}\p{Zp}]|(?!\u200d)\p{Cf}/gu;

export const tidyName = (name: string): string => firstOf(name.replace(/\s/gu, " ").replace(UNWRITTEN, "").trim().replace(/ +/g, " "), NAME_MAX).trim();

/** Never half an emoji: counted as it is stored, cut between whole signs. */
function firstOf(text: string, most: number): string {
  if (text.length <= most) return text;
  const parts = typeof Intl.Segmenter === "function" ? [...new Intl.Segmenter().segment(text)].map((s) => s.segment) : [...text];
  let kept = "";
  for (const part of parts) {
    if (kept.length + part.length > most) break;
    kept += part;
  }
  return kept;
}

export function loadMyName(): string {
  try {
    return tidyName(localStorage.getItem(KEY) ?? "");
  } catch {
    return ""; // blocked storage
  }
}

export function namesHad(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(HAD) ?? "[]");
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string" && x !== "").slice(-HAD_MAX) : [];
  } catch {
    return [];
  }
}

/** What the TV should call this phone, when that is not what it does: its name, or (that being
 * cleared) what it is, on a TV that still has an old name for it. */
export function nameToTell(calledHere: string, mine: string, plain: string): string | null {
  const wanted = mine || (namesHad().some((was) => isCalled(calledHere, was)) ? plain : "");
  return wanted && !isCalled(calledHere, wanted) ? wanted : null;
}

export function saveMyName(name: string): string {
  const mine = tidyName(name);
  const was = loadMyName();
  try {
    if (was && was !== mine) localStorage.setItem(HAD, JSON.stringify([...namesHad().filter((n) => n !== was), was].slice(-HAD_MAX)));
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
