import { useSyncExternalStore } from "react";

/** Open sheets, the newest last: only that one answers Escape and Tab. */
const open: symbol[] = [];
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());

export const topSheet = (): symbol | undefined => open.at(-1);
export function sheetOpened(sheet: symbol): () => void {
  open.push(sheet);
  tell();
  return () => {
    open.splice(open.indexOf(sheet), 1);
    tell();
  };
}

/** Whether any sheet is open, wherever it was opened from. */
export function useSheetOpen(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => open.length > 0,
  );
}
