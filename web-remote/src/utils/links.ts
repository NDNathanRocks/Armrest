/** Links shared to the TV: from Android's share menu (manifest share_target) or pasted. */

const MAX_URL = 2000; // contracts.MAX_URL_LEN

/** Without the sentence's own punctuation; a bracket the address opened itself stays ("Alien_(film)"). */
function withoutPunctuation(text: string): string {
  let url = text;
  for (;;) {
    const count = (ch: string) => url.split(ch).length - 1;
    if (/[,.;!?']$/.test(url) || (url.endsWith(")") && count(")") > count("("))) url = url.slice(0, -1);
    else return url;
  }
}

/**
 * The web address in what was shared. Apps put it in different fields: YouTube sends it as
 * "text", a browser as "url", some apps as "Watch this! https://...". Null when there is none.
 */
export function findLink(...parts: (string | null | undefined)[]): string | null {
  for (const part of parts) {
    const match = part?.match(/https?:\/\/[^\s<>"]+/i);
    if (!match) continue;
    const url = withoutPunctuation(match[0]);
    try {
      const parsed = new URL(url);
      if ((parsed.protocol === "https:" || parsed.protocol === "http:") && !parsed.username && url.length <= MAX_URL) {
        return parsed.href;
      }
    } catch {
      /* not a real address: keep looking */
    }
  }
  return null;
}

/** What someone typed into a field for links: "youtube.com" is one, without its https://. */
export function findAddress(typed: string): string | null {
  const bare = typed.trim();
  return findLink(typed) ?? (/^([a-z0-9-]+\.)+[a-z]{2,}([/?#]\S*)?$/i.test(bare) ? findLink(`https://${bare}`) : null);
}

/** The link handed over by Android's share menu (/share?title=&text=&url=), else null. */
export function readSharedLink(loc: Pick<Location, "pathname" | "search">): string | null {
  if (loc.pathname !== "/share") return null;
  const q = new URLSearchParams(loc.search);
  return findLink(q.get("url"), q.get("text"), q.get("title"));
}

/** Back to the app's own address once the shared link is taken (a reload must not resend it). */
export function clearSharedLink(win: Pick<Window, "location" | "history"> = window): void {
  if (win.location.pathname === "/share") win.history.replaceState(null, "", "/");
}

export function linkHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/**
 * The TV's page as a link this phone can open ("Watch on this phone"). A YouTube video carries on
 * from where the TV is (t=), so it picks up rather than starting over. Null for anything that is
 * not a plain web address, so a page can never hand the phone a javascript: or app link.
 */
export function continueUrl(url: string, positionS = 0): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || parsed.username || url.length > MAX_URL) return null;
  const host = parsed.hostname.replace(/^(www|m)\./, "");
  const video = (host === "youtube.com" && parsed.pathname === "/watch" && parsed.searchParams.has("v")) || host === "youtu.be";
  if (video && positionS >= 5) parsed.searchParams.set("t", `${Math.floor(positionS)}s`);
  return parsed.href;
}
