import { Fragment, useEffect, useRef, useState } from "react";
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

/** Phones that are not here now, before "Show more". */
const AWAY_SHOWN = 3;

interface Props {
  devices: DevicePresence[];
  selfId: string | null;
  /** Show "Invite" (an owner's phone, PC 0.8.0+): opens the invite QR on this phone. */
  onInvite?: () => void;
  /** An owner's phone can make another an owner or a guest (the TV lists "phone_roles"). */
  onRole?: (deviceId: string, role: "owner" | "guest") => void;
}

export function FriendsBar({ devices, selfId, onInvite, onRole }: Props) {
  const [picked, setPicked] = useState<string | null>(null);
  const online = devices.filter((d) => d.online);
  // phones that left long ago would bury the ones that are here: the latest few, then the rest on request
  const away = devices.filter((d) => !d.online).sort((a, b) => b.last_seen - a.last_seen);
  const [all, setAll] = useState(false);
  const hidden = new Set(all ? [] : away.slice(AWAY_SHOWN).map((d) => d.device_id));
  const listed = devices.filter((d) => !hidden.has(d.device_id));
  const chosen = onRole && devices.find((d) => d.device_id === picked && d.device_id !== selfId && d.role);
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
        {listed.map((d) => {
          const self = d.device_id === selfId;
          const look = `flex min-h-11 max-w-full items-center gap-2 rounded-full bg-surface py-1 pl-2 pr-4 text-left text-sm ring-1 ${d.online ? "text-fg" : "text-muted"}`;
          return (
            <Fragment key={d.device_id}>
            <li className="max-w-full">
              {onRole && !self && d.role ? (
                <button
                  type="button"
                  aria-expanded={picked === d.device_id}
                  onClick={() => setPicked(picked === d.device_id ? null : d.device_id)}
                  className={`press ${look} ${picked === d.device_id ? "ring-accent" : "ring-line"}`}
                >
                  <Person device={d} />
                </button>
              ) : (
                <div className={`${look} ring-line`}>
                  <Person device={d} self={self} />
                </div>
              )}
            </li>
            {chosen && chosen.device_id === d.device_id && (
              <li className="basis-full">
                <RoleChoice
                  device={chosen}
                  onCancel={() => setPicked(null)}
                  onRole={(role) => {
                    setPicked(null);
                    onRole?.(chosen.device_id, role);
                  }}
                />
              </li>
            )}
            </Fragment>
          );
        })}
        {away.length > AWAY_SHOWN && (
          <li>
            <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className="press min-h-11 rounded-full px-4 text-sm font-medium text-muted underline underline-offset-2">
              {all ? "Show fewer" : `${hidden.size} more not here now`}
            </button>
          </li>
        )}
      </ul>
    </section>
  );
}

function Person({ device, self = false }: { device: DevicePresence; self?: boolean }) {
  return (
    <>
      <span className="relative flex h-7 w-7 flex-none items-center justify-center rounded-full bg-key-2 text-xs font-semibold" aria-hidden>
        {initials(device.name)}
        <span className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-line ${device.online ? "bg-good" : "bg-muted"}`} />
      </span>
      <span className="min-w-0 truncate" title={device.name}>
        {device.name}
      </span>
      {self && <span className="flex-none text-xs text-muted">(you)</span>}
      {device.role === "guest" && <span className="flex-none text-xs text-muted">Guest</span>}
      <span className="sr-only">{device.online ? "online" : "offline"}</span>
    </>
  );
}

function RoleChoice({ device, onCancel, onRole }: { device: DevicePresence; onCancel: () => void; onRole: (role: "owner" | "guest") => void }) {
  const guest = device.role === "guest";
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const quiet = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    box.current?.scrollIntoView?.({ block: "nearest", behavior: quiet ? "auto" : "smooth" });
  }, []);
  return (
    <div ref={box} className="fade scroll-mb-24 space-y-3 rounded-key p-3 ring-1 ring-line" role="group" aria-label={device.name}>
      <p className="text-sm">
        {guest
          ? `${device.name} is a guest: playback, volume and voice. An owner also gets the touchpad, the keyboard and this TV's settings.`
          : `${device.name} is an owner. A guest keeps playback, volume and voice, and loses the touchpad, the keyboard and this TV's settings.`}
      </p>
      <div className="grid grid-cols-2 gap-2">
        <button type="button" onClick={onCancel} className="press keycap min-h-11 text-sm font-medium">
          Cancel
        </button>
        <button type="button" onClick={() => onRole(guest ? "owner" : "guest")} className="press keycap keycap-lit min-h-11 text-sm font-semibold">
          {guest ? "Make owner" : "Make guest"}
        </button>
      </div>
    </div>
  );
}
