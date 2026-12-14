/**
 * One-tap install on Android (Chrome, Edge, Samsung Internet): the browser offers the page as an
 * app with a `beforeinstallprompt` event, which may fire before React has drawn anything, so it is
 * caught here, at import. Calling `prompt()` shows the browser's own Install dialog; it can be used
 * once, after a tap. iPhones have no such event: HomeScreenGuide explains Add to Home Screen.
 *
 * On Android the installed app shares this site's storage, so the pairing carries over: no second
 * scan, unlike an iPhone.
 */
export interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

type Listener = () => void;

export class InstallOffer {
  private event: InstallPromptEvent | null = null;
  private installed = false;
  private readonly listeners = new Set<Listener>();

  /** Listen on ``target`` (the window) for the browser's offer and for a finished install. */
  attach(target: Pick<Window, "addEventListener">): void {
    target.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault(); // keep the browser's own mini-bar away; we ask at a better moment
      this.event = e as InstallPromptEvent;
      this.emit();
    });
    target.addEventListener("appinstalled", () => {
      this.event = null;
      this.installed = true;
      this.emit();
    });
  }

  /** The browser would install this page now. */
  get available(): boolean {
    return this.event !== null && !this.installed;
  }

  /** Shows the browser's Install dialog; true if the person installed. */
  async install(): Promise<boolean> {
    const e = this.event;
    if (!e) return false;
    this.event = null; // one use per offer
    this.emit();
    try {
      await e.prompt();
      const { outcome } = await e.userChoice;
      if (outcome === "accepted") this.installed = true;
      return outcome === "accepted";
    } catch {
      return false;
    } finally {
      this.emit();
    }
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }
}

export const installOffer = new InstallOffer();
if (typeof window !== "undefined") installOffer.attach(window);

const BANNER_KEY = "cj.installBanner.dismissed";

/** The person closed the install banner: it does not come back (Settings still offers it). */
export function bannerDismissed(): boolean {
  try {
    return localStorage.getItem(BANNER_KEY) === "1";
  } catch {
    return false;
  }
}

export function dismissBanner(): void {
  try {
    localStorage.setItem(BANNER_KEY, "1");
  } catch {
    /* private mode: it may show again next visit */
  }
}
