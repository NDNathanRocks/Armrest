/**
 * What the extension does with each phone message: the browser extension's version of the desktop
 * app's CommandService (pc-daemon/service.py). Same answers, same rules:
 *
 * - commands are acknowledged at once and run one at a time; sliders, touchpad and keys skip
 *   the line and have their own rate limits;
 * - guests get media, volume and search, not the keyboard, settings or invites;
 * - an expired licence still shows the TV but refuses commands (Buy still works);
 * - anything only the desktop app can do answers "Get the Armrest app for full control".
 */
import { type Bells, normalize, type Plan, planAnswer, planButton, planMoment, planText, planWithoutAi } from "../agent/fastpath";
import { GUEST_REFUSAL, guestRefusal } from "../agent/policy";
import type { DevicePresence, Envelope, QuickAction } from "../protocol";
import { envelope } from "../protocol";
import { type Executor, type Outcome, searchOffer } from "./executor";
import { type Draft, SHARED_ID, parseDrafts } from "./sharedButtons";
import { TYPING_WAIT_MS, TypingOrder } from "./typingOrder";
import { within } from "./within";

/** Longer than a slow page takes to load, with a step or two after it. */
export const COMMAND_LIMIT_MS = 45_000;

const SHOP_AGAIN_MS = 10_000;
/** This long, the next words of the phone that was asked something are taken as its answer. */
const ANSWER_WITHIN_MS = 60_000;

export type Role = "owner" | "guest";

/** Burst immediate actions, refilled at `rate` per second (per phone). */
export class TokenBucket {
  private buckets = new Map<string, [number, number]>();
  constructor(
    private readonly rate: number,
    private readonly burst: number,
    private readonly clock: () => number = () => performance.now() / 1000,
  ) {}
  allow(key: string): boolean {
    const now = this.clock();
    const [tokens, last] = this.buckets.get(key) ?? [this.burst, now];
    const fresh = Math.min(this.burst, tokens + (now - last) * this.rate);
    if (fresh < 1) {
      this.buckets.set(key, [fresh, now]);
      return false;
    }
    this.buckets.set(key, [fresh - 1, now]);
    return true;
  }
}

export interface ServiceDeps {
  roomId: () => string;
  executor: Executor;
  role: (deviceId: string) => Role;
  /** The name the owner gave, for a guest who needs to ask; "" when there is none. */
  ownerName?: () => string;
  setRole: (deviceId: string, role: Role) => Promise<void>;
  /** What a phone wants to be called; the name it got ("Nick 2" when there is a Nick). */
  setName: (deviceId: string, name: string) => Promise<string>;
  removePhone: (deviceId: string) => Promise<void>;
  licence: { allows(): boolean; refusal(): string };
  buy: () => Promise<string>;
  inviteCode: () => Promise<[string, number] | null>;
  /** The relay can address one phone (relay.info "unicast"). */
  unicast: () => boolean;
  onlineDevices: () => DevicePresence[];
  input: {
    enabled: () => Promise<boolean>;
    pointer(p: { dx?: number; dy?: number; scroll?: number; action?: string | null }): Promise<void>;
    key(name: string, mods: string[]): Promise<boolean>;
    text(text: string): Promise<void>;
  };
  slider: (action: "volume_set" | "seek_to", value: number) => Promise<Outcome>;
  /** The phone's tab list: show or close one of the TV window's tabs. */
  tab: (action: "tab_activate" | "tab_close" | "tab_reopen", id: number) => Promise<Outcome>;
  /** The TV's button gallery (owners add and remove; every phone sees it in the room state). */
  shared: {
    share(drafts: Draft[], from: string): Promise<Outcome>;
    remove(id: string): Promise<Outcome>;
  };
  snapshot: () => Record<string, unknown>;
  /** Send to every phone (results the whole room sees, like the desktop app). */
  publish: (msg: Envelope) => void;
  onActivity?: () => void;
  /** What rings: a bare "stop" is about that. */
  bells: () => Bells;
}

/** A relay device id: what "to" may hold (contracts.py). */
const PHONE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const SLIDERS = new Set(["volume_set", "seek_to"]);

const STOPPED: Outcome = { ok: false, message: "Stopped" };

/** Control and direction marks; not the joiner emoji are made with, nor signs too new to be known here. */
const UNWRITTEN = /[\p{Cc}\p{Cs}\p{Co}\p{Zl}\p{Zp}]|(?!\u200d)\p{Cf}/u;

export class AgentService {
  private readonly buttons = new TokenBucket(4, 12);
  private readonly sliders = new TokenBucket(12, 30);
  private readonly pointer = new TokenBucket(60, 150);
  private queue: Promise<void> = Promise.resolve();
  /** The command at work now, for Stop to end. */
  /** Counts "Stop everything": what was waiting at the time is dropped, not done afterwards. */
  private stops = 0;
  /** What each phone was just asked. */
  private readonly asked = new Map<string, { question: string; choices: string[]; at: number }>();
  private running: AbortController | null = null;
  private shopOpened = -Infinity;
  /** phone -> its keys and text, and the clock that runs while an earlier one is missing */
  private readonly typing = new Map<string, { line: TypingOrder<Envelope>; wait: ReturnType<typeof setTimeout> | null }>();

  constructor(private readonly deps: ServiceDeps) {}

  private error(code: string, message: string, replyTo: string | null, retryable = false): Envelope {
    return envelope("error", this.deps.roomId(), { code, message, retryable }, { replyTo });
  }

  private ack(commandId: string, replyTo: string): Envelope {
    return envelope("cmd.ack", this.deps.roomId(), { command_id: commandId, status: "accepted" }, { replyTo });
  }

  private result(from: string, commandId: string, outcome: Outcome, started: number, heard = "", to?: string): Envelope {
    const payload = {
      command_id: commandId,
      ok: outcome.ok,
      message: outcome.message,
      tier_used: outcome.ok ? "dom" : "none",
      latency_ms: Math.round(performance.now() - started),
      heard: heard.slice(0, 500),
      detail: (outcome.detail ?? "").slice(0, 400),
      by: from.slice(0, 64),
      ...(outcome.suggest ? { suggest: outcome.suggest } : {}),
      ...(outcome.ask ? { ask: outcome.ask } : {}),
    };
    return envelope("cmd.result", this.deps.roomId(), payload, to ? { to } : {});
  }

  /** Replies to send straight back; results arrive later through publish(). */
  async handle(msg: Envelope, from: string): Promise<Envelope[]> {
    const replies = await this.dispatch(msg, from);
    // an error is for the phone that asked, not its friends
    return replies.map((r) => (r.type === "error" && PHONE_ID.test(from) ? { ...r, to: from } : r));
  }

  private async dispatch(msg: Envelope, from: string): Promise<Envelope[]> {
    this.deps.onActivity?.();
    const p = msg.payload as Record<string, unknown>;
    switch (msg.type) {
      case "state.sync":
        return [envelope("state.snapshot", this.deps.roomId(), this.deps.snapshot(), { replyTo: msg.id })];
      case "cmd.button":
        return this.button(msg, from, p);
      case "cmd.text":
        return this.text(msg, from, p);
      case "input.pointer":
        return this.inputMsg(msg, from, p);
      case "input.key":
      case "input.text":
        return this.typed(msg, from, p);
      case "audio.begin":
        return [
          this.error(
            "needs_app",
            "Voice needs the Armrest app on the computer. Use your phone keyboard's microphone instead: it types what you say.",
            msg.id,
          ),
        ];
      case "audio.chunk":
      case "audio.end":
        return [];
      default:
        return [this.error("forbidden_type", `${msg.type} is not accepted`, msg.id)];
    }
  }

  private async button(msg: Envelope, from: string, p: Record<string, unknown>): Promise<Envelope[]> {
    const commandId = String(p["command_id"] ?? "");
    const action = String(p["action"] ?? "") as QuickAction;
    const args = (p["args"] ?? {}) as Record<string, string | number | boolean>;
    if (action === "invite") return this.invite(commandId, from, msg.id);
    if (action === "buy") {
      // any phone may ask, so tapping on opens no second page
      const again = performance.now() - this.shopOpened < SHOP_AGAIN_MS;
      if (!again) this.shopOpened = performance.now();
      const message = again ? "The shop page is already open on the TV." : await this.deps.buy();
      return [this.result(from, commandId, { ok: true, message }, performance.now())];
    }
    if (action === "phone_remove") return this.removePhone(msg, from, commandId, String(args["device_id"] ?? ""));
    if (!this.deps.licence.allows()) return [this.error("trial_ended", this.deps.licence.refusal(), msg.id)];
    if (SLIDERS.has(action)) {
      if (!this.sliders.allow(from)) return [this.error("rate_limited", "Slow down", msg.id, true)];
      const value = Number(action === "volume_set" ? args["level"] : args["position_s"]);
      if (!Number.isFinite(value)) return [this.error("bad_message", "A number is needed", msg.id)];
      const out = await this.deps.slider(action as "volume_set" | "seek_to", value);
      return out.ok ? [] : [this.error(action === "seek_to" ? "seek_failed" : "volume_failed", out.message, msg.id)];
    }
    if (action === "set_name") return this.setName(msg, from, commandId, args);
    if (action === "set_role") return this.setRole(msg, from, commandId, args);
    if (action === "buttons_share" || action === "button_unshare") {
      // owners only: a guest must not slip a button named "Pause" that does something else onto
      // the other phones
      if (this.deps.role(from) === "guest") return [this.error("guest", "Only the TV owner's phones can share buttons.", msg.id)];
      if (!this.buttons.allow(from)) return [this.error("rate_limited", "Slow down", msg.id, true)];
      const started = performance.now();
      let out: Outcome;
      if (action === "button_unshare") {
        const id = String(args["button_id"] ?? "");
        if (!SHARED_ID.test(id)) return [this.error("bad_message", "A button id is needed", msg.id)];
        out = await this.deps.shared.remove(id);
      } else {
        const drafts = parseDrafts(args["buttons"]);
        if (!drafts) return [this.error("bad_message", "Those buttons can't be shared", msg.id)];
        out = await this.deps.shared.share(drafts, from);
      }
      this.deps.publish(this.result(from, commandId, out, started));
      return [];
    }
    if (action === "tab_activate" || action === "tab_close" || action === "tab_reopen") {
      if (!this.sliders.allow(from)) return [this.error("rate_limited", "Slow down", msg.id, true)];
      const id = String(args["tab_id"] ?? "");
      if (!/^\d{1,12}$/.test(id)) return [this.error("bad_message", "A tab id is needed", msg.id)];
      const started = performance.now();
      const out = await this.deps.tab(action, Number(id)).catch((): Outcome => ({ ok: false, message: "That didn't work. Try again." }));
      this.deps.publish(this.result(from, commandId, out, started));
      return [];
    }
    if (!this.buttons.allow(from)) return [this.error("rate_limited", "Slow down", msg.id, true)];
    let plan: Plan;
    try {
      plan = planButton(action, args);
    } catch {
      return [this.error("bad_message", "Unknown button", msg.id)];
    }
    // Stop does not wait its turn behind a page that hangs, like on the PC
    return this.enqueue(msg, from, commandId, plan, "", action === "panic");
  }

  private async text(msg: Envelope, from: string, p: Record<string, unknown>): Promise<Envelope[]> {
    const commandId = String(p["command_id"] ?? "");
    const said = String(p["text"] ?? "").slice(0, 500);
    if (!this.deps.licence.allows()) return [this.error("trial_ended", this.deps.licence.refusal(), msg.id)];
    if (!this.buttons.allow(from)) return [this.error("rate_limited", "Slow down", msg.id, true)];
    const asked = this.asked.get(from);
    const answer = asked && performance.now() - asked.at < ANSWER_WITHIN_MS ? planAnswer(asked.question, asked.choices, said) : null;
    const plan = planMoment(said, this.deps.bells()) ?? answer ?? planText(said) ?? planWithoutAi(said);
    if (!plan) {
      const typing = /^(?:type|write) \S/i.test(normalize(said)); // no words for YouTube, and not for guests
      if (typing && this.deps.role(from) === "guest") return [this.error("guest", this.refusal(), msg.id)];
      const offer = typing || /\b(?:timers?|alarms?|remind)\b/i.test(said) ? undefined : searchOffer(said);
      const outcome: Outcome = typing ? { ok: false, message: "To type on the TV, open Keys on your phone and tap “Tap here to type on the TV”." } : {
        ok: false,
        message: "I know the simple phrases here: ask \"what can you do?\" to see some. Get the Armrest app on the computer for the full assistant.",
        detail: "needs_app",
        ...(offer ? { suggest: offer } : {}),
      };
      return [this.ack(commandId, msg.id), this.result(from, commandId, outcome, performance.now(), said)];
    }
    return this.enqueue(msg, from, commandId, plan, said);
  }

  private refusal(): string {
    const owner = this.deps.ownerName?.();
    return owner ? `Guests can't do that. Ask ${owner}.` : GUEST_REFUSAL;
  }

  private enqueue(msg: Envelope, from: string, commandId: string, plan: Plan, heard: string, urgent = false): Envelope[] {
    if (this.deps.role(from) === "guest") {
      const why = guestRefusal(plan.steps);
      if (why) return [this.error("guest", why === GUEST_REFUSAL ? this.refusal() : why, msg.id)];
    }
    this.asked.delete(from); // answered, or something else was wanted
    const started = performance.now();
    const round = this.stops;
    const run = async () => {
      if (!urgent && round !== this.stops) {
        this.deps.publish(this.result(from, commandId, STOPPED, started, heard)); // Stop came while it waited
        return;
      }
      const stop = new AbortController();
      if (!urgent) this.running = stop;
      let outcome: Outcome;
      try {
        // one page that never answers must not hold up every later command
        outcome = await within(COMMAND_LIMIT_MS, () => this.deps.executor.run(plan, from, stop.signal), stop.signal);
      } catch (err) {
        outcome = describeFailure(err);
      } finally {
        stop.abort(); // given up on: it must not go on and act later
        if (this.running === stop) this.running = null;
      }
      if (outcome.ask) this.asked.set(from, { question: outcome.ask.question ?? "", choices: outcome.ask.choices ?? [], at: performance.now() });
      this.deps.publish(this.result(from, commandId, outcome, started, heard));
    };
    if (urgent) {
      this.stops++;
      this.running?.abort();
      void run();
    } else {
      this.queue = this.queue.then(run);
    }
    return [this.ack(commandId, msg.id)];
  }

  /** An owner's phone makes another an owner or a guest (never itself, by a slip of the thumb). */
  private async setRole(msg: Envelope, from: string, commandId: string, args: Record<string, string | number | boolean>): Promise<Envelope[]> {
    if (this.deps.role(from) === "guest") return [this.error("guest", "Only the TV owner's phones can do that.", msg.id)];
    if (!this.buttons.allow(from)) return [this.error("rate_limited", "Slow down", msg.id, true)];
    const role = args["role"];
    if (role !== "owner" && role !== "guest") return [this.error("bad_message", "A role is needed", msg.id)];
    const other = this.deps.onlineDevices().find((d) => d.device_id === args["device_id"]);
    const started = performance.now();
    if (!other || other.device_id === from) {
      return [this.result(from, commandId, { ok: false, message: "That phone isn't connected to this TV any more" }, started)];
    }
    await this.deps.setRole(other.device_id, role);
    return [this.result(from, commandId, { ok: true, message: `${other.name} is now ${role === "owner" ? "an owner" : "a guest"}` }, started)];
  }

  /** Any phone names itself, never another. */
  private async setName(msg: Envelope, from: string, commandId: string, args: Record<string, string | number | boolean>): Promise<Envelope[]> {
    if (!this.buttons.allow(from)) return [this.error("rate_limited", "Slow down", msg.id, true)];
    const name = args["name"];
    if (typeof name !== "string" || name.length > 40 || UNWRITTEN.test(name)) return [this.error("bad_message", "A name is needed", msg.id)];
    if (!this.deps.onlineDevices().some((d) => d.device_id === from)) return [this.error("not_a_phone", "Only a paired phone has a name here.", msg.id)];
    const started = performance.now();
    const label = await this.deps.setName(from, name.trim().replace(/\s+/g, " "));
    return [this.result(from, commandId, { ok: true, message: `You're ${label} here now` }, started, "", PHONE_ID.test(from) ? from : undefined)];
  }

  /** A phone that forgets this TV takes itself off the list; an owner's phone can take off any other. */
  private async removePhone(msg: Envelope, from: string, commandId: string, leaving: string): Promise<Envelope[]> {
    if (leaving !== from && this.deps.role(from) === "guest") return [this.error("guest", "Only the TV owner's phones can do that.", msg.id)];
    if (!this.buttons.allow(from)) return [this.error("rate_limited", "Slow down", msg.id, true)];
    const started = performance.now();
    const phone = this.deps.onlineDevices().find((d) => d.device_id === leaving);
    if (!phone) return [this.result(from, commandId, { ok: true, message: "That phone is already gone" }, started)];
    await this.deps.removePhone(leaving);
    return [this.result(from, commandId, { ok: true, message: `${phone.name} removed` }, started)];
  }

  private async invite(commandId: string, from: string, asked: string): Promise<Envelope[]> {
    if (this.deps.role(from) === "guest") return [this.error("guest", "Only the TV owner's phones can invite someone.", asked)];
    if (!this.buttons.allow(from)) return [this.error("rate_limited", "Slow down", asked, true)];
    const guestOnline = this.deps.onlineDevices().some((d) => d.online && this.deps.role(d.device_id) === "guest");
    if (guestOnline && !this.deps.unicast()) {
      return [this.error("guest_present", "A guest phone is connected, so the code can't be sent to this phone. Show the QR on the TV instead.", asked)];
    }
    const got = await this.deps.inviteCode();
    if (!got) return [this.result(from, commandId, { ok: false, message: "Getting a code, one moment..." }, performance.now())];
    const [code, expires] = got;
    const reply = this.result(from, commandId, { ok: true, message: "Invite ready" }, performance.now(), "", PHONE_ID.test(from) ? from : undefined);
    (reply.payload as Record<string, unknown>)["invite"] = { code, expires_s: Math.min(900, expires) };
    (reply.payload as Record<string, unknown>)["tier_used"] = "os";
    return [reply];
  }

  /** Keys and text in the order they were typed, however the relay delivered them. */
  private async typed(msg: Envelope, from: string, p: Record<string, unknown>): Promise<Envelope[]> {
    const { run, seq } = p;
    if (typeof run !== "string" || typeof seq !== "number") return this.inputMsg(msg, from, p); // an older phone app
    const mine = this.typing.get(from) ?? { line: new TypingOrder<Envelope>(), wait: null };
    this.typing.set(from, mine);
    const due = mine.line.arrive(run, seq, msg);
    if (!mine.line.waiting) {
      if (mine.wait !== null) clearTimeout(mine.wait);
      mine.wait = null;
    } else if (mine.wait === null) {
      mine.wait = setTimeout(() => {
        mine.wait = null; // that key was lost: type the rest anyway
        void this.typeAll(mine.line.giveUp(), from).then((replies) => replies.forEach((r) => this.deps.publish(PHONE_ID.test(from) ? { ...r, to: from } : r)));
      }, TYPING_WAIT_MS);
    }
    return this.typeAll(due, from);
  }

  private async typeAll(due: Envelope[], from: string): Promise<Envelope[]> {
    const replies = due.map((m) => this.inputMsg(m, from, m.payload as Record<string, unknown>)); // started in order: input.ts runs one at a time
    return (await Promise.all(replies)).flat();
  }

  private async inputMsg(msg: Envelope, from: string, p: Record<string, unknown>): Promise<Envelope[]> {
    if (this.deps.role(from) === "guest") return [this.error("guest", "Guests can't use the touchpad or keyboard.", msg.id)];
    if (!(await this.deps.input.enabled())) {
      return [this.error("input_disabled", 'Turn on "Typing and clicks" in Armrest on the TV to use the touchpad there.', msg.id)];
    }
    // letting go of the mouse button always gets through: refused, everything would be dragged
    const letsGo = msg.type === "input.pointer" && p["action"] === "drag_end";
    if (!this.pointer.allow(from) && !letsGo) return [this.error("rate_limited", "Slow down", msg.id, true)];
    try {
      if (msg.type === "input.pointer") {
        await this.deps.input.pointer({
          dx: Number(p["dx"] ?? 0),
          dy: Number(p["dy"] ?? 0),
          scroll: Number(p["scroll"] ?? 0),
          action: (p["action"] as string | null | undefined) ?? null,
        });
      } else if (msg.type === "input.key") {
        const mods = Array.isArray(p["mods"]) ? (p["mods"] as string[]) : [];
        if (!(await this.deps.input.key(String(p["key"] ?? ""), mods))) return [this.error("key_refused", "That key can't be sent from the phone.", msg.id)];
      } else {
        await this.deps.input.text(String(p["text"] ?? ""));
      }
    } catch (err) {
      return [this.error("input_failed", describeFailure(err).message, msg.id)];
    }
    return [];
  }
}

/** A thrown error as something a person can act on. */
export function describeFailure(err: unknown): Outcome {
  const reason = err instanceof Error ? ((err as { reason?: string }).reason ?? err.message) : String(err);
  if (reason === "no_access") return { ok: false, message: "Armrest can't reach web pages yet. On the TV, open Armrest and choose Allow.", detail: "no_access" };
  if (reason === "restricted") return { ok: false, message: "Open a web page on the TV first: browsers don't let extensions control their own pages.", detail: "restricted" };
  if (reason === "no_tab") return { ok: false, message: "Open a browser window on the TV first.", detail: "no_tab" };
  if (reason === "page_busy") return { ok: false, message: "That page on the TV isn't answering. Try another tab.", detail: "page_busy" };
  if (reason === "stopped") return { ok: false, message: "Stopped" };
  if (reason === "no_box") return { ok: false, message: "Tap a text box on the TV first, then type.", detail: "no_box" };
  if (reason === "input_off") return { ok: false, message: 'Turn on "Typing and clicks" in Armrest on the TV.', detail: "input_off" };
  if (/Cannot access|cannot be scripted|Missing host permission/i.test(reason)) return { ok: false, message: "Armrest isn't allowed on this page.", detail: "no_access" };
  if (/Another debugger is already attached/i.test(reason)) return { ok: false, message: "The browser's developer tools are using this tab. Close them and try again.", detail: "debugger_busy" };
  return { ok: false, message: "That didn't work on this page.", detail: reason.slice(0, 200) };
}
