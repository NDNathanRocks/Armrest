import { useEffect, useRef } from "react";
import type { DevicePresence } from "../protocol";

/** Tells of phones that were not on the list a moment ago. The first list is nobody's arrival. */
export function useArrivals(devices: DevicePresence[], ready: boolean, selfId: string | null, onArrive: (name: string, id: string) => void): void {
  const known = useRef<Set<string> | null>(null);
  const tell = useRef(onArrive);
  useEffect(() => {
    tell.current = onArrive;
  });
  useEffect(() => {
    if (!ready) {
      known.current = null; // another TV, or a list that may have changed while we were away
      return;
    }
    const before = known.current;
    known.current = new Set([...(before ?? []), ...devices.map((d) => d.device_id)]);
    if (!before) return;
    for (const d of devices) if (d.online && d.device_id !== selfId && !before.has(d.device_id)) tell.current(d.name || "A phone", d.device_id);
  }, [devices, ready, selfId]);
}
