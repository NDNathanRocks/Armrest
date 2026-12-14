import { useEffect, useMemo, useReducer, useRef, useState, type CSSProperties } from "react";
import { flushSync } from "react-dom";
import { ConnectionBadge } from "./components/ConnectionBadge";
import { FriendsBar } from "./components/FriendsBar";
import { CommandBar } from "./components/CommandBar";
import { Favorites } from "./components/Favorites";
import { Icon } from "./components/Icon";
import { KeyPad } from "./components/KeyPad";
import { LogPanel } from "./components/LogPanel";
import { NowPlayingCard } from "./components/NowPlayingCard";
import { QRScanner, readPairCode, readPairParams, stripPairParams } from "./components/QRScanner";
import type { PairParams } from "./connection/roomConnection";
import { SettingsSheet } from "./components/SettingsSheet";
import { TabList } from "./components/TabList";
import { WatchOnPhone } from "./components/WatchOnPhone";
import { APP_NAME } from "./brand";
import { AppsRow } from "./components/AppsRow";
import { BookmarkList } from "./components/BookmarkList";
import { QuestionCard } from "./components/QuestionCard";
import { Suggestions } from "./components/Suggestions";
import { TimerList } from "./components/TimerList";
import { Toasts } from "./components/Toasts";
import { TouchPad } from "./components/TouchPad";
import { TypeMode } from "./components/TypeMode";
import { InviteSheet } from "./components/InviteSheet";
import { Transport } from "./components/Transport";
import { VolumeSlider } from "./components/VolumeSlider";
import { HomeScreenGuide } from "./components/HomeScreenGuide";
import { InstallBanner } from "./components/InstallBanner";
import { useInstallOffer } from "./hooks/useInstallOffer";
import { OpenLink } from "./components/OpenLink";
import { useRoomSocket } from "./hooks/useRoomSocket";
import { useLockScreen } from "./hooks/useLockScreen";
import { useSpeech } from "./hooks/useSpeech";
import { useViewport } from "./hooks/useViewport";
import { loadMicMode, saveMicMode, type MicMode } from "./hooks/useVoice";
import { selectDevices } from "./state/roomReducer";
import { resolveEndpoint } from "./utils/config";
import { loadFavorites, saveFavorites, shareArgs, type CustomButton, type Fav, type Grid } from "./utils/favorites";
import { tap } from "./utils/haptics";
import { dismissGuide, guideDismissed, isStandalone, wantsHomeScreenGuide } from "./utils/install";
import { bannerDismissed, dismissBanner } from "./utils/installPrompt";
import { clearSharedLink, linkHost, readSharedLink } from "./utils/links";
import { loadRecents, rememberCommand } from "./utils/recents";
import { browserPairingStorage, storedRoomId, type Pairing } from "./utils/storage";
import { forgetTv, loadTvs, rememberTv, renameTv, type Tv } from "./utils/tvs";
import { CURRENT_PC, abilitiesOf, recallAgent, rememberAgent } from "./utils/capabilities";
import { applyTheme, followSystem, loadTheme, saveTheme, type ThemeChoice } from "./utils/theme";
import { GetTheApp } from "./components/GetTheApp";
import { applyPortraitLock, loadPortraitLock, loadTab, savePortraitLock, saveTab, useLandscape, type Tab } from "./utils/layout";
import { clearLaunchAction, readLaunchAction } from "./utils/launch";
import { linkNote } from "./utils/linkQuality";
import { typeModeOff, typeModeReducer } from "./utils/typeMode";

const TABS: readonly { id: Tab; label: string; aria?: string }[] = [
  { id: "remote", label: "Remote" },
  { id: "saved", label: "Browse", aria: "Browse: tabs, links and saved pages" },
  { id: "keys", label: "Keys", aria: "Keys & shortcuts" },
];

const RELEASES_URL = "https://github.com/NDNathanRocks/couch-jarvis/releases/latest";

/** How long the mic stays open for the answer to a spoken question. */
const ASK_LISTEN_MS = 8000;

export default function App() {
  const endpoint = useMemo(
    () => resolveEndpoint(import.meta.env.VITE_RELAY_WS_URL as string | undefined, window.location),
    [],
  );
  const pairParams = useMemo(() => readPairParams(window.location.search), []);
  // keeps --vvh / --kb on <html> for the dock and Type mode; the numbers drive Type mode's exit
  const viewport = useViewport();
  const [self, setSelf] = useState<Pairing | null>(null);
  const [tab, setTab] = useState<Tab>(loadTab);
  const [logOpen, setLogOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [recents, setRecents] = useState<string[]>(loadRecents);
  const [micMode, setMicMode] = useState<MicMode>(loadMicMode);
  const [favorites, setFavorites] = useState<(string | null)[]>(() => loadFavorites("remote"));
  const [keyFavorites, setKeyFavorites] = useState<(string | null)[]>(() => loadFavorites("keys"));
  const [dismissedUpdate, setDismissedUpdate] = useState<string | null>(null);
  const [tvs, setTvs] = useState<Tv[]>(loadTvs);
  // Pairing from inside the app (scanned QR or typed code) is under way.
  const [pairingInApp, setPairingInApp] = useState(false);
  // A link from Android's share menu (/share?url=...), opened on the TV once connected.
  const [shared, setShared] = useState<string | null>(() => readSharedLink(window.location));
  const [showGuide, setShowGuide] = useState(() => wantsHomeScreenGuide() && !guideDismissed());
  const install = useInstallOffer();
  const [installHidden, setInstallHidden] = useState(() => bannerDismissed() || isStandalone());
  // An Android app shortcut (?do=play_pause ...): pressed once the TV is connected.
  const [launch, setLaunch] = useState(() => readLaunchAction(window.location));
  // Another TV was picked: its name while we reconnect to it (no page reload any more).
  const [switchingTo, setSwitchingTo] = useState<string | null>(null);
  const [portraitLocked, setPortraitLocked] = useState(loadPortraitLock);
  const landscape = useLandscape(portraitLocked);
  const [typeMode, typeModeDispatch] = useReducer(typeModeReducer, typeModeOff);
  const typeInput = useRef<HTMLTextAreaElement | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [theme, setTheme] = useState<ThemeChoice>(loadTheme);
  useEffect(() => {
    applyTheme(theme);
    return followSystem(theme, () => applyTheme(theme));
  }, [theme]);
  const chooseTheme = (next: ThemeChoice) => {
    setTheme(next);
    saveTheme(next);
  };

  const { view, actions } = useRoomSocket({
    endpoint,
    pairParams,
    onPaired: (pairing) => {
      setSelf(pairing);
      setPairingInApp(false);
      setTvs(rememberTv(pairing)); // another TV's QR adds it; the others are kept
      stripPairParams(); // the room secret has been exchanged for a token: remove it from the URL
    },
    onRestored: (pairing) => {
      setSelf(pairing);
      setPairingInApp(false); // e.g. a typed code failed and the TV we had reconnects
      setTvs(rememberTv(pairing));
    },
    onUnpaired: () => {
      setSelf(null);
      setPairingInApp(false);
    },
  });

  const connected = view.connection === "online";
  const pairingNow = pairingInApp && view.connection !== "idle"; // a refused code ends as "idle"
  // Paired = we hold a token, i.e. either this session paired or a saved pairing is reconnecting.
  const paired = self !== null || (pairParams === null && !pairingNow && view.connection !== "idle");
  const progress = Object.values(view.pending).at(-1) ?? null;
  const lastIsError = view.log.at(-1)?.level === "error";
  // A guest phone (set on the PC) gets media, volume and voice: no touchpad, keys or PC settings.
  const guest = view.room.devices.find((d) => d.device_id === self?.deviceId)?.role === "guest";
  // Windows app, Mac app or browser extension: show what this TV's agent can do (an older PC by
  // its version), and on the extension say where whole-computer features live.
  // Until this TV answers, draw the controls it had last time (not a guess that swaps later).
  const roomId = self?.roomId ?? storedRoomId();
  const abilities = abilitiesOf(view.hasSnapshot ? view.room : (recallAgent(roomId) ?? CURRENT_PC));
  const agentSeen = view.hasSnapshot ? view.room : null;
  useEffect(() => {
    if (agentSeen && roomId) rememberAgent(roomId, agentSeen);
  }, [agentSeen, roomId]);
  const pageOnly = !abilities.has("touchpad") && abilities.has("page_pointer");
  const hasInput = abilities.has("touchpad") || abilities.has("keyboard") || abilities.has("page_pointer") || abilities.has("page_keyboard");
  const inputAllowed = view.room.remote_input && !guest && hasInput;
  const canSlide = abilities.has("sliders");
  const hasApps = abilities.has("apps");
  const canShare = abilities.has("share");
  const canPower = abilities.has("power") && !guest;
  // only owners let more people in (the PC refuses guests too)
  const canInvite = abilities.has("invite") && !guest;
  // This TV's button gallery: every phone copies from it, owners' phones add and remove
  const gallery = abilities.has("shared_buttons")
    ? {
        shared: view.room.shared_buttons,
        onShare: guest ? undefined : (list: CustomButton[]) => void actions.sendButton("buttons_share", shareArgs(list)),
        onUnshare: guest ? undefined : (id: string) => void actions.sendButton("button_unshare", { button_id: id }),
      }
    : {};
  const voice = useSpeech({
    mode: micMode,
    disabled: !connected,
    onRecording: (recording) => actions.sendAudio(recording),
    onProblem: actions.notify,
  });
  const lockScreen = useLockScreen({
    playing: view.room.now_playing,
    connected,
    pcOnline: view.room.pc_online,
    page: view.room.tab ?? null,
    send: (action, args) => actions.sendButton(action, args),
  });
  const pairWith = (params: PairParams) => {
    setPairingInApp(true);
    actions.pairWith(params);
  };
  const pairWithCode = (code: string) => {
    setPairingInApp(true);
    actions.pairWithCode(code);
  };
  const openLink = (url: string) => {
    tap();
    if (actions.sendButton("open_url", { url })) actions.notify(`Opening ${linkHost(url)} on the TV`);
  };

  // A friend's invite link (?code=, from InviteSheet): pair with it once, and take it out of the
  // address bar at once so a reload does not try a used code again.
  const linkCode = useRef(pairParams === null ? readPairCode(window.location.search) : null);
  useEffect(() => {
    const code = linkCode.current;
    if (!code) return;
    linkCode.current = null;
    stripPairParams();
    pairWithCode(code);
  });
  const closeInvite = () => {
    setInviteOpen(false);
    actions.closeInvite();
  };

  // A shared link waits for the connection, then opens once (a reload must not open it again).
  const shareSent = useRef(false);
  useEffect(() => {
    clearSharedLink();
  }, []);
  useEffect(() => {
    if (!shared || shareSent.current || !connected || !view.room.daemon_version) return;
    shareSent.current = true;
    if (canShare) openLink(shared);
    else actions.notify(`Update ${APP_NAME} on the PC to 0.6.0 or later to open shared links.`);
    setTimeout(() => setShared(null), 0);
  });
  const chooseMic = (next: MicMode) => {
    setMicMode(next);
    saveMicMode(next);
  };
  const sendCommand = (text: string) => {
    tap();
    return actions.sendText(text);
  };
  const sendTyped = (text: string) => {
    const sent = sendCommand(text);
    if (sent) setRecents(rememberCommand(text));
    return sent;
  };
  const sendFavorite = (fav: Fav) => {
    const { send } = fav;
    if (send.kind === "action") actions.sendButton(send.action);
    else if (send.kind === "key") actions.sendKey(send.key, send.mods);
    else actions.sendText(send.text);
  };
  const changeGrid = (grid: Grid) => (next: (string | null)[]) => {
    (grid === "keys" ? setKeyFavorites : setFavorites)(next);
    saveFavorites(next, grid);
  };
  // Another TV: make it the active pairing and reconnect in place (the connection only knows one).
  // The reset happens in the same tick as the banner, so the old TV's state never shows under it.
  const connectTo = async (tv: Tv) => {
    await browserPairingStorage.save(tv.pairing);
    setSwitchingTo(tv.label);
    void actions.reconnect();
  };
  const switchTv = async (roomId: string) => {
    const target = tvs.find((t) => t.pairing.roomId === roomId);
    if (!target || roomId === self?.roomId) return;
    await connectTo(target);
  };
  // Forget only this TV; with others left, switch to one of them instead of unpairing.
  const forgetThisTv = async () => {
    const rest = self ? forgetTv(self.roomId) : tvs;
    setTvs(rest);
    const next = rest[0];
    if (next) await connectTo(next);
    else await actions.unpair();
  };
  // the banner goes once the new TV answers, or once it is clear it will not
  const switchSettled = view.hasSnapshot || view.connection === "unreachable" || view.connection === "rejected";
  useEffect(() => {
    if (switchingTo && switchSettled) setTimeout(() => setSwitchingTo(null), 0);
  }, [switchingTo, switchSettled]);

  // An Android app shortcut waits for the connection like a shared link, then runs once.
  const launchSent = useRef(false);
  useEffect(() => {
    clearLaunchAction();
  }, []);
  useEffect(() => {
    if (!launch || launchSent.current || !connected) return;
    launchSent.current = true;
    if (launch.kind === "button") actions.sendButton(launch.action);
    else if (voice.supported && voice.engine === "record" && !voice.active) voice.toggle();
    else actions.notify("Tap the mic below and speak"); // keyboard dictation needs a tap of its own
    setTimeout(() => setLaunch(null), 0);
  });

  const choosePortrait = (on: boolean) => {
    setPortraitLocked(on);
    savePortraitLock(on);
  };
  useEffect(() => applyPortraitLock(portraitLocked), [portraitLocked]);

  // Type mode: the keyboard and a touchpad strip together (components/TypeMode.tsx).
  useEffect(() => {
    typeModeDispatch({ type: "viewport", vvh: viewport.vvh, kb: viewport.kb, wide: viewport.wide });
  }, [viewport]);
  const enterTypeMode = () => {
    flushSync(() => typeModeDispatch({ type: "enter", vvh: viewport.vvh, wide: viewport.wide }));
    typeInput.current?.focus({ preventScroll: true }); // inside the tap, or iOS shows no keyboard
  };
  const leaveTypeMode = () => {
    typeInput.current?.blur();
    typeModeDispatch({ type: "leave" });
  };
  const padNote = linkNote(endpoint.transport, view.rttMs);
  // the extension's pointer lives inside the TV's browser tab, not on the whole screen
  const pageNote = [pageOnly ? "The pointer works inside the TV's browser tab." : null, padNote].filter(Boolean).join(" ") || null;
  // Slide the new tab in from the side it sits on.
  const tabIndex = TABS.findIndex((t) => t.id === tab);
  const [lastIndex, setLastIndex] = useState(tabIndex);
  const from = tabIndex >= lastIndex ? "18px" : "-18px";
  const chooseTab = (next: Tab) => {
    setLastIndex(tabIndex);
    setTab(next);
    saveTab(next);
  };

  // A spoken command that ended in a question: let the answer be spoken too. Wait for the TV to
  // finish asking, or the mic would hear the question, and stop listening if nothing is said.
  const askId = view.ask?.listen ? view.ask.id : null;
  const askLength = view.ask?.question.length ?? 0;
  const voiceRef = useRef(voice);
  useEffect(() => {
    voiceRef.current = voice; // always the latest, without reading a ref while rendering
  });
  useEffect(() => {
    if (askId === null) return;
    const open = setTimeout(() => {
      // the keyboard's dictation can only be opened by a tap, so it waits for one
      const v = voiceRef.current;
      if (v.supported && v.engine === "record" && !v.active) v.toggle();
    }, 1500 + askLength * 70);
    const close = setTimeout(() => {
      if (voiceRef.current.active) voiceRef.current.toggle(); // sends what was said
    }, 1500 + askLength * 70 + ASK_LISTEN_MS);
    return () => {
      clearTimeout(open);
      clearTimeout(close);
    };
  }, [askId, askLength]);

  const update = view.room.update_available;
  const licence = view.room.license; // absent: paid, or a PC older than 1.0.0
  const inputOff =
    !guest && !hasInput && abilities.kind === "extension" ? (
      <GetTheApp detail={`Move the pointer and type anywhere on the computer, or turn on "Typing and clicks" in the ${APP_NAME} extension on the TV for its browser tab.`} />
    ) : (
      <p className="glass rounded-2xl p-4 text-sm text-zinc-400">
        {guest
          ? "This phone is a guest: the touchpad and keyboard are for the TV owner's phones."
          : `The TV owner turned off the touchpad and keyboard in ${APP_NAME} on the ${abilities.kind === "extension" ? "TV" : "PC"}.`}
      </p>
    );
  const live = paired && view.connection !== "rejected";
  const typing = typeMode.on && live && inputAllowed;
  // Phone on its side: a laptop-like layout, touchpad on the left filling the height.
  const twoColumn = landscape && live && inputAllowed && tab !== "saved";
  const typeEntry = (
    <button
      type="button"
      disabled={!connected}
      onClick={enterTypeMode}
      className="glass flex min-h-12 w-full items-center gap-3 rounded-2xl px-4 py-3 text-left text-base text-zinc-400 disabled:opacity-40"
    >
      <Icon name="keyboard" size={18} />
      Tap here to type on the TV
    </button>
  );
  const pad = (variant: "full" | "fill") => (
    <TouchPad variant={variant} disabled={!connected} onPointer={(e) => actions.sendPointer(e)} onType={enterTypeMode} linkNote={pageNote} />
  );

  return (
    <main
      className={
        twoColumn
          ? "mx-auto grid w-full max-w-5xl flex-1 grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] gap-4 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))]"
          : "mx-auto flex w-full flex-1 max-w-md flex-col gap-4 px-4 pb-[calc(env(safe-area-inset-bottom)+1.5rem)] pt-[calc(env(safe-area-inset-top)+1rem)]"
      }
      data-layout={twoColumn ? "landscape" : "portrait"}
    >
      {twoColumn && (
        <div className="sticky top-0 flex h-[var(--vvh,100dvh)] min-h-0 flex-col py-3" data-testid="pad-column">
          {pad("fill")}
        </div>
      )}
      {/* portrait: "contents", so everything below is laid out by <main> as before */}
      <div className={twoColumn ? "flex min-w-0 flex-col gap-4 pb-3 pt-3" : "contents"}>
      <header className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <h1 className="whitespace-nowrap bg-gradient-to-r from-white to-accent bg-clip-text text-xl font-bold tracking-tight text-transparent">{APP_NAME}</h1>
        <div className="flex items-center gap-2">
          {paired && tvs.length > 1 && (
            <label className="glass-btn flex min-h-11 items-center rounded-full px-3 text-xs">
              <span className="sr-only">TV</span>
              <select
                value={self?.roomId ?? ""}
                onChange={(e) => void switchTv(e.target.value)}
                className="max-w-28 bg-transparent text-base font-semibold outline-none"
              >
                {tvs.map((t) => (
                  <option key={t.pairing.roomId} value={t.pairing.roomId}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {paired ? (
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              aria-label={lastIsError ? "Settings (the log has a problem)" : "Settings"}
              className="press glass-btn relative min-h-11 min-w-11"
            >
              <Icon name="gear" size={18} />
              {lastIsError && <span aria-hidden className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-rose-500" />}
            </button>
          ) : (
            // no Settings before pairing: the log stays reachable for a pairing that fails
            <button
              type="button"
              onClick={() => setLogOpen(true)}
              aria-label={lastIsError ? "Log (there was a problem)" : "Log"}
              className="press glass-btn relative min-h-11 min-w-11 px-3 text-xs"
            >
              Log
              {lastIsError && <span aria-hidden className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-rose-500" />}
            </button>
          )}
          <ConnectionBadge view={view} transport={endpoint.transport} />
        </div>
      </header>

      <QRScanner
        connection={view.connection}
        hasPairParams={pairParams !== null}
        paired={paired}
        pairing={pairingNow}
        onScan={pairWith}
        onCode={pairWithCode}
      />

      {showGuide && (
        <HomeScreenGuide
          paired={paired}
          onDismiss={() => {
            dismissGuide();
            setShowGuide(false);
          }}
        />
      )}

      {install.available && connected && !installHidden && !showGuide && (
        <InstallBanner
          onInstall={() => void install.install().then((done) => done && setInstallHidden(true))}
          onDismiss={() => {
            dismissBanner();
            setInstallHidden(true);
          }}
        />
      )}

      {shared && (
        <aside className="glass rise flex items-center gap-3 rounded-2xl p-3 text-sm" role="status" aria-label="Shared link">
          <Icon name="link" size={18} />
          <span className="min-w-0 flex-1 truncate">
            {paired ? "Opening on the TV: " : "Pair this phone to open "}
            <b>{linkHost(shared)}</b>
          </span>
        </aside>
      )}

      {switchingTo && (
        <aside className="glass rise flex items-center gap-3 rounded-2xl p-3 text-sm" role="status" aria-label="Switching TV">
          <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-accent" aria-hidden />
          <span className="min-w-0 flex-1 truncate">Switching to {switchingTo}…</span>
        </aside>
      )}

      {live && (
        <>
          {update && update !== dismissedUpdate && (
            <aside className="glass rise flex items-center gap-3 rounded-2xl p-3 text-sm" aria-label="Update available">
              <Icon name="download" size={18} />
              <span className="flex-1">
                {APP_NAME} <b>{update}</b> is out.{" "}
                <a href={RELEASES_URL} target="_blank" rel="noopener noreferrer" className="font-semibold text-accent underline underline-offset-2">
                  Get it
                </a>
              </span>
              <button type="button" aria-label="Dismiss update notice" onClick={() => setDismissedUpdate(update)} className="press min-h-11 min-w-11 text-zinc-400">
                ✕
              </button>
            </aside>
          )}

          {licence && (
            // only a 1.0.0+ PC sends `license`, so Buy never reaches a PC that cannot handle it
            <aside
              className={`glass rise flex items-center gap-3 rounded-2xl p-3 text-sm ${licence.status === "expired" ? "ring-1 ring-rose-400/60" : ""}`}
              aria-label="Licence"
              role={licence.status === "expired" ? "alert" : undefined}
            >
              <span className="flex-1">
                {licence.status === "expired" ? (
                  <>Your free {APP_NAME} trial has ended.</>
                ) : (
                  <>
                    Free trial: <b>{licence.days_left ?? "a few"}</b> {licence.days_left === 1 ? "day" : "days"} left.
                  </>
                )}
              </span>
              <button
                type="button"
                disabled={!connected}
                onClick={() => actions.sendButton("buy")}
                className="press min-h-11 rounded-full bg-accent px-4 font-semibold text-zinc-950"
              >
                Buy
              </button>
            </aside>
          )}

          <nav role="tablist" aria-label="Views" className="glass relative grid grid-cols-3 rounded-full p-1">
            <span
              aria-hidden
              className="tab-pill absolute inset-y-1 left-1 w-[calc((100%-0.5rem)/3)] rounded-full bg-white/15 shadow-inner"
              style={{ transform: `translateX(${tabIndex * 100}%)` }}
            />
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-label={t.aria}
                aria-selected={tab === t.id}
                onClick={() => chooseTab(t.id)}
                className={`relative min-h-11 rounded-full text-sm font-semibold transition-colors ${tab === t.id ? "text-white" : "text-muted"}`}
              >
                {t.label}
              </button>
            ))}
          </nav>

          <div key={tab} className="view flex flex-col gap-4" style={{ "--from": from } as CSSProperties}>
            {tab === "remote" && (
              <>
                {view.ask && (
                  <QuestionCard
                    ask={view.ask}
                    disabled={!connected}
                    listening={voice.active}
                    onAnswer={(choice) => {
                      actions.dismissAsk();
                      sendCommand(choice);
                    }}
                    onDismiss={actions.dismissAsk}
                  />
                )}
                <NowPlayingCard
                  playing={view.room.now_playing}
                  pending={progress}
                  onSeek={canSlide && connected ? (s) => actions.sendSlider("seek_to", s) : undefined}
                />
                <Transport
                  playing={view.room.now_playing?.is_playing === true}
                  disabled={!connected}
                  onPress={(action) => {
                    tap();
                    actions.sendButton(action);
                  }}
                />
                {canSlide ? (
                  <VolumeSlider
                    level={view.room.volume}
                    muted={view.room.muted}
                    disabled={!connected}
                    onLevel={(level) => actions.sendSlider("volume_set", level)}
                    onToggleMute={() => actions.sendButton("mute")}
                  />
                ) : (
                  <div className="glass rise grid grid-cols-3 gap-2 rounded-[28px] p-2" role="group" aria-label="Volume">
                    {(
                      [
                        ["vol_down", "Volume down", "speakerLow"],
                        ["mute", "Mute", "speakerMute"],
                        ["vol_up", "Volume up", "speakerHigh"],
                      ] as const
                    ).map(([action, label, icon]) => (
                      <button key={action} type="button" disabled={!connected} aria-label={label} onClick={() => actions.sendButton(action)} className="press glass-btn min-h-12">
                        <Icon name={icon} />
                      </button>
                    ))}
                  </div>
                )}
                {/* the touchpad sits with the player (landscape: it is already the left column) */}
                {inputAllowed && !twoColumn && pad("full")}
                <Favorites rows slots={favorites} connected={connected} keysAllowed={inputAllowed} abilities={abilities} onSend={sendFavorite} onChange={changeGrid("remote")} {...gallery} />
                {/* while typing, the Type mode field is the only text field (one keyboard target) */}
                {!typing && <CommandBar disabled={!connected} voice={voice} micMode={micMode} onSend={sendTyped} />}
                {!view.room.now_playing && <Suggestions disabled={!connected} recents={recents} onSend={sendCommand} />}
                <TimerList timers={view.room.timers} />
                <FriendsBar
                  devices={selectDevices(view)}
                  selfId={self?.deviceId ?? null}
                  onInvite={canInvite ? () => setInviteOpen(true) : undefined}
                />
              </>
            )}

            {tab === "saved" && (
              <>
                {abilities.has("tab_list") ? (
                  <TabList
                    tabs={view.room.tabs}
                    disabled={!connected}
                    onShow={(id) => actions.sendButton("tab_activate", { tab_id: id })}
                    onClose={(id) => actions.sendButton("tab_close", { tab_id: id })}
                    onNewTab={() => actions.sendButton("new_tab")}
                  />
                ) : (
                  abilities.has("tabs") && (
                    // an older PC can't list its tabs: step through them instead
                    <div className="grid grid-cols-3 gap-2" role="group" aria-label="Tabs on the TV">
                      {([["prev_tab", "Tab left", "tabLeft"], ["new_tab", "New tab", "plus"], ["next_tab", "Tab right", "tabRight"]] as const).map(([action, label, icon]) => (
                        <button key={action} type="button" disabled={!connected} onClick={() => actions.sendButton(action)} className="press glass-btn min-h-12 gap-2 text-sm font-medium">
                          <Icon name={icon} size={18} />
                          {label}
                        </button>
                      ))}
                    </div>
                  )
                )}
                {view.room.tab && <WatchOnPhone tab={view.room.tab} playing={view.room.now_playing} />}
                {canShare && <OpenLink disabled={!connected} onOpen={openLink} />}
                {hasApps && <AppsRow disabled={!connected} onOpen={sendCommand} />}
                <BookmarkList items={view.room.bookmarks} disabled={!connected} onCommand={sendCommand} />
              </>
            )}

            {tab === "keys" && (
              <>
                {inputAllowed ? typeEntry : inputOff}
                {/* your own buttons: the same choices as the Remote tab's, kept separately */}
                {(() => {
                  const mine = (
                    <Favorites
                      title="My buttons"
                      quietTitle={inputAllowed}
                      growable
                      slots={keyFavorites}
                      connected={connected}
                      keysAllowed={inputAllowed}
                      abilities={abilities}
                      onSend={sendFavorite}
                      onChange={changeGrid("keys")}
                      {...gallery}
                    />
                  );
                  return inputAllowed ? <KeyPad disabled={!connected} onKey={actions.sendKey} mine={mine} /> : mine;
                })()}
              </>
            )}
          </div>
        </>
      )}
      </div>
      <Toasts toasts={view.toasts} onDismiss={actions.dismiss} onSuggest={sendCommand} />
      {typing && (
        <TypeMode
          disabled={!connected}
          inputRef={typeInput}
          onKey={actions.sendKey}
          onText={actions.sendTyped}
          onPointer={(e) => actions.sendPointer(e)}
          onDone={leaveTypeMode}
          linkNote={pageNote}
        />
      )}
      {settingsOpen && (
        <SettingsSheet
          onLog={() => {
            setSettingsOpen(false);
            setLogOpen(true);
          }}
          logProblem={lastIsError}
          voice={view.room.voice}
          adblock={view.room.browser.adblock}
          micMode={micMode}
          micModeApplies={voice.engine === "record"}
          version={view.room.daemon_version}
          disabled={!connected}
          onCommand={sendCommand}
          onMicMode={chooseMic}
          onUnpair={() => {
            setSettingsOpen(false);
            void forgetThisTv();
          }}
          tvs={tvs}
          currentRoom={self?.roomId ?? null}
          guest={guest}
          onRenameTv={(roomId, label) => setTvs(renameTv(roomId, label))}
          onPower={canPower ? (action) => actions.sendButton(action) : undefined}
          onScan={(params) => {
            setSettingsOpen(false);
            pairWith(params);
          }}
          onCode={(code) => {
            setSettingsOpen(false);
            pairWithCode(code);
          }}
          lockScreen={lockScreen.supported ? { enabled: lockScreen.enabled, choose: lockScreen.choose } : undefined}
          onInstall={install.available ? () => void install.install() : undefined}
          portraitLock={{ enabled: portraitLocked, choose: choosePortrait }}
          theme={{ choice: theme, choose: chooseTheme }}
          abilities={abilities}
          onInvite={
            canInvite
              ? () => {
                  setSettingsOpen(false);
                  setInviteOpen(true);
                }
              : undefined
          }
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {inviteOpen && live && (
        <InviteSheet
          invite={view.invite}
          blocked={view.inviteBlocked}
          deviceCount={selectDevices(view).length}
          guestsByDefault={abilities.has("remove_guests")}
          onRequest={actions.requestInvite}
          onClose={closeInvite}
        />
      )}
      {logOpen && <LogPanel entries={view.log} onClear={actions.clearLog} onClose={() => setLogOpen(false)} />}
    </main>
  );
}
