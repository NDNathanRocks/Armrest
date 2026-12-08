/**
 * A short buzz so a tap feels like it landed. Silently does nothing where vibration is missing.
 *
 * iPhones have no navigator.vibrate. Safari 18 does give a native switch (<input type=checkbox
 * switch>) a haptic tick when it is toggled, including through its label, so on an iPhone a tap
 * toggles a hidden one. Must run inside the user's tap, like vibrate. `ms` is ignored there:
 * the tick has one strength.
 */
export function tap(ms = 12): void {
  try {
    if (typeof navigator.vibrate === "function") {
      navigator.vibrate(ms);
      return;
    }
    if (switchHaptics()) tickSwitch();
  } catch {
    /* some browsers throw when vibration is blocked */
  }
}

let switchSupport: boolean | null = null;

/** Safari 18+ on a touch screen: the switch attribute exists and nothing else can buzz. */
export function switchHaptics(): boolean {
  if (switchSupport === null) {
    switchSupport =
      typeof document !== "undefined" &&
      typeof HTMLInputElement !== "undefined" &&
      "switch" in HTMLInputElement.prototype &&
      (navigator.maxTouchPoints ?? 0) > 0;
  }
  return switchSupport;
}

/** For tests: forget the cached feature check. */
export function resetHapticsSupport(): void {
  switchSupport = null;
}

let label: HTMLLabelElement | null = null;

function tickSwitch(): void {
  if (!label) {
    label = document.createElement("label");
    label.setAttribute("aria-hidden", "true");
    label.style.display = "none";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.setAttribute("switch", "");
    input.tabIndex = -1;
    label.appendChild(input);
    document.head.appendChild(label);
  }
  label.click();
}
