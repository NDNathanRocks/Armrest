/**
 * The extension's service worker: Armrest's agent for this browser. While a session lasts
 * (session.ts: somebody pressed Connect or a QR button) it keeps one connection to the relay,
 * answers the phones and drives the TV's tab. Chrome may stop a service worker at any time;
 * everything here is rebuilt from chrome.storage when it starts again, and during a session an
 * alarm wakes it every minute to make sure the connection is up.
 */
import { capabilities } from "../agent/capabilities";
import { shareableUrl } from "../agent/policy";
import type { Bookmark, DevicePresence, Envelope, RoomState } from "../protocol";
import { FROM_PHONES, envelope } from "../protocol";
import { CrashReporter } from "./crash";
import { type Env, Executor, hostOf, type NavAction, type Outcome, type QrAction, type TabInfo } from "./executor";
import { IdentityStore, pairingUrl, sha256Hex } from "./identity";
import { PageInput, inputAllowed, setInputAllowed } from "./input";
import { PatchOutbox } from "./outbox";
import { PairCodes } from "./pairCodes";
import { RelayConnection } from "./relay";
import { type Names, type Roles, meet, nameAll, roleOf, splitRemoved, toRemove } from "./roles";
import { savePage } from "./savedPages";
import { AgentService, type Role, describeFailure } from "./service";
import { UseSession } from "./session";
import { type Draft, type SharedButton, loadShared, share as shareButtons, shareMessage } from "./sharedButtons";
import { StateStore } from "./state";
import { chromeLocal, chromeSession } from "./store";
import { SleepTimers } from "./timers";
import { NoPageError, call, callAnyFrame, hasPageAccess, isNewTab, netflixSeek, registerMediaHook, restricted, track, tvTab, watchWindows, windowTabs } from "./tv";
import type { UiRequest, UiStatus } from "./ui";

const RELAY_URL = __RELAY_URL__;
const APP_URL = __APP_URL__;
const POLL_MS = 2000;

const identity = new IdentityStore();
const codes = new PairCodes();
const crash = new CrashReporter(__CRASH_DSN__, __VERSION__);
const input = new PageInput();
let roomId = "";
let devices: DevicePresence[] = [];
let names: Names = {};
let knownDevices: Set<string> | null = null;
let roles: Roles = { of: {}, adopted: false };
/** What a phone asked to be called ("Nick"), and what it calls itself ("iPhone"). */
let called: Record<string, string> = {};
let given: Record<string, string> = {};
let bookmarks: Bookmark[] = [];
let lastTvTab: number | null = null;
const ui = new Set<chrome.runtime.Port>();
const session = new UseSession(chromeSession);
/** Until when the relay asked to be left alone. */
let limitedUntil = 0;

const outbox = new PatchOutbox(
  (patch) => relay.send(envelope("state.patch", roomId, patch)),
  () => relay.connected && devices.some((d) => d.online),
);
const state = new StateStore((patch) => {
  outbox.push(patch);
  pushStatus();
});

const relay = new RelayConnection({
  url: RELAY_URL,
  credentials: async () => {
    const id = await identity.load();
    roomId = id.roomId;
    return { roomId: id.roomId, pcKey: id.pcKey, secretHash: await sha256Hex(id.roomSecret) };
  },
  onOpen: (send) => {
    removalSaid.clear();
    limitedUntil = 0;
    outbox.forget();
    send(envelope("state.snapshot", roomId, state.snapshot()));
    timers.connected();
    void codes.fresh().then(() => codes.announce());
  },
  onMessage: (msg) => void onRelayMessage(msg),
  onStatus: () => pushStatus(),
  stayAwake: () => void chrome.runtime.getPlatformInfo(),
});

// --------------------------------------------------------------------------- relay messages
async function onRelayMessage(msg: Envelope): Promise<void> {
  try {
    const p = msg.payload as Record<string, unknown>;
    switch (msg.type) {
      case "presence":
        return onPresence(p["devices"] as DevicePresence[], (p["revoked"] as string[] | undefined) ?? [], (await identity.load()).revoked);
      case "pair.code.ok":
        codes.confirm(String(p["code_hash"]));
        return;
      case "relay.info":
      case "room.key":
      case "pong":
        return pushStatus();
      case "room.deleted":
        return;
      case "error":
        if (p["code"] === "daily_limit") {
          limitedUntil = (Math.floor(Date.now() / 86_400_000) + 1) * 86_400_000; // midnight UTC
          await rest();
        }
        return;
      default:
        break;
    }
    if (!FROM_PHONES.has(msg.type)) return;
    const id = await identity.load();
    if (id.revoked.includes(msg.from)) return; // the relay refuses them too; belt and braces
    void session.used();
    const replies = await service.handle(msg, msg.from);
    for (const reply of replies) {
      // answers to one phone stay with that phone when the relay can address it
      if (relay.features.has("unicast") && !reply.to && reply.type !== "state.snapshot") reply.to = msg.from;
      relay.send(reply);
    }
  } catch (err) {
    void crash.report(err, `relay:${msg.type}`);
  }
}

/** Phone id -> when its removal was last repeated on this connection. */
const removalSaid = new Map<string, number>();

function onPresence(everyone: DevicePresence[], revoked: string[], removed: string[]): void {
  // removed while offline (or just before the connection dropped): the relay never heard, and
  // would keep that phone connected. Until its list agrees, say it again
  const { list, again } = splitRemoved(everyone, removed);
  for (const id of again) {
    if (Date.now() - (removalSaid.get(id) ?? 0) < 5000) continue; // said a moment ago: its answer is on the way
    removalSaid.set(id, Date.now());
    relay.send(envelope("device.revoke", roomId, { device_id: id }));
  }
  const here = new Set(devices.flatMap((d) => (d.online ? [d.device_id] : [])));
  if (list.some((d) => d.online && !here.has(d.device_id))) void session.used();
  const ids = new Set(list.map((d) => d.device_id));
  if (knownDevices && [...ids].some((i) => !knownDevices!.has(i))) void codes.rotate(); // a phone just paired: that code is used up
  knownDevices = ids;
  given = Object.fromEntries(list.map((d) => [d.device_id, d.name]));
  const named = nameAll(names, list.map((d) => ({ ...d, name: called[d.device_id] ?? d.name })));
  names = named.names;
  devices = named.list;
  if (named.changed) void chrome.storage.local.set({ "names.v1": names });
  const met = meet(roles, ids);
  if (met) void saveRoles(met);
  if (revoked.length) void identity.addRevoked(revoked);
  publishDevices();
  if (list.some((d) => d.online)) startPolling();
  else stopPolling();
}

function publishDevices(): void {
  state.update({ devices: devices.map((d) => ({ ...d, role: roleOf(roles, d.device_id) })) });
}

async function saveRoles(next: Roles): Promise<void> {
  roles = next;
  await chrome.storage.local.set({ "roles.v1": next.of, "roles.adopted.v1": next.adopted });
}

async function setRole(id: string, role: Role): Promise<void> {
  await saveRoles({ ...roles, of: { ...roles.of, [id]: role } });
  if (role === "guest") await codes.rotate(); // a code it may have seen stops working
  publishDevices();
}

/** A phone says whose it is; "" is the phone's own name again. */
async function setName(id: string, name: string): Promise<string> {
  called = Object.fromEntries(Object.entries({ ...called, [id]: name }).filter(([, said]) => said));
  await chrome.storage.local.set({ "called.v1": called });
  const named = nameAll(names, devices.map((d) => ({ ...d, name: called[d.device_id] ?? given[d.device_id] ?? d.name })));
  names = named.names;
  devices = named.list;
  await chrome.storage.local.set({ "names.v1": names });
  publishDevices();
  return devices.find((d) => d.device_id === id)?.name ?? name;
}

/** Cut a phone off: the relay refuses it from now on, and it must scan a new QR to come back. */
async function revokeDevice(id: string): Promise<void> {
  relay.send(envelope("device.revoke", roomId, { device_id: id }));
  await identity.addRevoked([id]);
  const of = { ...roles.of };
  delete of[id];
  await saveRoles({ ...roles, of });
  if (called[id]) {
    called = Object.fromEntries(Object.entries(called).filter(([d]) => d !== id));
    await chrome.storage.local.set({ "called.v1": called });
  }
  devices = devices.filter((d) => d.device_id !== id);
}

/** One phone taken off the list, from this browser or from an owner's phone. */
async function removePhone(id: string): Promise<void> {
  await revokeDevice(id);
  await codes.rotate(); // a code it may have seen stops working
  publishDevices();
}

// --------------------------------------------------------------------------- the TV page
async function tabInfo(): Promise<TabInfo | null> {
  const tab = await tvTab();
  return tab?.id ? { id: tab.id, url: tab.url ?? "", title: tab.title ?? "" } : null;
}

async function waitForLoad(tabId?: number, ms = 15_000): Promise<void> {
  const id = tabId ?? (await tvTab())?.id;
  if (!id) return;
  const end = Date.now() + ms;
  await new Promise((r) => setTimeout(r, 300));
  while (Date.now() < end) {
    const tab = await chrome.tabs.get(id).catch(() => null);
    if (!tab || tab.status === "complete") return;
    await new Promise((r) => setTimeout(r, 200));
  }
}

async function nav(action: NavAction): Promise<boolean> {
  if (action === "reopen_tab") {
    const last = [...closedTabs.keys()].at(-1); // by whomever it was closed
    return last !== undefined && (await reopenTab(last)).ok;
  }
  const tab = await tvTab();
  if (!tab?.id) return false;
  switch (action) {
    case "back":
      return chrome.tabs.goBack(tab.id).then(
        () => true,
        () => false,
      );
    case "forward":
      return chrome.tabs.goForward(tab.id).then(
        () => true,
        () => false,
      );
    case "reload":
      await chrome.tabs.reload(tab.id);
      return true;
    case "new_tab":
      await chrome.tabs.create({ windowId: tab.windowId, active: true });
      return true;
    case "duplicate_tab":
      await chrome.tabs.duplicate(tab.id);
      return true;
    case "close_tab":
      await removeTab({ id: tab.id, windowId: tab.windowId });
      return true;
    case "next_tab":
    case "prev_tab": {
      const tabs = await chrome.tabs.query({ windowId: tab.windowId });
      if (tabs.length < 2) return false;
      const i = tabs.findIndex((t) => t.id === tab.id);
      const next = tabs[(i + (action === "next_tab" ? 1 : -1) + tabs.length) % tabs.length]!;
      await chrome.tabs.update(next.id!, { active: true });
      return true;
    }
  }
}

async function windowFullscreen(on: boolean): Promise<void> {
  const tab = await tvTab();
  if (!tab) return;
  const win = await chrome.windows.get(tab.windowId);
  if (on && win.state !== "fullscreen") {
    await chrome.storage.session.set({ [`win.${win.id}`]: win.state });
    await chrome.windows.update(win.id!, { state: "fullscreen" });
  } else if (!on && win.state === "fullscreen") {
    const prev = (await chrome.storage.session.get(`win.${win.id}`))[`win.${win.id}`] as chrome.windows.WindowState | undefined;
    await chrome.windows.update(win.id!, { state: prev && prev !== "fullscreen" ? prev : "maximized" });
  }
}

async function open(url: string, opts: { newTab?: boolean; site?: boolean } = {}): Promise<void> {
  const tab = await tvTab();
  const at = tab?.url || tab?.pendingUrl || "";
  const empty = !at || /^(?:about:blank|(?:chrome|edge):\/\/new-?tab)/.test(at); // asked for: it goes in there
  if (tab && opts.site && !empty && (opts.newTab || hostOf(at) !== hostOf(url))) {
    const there = (await chrome.tabs.query({ windowId: tab.windowId })).findLast((t) => t.id !== tab.id && hostOf(t.url ?? "") === hostOf(url));
    if (there?.id) {
      await chrome.tabs.update(there.id, { active: true });
      lastTvTab = there.id;
      return;
    }
  }
  // never replace Armrest's own QR page: open beside it
  if (!tab?.id || opts.newTab || (tab.url ?? "").startsWith(TV_PAGE())) {
    const made = await chrome.tabs.create({ url, active: true, ...(tab ? { windowId: tab.windowId } : {}) });
    lastTvTab = made.id ?? null;
    return;
  }
  await chrome.tabs.update(tab.id, { url, active: true });
}

// --------------------------------------------------------------------------- saved pages, timers
async function loadSaved(): Promise<void> {
  const got = await chrome.storage.local.get(["bookmarks.v1", "roles.v1", "roles.adopted.v1", "names.v1", "called.v1", "crash.v1", "sharedButtons.v1"]);
  bookmarks = Array.isArray(got["bookmarks.v1"]) ? got["bookmarks.v1"] : [];
  sharedButtons = loadShared(got["sharedButtons.v1"]);
  names = (got["names.v1"] as Names | undefined) ?? {};
  called = (got["called.v1"] as Record<string, string> | undefined) ?? {};
  roles = { of: (got["roles.v1"] as Record<string, Role> | undefined) ?? {}, adopted: got["roles.adopted.v1"] === true };
  crash.enabled = got["crash.v1"] === true;
  state.update({ bookmarks, shared_buttons: asState(sharedButtons) });
}

// --------------------------------------------------------------------------- the button gallery
let sharedButtons: SharedButton[] = [];
/** The gallery as the room state types it (mods there are a tuple of at most three). */
const asState = (items: SharedButton[]) => items as unknown as NonNullable<RoomState["shared_buttons"]>;

async function saveShared(next: SharedButton[]): Promise<void> {
  sharedButtons = next;
  await chrome.storage.local.set({ "sharedButtons.v1": sharedButtons });
  state.update({ shared_buttons: asState(sharedButtons) });
}

const sharedStore = {
  async share(drafts: Draft[], from: string): Promise<Outcome> {
    const by = devices.find((d) => d.device_id === from)?.name ?? "";
    const got = shareButtons(sharedButtons, drafts, by, () => `sb_${crypto.randomUUID().replaceAll("-", "").slice(0, 10)}`);
    if (got.added || got.known) await saveShared(got.items);
    return shareMessage(got);
  },
  async remove(id: string): Promise<Outcome> {
    const had = sharedButtons.some((b) => b.id === id);
    if (had) await saveShared(sharedButtons.filter((b) => b.id !== id));
    return { ok: true, message: had ? "Removed from this TV" : "Already removed" };
  },
};

const bookmarkStore: Env["bookmarks"] = {
  list: () => bookmarks,
  async add(b) {
    const existing = bookmarks.find((x) => x.url === b.url);
    if (existing) return existing;
    bookmarks = savePage(bookmarks, b, crypto.randomUUID().slice(0, 12));
    await chrome.storage.local.set({ "bookmarks.v1": bookmarks });
    state.update({ bookmarks });
    return bookmarks.at(-1)!;
  },
  async remove(id) {
    bookmarks = bookmarks.filter((b) => b.id !== id);
    await chrome.storage.local.set({ "bookmarks.v1": bookmarks });
    state.update({ bookmarks });
  },
};

const timers = new SleepTimers({
  store: chromeLocal,
  setAlarm: (name, when) => chrome.alarms.create(name, { when }),
  clearAlarm: async (name) => void (await chrome.alarms.clear(name)),
  onChange: (list, ringing) => state.update({ timers: list, ringing }),
  pause: async () => (await callAnyFrame((r) => r.ok, "media", "pause")) !== null,
  tell: (message) => {
    const result = { command_id: crypto.randomUUID(), ok: true, message, tier_used: "none", latency_ms: 0, heard: "", detail: "" };
    return relay.send(envelope("cmd.result", roomId, result));
  },
});

// --------------------------------------------------------------------------- connected or resting
/** Somebody here wants to use a phone: connect. ``again``: with a new QR secret. */
async function wake(again = false): Promise<void> {
  if (!RELAY_URL) return;
  await session.begin();
  if (again) relay.stop();
  await connect();
}

async function connect(): Promise<void> {
  relay.ensure();
  await chrome.alarms.create("keepalive", { periodInMinutes: 1 });
  pushStatus();
}

/** Nobody uses it any more: not a message until the next press. */
async function rest(): Promise<void> {
  await session.end();
  relay.stop();
  stopPolling();
  devices = devices.map((d) => ({ ...d, online: false }));
  publishDevices();
  await chrome.alarms.clear("keepalive");
  pushStatus();
}

// --------------------------------------------------------------------------- the QR page
const ANSWER_GRACE_MS = 1000;
const TV_PAGE = () => chrome.runtime.getURL("tv.html");

async function qr(action: QrAction, asker?: string): Promise<void> {
  if (action === "reset" || action === "clear") {
    // after friends leave: their phones stop working, and the QR they saw no longer pairs
    const keep = action === "clear" ? asker : undefined;
    if (action === "clear" && !keep) return;
    for (const id of toRemove(roles, devices.map((d) => d.device_id), keep)) await revokeDevice(id);
    if (keep) await saveRoles({ ...roles, of: { ...roles.of, [keep]: "owner" } });
    await codes.rotate();
    publishDevices();
    await identity.rotateSecret();
    // the relay learns the new secret's hash on the next login; a phone that asked hears the
    // answer first, which would be lost with the connection
    if (asker) setTimeout(() => relay.restart(), ANSWER_GRACE_MS);
    else await wake(true);
    pushStatus();
    return;
  }
  const open_ = await chrome.tabs.query({ url: TV_PAGE() });
  if (action === "hide" || (action === "toggle" && open_.length)) {
    for (const t of open_) await removeTab({ id: t.id!, windowId: t.windowId });
    if (lastTvTab) await chrome.tabs.update(lastTvTab, { active: true }).catch(() => undefined);
    return;
  }
  const current = await tvTab();
  if (current?.id && !current.url?.startsWith(TV_PAGE())) lastTvTab = current.id;
  if (open_[0]?.id) await chrome.tabs.update(open_[0].id, { active: true });
  else await chrome.tabs.create({ url: TV_PAGE(), active: true, ...(current ? { windowId: current.windowId } : {}) });
}

// --------------------------------------------------------------------------- the executor
const env: Env = {
  page: (...args) => call(...args),
  pageAny: (useful, ...args) => callAnyFrame(useful, ...args),
  netflixSeek,
  track,
  tab: tabInfo,
  open,
  nav,
  windowFullscreen,
  waitForLoad: () => waitForLoad(),
  key: (name, mods) => input.key(name, mods),
  inputAllowed,
  bookmarks: bookmarkStore,
  timer: (minutes, label, action, alarm) => timers.start(minutes, label, action, alarm),
  timers: () => timers.running(),
  extendTimer: (id, minutes) => timers.extend(id, minutes),
  setTimer: (id, minutes, label) => timers.setLeft(id, minutes, label),
  cancelTimer: (...ids) => timers.cancel(...ids),
  ringing: () => timers.ringing(),
  timerSeen: (id) => timers.seen(id),
  qr,
  refresh: () => setTimeout(() => void poll(), 600),
};
const executor = new Executor(env);

const service = new AgentService({
  roomId: () => roomId,
  executor,
  bells: () => ({ ringing: timers.ringing(), rangAgo: timers.rangAgo(), running: timers.running().length > 0 }),
  role: (id) => roleOf(roles, id),
  ownerName: () => {
    const names = new Set(Object.entries(called).flatMap(([id, name]) => (roleOf(roles, id) === "owner" ? [name] : [])));
    return names.size === 1 ? [...names][0]! : "";
  },
  setRole,
  setName,
  removePhone: async (id) => {
    await removePhone(id);
    pushStatus();
  },
  inviteCode: () => codes.invite(),
  unicast: () => relay.features.has("unicast"),
  onlineDevices: () => devices,
  input: {
    enabled: inputAllowed,
    pointer: (p) => input.pointer(p),
    key: (name, mods) => input.key(name, mods),
    text: (text) => input.text(text),
  },
  tab: tabAction,
  shared: sharedStore,
  slider: async (action, value) => {
    try {
      if (action === "volume_set") {
        const v = await callAnyFrame((r) => r !== null, "volume", { set: value });
        if (!v) return { ok: false, message: "There's nothing playing to change the volume of." };
        state.update({ volume: v.volume, muted: v.muted });
        return { ok: true, message: "" };
      }
      const tab = await tvTab();
      const ok = tab?.url && /(^|\.)netflix\.com$/.test(new URL(tab.url).hostname) ? await netflixSeek({ to: value }) : !!(await callAnyFrame((r) => r === true, "seek", { to: value }));
      env.refresh();
      return ok ? { ok: true, message: "" } : { ok: false, message: "There is nothing here to seek in" };
    } catch (err) {
      return describeFailure(err);
    }
  },
  snapshot: () => state.snapshot() as unknown as Record<string, unknown>,
  publish: (msg) => relay.send(msg),
});

// --------------------------------------------------------------------------- now playing
let polling: ReturnType<typeof setInterval> | null = null;
function startPolling(): void {
  if (polling) return;
  polling = setInterval(() => void poll(), POLL_MS);
  void poll();
}
function stopPolling(): void {
  if (polling) clearInterval(polling);
  polling = null;
}

const MAX_TABS = 25; // contracts.py: the whole room state fits one relay frame

/** The TV window's tabs for the phone (trimmed addresses: no sign-in tokens). */
async function publishTabs(): Promise<void> {
  const tabs = await windowTabs().catch(() => []);
  for (const t of tabs) if (t.id !== undefined && t.url) listedTabs.set(t.id, t.url);
  state.update({
    tabs: tabs.slice(0, MAX_TABS).map((t, i) => {
      let url = isNewTab(t.url) ? "" : (shareableUrl(t.url ?? "") ?? "");
      if (url.length > 300) url = shareableUrl(new URL(url).origin) ?? "";
      return { id: String(t.id), title: (t.title ?? "").slice(0, 120), url, active: i === 0 && !!t.active };
    }),
  });
}

/** Tabs a phone closed a moment ago, for "Undo". The address stays here: phones see a shortened one. */
const closedTabs = new Map<number, string>();
const CLOSED_TABS_KEPT = 10;
/** ...and the addresses of those that are open: "close the tab" said, or its cross, can be undone too. */
const listedTabs = new Map<number, string>();

function keepClosed(id: number, url = listedTabs.get(id)): void {
  listedTabs.delete(id);
  if (!url || !/^https?:/.test(url)) return;
  closedTabs.set(id, url);
  const oldest = closedTabs.keys().next().value;
  if (closedTabs.size > CLOSED_TABS_KEPT && oldest !== undefined) closedTabs.delete(oldest);
}

/** Closes a tab, but never the window with it: without a window the browser ends, and Armrest too. */
async function removeTab(tab: { id: number; windowId: number }): Promise<void> {
  const left = await chrome.tabs.query({ windowId: tab.windowId });
  if (left.length < 2) await chrome.tabs.create({ windowId: tab.windowId, active: true });
  await chrome.tabs.remove(tab.id);
}

async function reopenTab(id: number): Promise<Outcome> {
  const url = closedTabs.get(id);
  if (!url) return { ok: false, message: "That tab can't be brought back.", detail: "no_tab" };
  closedTabs.delete(id); // at once: a second tap must not open it twice
  const shown = await tvTab();
  try {
    await chrome.tabs.create({ url, active: true, ...(shown ? { windowId: shown.windowId } : {}) });
  } catch (err) {
    closedTabs.set(id, url);
    throw err;
  }
  await publishTabs();
  if (polling) void poll();
  return { ok: true, message: "The tab is back" };
}

async function tabAction(action: "tab_activate" | "tab_close" | "tab_reopen", id: number): Promise<Outcome> {
  if (action === "tab_reopen") return reopenTab(id);
  const tab = await chrome.tabs.get(id).catch(() => null);
  const shown = await tvTab();
  if (!tab || (shown && tab.windowId !== shown.windowId)) return { ok: false, message: "That tab is no longer open.", detail: "no_tab" };
  if (action === "tab_close") {
    await removeTab({ id, windowId: tab.windowId });
    keepClosed(id, tab.url);
  } else {
    await chrome.tabs.update(id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
  }
  await publishTabs();
  if (polling) void poll();
  const title = (tab.title ?? "").trim() || "the tab";
  const name = title.length <= 40 ? title : `${title.slice(0, 39).trimEnd()}…`;
  return { ok: true, message: `${action === "tab_close" ? "Closed" : "Showing"} ${name}` };
}

async function poll(): Promise<void> {
  void publishTabs();
  try {
    const tab = await tvTab();
    const shared = tab?.url && !restricted(tab.url) ? shareableUrl(tab.url) : null;
    state.update({ tab: shared ? { url: shared, title: (tab?.title ?? "").slice(0, 300), saved: bookmarks.some((b) => b.url === tab?.url) } : null });
    if (!tab?.id || restricted(tab.url) || !(await hasPageAccess())) {
      state.update({ now_playing: null });
      return;
    }
    const snap = (await callAnyFrame((r) => r.is_playing !== null, "snapshot")) ?? (await call("snapshot"));
    const host = snap.host.replace(/^www\./, "");
    const hasMedia = snap.is_playing !== null;
    state.update({
      now_playing: hasMedia
        ? {
            title: (snap.title || tab.title || host).slice(0, 300),
            source: host === "music.youtube.com" ? "ytmusic" : /(^|\.)youtube\.com$/.test(host) ? "youtube" : "other",
            is_playing: !!snap.is_playing,
            position_s: Math.max(0, snap.position_s || 0),
            duration_s: Math.max(0, snap.duration_s || 0),
            thumbnail_url: snap.thumbnail_url && /^https:/.test(snap.thumbnail_url) ? snap.thumbnail_url : null,
          }
        : null,
      ...(snap.volume !== null ? { volume: snap.volume, muted: !!snap.muted } : {}),
    });
  } catch (err) {
    if (!(err instanceof NoPageError)) state.update({ now_playing: null });
  }
}

// --------------------------------------------------------------------------- setup pages
async function status(): Promise<UiStatus> {
  const id = await identity.load();
  return {
    version: __VERSION__,
    relayConfigured: !!RELAY_URL,
    relay: relay.status,
    awake: session.active,
    limited: limitedUntil > Date.now(),
    pairingUrl: pairingUrl(APP_URL, id),
    code: relay.status === "up" ? await codes.shown() : null,
    devices: state.current.devices ?? [],
    devicesKnown: knownDevices !== null,
    paired: Object.keys(names).length > 0,
    pageAccess: await hasPageAccess(),
    pageInput: await inputAllowed(),
    crashReports: crash.enabled,
    appUrl: APP_URL,
  };
}

function pushStatus(): void {
  if (!ui.size) return;
  void status().then((s) => {
    for (const port of ui) port.postMessage(s);
  });
}

async function onUi(req: UiRequest): Promise<void> {
  await loaded; // a page may wake a stopped worker: never save over what is not read back yet
  switch (req.do) {
    case "role":
      await setRole(req.id, req.role);
      break;
    case "revoke":
      await removePhone(req.id);
      break;
    case "reset-qr":
      await qr("reset");
      break;
    case "forget":
      // the relay forgets the room and its phones first; offline, it would keep them for ever
      if (RELAY_URL && !relay.send(envelope("room.delete", roomId, {}))) break;
      await identity.reset();
      await saveRoles({ of: {}, adopted: true }); // a new room: the next phone to pair is the owner
      devices = [];
      knownDevices = null;
      relay.restart();
      codes.forget(); // it leads to the room that is gone; the new one gets its own
      break;
    case "input":
      await setInputAllowed(req.on);
      if (!req.on) await input.detach();
      await refreshAgent(); // the phone shows or hides the touchpad at once
      break;
    case "crash":
      crash.enabled = req.on;
      await chrome.storage.local.set({ "crash.v1": req.on });
      break;
    case "connect":
      await wake();
      break;
    case "rest":
      await rest();
      break;
    case "show-qr":
      await wake(); // first: the page it opens shows the code
      await qr("show");
      break;
    case "status":
      break;
  }
  pushStatus();
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "ui" || port.sender?.id !== chrome.runtime.id) return;
  ui.add(port);
  port.onDisconnect.addListener(() => ui.delete(port));
  port.onMessage.addListener((req: UiRequest) => void onUi(req).catch((err) => void crash.report(err, `ui:${req.do}`)));
  pushStatus();
});

// --------------------------------------------------------------------------- start
async function refreshAgent(): Promise<void> {
  state.update({ agent: capabilities(await inputAllowed()), remote_input: true });
}

const loaded = Promise.all([loadSaved(), session.load()]);

async function start(): Promise<void> {
  await loaded;
  await refreshAgent();
  const id = await identity.load();
  roomId = id.roomId;
  codes.onNew = (hash, ttl) => relay.send(envelope("pair.code", roomId, { code_hash: hash, expires_s: ttl }));
  codes.onChange = pushStatus;
  watchWindows();
  void registerMediaHook().catch(() => undefined);
  if (session.active) await connect(); // Chrome had stopped this worker in the middle of one
  else await chrome.alarms.clear("keepalive");
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "keepalive") {
    void loaded.then(() => {
      if (!session.active) return rest();
      relay.ensure();
      pushStatus(); // a page left open shows a new code before the old one runs out
    });
  }
  else if (alarm.name.startsWith("timer:")) void timers.done(alarm.name.slice(6), alarm.scheduledTime / 1000);
  else if (alarm.name.startsWith("bell:")) void timers.seen(alarm.name.slice(5));
});
chrome.permissions.onAdded.addListener(() => {
  void registerMediaHook().catch(() => undefined);
  void refreshAgent().then(pushStatus);
});
chrome.permissions.onRemoved.addListener(() => {
  void input.detach();
  void refreshAgent().then(pushStatus);
});
chrome.tabs.onActivated.addListener(() => polling && void poll());
chrome.tabs.onUpdated.addListener((_id, info) => {
  if (!polling) return;
  if (info.status === "complete") void poll();
  else if (info.title !== undefined || info.url !== undefined) void publishTabs(); // the tab list
});
chrome.tabs.onCreated.addListener(() => polling && void publishTabs());
chrome.tabs.onRemoved.addListener((id) => {
  keepClosed(id);
  if (polling) void publishTabs();
});
chrome.tabs.onMoved.addListener(() => polling && void publishTabs());
chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") void chrome.tabs.create({ url: chrome.runtime.getURL("setup.html") });
});
self.addEventListener("online", () => session.active && relay.restart());
self.addEventListener("error", (e) => void crash.report((e as ErrorEvent).error ?? (e as ErrorEvent).message, "worker"));
self.addEventListener("unhandledrejection", (e) => void crash.report((e as PromiseRejectionEvent).reason, "promise"));

start().catch((err: unknown) => {
  console.error("Armrest could not start", err);
  void crash.report(err, "start");
});
