import { LICENCES_URL, PRIVACY_URL, SUPPORT_URL, TERMS_URL } from "../brand";
import { arrowKeys } from "../utils/arrowKeys";
import type { Abilities, Capability } from "../utils/capabilities";
import { GetTheApp } from "./GetTheApp";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { THEME_COLOR, TINTS, TINT_LABEL, TINT_SWATCH, isTint, lastTint, type ThemeChoice } from "../utils/theme";
import type { Tv } from "../utils/tvs";
import type { VoicePrefs } from "../protocol";
import type { MicMode } from "../hooks/useVoice";
import { resetAppCache } from "../utils/resetCache";
import type { PairParams } from "../connection/roomConnection";
import { AskFirst } from "./AskFirst";
import { thisDevice } from "../utils/thisDevice";
import { Icon } from "./Icon";
import { NameForm } from "./NameForm";
import { Sheet } from "./Sheet";
import { PairPanel } from "./PairPanel";
import { Unfold } from "./Unfold";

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
  /** What this TV calls the person with this phone (it lists "phone_names"). */
  myName?: { name: string; change: (name: string) => void };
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
  onCode?: (code: string, invite: boolean) => void;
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
  /** When the PC shuts down, on this phone's clock; 0: it does not. Undefined: this PC does not say. */
  shutdownMs?: number;
  /** Dark, light, a colour or the phone's own setting. */
  theme?: { choice: ThemeChoice; choose: (choice: ThemeChoice) => void };
  /** Opens the activity log (what was sent, what the TV did, any problem). */
  onLog?: () => void;
  /** The last log entry is a problem: mark the log row. */
  logProblem?: boolean;
}

export type PowerAction = "pc_lock" | "pc_sleep" | "pc_shutdown" | "pc_cancel_shutdown";

/** The PC waits this long before it shuts down (SHUTDOWN_DELAY_S there). */
const SHUTDOWN_MS = 60_000;
/** When the shutdown this phone asked for happens: kept while Settings is closed and opened again. */
let shutdownAt = 0;
const shutdownLeft = () => Math.max(0, Math.ceil((shutdownAt - Date.now()) / 1000));

/** Lock right away; sleep and shut down ask first (a sleeping PC can't be woken from the phone). */
function PowerSection({ disabled, onPower, shutdownMs }: { disabled: boolean; onPower: (action: PowerAction) => void; shutdownMs?: number }) {
  const [asking, setAsking] = useState<"pc_sleep" | "pc_shutdown" | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [guess, setLeft] = useState(shutdownLeft);
  const [now, setNow] = useState(() => Date.now());
  // the TV's own countdown knows of a cancel by voice or on another phone; an older PC sends none
  const left = shutdownMs === undefined ? guess : Math.max(0, Math.min(SHUTDOWN_MS / 1000, Math.ceil((shutdownMs - now) / 1000))); // (``now`` is as old as this sheet)
  useEffect(() => {
    const id = setTimeout(() => setNow(Date.now()), 0);
    return () => clearTimeout(id);
  }, [shutdownMs]);
  useEffect(() => {
    if (left <= 0) return;
    const id = setInterval(() => {
      setLeft(shutdownLeft());
      setNow(Date.now());
    }, 1000);
    return () => clearInterval(id);
  }, [left]);
  useEffect(() => {
    if (asking) cancel.current?.focus(); // the safe answer, now that the button that asked is gone
  }, [asking]);
  const question = {
    pc_sleep: "Put the PC to sleep? You can't wake it from this phone: use its power button or keyboard.",
    pc_shutdown: "Shut the PC down in 1 minute? Everything closes. You can still cancel during that minute.",
  };
  const button = "press flex min-h-12 flex-col items-center justify-center gap-0.5 rounded-key bg-surface text-xs ring-1 ring-line disabled:opacity-40";
  return (
    <div className="space-y-2">
      {asking ? (
        <div className="fade space-y-3 rounded-key p-3 ring-1 ring-line" role="alertdialog" aria-label="Confirm">
          <p className="text-sm">{question[asking]}</p>
          <div className="grid grid-cols-2 gap-2">
            <button ref={cancel} type="button" onClick={() => setAsking(null)} className="press keycap min-h-11 text-sm font-medium">
              Cancel
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                onPower(asking);
                if (asking === "pc_shutdown") {
                  shutdownAt = Date.now() + SHUTDOWN_MS;
                  setLeft(SHUTDOWN_MS / 1000);
                }
                setAsking(null);
              }}
              className="press keycap min-h-11 bg-bad-fill text-sm font-semibold text-on-bad"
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
      {(left > 0 || shutdownMs === undefined) && ( // an older PC does not say whether one is coming
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          onPower("pc_cancel_shutdown");
          shutdownAt = 0;
          setLeft(0);
        }}
        className={left > 0 ? "press keycap keycap-lit min-h-12 w-full text-sm font-semibold" : "press min-h-11 w-full rounded-key text-sm text-muted underline underline-offset-2 disabled:opacity-40"}
      >
        {left > 0 ? `Cancel the shutdown · ${left} s left` : "Cancel a shutdown"}
      </button>
      )}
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
  const box = useRef<HTMLElement>(null);
  const wasOpen = useRef(open);
  useEffect(() => {
    const opened = open && !wasOpen.current;
    wasOpen.current = open;
    if (!opened) return;
    const quiet = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    // once it has its full height: a group near the bottom edge would open out of sight
    const later = setTimeout(() => {
      const el = box.current;
      const page = el?.closest(".sheet-body");
      if (!el || !page) return;
      const below = el.getBoundingClientRect().bottom - page.getBoundingClientRect().bottom + 24;
      const room = el.getBoundingClientRect().top - page.getBoundingClientRect().top - 12;
      if (below > 0) page.scrollBy({ top: Math.min(below, room), behavior: quiet ? "auto" : "smooth" });
    }, quiet ? 0 : 230);
    return () => clearTimeout(later);
  }, [open]);
  return (
    <section ref={box} className="card-surface overflow-hidden rounded-card" aria-label={title}>
      <h3>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={onToggle}
          className="press-soft flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left"
        >
          <span className="flex h-9 w-9 flex-none items-center justify-center rounded-key bg-key text-accent shadow-key" aria-hidden>
            <Icon name={icon} size={18} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-base font-semibold">{title}</span>
            <span className="block truncate text-xs text-muted">{hint}</span>
          </span>
          <span className={`text-muted transition-transform duration-200 ${open ? "rotate-180" : ""}`} aria-hidden>
            <Icon name="chevronDown" size={18} />
          </span>
        </button>
      </h3>
      <Unfold open={open} id={id}>
        <div className="space-y-3 border-t border-line px-4 pb-4 pt-3">{children}</div>
      </Unfold>
    </section>
  );
}

/** One switch row inside a group. */
function Row({ title, detail, children }: { title: string; detail: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <div className="min-w-0 flex-1">
        <p className="text-base font-medium">{title}</p>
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

const MODE_ICON = { dark: "moon", light: "sun", colour: "drop", system: "phone" } as const satisfies Record<Mode, string>;

const modeOf = (choice: ThemeChoice): Mode => (isTint(choice) ? "colour" : choice);

type GroupId = "audio" | "tv" | "power" | "phone";

export function SettingsSheet({
  shutdownMs,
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
  myName,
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
  const has = (cap: Capability) => abilities?.has(cap) ?? true;
  const agentLabel = abilities?.name || "PC app";
  const [addingTv, setAddingTv] = useState(false);
  const [open, setOpen] = useState<GroupId | null>(null);
  const toggle = (id: GroupId) => setOpen((now) => (now === id ? null : id));
  const showAudio = (!guest && has("voice_replies")) || micModeApplies;
  const showTv = !guest && (has("adblock") || has("tv_qr"));
  const showPower = !guest && (onPower !== undefined || abilities?.needsApp("power") === true);
  const segment = "min-h-11 rounded-key text-sm transition-colors";
  const segOn = "bg-key font-semibold text-fg shadow-key";

  return (
    <Sheet label="Settings" title="Settings" onClose={onClose}>
        <section aria-label="Your TVs">
          <h3 className="mb-2 heading">Your TVs</h3>
          <ul className="space-y-2">
            {tvs.map((t) => (
              <li key={t.pairing.roomId} className="flex items-center gap-2">
                <label className="field relative flex min-w-0 flex-1 items-center gap-2 pl-3.5 has-[input:focus-visible]:ring-2 has-[input:focus-visible]:ring-accent">
                <span className="flex-none text-muted" aria-hidden>
                  <Icon name="tv" size={18} />
                </span>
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
                  className="min-h-11 min-w-0 flex-1 bg-transparent text-base text-fg outline-none"
                />
                <span className="flex-none text-muted" aria-hidden>
                  <Icon name="pencil" size={14} />
                </span>
                </label>
                {t.pairing.roomId === currentRoom && <span className="flex-none text-xs font-medium text-accent">This one</span>}
              </li>
            ))}
          </ul>
          <div className="mt-2 grid grid-cols-2 gap-2">
            {onInvite && (
              <button type="button" onClick={onInvite} className="press col-span-2 flex min-h-12 w-full items-center justify-center gap-2 rounded-key bg-accent shadow-key font-semibold text-ink">
                Invite a friend
              </button>
            )}
            {!(addingTv && onScan && onCode) && (
              <button
                type="button"
                onClick={() => setAddingTv(true)}
                className="press keycap col-span-2 flex min-h-11 w-full items-center justify-center gap-2 rounded-key text-sm"
              >
                <Icon name="plus" size={16} /> Add another TV
              </button>
            )}
          </div>
          {addingTv && onScan && onCode && <PairPanel onScan={onScan} onCode={onCode} />}
        </section>

        {theme && (
          <section aria-labelledby="look-h" className="mt-6">
            <h3 id="look-h" className="mb-2 heading">
              Appearance
            </h3>
            <div className="well grid grid-cols-4 gap-1 rounded-bed p-1" role="radiogroup" aria-labelledby="look-h" onKeyDown={arrowKeys}>
              {MODES.map(([id, label]) => {
                const on = modeOf(theme.choice) === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    tabIndex={on ? 0 : -1}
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
              <div className="fade mt-2 flex flex-wrap justify-between gap-2 px-1" role="radiogroup" aria-label="Colour" onKeyDown={arrowKeys}>
                {TINTS.map((tint) => {
                  const on = theme.choice === tint;
                  return (
                    <button
                      key={tint}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      tabIndex={on ? 0 : -1}
                      aria-label={TINT_LABEL[tint]}
                      title={TINT_LABEL[tint]}
                      onClick={() => theme.choose(tint)}
                      className="press flex min-h-11 min-w-11 items-center justify-center rounded-key"
                    >
                      <span
                        aria-hidden
                        className={`block h-9 w-9 rounded-full transition-transform ${on ? "scale-110 ring-2 ring-offset-2 ring-offset-canvas" : "ring-1 ring-line"}`}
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
          <p className="mt-6 card-surface rounded-card p-4 text-sm text-muted">
            You&apos;re a guest on this TV. How it talks, its browser and its code are set on the owner&apos;s phone.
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
                        <legend className="heading">Style</legend>
                        <div className="well grid grid-cols-3 gap-1 rounded-bed p-1">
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
                        <legend className="heading">Voice</legend>
                        <div className="grid grid-cols-2 gap-2">
                          {VOICES.map((v) => (
                            <button
                              key={v.id}
                              type="button"
                              aria-pressed={voice.voice === v.id}
                              disabled={disabled}
                              onClick={() => onCommand(v.say)}
                              className={`press rounded-key bg-key shadow-key min-h-14 px-3 text-left ring-1 disabled:opacity-40 ${
                                voice.voice === v.id ? "ring-2 ring-accent" : "ring-transparent"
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
                          className="press min-h-11 rounded-key bg-accent shadow-key px-6 text-sm font-bold text-ink disabled:opacity-40"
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
                  <p id="mic-h" className="heading">
                    Microphone
                  </p>
                  <div className="well grid grid-cols-2 gap-1 rounded-bed p-1" role="group" aria-labelledby="mic-h">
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
                  <p className="text-base font-medium">QR code on the TV</p>
                  <p className="text-xs text-muted">It hides itself once a phone is connected and stays hidden, even if your phone locks.</p>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => onCommand("show the qr code")}
                      className="press keycap min-h-11 rounded-key text-sm font-medium disabled:opacity-40"
                    >
                      Show QR
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => onCommand("hide the qr code")}
                      className="press keycap min-h-11 rounded-key text-sm font-medium disabled:opacity-40"
                    >
                      Hide QR
                    </button>
                  </div>
                  {has("remove_guests") ? (
                    <>
                      <p className="pt-1 text-xs text-muted">
                        Friends who scan the QR join as guests: playback, volume, tabs and voice, no touchpad or keyboard. When they leave, make a
                        new code and their phones stop working.
                      </p>
                      <AskFirst
                        label="New QR code · remove guests"
                        question="Make a new QR code? Old codes stop working and every guest phone is removed. Your phones keep working."
                        confirm="New QR code"
                        disabled={disabled}
                        onConfirm={() => onCommand("reset the qr code")}
                      />
                      <AskFirst
                        label="Remove every other phone"
                        question="Remove every other phone? Only this phone keeps working, and the QR code changes. Others must scan again."
                        confirm="Remove phones"
                        disabled={disabled}
                        onConfirm={() => onCommand("remove every other phone")}
                        className="text-bad"
                      />
                    </>
                  ) : (
                    <AskFirst
                      label="Reset QR code"
                      question="Reset the QR code? Old QR codes stop working. Phones already paired keep working."
                      confirm="Reset QR code"
                      disabled={disabled}
                      onConfirm={() => onCommand("reset the qr code")}
                    />
                  )}
                </div>
              )}
            </Group>
          )}

          {showPower && (
            <Group title="PC power" hint="Lock · sleep · shut down" icon="power" open={open === "power"} onToggle={() => toggle("power")}>
              {onPower ? <PowerSection disabled={disabled} onPower={onPower} shutdownMs={shutdownMs} /> : <GetTheApp compact detail="Lock, sleep and shut down the computer from this phone." />}
            </Group>
          )}

          <Group title={`This ${thisDevice()}`} hint={myName ? "Your name · lock screen · rotation" : "Lock screen · rotation · newest version"} icon="phone" open={open === "phone"} onToggle={() => toggle("phone")}>
            {myName && (
              <div className="space-y-2">
                <p className="text-base font-medium">Your name</p>
                <p className="text-sm text-muted">What friends and the TV call you.</p>
                <NameForm key={myName.name} name={myName.name} disabled={disabled} onName={myName.change} />
              </div>
            )}
            {onInstall && (
              <Row title="Install the app" detail="Puts the remote on your home screen: it opens full screen and faster, and stays paired.">
                <button type="button" onClick={onInstall} className="press min-h-11 shrink-0 rounded-key bg-accent shadow-key px-4 text-sm font-semibold text-ink">
                  Install
                </button>
              </Row>
            )}
            {lockScreen && (
              <Row
                title="Lock-screen controls"
                detail="Control the TV without unlocking this phone. It pauses this phone's own music and uses a little more battery."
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
                {version ? `${agentLabel} ${version}. ` : ""}Loads this page afresh, if something looks old or stuck. You stay paired and keep your favourites.
              </p>
            </div>
          </Group>

          {onLog && (
            <button
              type="button"
              onClick={onLog}
              className="press-soft flex min-h-14 w-full items-center gap-3 card-surface rounded-card px-4 py-3 text-left"
            >
              <span className="relative flex h-9 w-9 flex-none items-center justify-center rounded-key bg-key text-accent shadow-key" aria-hidden>
                <Icon name="list" size={18} />
                {logProblem && <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-bad ring-2 ring-canvas" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-base font-semibold">Activity</span>
                <span className="block truncate text-xs text-muted">{logProblem ? "The last thing didn't work: see why" : `What this ${thisDevice()} sent and what the TV did`}</span>
              </span>
              <span className="-rotate-90 text-muted" aria-hidden>
                <Icon name="chevronDown" size={18} />
              </span>
            </button>
          )}
        </div>

        <div className="mt-6">
          <AskFirst
            label={tvs.length > 1 ? "Forget this TV" : `Forget this ${thisDevice()}`}
            question={
              guest || tvs.length > 1
                ? `Forget this TV? This ${thisDevice()} stops being its remote, and needs the code on the TV to come back.`
                : `Forget the pairing? This ${thisDevice()} stops being a remote. It needs the code on the TV to come back, and joins as a guest if someone else owns the TV.`
            }
            confirm="Forget"
            onConfirm={onUnpair}
          />
        </div>
        <nav aria-label="About" className="mt-4 flex flex-wrap justify-center gap-x-4 gap-y-2 text-xs text-muted">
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
    </Sheet>
  );
}

function ResetCache() {
  const [working, setWorking] = useState(false);
  if (working) return <p className="waiting flex min-h-11 items-center justify-center text-sm text-muted" role="status">Reloading…</p>;
  return (
    <AskFirst
      label="Get the newest version"
      question="Reload the newest version of this page?"
      confirm="Yes, reload"
      onConfirm={() => {
        setWorking(true);
        void resetAppCache();
      }}
    />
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
      className="group relative flex h-11 w-14 flex-none items-center disabled:opacity-45"
    >
      <span aria-hidden className={`h-8 w-14 rounded-full transition-colors duration-150 ${checked ? "bg-accent" : "well"}`} />
      <span
        aria-hidden
        className={`absolute left-1 flex size-6 items-center justify-center rounded-full shadow-key transition-transform duration-200 ease-out ${checked ? "translate-x-6 bg-ink text-accent" : "bg-key text-transparent ring-1 ring-muted"}`}
      >
        <Icon name="check" size={14} />
      </span>
    </button>
  );
}
