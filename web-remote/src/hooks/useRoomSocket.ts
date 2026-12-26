import { useEffect, useMemo, useReducer, useRef } from "react";
import {
  RoomConnection,
  browserSocketFactory,
  type PairParams,
  type SocketLike,
} from "../connection/roomConnection";
import { uuid, type Modifier, type PointerAction, type QuickAction } from "../protocol";
import { initialView, roomReducer, type RoomView } from "../state/roomReducer";
import type { Recording } from "../utils/audioRecorder";
import type { Endpoint } from "../utils/config";
import { loadMyName } from "../utils/myName";
import { browserPairingStorage, guessDeviceName, type Pairing, type PairingStorage } from "../utils/storage";

/** The PC's own hard ceiling per command is 25 s; allow slack for slow networks. */
export const PENDING_MAX_AGE_MS = 45_000;

export interface RoomSocketOptions {
  endpoint: Endpoint;
  pairParams: PairParams | null;
  known?: (roomId: string) => Pairing | null;
  onPaired?: (pairing: Pairing) => void;
  onRestored?: (pairing: Pairing) => void;
  onUnpaired?: (removedFrom?: string) => void;
  storage?: PairingStorage;
  createSocket?: (url: string) => SocketLike;
  deviceName?: string;
}

export interface RoomActions {
  sendButton(action: QuickAction, args?: Record<string, string | number | boolean>, undoTab?: string | { say: string }, boxed?: boolean): boolean;
  /** Ask the PC for a pairing code to show a friend (answer: view.invite). */
  requestInvite(): boolean;
  closeInvite(): void;
  /** A QR read by the in-app scanner: pair with that TV (another TV is added to the list). */
  pairWith(params: PairParams): void;
  /** The short code typed from under the TV's QR. */
  pairWithCode(code: string): void;
  sendSlider(action: "volume_set" | "seek_to", value: number): boolean;
  sendText(text: string): boolean;
  sendAudio(recording: Recording): boolean;
  sendPointer(p: { dx?: number; dy?: number; scroll?: number; action?: PointerAction }): boolean;
  sendKey(key: string, mods?: Modifier[]): boolean;
  sendTyped(text: string): boolean;
  unpair(): Promise<void>;
  /** The saved pairing changed (another TV picked): reconnect to it without reloading the page. */
  reconnect(): Promise<void>;
  /** Try to reach the TV now. */
  retry(): void;
  dismiss(toastId: string): void;
  dismissAsk(): void;
  /** ``news``: about this phone itself, so it stays while friends press on. */
  /** ``news``: about this phone, it stays longer. ``log``: also in the activity log. */
  /** Somebody new is here. */
  /** A friend came, or (``text``) is called something else now. */
  welcomeFriend(name: string, id: string, text?: string): void;
  /** "box": the answer to words typed here. ``more``: a bell's words for five minutes more. */
  /** ``extra.topic``: takes the place of the last one about the same thing. */
  notify(text: string, news?: boolean | "bell" | "box", log?: boolean, extra?: { timer?: string; more?: string; told?: boolean; topic?: string }): void;
  clearLog(): void;
}

export function useRoomSocket(options: RoomSocketOptions): { view: RoomView; actions: RoomActions } {
  const [view, dispatch] = useReducer(roomReducer, initialView);
  const connection = useRef<RoomConnection | null>(null);
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options; // read by the long-lived connection's callbacks
  });

  useEffect(() => {
    const conn = new RoomConnection({
      endpoint: latest.current.endpoint,
      storage: latest.current.storage ?? browserPairingStorage,
      dispatch,
      createSocket: latest.current.createSocket ?? browserSocketFactory,
      get deviceName() {
        return latest.current.deviceName ?? (loadMyName() || guessDeviceName());
      },
      known: (roomId) => latest.current.known?.(roomId) ?? null,
      onPaired: (p) => latest.current.onPaired?.(p),
      onRestored: (p) => latest.current.onRestored?.(p),
      onUnpaired: (removedFrom) => latest.current.onUnpaired?.(removedFrom),
    });
    connection.current = conn;
    void conn.start(latest.current.pairParams);
    const wake = () => {
      if (document.visibilityState === "visible") conn.onVisible();
    };
    const online = () => conn.onOnline();
    document.addEventListener("visibilitychange", wake);
    const offline = () => conn.onOffline();
    window.addEventListener("online", online);
    window.addEventListener("offline", offline);
    window.addEventListener("pageshow", wake);
    return () => {
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", online);
      window.removeEventListener("offline", offline);
      window.removeEventListener("pageshow", wake);
      conn.stop();
      connection.current = null;
    };
  }, []);

  const hasPending = Object.keys(view.pending).length > 0;
  useEffect(() => {
    if (!hasPending) return;
    const id = setInterval(() => dispatch({ type: "expire", now: Date.now(), maxAgeMs: PENDING_MAX_AGE_MS }), 5000);
    return () => clearInterval(id);
  }, [hasPending]);

  useEffect(() => {
    if (view.needsSync) {
      connection.current?.requestSync(); // a revision gap means we missed a patch
      dispatch({ type: "synced" });
    }
  }, [view.needsSync]);

  const actions = useMemo<RoomActions>(
    () => ({
      sendButton: (a, args, undoTab, boxed) => connection.current?.sendButton(a, args, undoTab, boxed) ?? false,
      requestInvite: () => connection.current?.requestInvite() ?? false,
      closeInvite: () => dispatch({ type: "invite_closed" }),
      pairWith: (params) => void connection.current?.start(params),
      pairWithCode: (code) => connection.current?.startWithCode(code),
      sendSlider: (a, v) => connection.current?.sendSlider(a, v) ?? false,
      sendText: (t) => connection.current?.sendText(t) ?? false,
      sendAudio: (r) => connection.current?.sendAudio(r) ?? false,
      sendPointer: (p) => connection.current?.sendPointer(p) ?? false,
      sendKey: (k, m) => connection.current?.sendKey(k, m) ?? false,
      sendTyped: (t) => connection.current?.sendTyped(t) ?? false,
      unpair: async () => {
        await connection.current?.unpair();
      },
      reconnect: async () => {
        await connection.current?.restart();
      },
      retry: () => connection.current?.retry(),
      dismiss: (id) => dispatch({ type: "dismiss", id }),
      dismissAsk: () => dispatch({ type: "dismiss_ask" }),
      welcomeFriend: (name, friendId, text = `${name} joined`) => dispatch({ type: "toast", toast: { id: uuid(), kind: "info", text, mine: true, friend: name, friendId } }),
      notify: (text, news, log, extra) => dispatch({ type: "toast", ...(log ? { at: Date.now() } : {}), toast: { id: uuid(), kind: "info", text, mine: true, ...(news === "box" ? { typed: true } : news ? { news: true } : {}), ...(news === "bell" ? { bell: true } : {}), ...extra } }),
      clearLog: () => dispatch({ type: "clear_log" }),
    }),
    [],
  );
  return { view, actions };
}
