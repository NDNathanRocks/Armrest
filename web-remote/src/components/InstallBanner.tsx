import { APP_NAME } from "../brand";
import { Icon } from "./Icon";

/** Android, once paired: install the remote as an app in one tap (the browser's own dialog). */
export function InstallBanner({ onInstall, onDismiss }: { onInstall: () => void; onDismiss: () => void }) {
  return (
    <aside className="card-surface rise flex items-center gap-3 rounded-card p-3" aria-labelledby="install-title">
      <span aria-hidden className="grid size-10 shrink-0 place-items-center rounded-key bg-accent/15 text-accent">
        <Icon name="download" size={20} />
      </span>
      <div className="min-w-0 flex-1">
        <p id="install-title" className="text-sm font-semibold">
          Install {APP_NAME}
        </p>
        <p className="text-xs text-muted">Opens from your home screen, full screen and faster. Stays paired.</p>
      </div>
      <button type="button" onClick={onInstall} className="press min-h-11 shrink-0 rounded-key bg-accent shadow-key px-4 text-sm font-semibold text-ink">
        Install
      </button>
      <button type="button" onClick={onDismiss} aria-label="Not now" className="press -ml-1 min-h-11 min-w-9 text-muted">
        ✕
      </button>
    </aside>
  );
}
