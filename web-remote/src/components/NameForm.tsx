import { useState } from "react";
import { NAME_MAX, tidyName } from "../utils/myName";

/** "Nick" instead of "iPhone 2", on the TV and on every friend's phone. */
export function NameForm({ name, disabled = false, focus = false, onName, onCancel }: { name: string; disabled?: boolean; focus?: boolean; onName: (name: string) => void; onCancel?: () => void }) {
  const [text, setText] = useState(name);
  const next = tidyName(text);
  return (
    <form
      aria-label="Change your name"
      className="flex w-full items-center gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (next || name) onName(next);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onCancel?.();
      }}
    >
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        maxLength={NAME_MAX}
        autoFocus={focus}
        autoComplete="given-name"
        autoCapitalize="words"
        enterKeyHint="done"
        placeholder="Your name"
        aria-label="Your name"
        className="min-h-11 min-w-0 flex-1 rounded-key bg-surface px-3 text-base ring-1 ring-line placeholder:text-muted"
      />
      <button type="submit" disabled={disabled || next === name} className="press keycap min-h-11 flex-none px-4 text-sm font-semibold disabled:opacity-40">
        Save
      </button>
    </form>
  );
}
