import { type ReactNode, useEffect, useRef, useState } from "react";

/** A button that asks before it acts, in its own place on the page (never a browser pop-up). */
export function AskFirst({ label, name, question, confirm, onConfirm, danger, disabled }: { label: ReactNode; name?: string; question: string; confirm: string; onConfirm: () => void; danger?: boolean; disabled?: boolean }) {
  const [asking, setAsking] = useState(false);
  const start = useRef<HTMLButtonElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const asked = useRef(false);
  // focus follows the swap: to the safe answer, then back to the button that asked
  useEffect(() => {
    if (asking) back.current?.focus();
    else if (asked.current) start.current?.focus();
    asked.current = asking;
  }, [asking]);
  if (!asking) {
    return (
      <button ref={start} type="button" aria-label={name} disabled={disabled} onClick={() => setAsking(true)} className={`press keycap min-h-11 px-4 text-sm font-semibold ${danger ? "text-bad" : ""}`}>
        {label}
      </button>
    );
  }
  return (
    <div role="alertdialog" aria-label={question} className="fade w-full space-y-3 rounded-key p-4 ring-1 ring-line">
      <p className="text-base">{question}</p>
      <div className="flex flex-wrap gap-2">
        <button ref={back} type="button" onClick={() => setAsking(false)} className="press keycap min-h-11 px-5 text-sm font-semibold">
          Cancel
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            setAsking(false);
            onConfirm();
          }}
          className="press keycap min-h-11 bg-bad-fill px-5 text-sm font-semibold text-on-bad"
        >
          {confirm}
        </button>
      </div>
    </div>
  );
}
