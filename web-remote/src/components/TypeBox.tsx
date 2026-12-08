import { useRef, type FormEvent, type KeyboardEvent, type Ref } from "react";
import type { Modifier } from "../protocol";
import { diffComposition } from "../utils/composition";

interface Props {
  onKey: (key: string, mods?: Modifier[]) => void;
  onText: (text: string) => void;
  disabled: boolean;
  /** Shown under the box: the heading of the section it sits in, when it is not the keypad. */
  title?: string;
  /** Type mode: the box is invisible (the TV is where the words show) but keeps the keyboard up. */
  hidden?: boolean;
  inputRef?: Ref<HTMLTextAreaElement>;
}

const SENTINEL = "​"; // so Backspace always has something to delete on a phone keyboard
const NAMED_FROM_KEYBOARD: Record<string, string> = {
  Enter: "enter",
  Backspace: "backspace",
  Delete: "delete",
  Escape: "esc",
  Tab: "tab",
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
};

/**
 * Type on the TV from the phone keyboard. Every character goes straight to the PC as you type;
 * Enter, Backspace and (from a hardware keyboard) Esc, Tab and the arrows go as keys. The box
 * itself is kept empty, so predictive keyboards never see a stale word.
 *
 * Keyboards that compose a word before committing it (Gboard) are followed letter by letter:
 * each change to the word is sent as backspaces plus new characters (utils/composition.ts).
 */
export function TypeBox({ onKey, onText, disabled, title, hidden, inputRef }: Props) {
  // what of the word being composed has already reached the TV
  const composed = useRef("");
  // Safari sends the finished word once more as an input event after compositionend: skip it
  const justCommitted = useRef<string | null>(null);

  const reset = (el: HTMLTextAreaElement) => {
    el.value = SENTINEL;
    el.setSelectionRange?.(SENTINEL.length, SENTINEL.length);
  };

  const sendComposed = (next: string) => {
    const { backspaces, insert } = diffComposition(composed.current, next);
    for (let i = 0; i < backspaces; i++) onKey("backspace", []);
    if (insert) onText(insert);
    composed.current = next;
  };

  const onInput = (e: FormEvent<HTMLTextAreaElement>) => {
    const ev = e.nativeEvent as InputEvent;
    const el = e.currentTarget;
    if (ev.isComposing || ev.inputType === "insertCompositionText" || ev.inputType === "deleteCompositionText") {
      // the box holds only the word being composed (it is reset after every commit)
      sendComposed(el.value.replace(SENTINEL, ""));
      return; // never touch the box mid-word: the keyboard would lose its place
    }
    const committed = justCommitted.current;
    justCommitted.current = null;
    if (committed !== null && ev.data === committed) {
      reset(el);
      return;
    }
    switch (ev.inputType) {
      case "insertText":
      case "insertFromPaste":
        if (ev.data) onText(ev.data);
        else if (el.value.replace(SENTINEL, "")) onText(el.value.replace(SENTINEL, ""));
        break;
      case "insertLineBreak":
      case "insertParagraph":
        onKey("enter", []);
        break;
      case "deleteContentBackward":
        onKey("backspace", []);
        break;
      case "deleteContentForward":
        onKey("delete", []);
        break;
    }
    reset(el);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    const named = NAMED_FROM_KEYBOARD[e.key];
    // Backspace/Enter arrive as input events (handled in onInput); the rest never edit the box,
    // so a hardware keyboard's Esc/Tab/arrows are forwarded here and kept out of the field.
    if (named && e.key !== "Backspace" && e.key !== "Enter") {
      e.preventDefault();
      onKey(named, []);
    }
  };

  const box = (
    <textarea
      ref={inputRef}
      aria-label="Type on the TV"
      placeholder="Tap here to type on the TV"
      disabled={disabled}
      defaultValue={SENTINEL}
      rows={1}
      autoCapitalize="off"
      autoCorrect="off"
      spellCheck={false}
      onInput={onInput}
      onKeyDown={onKeyDown}
      onCompositionStart={() => {
        composed.current = "";
      }}
      onCompositionEnd={(e) => {
        const word = e.data ?? "";
        sendComposed(word); // whatever the last update did not cover (often nothing)
        composed.current = "";
        justCommitted.current = word || null;
        setTimeout(() => (justCommitted.current = null), 0); // only the event right after counts
        reset(e.currentTarget);
      }}
      // hidden: still 16px (no iOS zoom), still on screen (iOS will not focus what is not)
      className={
        hidden
          ? "absolute left-0 top-0 h-px w-px resize-none overflow-hidden border-0 p-0 text-base opacity-0"
          : "glass min-h-12 w-full resize-none rounded-2xl px-4 py-3 text-base text-zinc-100 outline-none placeholder:text-zinc-500 focus:ring-2 focus:ring-accent disabled:opacity-40"
      }
    />
  );
  if (!title) return box;
  return (
    <section aria-label={title} className="space-y-2.5">
      <h2 className="px-1 text-xs font-semibold uppercase tracking-widest text-muted">{title}</h2>
      {box}
    </section>
  );
}
