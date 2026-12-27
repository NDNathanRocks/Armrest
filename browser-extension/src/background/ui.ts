/** Messages between the extension's pages (setup, popup, TV) and its service worker. */
import type { DevicePresence } from "../protocol";
import type { Licence } from "./licence";
import type { RelayStatus } from "./relay";
import type { Role } from "./service";

export interface UiStatus {
  version: string;
  relayConfigured: boolean;
  relay: RelayStatus;
  pairingUrl: string;
  /** "K7QM-4XPA" once the relay knows it; null before. */
  code: string | null;
  devices: DevicePresence[];
  /** False until the relay has said which phones there are. */
  devicesKnown: boolean;
  pageAccess: boolean;
  pageInput: boolean;
  crashReports: boolean;
  licence: Licence;
  appUrl: string;
}

export type UiRequest =
  | { do: "status" }
  | { do: "role"; id: string; role: Role }
  | { do: "revoke"; id: string }
  | { do: "reset-qr" }
  | { do: "forget" }
  | { do: "crash"; on: boolean }
  | { do: "input"; on: boolean }
  | { do: "key"; key: string }
  | { do: "show-qr" };
