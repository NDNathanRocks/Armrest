import type { UiStatus } from "../background/ui";

/** Nothing is connected until this is pressed: the relay is free, and shared by everybody. */
export function Resting({ status, label, onConnect, big = false }: { status: UiStatus; label: string; onConnect: () => void; big?: boolean }) {
  return (
    <div className={big ? "flex max-w-3xl flex-col items-center gap-8 text-3xl text-fg-2" : "space-y-3 text-sm text-fg-2"}>
      <p>
        {status.limited
          ? "Today's free limit is used up. It works again tomorrow."
          : status.devices.length || status.paired
            ? "Connect to use your phone. It stays connected while you use it, and rests three hours after."
            : "Connect to pair your phone. Without a phone it rests again after ten minutes."}
      </p>
      <button type="button" onClick={onConnect} className={`press keycap keycap-lit font-semibold ${big ? "min-h-20 px-14" : "min-h-11 w-full"}`}>
        {label}
      </button>
    </div>
  );
}
