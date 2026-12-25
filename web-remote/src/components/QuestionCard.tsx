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

/** The assistant needs one more detail: answer by voice, by tapping a choice, or by typing. As tall
 * as the player whose place it takes, so nothing below moves; more choices are to the side. */
export function QuestionCard({ ask, disabled, listening, onAnswer, onDismiss }: Props) {
  // two rows of choices fit under a question of one line
  const rows = ask.choices.length > 2 && ask.question.length <= 30 ? "grid-rows-2" : "grid-rows-1";
  return (
    <section aria-label="Question" className="card-surface rise flex h-43 flex-col justify-between gap-2 rounded-card p-4 ring-2 ring-accent short:h-auto short:gap-1 short:p-2 short:pl-3">
      <div className="flex items-start justify-between gap-3">
        <p className="line-clamp-2 text-lg font-semibold leading-snug text-fg short:line-clamp-1 short:text-base">{ask.question}</p>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss question"
          className="press -mr-2 -mt-2 flex size-11 flex-none items-center justify-center rounded-key text-muted"
        >
          <Icon name="close" size={16} />
        </button>
      </div>
      {listening && <p className="-mt-2 text-xs text-bad short:hidden">Listening for your answer…</p>}
      {ask.choices.length > 0 && (
        <ul className={`no-scrollbar row-fade -mx-4 grid auto-cols-max grid-flow-col gap-2 overflow-x-auto px-4 short:-mx-2 short:grid-rows-1 short:px-2 ${rows}`}>
          {ask.choices.map((choice) => (
            <li key={choice}>
              <button
                type="button"
                disabled={disabled}
                onClick={() => onAnswer(choice)}
                className="press keycap min-h-11 w-full justify-start whitespace-nowrap rounded-key px-4 text-sm text-fg disabled:opacity-40"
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
