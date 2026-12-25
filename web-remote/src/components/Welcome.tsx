import { thisDevice } from "../utils/thisDevice";
import { Icon } from "./Icon";

/** The first minute with a TV, once for each: what this phone may do here. */
export function Welcome({ guest, onDone }: { guest: boolean; onDone: () => void }) {
  return (
    <aside className="card-surface rise flex items-center gap-3 rounded-card p-3 pl-4" aria-labelledby="welcome-h">
      <span className="flex-none text-accent" aria-hidden>
        <Icon name="lamp" size={26} />
      </span>
      <div className="min-w-0 flex-1">
        <h2 id="welcome-h" className="text-base font-semibold">
          {guest ? "You're a guest here" : `This ${thisDevice()} is your remote now`}
        </h2>
        <p className="text-sm text-muted">
          {guest
            ? "Play, pause, turn it up, switch tabs, or say what to watch. The owner keeps the touchpad, the keyboard and this TV's settings."
            : "You're the owner. Friends who scan the code join as guests: playback, volume, tabs and voice."}
        </p>
      </div>
      <button type="button" onClick={onDone} className="press keycap min-h-11 flex-none px-4 text-sm font-semibold">
        Got it
      </button>
    </aside>
  );
}
