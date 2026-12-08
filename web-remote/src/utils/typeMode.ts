import { KEYBOARD_OPEN_PX } from "../hooks/useViewport";

/**
 * Type mode: the phone keyboard and a strip of touchpad together. It ends with Done, a swipe
 * down, or the keyboard closing; the last one has to be read from the viewport.
 *
 * iOS reports the keyboard as an inset (`kb`). Android Chrome with interactive-widget=
 * resizes-content shrinks the whole page instead, so `kb` stays 0 there and the keyboard shows
 * up as the visible height dropping below what it was when Type mode began (`baseline`).
 */
export interface TypeModeState {
  on: boolean;
  /** The keyboard has been seen open since entering: only then can it be seen closing. */
  sawKeyboard: boolean;
  /** Visible height when Type mode began (keyboard still down). */
  baseline: number;
  /** Wider than tall when Type mode began: a rotation ends Type mode. */
  wide: boolean;
}

export type TypeModeEvent =
  | { type: "enter"; vvh: number; wide: boolean }
  | { type: "leave" }
  | { type: "viewport"; vvh: number; kb: number; wide: boolean };

export const typeModeOff: TypeModeState = { on: false, sawKeyboard: false, baseline: 0, wide: false };

/** How much of the page the keyboard covers, by whichever measure this browser gives. */
export function keyboardCover(state: TypeModeState, vvh: number, kb: number): number {
  return Math.max(kb, state.baseline - vvh);
}

export function typeModeReducer(state: TypeModeState, ev: TypeModeEvent): TypeModeState {
  switch (ev.type) {
    case "enter":
      return state.on ? state : { on: true, sawKeyboard: false, baseline: ev.vvh, wide: ev.wide };
    case "leave":
      return state.on ? typeModeOff : state;
    case "viewport": {
      if (!state.on) return state;
      if (ev.wide !== state.wide) return typeModeOff; // rotated: the keyboard closed with it
      const cover = keyboardCover(state, ev.vvh, ev.kb);
      if (cover >= KEYBOARD_OPEN_PX) return state.sawKeyboard ? state : { ...state, sawKeyboard: true };
      // closed again (half the threshold, so a toolbar sliding about does not end it)
      if (state.sawKeyboard && cover < KEYBOARD_OPEN_PX / 2) return typeModeOff;
      return state;
    }
  }
}
