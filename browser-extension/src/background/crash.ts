/**
 * Opt-in crash reports (off unless turned on in setup), like the desktop app's
 * pc-daemon/crash_reports.py. Sent: the error type, a scrubbed message, the code locations
 * (file and function names of this extension), its version and the browser's name and major
 * version. Never sent: web addresses, page titles, what is playing, emails, anything that looks
 * like a key or token, or who you are. Sentry is told not to keep the IP address.
 */
const URL_RE = /\b(?:https?|wss?|chrome-extension):\/\/\S+/gi;
const EMAIL_RE = /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g;
const TOKEN_RE = /\b[A-Za-z0-9_-]{24,}\b/g;

export function scrub(text: string): string {
  return text.replace(URL_RE, "<url>").replace(EMAIL_RE, "<email>").replace(TOKEN_RE, "<redacted>").slice(0, 500);
}

interface Frame {
  function: string;
  filename: string;
  lineno?: number;
  colno?: number;
}

/** Stack lines -> Sentry frames, keeping only our own file names (no paths, no extension id). */
export function frames(stack: string | undefined): Frame[] {
  if (!stack) return [];
  const out: Frame[] = [];
  for (const line of stack.split("\n").slice(1, 40)) {
    const m = /at (?:(.+?) \()?(?:.*\/)?([\w.-]+\.js):(\d+):(\d+)\)?/.exec(line.trim());
    if (m) out.push({ function: scrub(m[1] ?? "?"), filename: m[2]!, lineno: Number(m[3]), colno: Number(m[4]) });
  }
  return out.reverse(); // Sentry wants the oldest frame first
}

export function parseDsn(dsn: string): { endpoint: string; auth: string } | null {
  const m = /^https:\/\/([0-9a-f]+)@([\w.-]+)\/(\d+)$/.exec(dsn.trim());
  if (!m) return null;
  return { endpoint: `https://${m[2]}/api/${m[3]}/envelope/`, auth: `Sentry sentry_version=7, sentry_client=armrest-extension/1, sentry_key=${m[1]}` };
}

function browserName(): string {
  const brands = (navigator as Navigator & { userAgentData?: { brands?: { brand: string; version: string }[] } }).userAgentData?.brands ?? [];
  const main = brands.find((b) => !/Not.A.Brand|Chromium/i.test(b.brand)) ?? brands.find((b) => /Chromium/.test(b.brand));
  return main ? `${main.brand} ${main.version}` : "Chromium";
}

export class CrashReporter {
  enabled = false;
  private sent = 0;

  constructor(
    private readonly dsn: string,
    private readonly version: string,
    private readonly post: (url: string, init: RequestInit) => Promise<unknown> = (url, init) => fetch(url, init),
  ) {}

  /** Report one error (at most 20 per session, so a loop cannot flood anything). */
  async report(err: unknown, where: string): Promise<boolean> {
    const target = parseDsn(this.dsn);
    if (!this.enabled || !target || this.sent >= 20) return false;
    this.sent++;
    const error = err instanceof Error ? err : new Error(String(err));
    const eventId = crypto.randomUUID().replace(/-/g, "");
    const event = {
      event_id: eventId,
      timestamp: Date.now() / 1000,
      platform: "javascript",
      level: "error",
      release: `armrest-extension@${this.version}`,
      environment: "production",
      tags: { agent: "extension", where, browser: browserName() },
      exception: { values: [{ type: error.name || "Error", value: scrub(error.message), stacktrace: { frames: frames(error.stack) } }] },
    };
    const body = [JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString() }), JSON.stringify({ type: "event" }), JSON.stringify(event)].join("\n");
    try {
      await this.post(target.endpoint, { method: "POST", body, headers: { "X-Sentry-Auth": target.auth, "Content-Type": "application/x-sentry-envelope" }, credentials: "omit" });
      return true;
    } catch {
      return false; // offline: never retried, never queued
    }
  }
}
