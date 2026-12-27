import { getPublicKeyAsync, signAsync, utils } from "@noble/ed25519";
import { describe, expect, it, vi } from "vitest";
import { capabilities } from "../src/agent/capabilities";
import { guestRefusal, keyComboAllowed, sanitizeTypedText, sharedUrlAllowed, urlAllowed } from "../src/agent/policy";
import { CrashReporter, frames, parseDsn, scrub } from "../src/background/crash";
import { IdentityStore, pairingUrl, sha256Hex, tokenUrlsafe } from "../src/background/identity";
import { KEY_PREFIX, LicenceManager, isPreview, trialLicence, verifyKey } from "../src/background/licence";
import { ALPHABET, CODE_TTL_S, PairCodes, codeHash, displayCode } from "../src/background/pairCodes";
import { StateStore } from "../src/background/state";
import { MemoryStore } from "../src/background/store";

describe("the room", () => {
  it("is made once, like the desktop app's: urlsafe ids, and only the secret changes on reset", async () => {
    const store = new MemoryStore();
    const a = await new IdentityStore(store).load();
    expect(a.roomId).toMatch(/^[A-Za-z0-9_-]{12}$/);
    expect(a.roomSecret).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(a.pcKey).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const again = await new IdentityStore(store).load();
    expect(again).toEqual(a); // survives a service worker restart
    const ids = new IdentityStore(store);
    const rotated = await ids.rotateSecret();
    expect(rotated.roomId).toBe(a.roomId);
    expect(rotated.pcKey).toBe(a.pcKey);
    expect(rotated.roomSecret).not.toBe(a.roomSecret);
    expect(pairingUrl("https://armrest-app.pages.dev/", rotated)).toBe(`https://armrest-app.pages.dev/?room=${a.roomId}&secret=${rotated.roomSecret}`);
    expect((await ids.reset()).roomId).not.toBe(a.roomId);
    expect(tokenUrlsafe(9)).toHaveLength(12);
  });

  it("hashes like Python's hashlib", async () => {
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
});

describe("pairing codes", () => {
  it("are shown only once the relay confirmed them, and a new phone replaces them", async () => {
    let now = 1000;
    const pending = ["K7QM4XPA", "BBBB3333"];
    const codes = new PairCodes(() => now, () => pending.shift()!);
    const sent: [string, number][] = [];
    codes.onNew = (h, ttl) => sent.push([h, ttl]);
    expect(await codes.shown()).toBeNull();
    expect(sent).toEqual([[await codeHash("K7QM4XPA"), CODE_TTL_S]]);
    codes.confirm(await codeHash("K7QM4XPA"));
    expect(await codes.shown()).toBe("K7QM-4XPA");
    now += 60;
    expect(await codes.invite()).toEqual(["K7QM4XPA", CODE_TTL_S - 60]);
    await codes.rotate();
    expect(await codes.shown()).toBeNull();
    expect(displayCode("BBBB3333")).toBe("BBBB-3333");
    expect([...ALPHABET].some((c) => "01IOL".includes(c))).toBe(false);
  });

  it("hash typed codes the same way (case, dashes)", async () => {
    expect(await codeHash("k7qm-4xpa")).toBe(await codeHash("K7QM4XPA"));
  });
});

describe("the rules every agent shares", () => {
  it("guests keep media and search, not the keyboard, settings or power", () => {
    expect(guestRefusal([{ op: "media_key", args: { key: "play" } }])).toBeNull();
    expect(guestRefusal([{ op: "press_key", args: { key: "f" } }])).toMatch(/Guests/);
    expect(guestRefusal([{ op: "bookmark", args: { action: "remove" } }])).toMatch(/Guests/);
    expect(guestRefusal([{ op: "show_qr", args: {} }])).toMatch(/Guests/); // would let them pair again as an owner
    expect(guestRefusal([{ op: "open_url", args: { url: "https://evil.example/" } }])).toMatch(/streaming/);
    expect(guestRefusal([{ op: "open_url", args: { url: "https://www.youtube.com/watch?v=x" } }])).toBeNull();
  });

  it("links: phrases open streaming hosts only; shared links any http(s) page without logins", () => {
    expect(urlAllowed("https://www.netflix.com/")).toBe(true);
    expect(urlAllowed("http://www.netflix.com/")).toBe(false);
    expect(urlAllowed("https://user@www.netflix.com/")).toBe(false);
    expect(sharedUrlAllowed("https://news.example/a")).toBe(true);
    expect(sharedUrlAllowed("javascript:alert(1)")).toBe(false);
    expect(sharedUrlAllowed("https://a:b@x.example/")).toBe(false);
  });

  it("remote keys: no Ctrl+Alt, no Alt+F4, nothing outside the contract", () => {
    expect(keyComboAllowed("t", ["ctrl"])).toBe(true);
    expect(keyComboAllowed("f4", ["alt"])).toBe(false);
    expect(keyComboAllowed("delete", ["ctrl", "alt"])).toBe(false);
    expect(keyComboAllowed("esc", ["shift", "ctrl"])).toBe(false);
    expect(keyComboAllowed("meta", [])).toBe(false);
    expect(sanitizeTypedText("hi\r\nthere\u0007")).toBe("hi\nthere");
    expect(sanitizeTypedText("x".repeat(500))).toHaveLength(200);
    const party = "\u{1F389}".repeat(200); // counted as the phone counts: whole characters
    expect(sanitizeTypedText(party)).toBe(party);
    expect(sanitizeTypedText("a" + party)).toBe("a" + "\u{1F389}".repeat(199));
  });

  it("the extension lists browser features, and the page touchpad once allowed", () => {
    const off = capabilities(false, "Mozilla/5.0 Chrome/131");
    expect(off.kind).toBe("extension");
    expect(off.name).toBe("Chrome extension");
    expect(off.capabilities).toContain("media");
    expect(off.capabilities).not.toContain("touchpad");
    expect(off.capabilities).not.toContain("page_pointer");
    expect(capabilities(true, "Mozilla/5.0 Chrome/131 Edg/131").capabilities).toContain("page_pointer");
    expect(capabilities(true, "Mozilla/5.0 Chrome/131 Edg/131").name).toBe("Edge extension");
  });
});

describe("the licence", () => {
  it("is free before 1.0.0", async () => {
    expect(isPreview("0.8.0")).toBe(true);
    const l = new LicenceManager(new MemoryStore(), "0.8.0");
    expect((await l.refresh()).source).toBe("preview");
    expect(l.state()).toBeNull();
  });

  it("counts 14 days from the first run and is not fooled by a clock turned back", async () => {
    let now = 1_000_000;
    const store = new MemoryStore();
    const l = new LicenceManager(store, "1.0.0", () => now);
    expect((await l.refresh()).daysLeft).toBe(14);
    now += 15 * 86_400;
    expect((await l.refresh()).status).toBe("expired");
    expect(l.allows()).toBe(false);
    now -= 15 * 86_400; // clock turned back
    expect((await l.refresh()).status).toBe("expired");
    expect(trialLicence(0, 86_400 * 13.5).daysLeft).toBe(1);
  });

  it("accepts a key signed like scripts/license_keys.py does, and nothing else", async () => {
    const priv = utils.randomSecretKey();
    const pub = await getPublicKeyAsync(priv);
    const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const body = b64(new TextEncoder().encode(JSON.stringify({ n: "Sam", o: "A-1", i: "2026-12-08" })));
    const key = `${KEY_PREFIX}${body}.${b64(await signAsync(new TextEncoder().encode(body), priv))}`;
    expect(await verifyKey(key, b64(pub))).toEqual({ name: "Sam", order: "A-1" });
    const at = key.length - 40; // in the middle of the signature: another character, always
    expect(await verifyKey(`${key.slice(0, at)}${key[at] === "A" ? "B" : "A"}${key.slice(at + 1)}`, b64(pub))).toBeNull();
    expect(await verifyKey(key)).toBeNull(); // not signed by Armrest's key
    const l = new LicenceManager(new MemoryStore(), "1.0.0", () => 1, b64(pub));
    expect((await l.enterKey(`  ${key.slice(0, 20)}\n${key.slice(20)} `))?.holder).toBe("Sam");
  });
});

describe("crash reports", () => {
  it("say nothing about the person or what they watch", () => {
    expect(scrub("failed https://www.netflix.com/watch/123 for a@b.co tok_abcdefghijklmnopqrstuvwxyz")).toBe("failed <url> for <email> <redacted>");
    const f = frames("Error: x\n    at run (chrome-extension://abcdefghijklmnop/background.js:10:5)\n    at chrome-extension://abcdefghijklmnop/site.js:3:1");
    expect(f).toEqual([
      { function: "?", filename: "site.js", lineno: 3, colno: 1 },
      { function: "run", filename: "background.js", lineno: 10, colno: 5 },
    ]);
    expect(parseDsn("https://abc123@o1.ingest.sentry.io/42")?.endpoint).toBe("https://o1.ingest.sentry.io/api/42/envelope/");
  });

  it("are off until turned on, and never more than 20", async () => {
    const post = vi.fn(async () => undefined);
    const r = new CrashReporter("https://abc123@o1.ingest.sentry.io/42", "0.8.0", post);
    expect(await r.report(new Error("x"), "t")).toBe(false);
    r.enabled = true;
    for (let i = 0; i < 25; i++) await r.report(new Error(`boom https://x.example/${i}`), "t");
    expect(post).toHaveBeenCalledTimes(20);
    const body = String((post.mock.calls[0] as unknown as [string, RequestInit])[1].body);
    expect(body).not.toContain("x.example");
    expect(body).toContain('"agent":"extension"');
  });
});

describe("the TV state", () => {
  it("patches carry only what changed and the new rev", () => {
    const patches: Record<string, unknown>[] = [];
    const s = new StateStore((p) => patches.push(p));
    expect(s.update({ volume: 40 })).toBe(true);
    expect(s.update({ volume: 40 })).toBe(false);
    s.update({ muted: true, volume: 40 });
    expect(patches).toEqual([
      { volume: 40, rev: 1 },
      { muted: true, rev: 2 },
    ]);
    expect(s.snapshot().daemon_version).toBe("0.8.0");
  });
});
