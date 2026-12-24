import type { QuickAction } from "../protocol";
import { Icon, type IconName } from "./Icon";

interface Props {
  playing: boolean;
  /** Nothing is on: play is a key like the others, not the thing to press. */
  idle?: boolean;
  disabled: boolean;
  onPress: (action: QuickAction) => void;
}

const KEYS: readonly { action: QuickAction; label: string; icon: IconName; size?: number }[] = [
  { action: "seek_back_10", label: "Back 10s", icon: "back10" },
  { action: "prev", label: "Previous", icon: "prev" },
  { action: "play_pause", label: "Play / Pause", icon: "play", size: 32 },
  { action: "next", label: "Next", icon: "next" },
  { action: "seek_fwd_10", label: "Forward 10s", icon: "fwd10" },
];

/** One row of moulded keys, like the middle of a real remote: play is the wide, lit one. */
export function Transport({ playing, idle = false, disabled, onPress }: Props) {
  return (
    <div className="grid grid-cols-[1fr_1fr_1.7fr_1fr_1fr] gap-2" role="group" aria-label="Transport">
      {KEYS.map((k) => {
        const main = k.action === "play_pause";
        return (
          <button
            key={k.action}
            type="button"
            disabled={disabled}
            onClick={() => onPress(k.action)}
            aria-label={k.label}
            className={`press keycap h-16 short:h-12 ${main ? `${idle ? "" : "keycap-lit"} rounded-card` : "first:rounded-l-card last:rounded-r-card"}`}
          >
            {main ? (
              <span key={playing ? "pause" : "play"} className="pop flex">
                <Icon name={playing ? "pause" : "play"} size={k.size} />
              </span>
            ) : (
              <Icon name={k.icon} size={24} />
            )}
          </button>
        );
      })}
    </div>
  );
}
