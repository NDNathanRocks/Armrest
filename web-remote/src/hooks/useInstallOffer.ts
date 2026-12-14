import { useSyncExternalStore } from "react";
import { installOffer, type InstallOffer } from "../utils/installPrompt";

/** Whether the browser offers to install this app right now, and the one-tap install. */
export function useInstallOffer(offer: InstallOffer = installOffer) {
  const available = useSyncExternalStore(
    (cb) => offer.subscribe(cb),
    () => offer.available,
    () => false,
  );
  return { available, install: () => offer.install() };
}
