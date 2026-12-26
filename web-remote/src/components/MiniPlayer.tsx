import { useEffect, useRef, useState } from "react";
import type { NowPlaying, QuickAction } from "../protocol";
import { Icon } from "./Icon";

interface Props {
  playing: NowPlaying;
  /** The big keys are out of sight: slide in. */
  shown: boolean;
  /** How loud the TV is: said for a moment after a press on Quieter or Louder. */
  level: number;
  muted: boolean;
  /** A passing word ("Louder", "iPhone: Paused"): said in place of the title, for a moment. */
  said?: { id: string; text: string };
  onSaid?: (id: string) => void;
  onPress: (action: QuickAction) => void;
  /** Back to the full controls. */
  onOpen: () => void;
  /** On a phone on its side: at the foot of its column, beside the touchpad and not over it. */
  docked?: boolean;
}

const LEVEL_MS = 1800;
const SAID_MS = 2600;

/**
 * Pause and volume, always in reach: a slim bar that comes up only while something plays and the
 * real keys are scrolled away or on another tab.
 */
export function MiniPlayer({ playing, shown, level, muted, said, onSaid, onPress, onOpen, docked = false }: Props) {
  const [turned, setTurned] = useState(0); // counts the presses, so each one starts the moment again
  useEffect(() => {
    if (!turned) return;
    const id = setTimeout(() => setTurned(0), LEVEL_MS);
    return () => clearTimeout(id);
  }, [turned]);
  const saidId = said?.id;
  const heard = useRef(onSaid);
  useEffect(() => {
    heard.current = onSaid;
  });
  useEffect(() => {
    if (!saidId) return;
    const id = setTimeout(() => heard.current?.(saidId), SAID_MS);
    return () => clearTimeout(id);
  }, [saidId]);
  const [here, setHere] = useState(false); // on the page from the first time it is needed
  if (shown && !here) setHere(true);
  if (!here) return null;
  const keys = [
    ["vol_down", "Quieter", "speakerLow"],
    ["vol_up", "Louder", "speakerHigh"],
  ] as const;
  return (
    <aside
      aria-label="Playback bar"
      inert={!shown}
      data-shown={shown}
      className={`tray under-fade z-30 ${docked ? "sticky bottom-0 mt-auto pb-[calc(env(safe-area-inset-bottom)+0.75rem)]" : "fixed inset-x-0 bottom-0 mx-auto max-w-md px-3 pb-[calc(env(safe-area-inset-bottom)+0.75rem)]"}`}
    >
      <p role="status" className="sr-only">{shown ? said?.text : ""}</p>
      <div className="flex items-center gap-2 rounded-card bg-key-2 p-2 pl-4 shadow-card ring-1 ring-line">
        <button type="button" onClick={onOpen} aria-label={`${playing.title}: show all controls`} className="press flex min-h-11 min-w-0 flex-1 items-center gap-2.5 text-left">
          <span className={`eq flex-none text-accent ${playing.is_playing && shown ? "eq-on" : ""}`} aria-hidden>
            <i />
            <i />
            <i />
          </span>
          {turned ? (
            <span className="swap truncate text-sm font-semibold tabular-nums">
              Volume {level}%{muted ? ", muted" : ""}
            </span>
          ) : said ? (
            <span key={said.id} className="swap line-clamp-2 text-sm font-semibold leading-tight">{said.text}</span>
          ) : (
            <span className="truncate text-sm font-semibold">{playing.title}</span>
          )}
        </button>
        {keys.map(([action, label, icon]) => (
          <button key={action} type="button" aria-label={label} onClick={() => {
              setTurned((n) => n + 1);
              onPress(action);
            }} className="press flex size-11 flex-none items-center justify-center rounded-key text-fg">
            <Icon name={icon} size={20} />
          </button>
        ))}
        <button type="button" aria-label={playing.is_playing ? "Pause" : "Play"} onClick={() => onPress("play_pause")} className="press keycap keycap-lit h-11 w-14 flex-none">
          <span key={playing.is_playing ? "pause" : "play"} className="pop flex">
            <Icon name={playing.is_playing ? "pause" : "play"} size={22} />
          </span>
        </button>
      </div>
    </aside>
  );
}
