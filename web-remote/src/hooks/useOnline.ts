import { useSyncExternalStore } from "react";

function watch(changed: () => void): () => void {
  window.addEventListener("online", changed);
  window.addEventListener("offline", changed);
  return () => {
    window.removeEventListener("online", changed);
    window.removeEventListener("offline", changed);
  };
}

/** Whether this phone has a network at all, by its own account. */
export function useOnline(): boolean {
  return useSyncExternalStore(watch, () => navigator.onLine);
}
