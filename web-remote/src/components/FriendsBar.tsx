import type { DevicePresence } from "../protocol";
import { Icon } from "./Icon";

/** The first thing a reader sees as one letter: an emoji family is one, not half of a code pair. */
function firstLetter(word: string): string {
  if (typeof Intl.Segmenter !== "function") return Array.from(word)[0] ?? "";
  for (const { segment } of new Intl.Segmenter().segment(word)) return segment;
  return "";
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const first = firstLetter(parts[0] ?? "?");
  const second = parts.length > 1 ? firstLetter(parts[parts.length - 1] ?? "") : "";
  return (first + second).toUpperCase();
}

export function FriendsBar({
  devices,
  selfId,
  onInvite,
}: {
  devices: DevicePresence[];
  selfId: string | null;
  /** Show "Invite" (an owner's phone, PC 0.8.0+): opens the invite QR on this phone. */
  onInvite?: () => void;
}) {
  const online = devices.filter((d) => d.online);
  if (devices.length === 0 && !onInvite) return null;
  return (
    <section aria-label="Connected friends" className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h2 className="heading">
          Connected · {online.length}
        </h2>
        {onInvite && (
          <button
            type="button"
            onClick={onInvite}
            className="press keycap min-h-11 gap-1.5 px-4 text-sm font-semibold"
          >
            <Icon name="plus" size={16} />
            Invite a friend
          </button>
        )}
      </div>
      <ul className="flex flex-wrap gap-2">
        {devices.map((d) => (
          <li
            key={d.device_id}
            className={`flex max-w-full items-center gap-2 rounded-full py-1 pl-1 pr-3 text-sm ring-1 ${
              d.online ? "bg-surface text-fg ring-line" : "bg-surface text-muted ring-line"
            }`}
          >
            <span className="relative flex h-7 w-7 flex-none items-center justify-center rounded-full bg-key-2 text-xs font-semibold" aria-hidden>
              {initials(d.name)}
              <span className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-line ${d.online ? "bg-good" : "bg-muted"}`} />
            </span>
            <span className="min-w-0 truncate" title={d.name}>
              {d.name}
              {d.device_id === selfId && <span className="ml-1 text-xs text-muted">(you)</span>}
            </span>
            <span className="sr-only">{d.online ? "online" : "offline"}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
