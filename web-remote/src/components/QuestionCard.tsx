import { useEffect, useLayoutEffect, useRef, useState } from "react";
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

/** Under "Which timer?" the name is enough: "Pasta", and not "Cancel the Pasta timer". */
export function shortChoice(choice: string, question = ""): string {
  if (choice === "Cancel all timers") return "All of them";
  // ("Sleep timer 30 minutes" among other things to do keeps its name)
  const said = question.startsWith("Good night") ? null : /^(?:(?:(?:sleep )?timer|set an alarm for) (.+)|(?:cancel|add .+? to) the (.+?)(?: timer)?)$/i.exec(choice);
  const short = said?.[1] ?? said?.[2] ?? (question.endsWith("How loud?") ? /^volume (\d+)$/i.exec(choice)?.[1]?.concat("%") : undefined) ?? choice;
  return short[0]!.toUpperCase() + short.slice(1);
}

/** Two rows of answers: what fits in the height of the player. */
const TWO_ROWS_PX = 100;

/** The assistant needs one more detail: answer by voice, by tapping a choice, or by typing. As
 * tall as the player whose place it takes, so the keys below stay where they are: more answers than
 * two rows hold are reached by swiping. */
export function QuestionCard({ ask, disabled, listening, onAnswer, onDismiss }: Props) {
  // on a small phone the field is far below: a question nobody sees is never answered
  const card = useRef<HTMLElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [many, setMany] = useState(false);
  useLayoutEffect(() => {
    if ((list.current?.offsetHeight ?? 0) > TWO_ROWS_PX) setMany(true);
  }, []);
  useEffect(() => {
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    card.current?.scrollIntoView?.({ block: "nearest", behavior: still ? "auto" : "smooth" });
  }, [ask.id]);
  return (
    <section ref={card} aria-label="Question" className="card-surface rise flex min-h-43 scroll-mt-24 flex-col justify-between gap-2 rounded-card p-4 ring-2 ring-accent short:min-h-0 short:gap-1 short:p-2 short:pl-3">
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
        <ul ref={list} className={`no-scrollbar gap-2 short:flex ${many ? "row-fade -mx-4 grid grid-flow-col grid-rows-2 justify-start overflow-x-auto px-4" : "flex flex-wrap"} short:row-fade short:-mx-2 short:flex-nowrap short:overflow-x-auto short:px-2`}>
          {ask.choices.map((choice) => (
            <li key={choice} className="max-w-full short:flex-none">
              <button
                type="button"
                disabled={disabled}
                aria-label={choice}
                onClick={() => onAnswer(choice)}
                className="press keycap min-h-11 w-full justify-start whitespace-nowrap rounded-key px-4 text-sm text-fg disabled:opacity-40"
              >
                <span className="truncate">{shortChoice(choice, ask.question)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
