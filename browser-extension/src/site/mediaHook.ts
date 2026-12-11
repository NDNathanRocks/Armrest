/** Runs in every page's own world before its scripts (registered by tv.ts registerMediaHook):
 * remembers the handlers the site gives its media keys, so the phone's next / previous does what
 * the keyboard's media keys do. The code is the desktop app's, from snippets.gen.js. */
import { mediaSessionHook } from "./snippets.gen.js";

mediaSessionHook();
