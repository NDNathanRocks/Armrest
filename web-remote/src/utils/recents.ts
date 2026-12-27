const KEY = "cj.recentCommands";
const MAX = 5;

/** Never one tap away: they switch off, restart, lock or put to sleep the PC (Settings asks first). */
const PC = String.raw`(?:pc|computer|laptop|desktop|machine|windows|screen)`;
const POWER = new RegExp(
  String.raw`\bshut ?down\b|\bpower (?:off|down)\b|\b(?:shut|turn|switch|power)\b(?=.*\b(?:off|down)\b).*\b(?:pc|computer|laptop|desktop|machine)\b` +
    String.raw`|\b(?:restart|reboot|sleep|lock)\b.*\b${PC}\b|\b${PC}\b.*\bto sleep\b|\breboot\b`,
  "i",
);

/** Done once: a tap on it later would close, stop or change something else. */
const ONCE = /^(?:please )?(?:close|cancel|stop|clear|delete|remove|forget|undo|reopen|add|extend|give|bring back|how|what|when|who|thanks?|thank you|yes|no|ok|okay|never ?mind)\b|^(?:the )?(?:first|second|third|last)(?: one)?$|\b(?:it|this|that)\b|\ba (?:bit|little)\b|^(?:play|open|watch|click) (?:the )?(?:first|second|third|last|next|number)\b/i;
const kept = (text: string): boolean => !POWER.test(text) && !ONCE.test(text);

/** The commands you typed lately, newest first, so a repeat is one tap. */
export function loadRecents(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown;
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string" && kept(x)).slice(0, MAX) : [];
  } catch {
    return [];
  }
}

export function rememberCommand(text: string): string[] {
  const clean = text.trim();
  if (!kept(clean)) return loadRecents();
  const next = [clean, ...loadRecents().filter((r) => r.toLowerCase() !== clean.toLowerCase())].filter(Boolean).slice(0, MAX);
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* private mode: the list just lasts for this visit */
  }
  return next;
}
