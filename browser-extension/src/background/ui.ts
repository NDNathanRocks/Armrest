/** Messages between the extension's pages (setup, popup, TV) and its service worker. */
import type { DevicePresence } from "../protocol";
import type { RelayStatus } from "./relay";
import type { Role } from "./service";

export interface UiStatus {
  version: string;
  relayConfigured: boolean;
  relay: RelayStatus;
  /** Connect was pressed and somebody may still use it (session.ts); false: it rests. */
  awake: boolean;
  /** The relay said today's free limit is used up. */
  limited: boolean;
  pairingUrl: string;
  /** "K7QM-4XPA" once the relay knows it; null before. */
  code: string | null;
  devices: DevicePresence[];
  /** A phone has paired with this browser before (known while it rests, too). */
  paired: boolean;
  /** False until the relay has said which phones there are. */
  devicesKnown: boolean;
  pageAccess: boolean;
  pageInput: boolean;
  crashReports: boolean;
  appUrl: string;
}

export type UiRequest =
  | { do: "status" }
  | { do: "connect" }
  | { do: "rest" }
  | { do: "role"; id: string; role: Role }
  | { do: "revoke"; id: string }
  | { do: "reset-qr" }
  | { do: "forget" }
  | { do: "crash"; on: boolean }
  | { do: "input"; on: boolean }
  | { do: "show-qr" };
