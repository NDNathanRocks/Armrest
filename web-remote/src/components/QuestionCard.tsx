import type { AskCard } from "../state/roomReducer";
import { Icon } from "./Icon";

interface Props {
  ask: AskCard;
  disabled: boolean;
  /** The mic is open for the answer. */
  listening: boolean;
  onAnswer: (text: string) => void;
  onDismiss: () => void;
}

/** The assistant needs one more detail: answer by voice, by tapping a choice, or by typing. */
export function QuestionCard({ ask, disabled, listening, onAnswer, onDismiss }: Props) {
  return (
    <section aria-label="Question" className="flex min-h-43 flex-col gap-3 card-surface rise rounded-card p-4 ring-2 ring-accent">
      <div className="flex items-start justify-between gap-3">
        <p className="text-lg font-semibold text-fg">{ask.question}</p>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss question"
          className="press -mr-2 -mt-2 flex size-11 flex-none items-center justify-center rounded-key text-muted"
        >
          <Icon name="close" size={16} />
        </button>
      </div>
      {listening && <p className="text-xs text-bad">Listening for your answer…</p>}
      {ask.choices.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {ask.choices.map((choice) => (
            <li key={choice}>
              <button
                type="button"
                disabled={disabled}
                onClick={() => onAnswer(choice)}
                className="press keycap min-h-11 rounded-key px-4 text-sm text-fg disabled:opacity-40"
              >
                {choice}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
