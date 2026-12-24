import { useState } from "react";
import { Icon } from "./Icon";

const KEY = "cj.guestWelcome.v1";

function seenRooms(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((r): r is string => typeof r === "string") : [];
  } catch {
    return [];
  }
}

/** A friend's first minute: what this phone may do here, once for each TV. */
export function GuestWelcome({ roomId }: { roomId: string }) {
  const [seen, setSeen] = useState(() => seenRooms().includes(roomId));
  if (seen) return null;
  return (
    <aside className="card-surface rise flex items-center gap-3 rounded-card p-3 pl-4" aria-labelledby="guest-h">
      <span className="flex-none text-accent" aria-hidden>
        <Icon name="lamp" size={26} />
      </span>
      <div className="min-w-0 flex-1">
        <h2 id="guest-h" className="text-base font-semibold">
          You're a guest here
        </h2>
        <p className="text-sm text-muted">Play, pause, turn it up, or say what to watch. The TV's owner keeps the touchpad and the settings.</p>
      </div>
      <button
        type="button"
        onClick={() => {
          setSeen(true);
          try {
            localStorage.setItem(KEY, JSON.stringify([...seenRooms(), roomId]));
          } catch {
            /* private mode: it shows again next visit */
          }
        }}
        className="press keycap min-h-11 flex-none px-4 text-sm font-semibold"
      >
        Got it
      </button>
    </aside>
  );
}
