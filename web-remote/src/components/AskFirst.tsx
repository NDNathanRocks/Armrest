import { useEffect, useRef, useState } from "react";

interface Props {
  /** The button that starts it. */
  label: string;
  question: string;
  confirm: string;
  disabled?: boolean;
  onConfirm: () => void;
  /** Extra classes for the starting button. */
  className?: string;
}

/** A button that asks before it acts, in its own place on the page (never a browser pop-up). */
export function AskFirst({ label, question, confirm, disabled, onConfirm, className = "" }: Props) {
  const [asking, setAsking] = useState(false);
  const back = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const start = useRef<HTMLButtonElement>(null);
  const wasAsking = useRef(false);
  // focus follows the swap: to the safe answer, then back to the button that asked
  useEffect(() => {
    if (asking) {
      back.current?.focus({ preventScroll: true });
      // asked at the end of a sheet: the question and both answers have to be in sight
      const quiet = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      box.current?.scrollIntoView?.({ block: "nearest", behavior: quiet ? "auto" : "smooth" });
    } else if (wasAsking.current) start.current?.focus();
    wasAsking.current = asking;
  }, [asking]);

  if (!asking) {
    return (
      <button ref={start} type="button" disabled={disabled} onClick={() => setAsking(true)} className={`press keycap min-h-11 w-full px-3 text-sm font-medium ${className}`}>
        {label}
      </button>
    );
  }
  return (
    <div ref={box} className="fade scroll-my-20 space-y-3 rounded-key p-3 ring-1 ring-line" role="alertdialog" aria-label={label}>
      <p className="text-sm">{question}</p>
      <div className="grid grid-cols-2 gap-2">
        <button ref={back} type="button" onClick={() => setAsking(false)} className="press keycap min-h-11 text-sm font-medium">
          Cancel
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            setAsking(false);
            onConfirm();
          }}
          className="press keycap min-h-11 bg-bad-fill px-2 text-sm font-semibold text-on-bad"
        >
          {confirm}
        </button>
      </div>
    </div>
  );
}
