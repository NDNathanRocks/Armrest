import { LICENCES_URL, PRIVACY_URL, SUPPORT_URL, TERMS_URL } from "../brand";
import { useScrollLock } from "../hooks/useScrollLock";
import type { Abilities, Capability } from "../utils/capabilities";
import { GetTheApp } from "./GetTheApp";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { THEME_COLOR, TINTS, TINT_LABEL, TINT_SWATCH, isTint, lastTint, type ThemeChoice } from "../utils/theme";
import type { Tv } from "../utils/tvs";
import type { VoicePrefs } from "../protocol";
import type { MicMode } from "../hooks/useVoice";
import { resetAppCache } from "../utils/resetCache";
import type { PairParams } from "../connection/roomConnection";
import { Icon } from "./Icon";
import { PairPanel } from "./PairPanel";

type Style = VoicePrefs["style"];
type Voice = VoicePrefs["voice"];

/**
 * Spoken-reply choices. Each one is sent to the TV as the same words you could say out loud
 * ("turn voice replies off", "use the british female voice"), so the sheet and your voice are
 * one feature and the TV (not this phone) remembers the answer.
 */
export const STYLES: readonly { id: Style; label: string; sample: string }[] = [
  { id: "jarvis", label: "Butler", sample: "“Now playing The Weeknd on YouTube Music.”" },
  { id: "friendly", label: "Friendly", sample: "“You got it! Playing The Weeknd.”" },
  { id: "brief", label: "Brief", sample: "“Playing The Weeknd.”" },
];

export const VOICES: readonly { id: Voice; label: string; hint: string; say: string }[] = [
  { id: "british_male", label: "Sterling", hint: "British, male", say: "use the british male voice" },
  { id: "british_female", label: "Aurora", hint: "British, female", say: "use the british female voice" },
  { id: "us_male", label: "Chill", hint: "American, male", say: "use the american male voice" },
  { id: "us_female", label: "Aria", hint: "American, female", say: "use the american female voice" },
];

const ENGINES: Record<VoicePrefs["engine"], string> = {
  elevenlabs: "ElevenLabs",
  edge: "Microsoft neural voices",
  windows: "Windows voices",
  none: "",
};

interface Props {
  voice: VoicePrefs;
  adblock: boolean;
  micMode: MicMode;
  /** False on phones: their mic is the keyboard's dictation, so tap/hold does not apply. */
  micModeApplies?: boolean;
  /** The connected PC app's version, shown for support. */
  version?: string;
  disabled: boolean;
  /** Send a command to the TV (the same words you could say). */
  onCommand: (text: string) => void;
  onMicMode: (mode: MicMode) => void;
  onUnpair: () => void;
  onClose: () => void;
  /** Every TV this phone paired with (rename here; scan another TV's QR to add one). */
  tvs?: Tv[];
  currentRoom?: string | null;
  /** A guest phone: the PC refuses its settings changes, so they are not offered. */
  guest?: boolean;
  onRenameTv?: (roomId: string, label: string) => void;
  /** Lock / sleep / shut down the PC: owners of a 0.6.0+ PC only (absent = not offered). */
  onPower?: (action: PowerAction) => void;
  /** Add another TV from inside the app (scan its QR or type its code). */
  onScan?: (params: PairParams) => void;
  onCode?: (code: string) => void;
  /** Lock-screen player controls (Media Session). Absent: this phone's browser has none. */
  lockScreen?: { enabled: boolean; choose: (on: boolean) => void };
  /** Install the remote as an app (the browser offers it; absent: installed, or not offered). */
  onInstall?: () => void;
  /** Keep the upright layout when the phone is turned on its side (and lock it where allowed). */
  portraitLock?: { enabled: boolean; choose: (on: boolean) => void };
  /** Show the invite QR on this phone (owners of a 0.8.0+ PC; absent = not offered). */
  onInvite?: () => void;
  /** What the TV's agent can do; absent: everything (an older PC, and tests). */
  abilities?: Abilities;
  /** Dark, light, a colour or the phone's own setting. */
  theme?: { choice: ThemeChoice; choose: (choice: ThemeChoice) => void };
  /** Opens the activity log (what was sent, what the TV did, any problem). */
  onLog?: () => void;
  /** The last log entry is a problem: mark the log row. */
  logProblem?: boolean;
}

export type PowerAction = "pc_lock" | "pc_sleep" | "pc_shutdown" | "pc_cancel_shutdown";

/** Lock right away; sleep and shut down ask first (a sleeping PC can't be woken from the phone). */
function PowerSection({ disabled, onPower }: { disabled: boolean; onPower: (action: PowerAction) => void }) {
  const [asking, setAsking] = useState<"pc_sleep" | "pc_shutdown" | null>(null);
  const question = {
    pc_sleep: "Put the PC to sleep? You can't wake it from this phone: use its power button or keyboard.",
    pc_shutdown: "Shut the PC down in 1 minute? Everything closes. You can still cancel during that minute.",
  };
  const button = "press flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-xl bg-surface text-xs ring-1 ring-line disabled:opacity-40";
  return (
    <div className="space-y-2">
      {asking ? (
        <div className="space-y-2 rounded-2xl bg-surface p-4 ring-1 ring-line" role="alertdialog" aria-label="Confirm">
          <p className="text-sm">{question[asking]}</p>
          <div className="flex gap-2">
            <button type="button" onClick={() => setAsking(null)} className="press min-h-11 flex-1 rounded-xl ring-1 ring-line">
              Cancel
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                onPower(asking);
                setAsking(null);
              }}
              className="press min-h-11 flex-1 rounded-xl bg-rose-500 font-semibold text-[#fff] disabled:opacity-40"
            >
              {asking === "pc_sleep" ? "Sleep" : "Shut down"}
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-3 gap-2">
          <button type="button" disabled={disabled} onClick={() => onPower("pc_lock")} className={button}>
            <Icon name="lock" size={18} /> Lock
          </button>
          <button type="button" disabled={disabled} onClick={() => setAsking("pc_sleep")} className={button}>
            <Icon name="moon" size={18} /> Sleep
          </button>
          <button type="button" disabled={disabled} onClick={() => setAsking("pc_shutdown")} className={button}>
            <Icon name="power" size={18} /> Shut down
          </button>
        </div>
      )}
      <button
        type="button"
        disabled={disabled}
        onClick={() => onPower("pc_cancel_shutdown")}
        className="min-h-11 w-full rounded-xl text-sm text-muted ring-1 ring-line active:bg-surface disabled:opacity-40"
      >
        Cancel a shutdown
      </button>
    </div>
  );
}

/**
 * A settings group that opens and closes, so the sheet starts as a short list of headings. Closed
 * groups are not rendered at all; what is open is remembered while the sheet is open.
 */
function Group({
  title,
  hint,
  icon,
  open,
  onToggle,
  children,
}: {
  title: string;
  hint: string;
  icon: "speaker" | "tv" | "power" | "phone";
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="overflow-hidden rounded-2xl bg-surface ring-1 ring-line" aria-label={title}>
      <h3>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={onToggle}
          className="press-soft flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left"
        >
          <span className="flex h-9 w-9 flex-none items-center justify-center rounded-xl bg-accent/15 text-accent" aria-hidden>
            <Icon name={icon} size={18} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[15px] font-semibold">{title}</span>
            <span className="block truncate text-xs text-muted">{hint}</span>
          </span>
          <span className={`text-muted transition-transform duration-200 ${open ? "rotate-180" : ""}`} aria-hidden>
            <Icon name="chevronDown" size={18} />
          </span>
        </button>
      </h3>
      {open && (
        <div id={id} className="fade space-y-3 border-t border-line px-4 pb-4 pt-3">
          {children}
        </div>
      )}
    </section>
  );
}

/** One switch row inside a group. */
function Row({ title, detail, children }: { title: string; detail: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <div className="min-w-0 flex-1">
        <p className="text-[15px] font-medium">{title}</p>
        <p className="mt-0.5 text-xs text-muted">{detail}</p>
      </div>
      {children}
    </div>
  );
}

type Mode = "dark" | "light" | "colour" | "system";

const MODES: readonly (readonly [Mode, string])[] = [
  ["dark", "Dark"],
  ["light", "Light"],
  ["colour", "Colour"],
  ["system", "Auto"],
];

const MODE_ICON = { dark: "moon", light: "sun", colour: "heart", system: "phone" } as const satisfies Record<Mode, string>;

const modeOf = (choice: ThemeChoice): Mode => (isTint(choice) ? "colour" : choice);

type GroupId = "audio" | "tv" | "power" | "phone";

export function SettingsSheet({
  voice,
  adblock,
  micMode,
  micModeApplies = true,
  version,
  disabled,
  onCommand,
  onMicMode,
  onUnpair,
  onClose,
  tvs = [],
  currentRoom = null,
  onRenameTv,
  guest = false,
  onPower,
  onScan,
  onCode,
  lockScreen,
  onInstall,
  portraitLock,
  onInvite,
  abilities,
  theme,
  onLog,
  logProblem = false,
}: Props) {
  useScrollLock();
  const has = (cap: Capability) => abilities?.has(cap) ?? true;
  const agentLabel = abilities?.name || "PC app";
  const closeRef = useRef<HTMLButtonElement>(null);
  const [addingTv, setAddingTv] = useState(false);
  const [open, setOpen] = useState<GroupId | null>(null);
  const toggle = (id: GroupId) => setOpen((now) => (now === id ? null : id));
  // Focus Done once, when the sheet opens. This used to run again on every render of the app,
  // which happens when the keyboard opens, so naming a TV lost the field as soon as it was tapped.
  const latestClose = useRef(onClose);
  useEffect(() => {
    latestClose.current = onClose;
  });
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && latestClose.current();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const showAudio = (!guest && has("voice_replies")) || micModeApplies;
  const showTv = !guest && (has("adblock") || has("tv_qr"));
  const showPower = !guest && (onPower !== undefined || abilities?.needsApp("power") === true);
  const segment = "min-h-11 rounded-lg text-sm transition-colors";
  const segOn = "bg-white/15 font-semibold text-white shadow-sm";

  return (
    <div role="dialog" aria-modal="true" aria-label="Settings" className="fade fixed inset-0 z-50 flex flex-col justify-end bg-black/60">
      <button type="button" aria-label="Close settings" tabIndex={-1} className="flex-1 cursor-default touch-none" onClick={onClose} />
      <div className="sheet mx-auto max-h-[88%] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-3xl bg-canvas px-4 pb-[calc(env(safe-area-inset-bottom)+1.25rem)] pt-3 ring-1 ring-line">
        <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-line" aria-hidden />
        <header className="mb-4 flex items-center gap-2">
          <h2 className="flex-1 text-lg font-semibold">Settings</h2>
          <button ref={closeRef} type="button" onClick={onClose} className="press min-h-11 rounded-full bg-line px-5 text-sm font-medium text-zinc-100">
            Done
          </button>
        </header>

        <section aria-label="Your TVs">
          <h3 className="mb-2 px-1 text-xs font-semibold uppercase tracking-widest text-muted">Your TVs</h3>
          <ul className="space-y-2">
            {tvs.map((t) => (
              <li key={t.pairing.roomId} className="flex items-center gap-2">
                <input
                  aria-label={`Name of ${t.label}`}
                  defaultValue={t.label}
                  maxLength={32}
                  enterKeyHint="done"
                  onKeyDown={(e) => {
                    if (e.key === "Enter") e.currentTarget.blur();
                  }}
                  onBlur={(e) => {
                    const name = e.target.value.trim();
                    if (name && name !== t.label) onRenameTv?.(t.pairing.roomId, name);
                  }}
                  className="min-h-11 min-w-0 flex-1 rounded-xl bg-surface px-3 text-base ring-1 ring-line focus:outline-none focus:ring-2 focus:ring-accent"
                />
                {t.pairing.roomId === currentRoom && <span className="flex-none text-xs font-medium text-accent">This one</span>}
              </li>
            ))}
          </ul>
          <div className="mt-2 grid grid-cols-2 gap-2">
            {onInvite && (
              <button type="button" onClick={onInvite} className="press col-span-2 flex min-h-12 w-full items-center justify-center gap-2 rounded-xl bg-accent font-semibold text-ink">
                Hand the remote to a friend
              </button>
            )}
            {!(addingTv && onScan && onCode) && (
              <button
                type="button"
                onClick={() => setAddingTv(true)}
                className="press col-span-2 flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-surface text-sm ring-1 ring-line"
              >
                <Icon name="plus" size={16} /> Add another TV
              </button>
            )}
          </div>
          {addingTv && onScan && onCode && <PairPanel onScan={onScan} onCode={onCode} />}
        </section>

        {theme && (
          <section aria-labelledby="look-h" className="mt-6">
            <h3 id="look-h" className="mb-2 px-1 text-xs font-semibold uppercase tracking-widest text-muted">
              Appearance
            </h3>
            <div className="grid grid-cols-4 gap-1 rounded-xl bg-surface p-1 ring-1 ring-line" role="radiogroup" aria-labelledby="look-h">
              {MODES.map(([id, label]) => {
                const on = modeOf(theme.choice) === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    // Colour asks which one: the row of colours below opens, on the one used last
                    onClick={() => theme.choose(id === "colour" ? (isTint(theme.choice) ? theme.choice : lastTint()) : id)}
                    className={`${segment} flex items-center justify-center gap-1.5 ${on ? segOn : "text-muted"}`}
                  >
                    <Icon name={MODE_ICON[id]} size={15} />
                    {label}
                  </button>
                );
              })}
            </div>
            {isTint(theme.choice) && (
              <div className="fade mt-2 flex flex-wrap justify-between gap-2 px-1" role="radiogroup" aria-label="Colour">
                {TINTS.map((tint) => {
                  const on = theme.choice === tint;
                  return (
                    <button
                      key={tint}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      aria-label={TINT_LABEL[tint]}
                      title={TINT_LABEL[tint]}
                      onClick={() => theme.choose(tint)}
                      className="press flex min-h-11 min-w-11 items-center justify-center rounded-full"
                    >
                      <span
                        aria-hidden
                        className={`block h-9 w-9 rounded-full transition-transform ${on ? "scale-110 ring-2 ring-offset-2 ring-offset-canvas" : "ring-1 ring-black/10"}`}
                        style={{ background: `linear-gradient(135deg, ${THEME_COLOR[tint]} 0 34%, ${TINT_SWATCH[tint]} 34%)`, ["--tw-ring-color" as string]: on ? TINT_SWATCH[tint] : undefined }}
                      />
                    </button>
                  );
                })}
              </div>
            )}
            {theme.choice === "system" && <p className="mt-1.5 px-1 text-xs text-muted">Follows this phone&apos;s light or dark setting.</p>}
          </section>
        )}

        {guest && (
          <p className="mt-6 rounded-2xl bg-surface p-4 text-sm text-zinc-400 ring-1 ring-line">
            This phone is a guest: the TV&apos;s voice, browsing and QR settings are for the owner&apos;s phones.
          </p>
        )}

        <div className="mt-6 space-y-2.5">
          {showAudio && (
            <Group
              title="Voice & audio"
              hint={!guest && has("voice_replies") ? `Voice replies ${voice.enabled ? "on" : "off"}${micModeApplies ? " · microphone" : ""}` : "Microphone"}
              icon="speaker"
              open={open === "audio"}
              onToggle={() => toggle("audio")}
            >
              {!guest && has("voice_replies") && (
                <>
                  <Row title="Voice replies" detail="The TV tells you what it just did. Saved on this TV for everyone.">
                    <Switch
                      label="Voice replies"
                      checked={voice.enabled}
                      disabled={disabled}
                      onChange={(on) => onCommand(on ? "turn voice replies on" : "turn voice replies off")}
                    />
                  </Row>
                  {voice.enabled && (
                    <>
                      <fieldset className="space-y-2">
                        <legend className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Style</legend>
                        <div className="grid grid-cols-3 gap-1 rounded-xl bg-canvas p-1 ring-1 ring-line">
                          {STYLES.map((st) => (
                            <button
                              key={st.id}
                              type="button"
                              aria-pressed={voice.style === st.id}
                              disabled={disabled}
                              onClick={() => onCommand(`set the style to ${st.id}`)}
                              className={`${segment} ${voice.style === st.id ? segOn : "text-muted"} disabled:opacity-40`}
                            >
                              {st.label}
                            </button>
                          ))}
                        </div>
                        <p className="text-xs text-muted">{STYLES.find((st) => st.id === voice.style)?.sample}</p>
                      </fieldset>

                      <fieldset className="space-y-2">
                        <legend className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Voice</legend>
                        <div className="grid grid-cols-2 gap-2">
                          {VOICES.map((v) => (
                            <button
                              key={v.id}
                              type="button"
                              aria-pressed={voice.voice === v.id}
                              disabled={disabled}
                              onClick={() => onCommand(v.say)}
                              className={`press min-h-14 rounded-xl px-3 text-left ring-1 disabled:opacity-40 ${
                                voice.voice === v.id ? "bg-accent/15 ring-accent" : "bg-canvas ring-line"
                              }`}
                            >
                              <span className="block text-sm font-semibold">{v.label}</span>
                              <span className="block text-xs text-muted">{v.hint}</span>
                            </button>
                          ))}
                        </div>
                      </fieldset>

                      <Row title="Also after button taps" detail="Off: it only speaks after commands you say out loud.">
                        <Switch
                          label="Speak after button taps"
                          checked={voice.buttons}
                          disabled={disabled}
                          onChange={(on) => onCommand(on ? "speak for button taps" : "don't speak for buttons")}
                        />
                      </Row>

                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() => onCommand("test the voice")}
                          className="press min-h-11 rounded-full bg-accent px-6 text-sm font-bold text-ink disabled:opacity-40"
                        >
                          Hear it
                        </button>
                        {voice.engine !== "none" && <p className="text-xs text-muted">Speaking with {ENGINES[voice.engine]}</p>}
                      </div>
                    </>
                  )}
                </>
              )}

              {micModeApplies && (
                <div className="space-y-2">
                  <p id="mic-h" className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
                    Microphone
                  </p>
                  <div className="grid grid-cols-2 gap-1 rounded-xl bg-canvas p-1 ring-1 ring-line" role="group" aria-labelledby="mic-h">
                    {(
                      [
                        ["tap", "Tap to talk"],
                        ["hold", "Hold to talk"],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={micMode === id}
                        onClick={() => onMicMode(id)}
                        className={`${segment} ${micMode === id ? segOn : "text-muted"}`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </Group>
          )}

          {showTv && (
            <Group
              title="TV screen"
              hint={[has("adblock") ? "Pop-up protection" : null, has("tv_qr") ? "QR code" : null].filter(Boolean).join(" · ")}
              icon="tv" open={open === "tv"} onToggle={() => toggle("tv")}>
              {has("adblock") && (
                <Row title="Pop-up protection" detail="Closes tabs that other websites open on their own. Links you pick from search results always open.">
                  <Switch
                    label="Pop-up protection"
                    checked={adblock}
                    disabled={disabled}
                    // the older wording: every PC version understands it
                    onChange={(on) => onCommand(on ? "turn on ad blocking" : "turn off ad blocking")}
                  />
                </Row>
              )}
              {has("tv_qr") && (
                <div className="space-y-2">
                  <p className="text-[15px] font-medium">QR code on the TV</p>
                  <p className="text-xs text-muted">It hides itself once a phone is connected and stays hidden, even if your phone locks.</p>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => onCommand("show the qr code")}
                      className="press min-h-11 rounded-xl bg-canvas text-sm font-medium ring-1 ring-line disabled:opacity-40"
                    >
                      Show QR
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => onCommand("hide the qr code")}
                      className="press min-h-11 rounded-xl bg-canvas text-sm font-medium ring-1 ring-line disabled:opacity-40"
                    >
                      Hide QR
                    </button>
                  </div>
                  {has("remove_guests") ? (
                    <>
                      <p className="pt-1 text-xs text-muted">
                        Friends who scan the QR join as guests: media and volume, no touchpad or keyboard. When they leave, make a
                        new code and their phones stop working.
                      </p>
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => {
                          if (window.confirm("Make a new QR code? Old codes stop working and every guest phone is removed. Your phones keep working.")) {
                            onCommand("reset the qr code");
                          }
                        }}
                        className="press min-h-11 w-full rounded-xl bg-canvas text-sm font-medium ring-1 ring-line disabled:opacity-40"
                      >
                        New QR code · remove guests
                      </button>
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => {
                          if (window.confirm("Remove every other phone? Only this phone keeps working, and the QR code changes. Others must scan again.")) {
                            onCommand("remove every other phone");
                          }
                        }}
                        className="min-h-11 w-full rounded-xl text-sm text-rose-300 ring-1 ring-line active:bg-surface disabled:opacity-40"
                      >
                        Remove every other phone
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => {
                        if (window.confirm("Reset the QR code? Old QR codes stop working. Phones already paired keep working.")) {
                          onCommand("reset the qr code");
                        }
                      }}
                      className="min-h-11 w-full rounded-xl text-sm text-muted ring-1 ring-line active:bg-surface disabled:opacity-40"
                    >
                      Reset QR code
                    </button>
                  )}
                </div>
              )}
            </Group>
          )}

          {showPower && (
            <Group title="PC power" hint="Lock · sleep · shut down" icon="power" open={open === "power"} onToggle={() => toggle("power")}>
              {onPower ? <PowerSection disabled={disabled} onPower={onPower} /> : <GetTheApp compact detail="Lock, sleep and shut down the computer from this phone." />}
            </Group>
          )}

          <Group title="This phone" hint="Lock screen · rotation · app cache" icon="phone" open={open === "phone"} onToggle={() => toggle("phone")}>
            {onInstall && (
              <Row title="Install the app" detail="Puts the remote on your home screen: it opens full screen and faster, and stays paired.">
                <button type="button" onClick={onInstall} className="press min-h-11 shrink-0 rounded-full bg-accent px-4 text-sm font-semibold text-zinc-950">
                  Install
                </button>
              </Row>
            )}
            {lockScreen && (
              <Row
                title="Lock-screen controls"
                detail="Shows what the TV is playing on this phone's lock screen, with play, pause, next, previous, 10-second skips, skip ad and a timeline you can drag. It plays silence to get there, so while connected it pauses music on this phone and uses a little more battery."
              >
                <Switch label="Lock-screen controls" checked={lockScreen.enabled} disabled={disabled} onChange={lockScreen.choose} />
              </Row>
            )}
            {portraitLock && (
              <Row title="Lock to portrait" detail="Off: turn the phone on its side for a big touchpad next to the remote, like a laptop. On: the remote stays upright.">
                <Switch label="Lock to portrait" checked={portraitLock.enabled} disabled={false} onChange={portraitLock.choose} />
              </Row>
            )}
            <div>
              <ResetCache />
              <p className="mt-1.5 px-1 text-xs text-muted">
                {version ? `${agentLabel} ${version}. ` : ""}Reloads the newest version of this page. You stay paired and keep your favourites.
              </p>
            </div>
          </Group>

          {onLog && (
            <button
              type="button"
              onClick={onLog}
              aria-label={logProblem ? "Activity log (there was a problem)" : "Activity log"}
              className="press-soft flex min-h-14 w-full items-center gap-3 rounded-2xl bg-surface px-4 py-3 text-left ring-1 ring-line"
            >
              <span className="relative flex h-9 w-9 flex-none items-center justify-center rounded-xl bg-accent/15 text-accent" aria-hidden>
                <Icon name="list" size={18} />
                {logProblem && <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-rose-500 ring-2 ring-canvas" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-semibold">Activity log</span>
                <span className="block truncate text-xs text-muted">{logProblem ? "The last thing didn't work: see why" : "What this phone sent and what the TV did"}</span>
              </span>
              <span className="-rotate-90 text-muted" aria-hidden>
                <Icon name="chevronDown" size={18} />
              </span>
            </button>
          )}
        </div>

        <button type="button" onClick={onUnpair} className="mt-6 min-h-11 w-full rounded-full text-sm text-zinc-500 underline underline-offset-2">
          {tvs.length > 1 ? "Forget this TV" : "Forget this phone"}
        </button>
        <nav aria-label="About" className="mt-4 flex flex-wrap justify-center gap-x-4 gap-y-2 text-xs text-zinc-500">
          {(
            [
              ["Privacy", PRIVACY_URL],
              ["Terms", TERMS_URL],
              ["Licences", LICENCES_URL],
              ["Support", SUPPORT_URL],
            ] as const
          ).map(([label, href]) => (
            <a key={label} href={href} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center underline underline-offset-2">
              {label}
            </a>
          ))}
        </nav>
      </div>
    </div>
  );
}

function ResetCache() {
  const [state, setState] = useState<"idle" | "confirm" | "working">("idle");
  if (state === "confirm") {
    return (
      <div className="flex gap-2" role="group" aria-label="Confirm reset">
        <button
          type="button"
          onClick={() => {
            setState("working");
            void resetAppCache();
          }}
          className="press min-h-11 flex-1 rounded-xl bg-accent text-sm font-semibold text-ink"
        >
          Yes, reset and reload
        </button>
        <button type="button" onClick={() => setState("idle")} className="press min-h-11 flex-1 rounded-xl bg-surface text-sm text-zinc-300 ring-1 ring-line">
          Cancel
        </button>
      </div>
    );
  }
  return (
    <button
      type="button"
      disabled={state === "working"}
      onClick={() => setState("confirm")}
      className="press flex min-h-11 w-full items-center justify-center gap-2 rounded-xl bg-canvas text-sm text-zinc-100 ring-1 ring-line disabled:opacity-50"
    >
      <Icon name="refresh" size={16} /> {state === "working" ? "Reloading…" : "Reset app cache"}
    </button>
  );
}

function Switch({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative h-8 w-14 flex-none rounded-full transition-colors disabled:opacity-40 ${checked ? "bg-accent" : "bg-line"}`}
    >
      <span className={`absolute top-1 h-6 w-6 rounded-full bg-[#fff] shadow transition-all ${checked ? "left-7" : "left-1"}`} />
    </button>
  );
}
