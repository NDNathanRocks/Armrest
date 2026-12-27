import { useEffect, useRef } from "react";
import type { DevicePresence } from "../protocol";

/** Tells of phones that were not on the list a moment ago, and of those that go by another name now.
 * The first list is nobody's arrival. ``called``: their names here ("iPhone 2"). */
export function useArrivals(
  devices: DevicePresence[],
  ready: boolean,
  selfId: string | null,
  onArrive: (name: string, id: string) => void,
  called?: ReadonlyMap<string, string>,
  onRename?: (before: string, name: string, id: string) => void,
): void {
  const known = useRef<Map<string, { own: string; here: string; listed: boolean }> | null>(null);
  const tell = useRef({ onArrive, onRename, called });
  useEffect(() => {
    tell.current = { onArrive, onRename, called };
  });
  useEffect(() => {
    if (!ready) {
      known.current = null; // another TV, or a list that may have changed while we were away
      return;
    }
    const before = known.current;
    const here = (d: DevicePresence) => (tell.current.called?.get(d.device_id) ?? d.name) || "A phone";
    // Only the PC's list (which has the roles) knows what a phone is called: until it is on that,
    // the relay's plain "iPhone" is no new name.
    const entry = (d: DevicePresence) => {
      const was = before?.get(d.device_id);
      return !d.role && was?.listed ? was : { own: d.name, here: here(d), listed: !!d.role };
    };
    known.current = new Map([...(before ?? []), ...devices.map((d) => [d.device_id, entry(d)] as const)]);
    if (!before) return;
    for (const d of devices) {
      if (!d.online || d.device_id === selfId) continue;
      const was = before.get(d.device_id);
      if (!was) tell.current.onArrive(here(d), d.device_id);
      else if (was.listed && d.role && was.own !== d.name && was.here !== here(d)) tell.current.onRename?.(was.here, here(d), d.device_id);
    }
  }, [devices, ready, selfId]);
}
