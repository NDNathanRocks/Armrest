/**
 * The wire contract (contracts.gen.ts, generated from pc-daemon/contracts.py) and envelope
 * helpers. The extension is an agent: it speaks to the relay exactly as the desktop app does.
 */
import type * as C from "./contracts.gen";

export const PROTOCOL_VERSION = 1 as const;
export type QuickAction = C.Action;
export type RoomState = C.RoomState;
export type Capability = NonNullable<C.AgentInfo["capabilities"]>[number];
export type { AgentInfo, Bookmark, DevicePresence, NowPlaying, TimerInfo } from "./contracts.gen";

export interface Envelope<P = unknown> {
  v: typeof PROTOCOL_VERSION;
  type: string;
  id: string;
  ts: number;
  room_id: string;
  from: string;
  reply_to: string | null;
  to?: string | null;
  payload: P;
}

export const newId = (): string => crypto.randomUUID();

export function envelope<P>(type: string, roomId: string, payload: P, extra: { replyTo?: string | null; to?: string } = {}): Envelope<P> {
  return {
    v: PROTOCOL_VERSION,
    type,
    id: newId(),
    ts: Date.now() / 1000,
    room_id: roomId,
    from: "pc",
    reply_to: extra.replyTo ?? null,
    ...(extra.to ? { to: extra.to } : {}),
    payload,
  };
}

/** A frame from the relay, or null when it is not one of ours. */
export function parseEnvelope(raw: unknown): Envelope | null {
  if (typeof raw !== "string" || raw.length > 64 * 1024) return null;
  try {
    const msg = JSON.parse(raw) as Partial<Envelope>;
    if (msg.v !== PROTOCOL_VERSION || typeof msg.type !== "string" || typeof msg.id !== "string") return null;
    if (typeof msg.payload !== "object" || msg.payload === null) return null;
    return msg as Envelope;
  } catch {
    return null;
  }
}

/** The phone types the relay forwards to an agent (contracts.PHONE_TO_SERVER_TYPES minus pairing). */
export const FROM_PHONES = new Set(["cmd.button", "cmd.text", "input.pointer", "input.key", "input.text", "audio.begin", "audio.chunk", "audio.end", "state.sync"]);
