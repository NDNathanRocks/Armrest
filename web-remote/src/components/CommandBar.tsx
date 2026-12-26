import { useEffect, useRef, useState, type CSSProperties } from "react";
import { formatElapsed, type MicMode } from "../hooks/useVoice";
import { AUTO_SEND_MS, type Speech } from "../hooks/useSpeech";
import { MAX_RECORDING_MS } from "../utils/audioRecorder";
import { Icon } from "./Icon";
import { Unfold } from "./Unfold";
import { VoiceMeter } from "./VoiceMeter";

const UNKNOWN = () => null;
/** "Opened Netflix": how long it stays in the field. */
const ANSWER_MS = 2600;
/** ...with an "Undo" beside it. */
const UNDO_MS = 7000;
/** What went wrong: until it is read, or the words are changed. */
const TROUBLE_MS = 9000;
/** ...and with something to choose under it. */
const OFFER_MS = 15000;

interface Props {
  /** The connection is not up: typing still works, sending and the mic do not. */
  disabled: boolean;
  voice: Speech;
  micMode: MicMode;
  onSend: (text: string) => boolean;
  /** Words the TV could not do anything with: back in the field, to change them. */
  failed?: { id: string; text: string } | null;
  /** What the TV did with the last words: said right here, where the eyes are. */
  answer?: { id: string; text: string; told?: boolean; onUndo?: () => boolean };
  onAnswered?: (id: string) => void;
  /** There are words in the field, so nothing can be said there. */
  onBusy?: (busy: boolean) => void;
  /** Why the last words did nothing, or an answer too long for the field: said right under it. */
  trouble?: { id: string; kind?: "ok" | "error" | "info"; text: string; told?: boolean; suggest?: { label: string; text: string } };
  /** The one tap that may help. */
  onSuggest?: (text: string) => boolean;
}

/**
 * The one place to give a command: type it or say it. It sits in the page like any other card
 * (until 0.8.0 it was a dock pinned over the bottom of the screen, which got in the way), stays
 * one row tall until you talk, and only then grows into a short "listening" panel.
 */
export function CommandBar({ disabled, voice, micMode, onSend, failed = null, answer, onAnswered, onBusy, trouble, onSuggest }: Props) {
  const [text, setText] = useState("");
  const [seen, setSeen] = useState(failed?.id);
  /** The words in the field are the ones that did not work, untouched so far: saying it another
   * way is as likely as changing them, so the mic stays, and typing replaces them. */
  const [returned, setReturned] = useState(false);
  if (failed && failed.id !== seen) {
    setSeen(failed.id);
    // not while the keyboard is dictating: the old words would be sent again by themselves
    if (!text && !voice.armed) {
      setText(failed.text);
      setReturned(true);
    }
  }
  const busy = text !== "";
  const tellBusy = useRef(onBusy);
  useEffect(() => {
    tellBusy.current = onBusy;
  });
  useEffect(() => {
    tellBusy.current?.(busy);
    return () => tellBusy.current?.(false);
  }, [busy]);
  const [lastTrouble, setLastTrouble] = useState(trouble); // still there while it folds away
  if (trouble && trouble.id !== lastTrouble?.id) setLastTrouble(trouble);
  const offers = !!lastTrouble?.suggest && lastTrouble.text.endsWith("?"); // a question back is no mistake
  const input = useRef<HTMLInputElement | null>(null);
  const hold = micMode === "hold" && voice.engine !== "keyboard";
  const micLabel = voice.engine === "keyboard" ? "Dictate with the keyboard" : hold ? "Hold to talk" : "Tap to talk";

  // Keyboard dictation: once the words stop changing for a moment, send them (no Enter needed).
  const pending = voice.armed && text.trim() !== "";
  const latest = useRef({ onSend, disarm: voice.disarm });
  useEffect(() => {
    latest.current = { onSend, disarm: voice.disarm };
  });
  useEffect(() => {
    if (!pending || disabled) return;
    const id = setTimeout(() => {
      if (latest.current.onSend(text)) setText("");
      latest.current.disarm();
    }, AUTO_SEND_MS);
    return () => clearTimeout(id); // more words arrived: wait again
  }, [pending, disabled, text]);

  /** The mic starts afresh: what did not work is not said over what comes now. */
  const startOver = () => {
    if (returned) {
      setText("");
      setReturned(false);
    }
    if (trouble) onAnswered?.(trouble.id);
  };
  const talking = voice.active;
  const said = trouble ?? answer;
  const answerId = said?.id;
  const stay = trouble ? (trouble.suggest ? OFFER_MS : TROUBLE_MS) : answer?.onUndo ? UNDO_MS : ANSWER_MS;
  const offer = useRef<HTMLButtonElement | null>(null);
  const offered = trouble?.suggest && trouble.id;
  useEffect(() => {
    if (!offered) return;
    // low on a small screen, the button would open out of sight
    const id = setTimeout(() => {
      const quiet = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      offer.current?.scrollIntoView?.({ block: "nearest", behavior: quiet ? "auto" : "smooth" });
    }, 260);
    return () => clearTimeout(id);
  }, [offered]);
  const answered = useRef(onAnswered);
  useEffect(() => {
    answered.current = onAnswered;
  });
  useEffect(() => {
    if (!answerId) return;
    const id = setTimeout(() => answered.current?.(answerId), stay);
    return () => clearTimeout(id);
  }, [answerId, stay]);
  const panel = talking && (
        <div className={hold ? "px-3 pb-2 pt-3" : "p-3"} role="group" aria-label="Listening">
          <div className="flex items-center justify-between">
            <p className="flex items-center gap-2 text-sm font-semibold text-bad">
              <span className="h-2.5 w-2.5 breathe rounded-full bg-bad" aria-hidden />
              Listening
            </p>
            <p className="text-xs tabular-nums text-muted">
              {formatElapsed(voice.elapsedMs)} of {formatElapsed(MAX_RECORDING_MS)}
            </p>
          </div>
          <VoiceMeter level={voice.level ?? UNKNOWN} />
          {!hold && (
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={voice.cancel}
                className="press keycap min-h-12 px-5 text-sm font-medium"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={voice.toggle}
                aria-label="Send recording"
                className="press keycap keycap-lit min-h-12 flex-1 gap-2 text-base font-bold"
              >
                <Icon name="send" size={18} />
                Tap to send
              </button>
            </div>
          )}
        </div>
  );
  if (talking && !hold) return <Pill>{panel}</Pill>;

  const hasText = text.trim() !== "";
  return (
    <Pill>
      {/* Hold to talk: the mic button stays where it is, under the finger, so letting go is heard. */}
      {panel}
      {voice.armed && (
        <div className="fade mb-1.5 flex items-center gap-3 pl-4">
          <p className="min-w-0 flex-1 text-base font-semibold leading-snug text-fg" role="status">
            {pending ? "Sending when you stop…" : "Tap the mic on your keyboard and speak"}
          </p>
          <button type="button" onClick={voice.disarm} className="press keycap min-h-11 flex-none px-4 text-sm font-medium">
            Cancel
          </button>
        </div>
      )}
      {!voice.supported && <p className="mb-2 px-2 text-center text-xs text-muted">Voice needs a secure (https) connection. Type instead.</p>}
      <form
        className="flex items-center gap-1.5"
        onSubmit={(e) => {
          e.preventDefault();
          if (onSend(text)) {
            setText("");
            // on a phone the keyboard goes, and what the TV answers can be seen
            if (window.matchMedia?.("(pointer: coarse)").matches) input.current?.blur();
          }
          voice.disarm();
        }}
      >
        {talking ? (
          <p className="flex h-12 flex-1 items-center px-4 text-base text-fg-2">Release to send</p>
        ) : (
        <div className="relative min-w-0 flex-1">
        <div role="status" aria-live="polite" className="pointer-events-none absolute inset-0 flex items-center">
          {answer && !text && (
            <p key={answer.id} className="fade flex min-w-0 items-center gap-2 px-4 text-base font-semibold text-fg">
              <span className={`flex-none ${answer.told ? "text-accent" : "text-good"}`} aria-hidden>
                <Icon name={answer.told ? "chat" : "check"} size={20} />
              </span>
              <span className={`min-w-0 leading-tight ${answer.text.length > 40 ? "line-clamp-3 text-sm leading-none" : "line-clamp-2"}`}>{answer.text}</span>
            </p>
          )}
        </div>
        <input
          ref={input}
          value={text}
          onChange={(e) => {
            const next = e.target.value;
            // Armed for dictation, but letters arrive one at a time: that is typing by hand, so a
            // pause must not send half a command. Dictation inserts whole words at once.
            if (voice.armed && next.length === text.length + 1) voice.disarm();
            setText(next);
            setReturned(false);
            if (trouble) onAnswered?.(trouble.id);
          }}
          onFocus={(e) => returned && e.currentTarget.select()}
          onBlur={() => {
            if (!text.trim()) voice.disarm(); // the keyboard closed without words: not waiting any more
          }}
          maxLength={500}
          placeholder={voice.armed ? "Your words appear here" : answer ? "" : "Say or type a command"}
          aria-label="Type a command"
          enterKeyHint="send"
          autoCapitalize="none"
          className="h-12 w-full min-w-0 rounded-key text-ellipsis bg-transparent px-4 text-base text-fg placeholder:text-muted outline-none"
        />
        </div>
        )}
        {answer?.onUndo && !text && !talking && (
          <button
            type="button"
            onClick={() => {
              if (answer.onUndo?.() !== false) onAnswered?.(answer.id); // (nothing went out: it can be tried again)
            }}
            className="fade press min-h-11 flex-none rounded-key px-3 text-sm font-semibold text-accent"
          >
            Undo
          </button>
        )}
        {returned && hasText && !talking && (
          <button
            type="button"
            aria-label="Clear"
            onClick={() => {
              setText("");
              setReturned(false);
              if (trouble) onAnswered?.(trouble.id);
            }}
            className="press flex size-11 flex-none items-center justify-center rounded-key text-muted"
          >
            <Icon name="close" size={16} />
          </button>
        )}
        {hasText && !talking && !returned ? (
          <button
            type="submit"
            aria-disabled={disabled} // pressed all the same: then it is said that nothing went out
            aria-label="Send"
            className={`relative flex h-12 w-12 flex-none items-center justify-center rounded-key bg-accent text-ink press ${disabled ? "opacity-40" : ""} ${pending ? "countdown" : ""}`}
            style={pending ? ({ "--wait": `${AUTO_SEND_MS}ms` } as CSSProperties) : undefined}
            key={pending ? `wait-${text}` : "send"} // restart the ring when the words change
          >
            <Icon name="send" size={20} />
          </button>
        ) : (
          <button
            type="button"
            disabled={(disabled && !talking) || !voice.supported} // a disabled button would miss the release
            aria-label={micLabel}
            title={voice.supported ? micLabel : "Voice needs a secure (https) connection"}
            onClick={
              hold
                ? undefined
                : () => {
                    if (!talking) startOver();
                    if (voice.engine === "keyboard") {
                      input.current?.focus(); // inside the tap, or iOS will not show the keyboard
                      voice.arm();
                    } else voice.toggle();
                  }
            }
            onPointerDown={
              hold
                ? (e) => {
                    e.currentTarget.setPointerCapture?.(e.pointerId); // a mouse may slide off before it lets go
                    startOver();
                    voice.holdStart();
                  }
                : undefined
            }
            onPointerUp={hold ? voice.holdEnd : undefined}
            onPointerCancel={hold ? voice.holdEnd : undefined}
            // hold to talk from a keyboard too: Space or Enter down, then up
            onKeyDown={
              hold
                ? (e) => {
                    if ((e.key !== " " && e.key !== "Enter") || e.repeat) return;
                    e.preventDefault();
                    startOver();
                    voice.holdStart();
                  }
                : undefined
            }
            onKeyUp={hold ? (e) => (e.key === " " || e.key === "Enter") && voice.holdEnd() : undefined}
            onContextMenu={(e) => e.preventDefault()}
            style={{ touchAction: "none", WebkitUserSelect: "none", userSelect: "none" }}
            className={`flex h-12 w-12 flex-none items-center justify-center rounded-key text-ink press disabled:opacity-40 bg-accent`}
          >
            <Icon name="mic" size={20} />
          </button>
        )}
      </form>
      <div aria-live="assertive">
        <Unfold open={!!trouble}>
          <p className="flex items-start gap-2 px-3 pb-2 pt-1 text-sm text-fg">
            <span className={`mt-px flex-none ${lastTrouble?.kind === "ok" && !lastTrouble.told ? "text-good" : offers || lastTrouble?.told ? "text-accent" : "text-bad"}`} aria-hidden>
              <Icon name={lastTrouble?.told ? "chat" : lastTrouble?.kind === "ok" ? "check" : offers ? "search" : "alert"} size={18} />
            </span>
            <span className="min-w-0 break-words">{lastTrouble?.text}</span>
          </p>
          {lastTrouble?.suggest && (
            <button
              type="button"
              onClick={() => {
                if (!lastTrouble.suggest || onSuggest?.(lastTrouble.suggest.text) === false) return;
                setText("");
                setReturned(false);
                onAnswered?.(lastTrouble.id);
              }}
              ref={offer}
              className="press keycap mt-1 scroll-mb-4 min-h-11 w-full px-4 text-sm font-semibold"
            >
              <span className="truncate">{lastTrouble.suggest.label}</span>
            </button>
          )}
        </Unfold>
      </div>
    </Pill>
  );
}

function Pill({ children }: { children: React.ReactNode }) {
  return (
    <div className="card-surface rounded-card p-1.5 has-[input:focus-visible]:ring-2 has-[input:focus-visible]:ring-accent" data-testid="command-pill">
      {children}
    </div>
  );
}
