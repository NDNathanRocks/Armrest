import { APP_NAME } from "../brand";
import { Icon } from "./Icon";

/**
 * iPhone Safari only: how to get the remote onto the home screen. Safari and the home-screen app
 * keep separate storage, so the app pairs once more by itself (scan or code) after it is added,
 * and the TV takes it for a new phone: a guest, until this one (the owner) says otherwise.
 */
export function HomeScreenGuide({ paired, owner = false, onDismiss }: { paired: boolean; owner?: boolean; onDismiss?: () => void }) {
  const steps = [
    <>
      Tap <b>Share</b> <span className="inline-block align-middle"><Icon name="share" size={16} /></span> at the bottom of
      Safari.
    </>,
    <>
      Choose <b>Add to Home Screen</b>, then <b>Add</b>.
    </>,
    <>
      Open <b>{APP_NAME}</b> from your home screen and tap <b>Scan the code on the TV</b> once.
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
    <aside className="card-surface rise rounded-card p-5" aria-labelledby="home-guide-title">
      <div className="flex items-start justify-between gap-3">
        <h2 id="home-guide-title" className="text-base font-semibold">
          Put {APP_NAME} on your home screen
        </h2>
        {onDismiss && (
          <button type="button" onClick={onDismiss} aria-label="Hide these steps" className="press -m-2 flex size-11 items-center justify-center rounded-key text-muted">
            <Icon name="close" size={16} />
          </button>
        )}
      </div>
      <p className="mt-1 text-sm text-muted">
        {paired
          ? "It opens full screen like an app. The iPhone keeps it apart from Safari, so it pairs once more."
          : "It opens full screen like an app, and you won't need the TV's QR again."}
      </p>
      <ol className="mt-4 space-y-3 text-sm">
        {steps.map((step, i) => (
          <li key={i} className="flex gap-3">
            <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-sm bg-key text-sm font-semibold shadow-key">
              {i + 1}
            </span>
            <span className="pt-0.5">{step}</span>
          </li>
        ))}
      </ol>
    </aside>
  );
}
