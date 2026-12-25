import { useState } from "react";
import { thisDevice } from "../utils/thisDevice";
import { Icon } from "./Icon";
import { NameForm } from "./NameForm";

/** The first minute with a TV, once for each: what this phone may do here. */
const OWNER = "You're the owner. Friends who scan the code join as guests: playback, volume, tabs and voice.";
const GUEST = "Play, pause, turn it up, switch tabs, or say what to watch. The owner keeps the touchpad, the keyboard and this TV's settings.";

/** `known`: the TV has said which of the two it is. Until then the card holds the place of the
 * longer text, so that nothing below it moves when the answer comes a moment later. */
export function Welcome({ guest, known = true, onDone, onName }: { guest: boolean; known?: boolean; onDone: () => void; /** This TV can call the phone by its owner's name, and does not know it yet. */ onName?: (name: string) => void }) {
  const [waited] = useState(!known);
  const [naming, setNaming] = useState(false);
  return (
    <aside className="card-surface rise rounded-card p-3 pl-4" aria-labelledby="welcome-h">
      <div className="flex items-center gap-3">
      <span className="flex-none text-accent" aria-hidden>
        <Icon name="lamp" size={26} />
      </span>
      <div className="min-w-0 flex-1">
        <h2 id="welcome-h" className="text-base font-semibold">
          {!known ? "You're in" : guest ? "You're a guest here" : `This ${thisDevice()} is your remote now`}
        </h2>
        <p data-hold={waited ? GUEST : undefined} className="hold text-sm text-muted">
          <span>{!known ? "" : guest ? GUEST : OWNER}</span>
        </p>
      </div>
      <button type="button" onClick={onDone} className="press keycap min-h-11 flex-none px-4 text-sm font-semibold">
        Got it
      </button>
      </div>
      {onName &&
        (naming ? (
          <div className="fade mt-3">
            <NameForm name="" focus disabled={!known} onName={onName} />
          </div>
        ) : (
          <button type="button" onClick={() => setNaming(true)} className="press -mb-2 ml-[2.375rem] flex min-h-11 items-center text-sm font-semibold text-accent">
            Add your name
          </button>
        ))}
    </aside>
  );
}
