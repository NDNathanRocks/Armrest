import { selectPcOnline, type RoomView } from "../state/roomReducer";
import type { Transport } from "../utils/config";

export interface BadgeInfo {
  label: string;
  tone: "good" | "warn" | "bad";
}

export function badgeInfo(view: RoomView, transport: Transport, phoneOffline = false): BadgeInfo {
  if (phoneOffline && view.connection !== "online" && view.connection !== "idle") return { label: "Phone is offline", tone: "bad" };
  switch (view.connection) {
    case "idle":
      return { label: "Not paired", tone: "warn" };
    case "connecting":
      return { label: "Connecting…", tone: "warn" };
    case "offline":
      return { label: "Reconnecting…", tone: "warn" };
    case "unreachable":
      return { label: "Can't connect", tone: "bad" };
    case "rejected":
      return { label: "Re-pair needed", tone: "bad" };
    case "online":
      if (view.relayPcOnline === null && !view.hasSnapshot) return { label: "Connecting…", tone: "warn" }; // it has not said yet
      if (!selectPcOnline(view)) return { label: "PC offline", tone: "bad" };
      return { label: transport === "lan" ? "Connected · Wi-Fi" : "Connected", tone: "good" };
  }
}

const TONES = {
  good: "text-fg-2",
  warn: "text-warn",
  bad: "text-bad",
} as const;

/** `brief`: a small phone on its side has room for the light only (its words are still read out). */
export function ConnectionBadge({
  view,
  transport,
  brief = false,
  phoneOffline = false,
  nudge = 0,
}: {
  view: RoomView;
  transport: Transport;
  brief?: boolean;
  /** The phone itself says it has no network. */
  phoneOffline?: boolean;
  /** Counts presses on keys that cannot work now: each one points here, to why. */
  nudge?: number;
}) {
  const { label, tone } = badgeInfo(view, transport, phoneOffline);
  return (
    <span
      role="status"
      aria-label={`Connection: ${label}`}
      className={`inline-flex items-center gap-1.5 whitespace-nowrap text-sm font-medium ${TONES[tone]}`}
    >
      <span key={nudge} className={`inline-flex items-center gap-1.5 ${nudge && tone !== "good" ? "shake" : ""}`}>
        <span className={`h-2 w-2 rounded-full ${tone === "good" ? "bg-good" : tone === "warn" ? "bg-warn breathe" : "bg-bad"}`} />
        <span className={brief ? "short:hidden" : undefined}>{label}</span>
      </span>
    </span>
  );
}
