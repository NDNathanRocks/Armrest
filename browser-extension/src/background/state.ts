/**
 * The TV state every phone mirrors: a full snapshot on request (state.sync), then patches that
 * carry only what changed plus the new rev, exactly as the desktop app's StateStore does.
 */
import type { RoomState } from "../protocol";

export type StateFields = Partial<Omit<RoomState, "rev">>;

export function emptyState(): RoomState {
  return {
    pc_online: true,
    mode: "cloud",
    now_playing: null,
    volume: 100,
    muted: false,
    timers: [],
    ringing: [],
    queue_depth: 0,
    driver: null,
    devices: [],
    daemon_version: __VERSION__,
    update_available: null,
    remote_input: true,
    voice: { enabled: false, style: "jarvis", voice: "british_male", buttons: false, engine: "none" },
    browser: { adblock: false },
    bookmarks: [],
    license: null,
    agent: null,
    rev: 0,
  };
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export class StateStore {
  private state: RoomState = emptyState();
  constructor(private readonly onPatch: (patch: Record<string, unknown>) => void) {}

  get current(): RoomState {
    return this.state;
  }

  snapshot(): RoomState {
    return structuredClone(this.state);
  }

  /** Change some fields; returns true (and sends a patch) when anything really changed. */
  update(fields: StateFields): boolean {
    const changed: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(fields)) {
      if (value === undefined) continue;
      if (!same((this.state as unknown as Record<string, unknown>)[key], value)) changed[key] = value;
    }
    if (!Object.keys(changed).length) return false;
    const rev = (this.state.rev ?? 0) + 1;
    this.state = { ...this.state, ...structuredClone(changed), rev } as RoomState;
    this.onPatch({ ...changed, rev });
    return true;
  }
}
