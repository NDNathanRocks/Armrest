import { useState } from "react";
import { APP_NAME } from "../brand";
import { Icon } from "./Icon";
import { Sheet } from "./Sheet";

/**
 * iPhone and iPad Safari only: how to get the remote onto the home screen. One line on the page,
 * the steps in a sheet. Safari and the home-screen app keep separate storage, so the app pairs once
 * more by itself (scan or code) after it is added, and the TV takes it for a new phone: a guest,
 * until this one (the owner) says otherwise.
 */
export function HomeScreenGuide({ owner = false, wide = false, onDismiss }: { owner?: boolean; wide?: boolean; onDismiss?: () => void }) {
  const [open, setOpen] = useState(false);
  const steps = [
    <>
      Tap <b>Share</b> <span className="inline-block align-middle"><Icon name="share" size={16} /></span> in Safari's
      toolbar.
    </>,
    <>
      Choose <b>Add to Home Screen</b>, then <b>Add</b>.
    </>,
    <>
      Open <b>{APP_NAME}</b> from your home screen and pair it with the code on the TV. Apple keeps it apart from
      Safari, so it does not know your TV yet.
    </>,
    ...(owner
      ? [
          <>
            It joins as a guest. Come back to this page, tap its name under <b>Connected</b>, and choose <b>Make owner</b>.
          </>,
        ]
      : []),
  ];
  return (
    <>
      <aside className={`card-surface rise mx-auto flex w-full max-w-xl items-center gap-1 rounded-card pl-4 pr-1 ${wide ? "md:max-w-3xl" : ""}`} aria-label={`${APP_NAME} on your home screen`}>
        <button type="button" onClick={() => setOpen(true)} className="press flex min-h-12 min-w-0 flex-1 items-center gap-3 text-left text-sm">
          <span className="flex-none text-accent" aria-hidden>
            <Icon name="share" size={18} />
          </span>
          <span className="min-w-0 flex-1">Put {APP_NAME} on your home screen</span>
          <span className="flex-none font-semibold text-accent">How</span>
        </button>
        {onDismiss && (
          <button type="button" onClick={onDismiss} aria-label="Hide this tip" className="press flex size-11 flex-none items-center justify-center rounded-key text-muted">
            <Icon name="close" size={16} />
          </button>
        )}
      </aside>
      {open && (
        <Sheet label={`Put ${APP_NAME} on your home screen`} title={`${APP_NAME} on your home screen`} onClose={() => setOpen(false)}>
          <p className="text-sm text-muted">It then opens like an app: one tap, the whole screen, no address bar.</p>
          <ol className="mt-5 space-y-4 pb-4 text-base">
            {steps.map((step, i) => (
              <li key={i} className="flex gap-3">
                <span aria-hidden className="grid size-8 shrink-0 place-items-center rounded-sm bg-key text-sm font-semibold text-accent shadow-key">
                  {i + 1}
                </span>
                <span className="pt-1">{step}</span>
              </li>
            ))}
          </ol>
        </Sheet>
      )}
    </>
  );
}
