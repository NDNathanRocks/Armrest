import { describe, expect, it, vi } from "vitest";
import { InstallOffer, bannerDismissed, dismissBanner } from "../utils/installPrompt";

function offerWith(outcome: "accepted" | "dismissed") {
  const target = new EventTarget();
  const offer = new InstallOffer();
  offer.attach(target as unknown as Window);
  const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
    prompt: vi.fn(() => Promise.resolve()),
    userChoice: Promise.resolve({ outcome }),
  });
  return { target, offer, event };
}

describe("one-tap install", () => {
  it("catches the browser's offer, keeps its mini-bar away, and installs on a tap", async () => {
    const { target, offer, event } = offerWith("accepted");
    const seen = vi.fn();
    offer.subscribe(seen);
    expect(offer.available).toBe(false);
    target.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(offer.available).toBe(true);
    expect(seen).toHaveBeenCalled();
    await expect(offer.install()).resolves.toBe(true);
    expect(event.prompt).toHaveBeenCalledTimes(1);
    expect(offer.available).toBe(false);
  });

  it("a declined install uses the offer up; the browser may offer again later", async () => {
    const { target, offer, event } = offerWith("dismissed");
    target.dispatchEvent(event);
    await expect(offer.install()).resolves.toBe(false);
    expect(offer.available).toBe(false);
    await expect(offer.install()).resolves.toBe(false); // nothing to show
    target.dispatchEvent(event);
    expect(offer.available).toBe(true);
  });

  it("an install from the browser's menu hides the offer", () => {
    const { target, offer, event } = offerWith("accepted");
    target.dispatchEvent(event);
    target.dispatchEvent(new Event("appinstalled"));
    expect(offer.available).toBe(false);
  });

  it("closing the banner is remembered", () => {
    localStorage.clear();
    expect(bannerDismissed()).toBe(false);
    dismissBanner();
    expect(bannerDismissed()).toBe(true);
  });
});
