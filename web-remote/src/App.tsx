import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type CSSProperties } from "react";
import { flushSync } from "react-dom";
import { ConnectionBadge } from "./components/ConnectionBadge";
import { FriendsBar, knowColours, phoneNames } from "./components/FriendsBar";
import { CommandBar } from "./components/CommandBar";
import { Favorites } from "./components/Favorites";
import { Icon } from "./components/Icon";
import { KeyPad } from "./components/KeyPad";
import { LogPanel } from "./components/LogPanel";
import { Mark } from "./components/Mark";
import { NowPlayingCard, formatClock } from "./components/NowPlayingCard";
import { QRScanner, isBrokenLink, readPairCode, readPairParams, stripPairParams } from "./components/QRScanner";
import { CODE_FAILED, type PairParams } from "./connection/roomConnection";
import { SettingsSheet } from "./components/SettingsSheet";
import { TabList } from "./components/TabList";
import { ViewStage } from "./components/ViewStage";
import { WatchOnPhone } from "./components/WatchOnPhone";
import { APP_NAME } from "./brand";
import { AppsRow } from "./components/AppsRow";
import { BookmarkList } from "./components/BookmarkList";
import { QuestionCard } from "./components/QuestionCard";
import { Suggestions } from "./components/Suggestions";
import { NextTimer, TimerList } from "./components/TimerList";
import { Toasts, isGlance } from "./components/Toasts";
import { TouchPad } from "./components/TouchPad";
import { TypeMode } from "./components/TypeMode";
import { Unfold } from "./components/Unfold";
import { InviteSheet } from "./components/InviteSheet";
import { Transport } from "./components/Transport";
import { VolumeSlider } from "./components/VolumeSlider";
import { Welcome } from "./components/Welcome";
import type { QuickAction } from "./protocol";
import { HomeScreenGuide } from "./components/HomeScreenGuide";
import { InstallBanner } from "./components/InstallBanner";
import { useInstallOffer } from "./hooks/useInstallOffer";
import { MiniPlayer } from "./components/MiniPlayer";
import { OpenLink } from "./components/OpenLink";
import { useRoomSocket } from "./hooks/useRoomSocket";
import { useArrivals } from "./hooks/useArrivals";
import { useOnline } from "./hooks/useOnline";
import { useInView } from "./hooks/useInView";
import { useInstant } from "./hooks/useInstant";
import { timeIsUp, useBells, useTimersDone } from "./hooks/useTimersDone";
import { useLastUndo } from "./hooks/useLastUndo";
import { useLockScreen } from "./hooks/useLockScreen";
import { useSpeech } from "./hooks/useSpeech";
import { useViewport } from "./hooks/useViewport";
import { loadMicMode, saveMicMode, type MicMode } from "./hooks/useVoice";
import { friendly, selectDevices, selectPcOnline, type Toast } from "./state/roomReducer";
import { arrowKeys } from "./utils/arrowKeys";
import { resolveEndpoint } from "./utils/config";
import { GUEST_FAVORITES, hasOwnFavorites, loadFavorites, saveFavorites, shareArgs, type CustomButton, type Fav, type Grid } from "./utils/favorites";
import { tap } from "./utils/haptics";
import { dismissGuide, guideDismissed, isStandalone, wantsHomeScreenGuide } from "./utils/install";
import { bannerDismissed, dismissBanner } from "./utils/installPrompt";
import { clearSharedLink, linkHost, readSharedLink } from "./utils/links";
import { loadRecents, rememberCommand } from "./utils/recents";
import { browserPairingStorage, guessDeviceName, storedRoomId, type Pairing } from "./utils/storage";
import { forgetTv, labelOf, loadTvs, rememberTv, renameTv, type Tv, tvStorage } from "./utils/tvs";
import { CURRENT_PC, abilitiesOf, recallAgent, markWelcomed, recallGuest, rememberAgent, rememberGuest, wasWelcomed } from "./utils/capabilities";
import { applyTheme, crossFade, followSystem, loadTheme, saveTheme, type ThemeChoice } from "./utils/theme";
import { GetTheApp } from "./components/GetTheApp";
import { applyPortraitLock, loadPortraitLock, loadTab, savePortraitLock, saveTab, useLandscape, type Tab } from "./utils/layout";
import { clearLaunchAction, readLaunchAction } from "./utils/launch";
import { linkNote } from "./utils/linkQuality";
import { loadMyName, nameToTell, saveMyName } from "./utils/myName";
import { useSheetOpen } from "./utils/sheets";
import { fiveMore, timerAgain } from "./utils/timerAgain";
import type { Undone } from "./utils/undoByWords";
import { typeModeOff, typeModeReducer } from "./utils/typeMode";

const TABS: readonly { id: Tab; label: string; aria?: string }[] = [
  { id: "remote", label: "Remote" },
  { id: "saved", label: "Browse", aria: "Browse: tabs, links and saved pages" },
  { id: "keys", label: "Keys", aria: "Keys & shortcuts" },
];

const RELEASES_URL = "https://github.com/NDNathanRocks/Armrest/releases/latest";

/** How long the mic stays open for the answer to a spoken question. */
const ASK_LISTEN_MS = 8000;

export default function App() {
  const endpoint = useMemo(
    () => resolveEndpoint(import.meta.env.VITE_RELAY_WS_URL as string | undefined, window.location),
    [],
  );
  const link = useMemo(() => readPairParams(window.location.search), []);
  const badLink = useMemo(() => isBrokenLink(window.location.search), []);
  // used once: a phone that is forgotten later starts at the landing page, not at "Pairing…"
  const [linkUsed, setLinkUsed] = useState(false);
  /** The last pairing code, until one works: typed, or from a friend's invite (link or QR). */
  const [codeTried, setCodeTried] = useState<{ code: string; invite: boolean } | null>(null);
  const pairParams = linkUsed ? null : link;
  // keeps --vvh / --kb on <html> for the dock and Type mode; the numbers drive Type mode's exit
  const viewport = useViewport();
  const [self, setSelf] = useState<Pairing | null>(null);
  const [chosenTab, setTab] = useState<Tab>(loadTab);
  const [logOpen, setLogOpen] = useState(false);
  const [logFrom, setLogFrom] = useState<"settings" | "page">("page"); // closing it goes back there
  const [woke, setWoke] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [recents, setRecents] = useState<string[]>(loadRecents);
  const [micMode, setMicMode] = useState<MicMode>(loadMicMode);
  const [favorites, setFavorites] = useState<(string | null)[]>(() => loadFavorites("remote"));
  const [ownFavorites, setOwnFavorites] = useState(hasOwnFavorites);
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
  const [newTv, setNewTv] = useState<string | null>(null); // paired just now, and this phone did not know it
  const [theme, setTheme] = useState<ThemeChoice>(loadTheme);
  useEffect(() => void applyTheme(loadTheme()), []);
  useEffect(() => followSystem(theme, () => applyTheme(theme)), [theme]);
  const chooseTheme = (next: ThemeChoice) => {
    // the choice moves first (it may add a row), then the colours fade: two pictures of the same page
    flushSync(() => setTheme(next));
    crossFade(() => applyTheme(next));
    saveTheme(next);
  };

  const { view, actions } = useRoomSocket({
    endpoint,
    storage: tvStorage,
    pairParams: link,
    known: (roomId) => loadTvs().find((t) => t.pairing.roomId === roomId)?.pairing ?? null,
    onPaired: (pairing) => {
      setSelf(pairing);
      setLinkUsed(true);
      setCodeTried(null);
      setPairingInApp(false);
      if (!loadTvs().some((t) => t.pairing.roomId === pairing.roomId)) setNewTv(pairing.roomId); // (a rescan is no first time)
      setTvs(rememberTv(pairing)); // another TV's QR adds it; the others are kept
      stripPairParams(); // the room secret has been exchanged for a token: remove it from the URL
    },
    onRestored: (pairing) => {
      setSelf(pairing);
      setPairingInApp(false); // e.g. a typed code failed and the TV we had reconnects
      setTvs(rememberTv(pairing));
    },
    onUnpaired: (removedFrom) => {
      const lost = labelOf(removedFrom);
      const rest = removedFrom ? forgetTv(removedFrom) : [];
      if (removedFrom) setTvs(rest);
      if (rest[0]) {
        // (the storage gives the next TV this phone knows)
        setSwitchingTo(rest[0].label);
        void actions.reconnect().then(() => actions.notify(`This phone was removed from ${lost ?? "that TV"}. It goes on with ${rest[0]!.label}.`, true));
        return;
      }
      setSelf(null);
      setLinkUsed(true);
      setPairingInApp(false);
    },
  });

  const connected = view.connection === "online";
  if (!woke && view.connection !== "idle") setWoke(true);
  useEffect(() => {
    const id = setTimeout(() => setWoke(true), 1000); // nothing came of it: say what there is to do
    return () => clearTimeout(id);
  }, []);
  const pairingNow = pairingInApp && view.connection !== "idle"; // a refused code ends as "idle"
  // Paired = we hold a token, i.e. either this session paired or a saved pairing is reconnecting.
  const paired = self !== null || (pairParams === null && !pairingNow && view.connection !== "idle");
  const devices = selectDevices(view);
  const names = phoneNames(devices);
  knowColours(devices); // a friend's words carry their colour on every tab
  const phoneOffline = !useOnline();
  // a press on a key that cannot work now is answered: the light that says why shakes its head
  const [nudge, setNudge] = useState(0);
  const lastNudge = useRef(0);
  const pressedInVain = (e: React.PointerEvent) => {
    if (connected || !paired || !(e.target instanceof Element) || !e.target.closest("#view button:disabled, #view [aria-disabled=true]")) return;
    if (e.timeStamp - lastNudge.current < 600) return;
    lastNudge.current = e.timeStamp;
    setNudge((n) => n + 1);
  };
  useArrivals(devices, connected && view.hasSnapshot, self?.deviceId ?? null, (name, id) => {
    if (inviteOpen) return; // the sheet celebrates it
    actions.welcomeFriend(name, id);
    tap(20);
  }, names, (before, name, id) => actions.welcomeFriend(name, id, `${before} is now ${name}`));
  const progress = Object.values(view.pending).at(-1) ?? null;
  const lastIsError = view.log.at(-1)?.level === "error";
  // A guest phone (set on the PC) gets playback, volume, tabs and voice: no touchpad, keys or PC settings.
  // Windows app, Mac app or browser extension: show what this TV's agent can do (an older PC by
  // its version), and on the extension say where whole-computer features live.
  // Until this TV answers, draw the controls it had last time (not a guess that swaps later).
  const roomId = self?.roomId ?? storedRoomId();
  // Just after a restart the PC's list is empty until the relay has told it who is here: a phone
  // that is not on it yet is what it was, not an owner.
  const me = view.hasSnapshot ? view.room.devices.find((d) => d.device_id === self?.deviceId) : undefined;
  const guest = me ? me.role === "guest" : recallGuest(roomId);
  const roleKnown = me !== undefined;
  useEffect(() => {
    if (roleKnown && roomId) rememberGuest(roomId, guest);
  }, [roleKnown, roomId, guest]);
  // The Keys are the owner's: a guest is not shown a page it cannot use.
  const tabs = guest ? TABS.filter((t) => t.id !== "keys") : TABS;
  const tab = tabs.some((t) => t.id === chosenTab) ? chosenTab : "remote";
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
    guest: view.hasSnapshot ? guest : null,
    pcOnline: selectPcOnline(view),
    page: view.room.tab ?? null,
    send: (action, args) => actions.sendButton(action, args),
  });
  const pairWith = (params: PairParams) => {
    setCodeTried(null);
    setPairingInApp(true);
    actions.pairWith(params);
  };
  const pairWithCode = (code: string, invite: boolean) => {
    setCodeTried({ code, invite });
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
    pairWithCode(code, true);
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
    const sent = actions.sendText(text);
    if (sent) lastUndo.sent(text.trim(), view.room, view.ask?.question);
    return sent;
  };
  // Only what the TV could do something with is worth another tap
  const typedHere = useRef(new Set<string>());
  const worked = view.worked;
  useEffect(() => {
    if (!worked || !typedHere.current.delete(worked.text)) return;
    const next = rememberCommand(worked.text);
    setTimeout(() => setRecents(next), 0);
  }, [worked]);
  const lastUndo = useLastUndo(view.toasts, view.room.now_playing, view.steps, view.idle);
  const sendTyped = (text: string) => {
    if (/^\s*undo(?: (?:that|it|this))?[.!]?\s*$/i.test(text)) {
      if (!guest && view.room.timers.some((t) => t.action === "shutdown")) return sendCommand("cancel the shutdown"); // nothing matters more
      const last = lastUndo.last();
      const said = last ? null : lastUndo.said(view.room);
      // an older TV cannot do everything back
      const kind = said?.back?.kind;
      const needs = kind === "timer" ? "timer_cancel" : kind === "tab" ? "tab_reopen" : undefined;
      if (said && needs && !abilities.has(needs)) said.back = null;
      view.toasts.filter((t) => t.typed).forEach((t) => dismiss(t.id));
      if (last ? !undo(last) : said?.back && !takeBack(said.back)) return false; // nothing went out: the word stays in the field
      if (last || said?.back) lastUndo.forget();
      if (last) dismiss(last.id);
      else if (!said?.back) actions.notify(said ? `I can't undo “${said.text.length > 24 ? `${said.text.slice(0, 23).trimEnd()}…` : said.text}”` : "Nothing to undo right now", "box", false, { told: true });
      return true;
    }
    const sent = sendCommand(text);
    // (an answer, "7 am", means nothing without its question)
    if (sent && !view.ask) typedHere.current.add(text.trim().slice(0, 500)); // as it is sent
    return sent;
  };
  const takeBack = (back: Undone): boolean => {
    tap();
    switch (back.kind) {
      case "volume":
        if (!actions.sendSlider("volume_set", back.level)) return false;
        actions.notify(`Volume back at ${back.level}%`, "box");
        return true;
      case "seek":
        if (!actions.sendSlider("seek_to", back.to)) return false;
        actions.notify(`Back at ${formatClock(back.to)}`, "box");
        return true;
      case "timer":
        return actions.sendButton("timer_cancel", { timer_id: back.id }, undefined, true);
      case "tab":
        return actions.sendButton("tab_reopen", { tab_id: back.id }, undefined, true);
      case "mute":
        return press("mute", true);
      case "play":
        return press("play_pause", true);
    }
  };
  const sendFavorite = (fav: Fav) => {
    const { send } = fav;
    if (fav.id === "sleep_display" && view.room.screen_off) actions.sendText("screen on");
    else if (send.kind === "action") press(send.action);
    else if (send.kind === "key") actions.sendKey(send.key, send.mods);
    else actions.sendText(send.text);
  };
  /** "Undo" after closing a tab. The TV kept its whole address; the one in the list is shortened. */
  const reopenTab = (tabId: string) => {
    tap();
    return actions.sendButton("tab_reopen", { tab_id: tabId });
  };
  /** By its button or by the word: once, and only when it went out. */
  const undo = (toast: Toast): boolean => {
    const sent = toast.undoTab ? reopenTab(toast.undoTab) : toast.undoSay ? sendCommand(toast.undoSay) : false;
    if (sent) {
      lastUndo.done(toast.id);
      lastUndo.forget();
    }
    return sent;
  };
  const changeGrid = (grid: Grid) => (next: (string | null)[]) => {
    if (grid === "remote") setOwnFavorites(true);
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
    // so that nobody finds a phone on the TV's list that will never come back
    if (connected && self && abilities.has("phone_remove")) actions.sendButton("phone_remove", { device_id: self.deviceId });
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
  // Whose phone this is. Said once here, and to every TV it meets that does not call it that yet.
  const [myName, setMyName] = useState(loadMyName);
  const canName = abilities.has("phone_names") && view.hasSnapshot;
  const toldName = useRef("");
  const changeName = (name: string) => {
    tap();
    const mine = saveMyName(name);
    setMyName(mine);
    toldName.current = ""; // said again, even if it is what this TV refused before
  };
  const calledHere = devices.find((d) => d.device_id === self?.deviceId)?.name;
  useEffect(() => {
    if (!connected) toldName.current = ""; // whatever was on its way may be lost
    if (!connected || !canName || calledHere === undefined) return;
    const name = nameToTell(calledHere, myName, guessDeviceName());
    if (name === null || toldName.current === `${roomId} ${name}`) return; // right already, or on its way
    toldName.current = `${roomId} ${name}`;
    actions.sendButton("set_name", { name });
  }, [connected, canName, myName, calledHere, roomId, actions]);
  const clockAheadMs = view.clockAheadMs;
  const tvNow = useCallback(() => Date.now() - clockAheadMs, [clockAheadMs]);
  // (a PC that knows "phone_remove" also lists its shutdown among the timers)
  const shutdownEnds = view.room.timers.find((t) => t.action === "shutdown")?.ends_at;
  const shutdownMs = shutdownEnds === undefined ? 0 : shutdownEnds * 1000 + clockAheadMs;
  const padNote = linkNote(endpoint.transport, view.rttMs);
  // the extension's pointer lives inside the TV's browser tab, not on the whole screen
  const pageNote = [pageOnly ? "The pointer works inside the TV's browser tab." : null, padNote].filter(Boolean).join(" ") || null;
  // Slide the new tab in from the side it sits on.
  const tabIndex = tabs.findIndex((t) => t.id === tab);
  const [lastIndex, setLastIndex] = useState<number | null>(null);
  const from = lastIndex === null ? "0px" : tabIndex >= lastIndex ? "28px" : "-28px"; // (the first one is just there)
  const chooseTab = (next: Tab) => {
    view.toasts.filter((t) => t.suggest).forEach((t) => dismiss(t.id)); // an offer about what was said on the other page
    if (typeMode.on) leaveTypeMode(); // it belongs to the page it was opened on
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
  // The card is on the Remote tab: a question asked from another tab brings you to it.
  const question = view.ask;
  const { dismissAsk } = actions;
  const asked = question?.id ?? null;
  const askedMs = question?.expiresMs ?? 0;
  const [answered, setAnswered] = useState<string | null>(null);
  if (asked !== answered) {
    setAnswered(asked);
    if (asked !== null) setTab("remote");
  }
  useEffect(() => {
    if (asked === null) return;
    const gone = setTimeout(dismissAsk, askedMs);
    return () => clearTimeout(gone);
  }, [asked, askedMs, dismissAsk]);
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
    !hasInput && abilities.kind === "extension" ? (
      <GetTheApp detail={`Move the pointer and type anywhere on the computer, or turn on "Typing and clicks" in the ${APP_NAME} extension on the TV for its browser tab.`} />
    ) : (
      <p className="card-surface rounded-card p-4 text-sm text-muted">
        The TV owner turned off the touchpad and keyboard in {APP_NAME} on the {abilities.kind === "extension" ? "TV" : "PC"}.
      </p>
    );
  const live = paired && view.connection !== "rejected";
  // a friend's first minute: one thing at a time, so tips wait until this is read
  const welcomedBefore = useMemo(() => wasWelcomed(roomId), [roomId]);
  const [welcomedRoom, setWelcomedRoom] = useState<string | null>(null);
  // (a TV this phone did not know gets its card with the page, not a moment after it)
  const welcome = live && (newTv === roomId || (guest && view.hasSnapshot)) && !!roomId && !welcomedBefore && welcomedRoom !== roomId;
  // an owner changed what this phone may do: say what that means here
  const wasGuest = useRef<boolean | null>(null);
  const { notify } = actions;
  useEffect(() => {
    const before = wasGuest.current;
    wasGuest.current = roleKnown ? guest : null;
    if (!roleKnown || before === null || before === guest) return;
    notify(guest ? "You're a guest now: playback, volume, tabs and voice." : "You're an owner now. The touchpad, the keyboard and this TV's settings are yours too.", true, false, { topic: "role" });
    if (!roomId) return;
    markWelcomed(roomId); // ...and the welcome says what it was
    setTimeout(() => setWelcomedRoom(roomId), 0);
  }, [roleKnown, guest, notify, roomId]);
  // a phone with no TV reads what is wrong with its code in the form, not twice
  const remoteFavorites = guest && !ownFavorites ? GUEST_FAVORITES : favorites;
  // House lights (index.css .lamp): waiting low before pairing, off while the TV is out of reach,
  // up when it answers, and low again while a film plays.
  const reportedPlaying = view.room.now_playing;
  const problem = view.toasts.findLast((t) => t.kind === "error")?.id;
  const [isPlaying, flipPlaying] = useInstant(reportedPlaying?.is_playing, problem);
  const [isMuted, flipMuted] = useInstant(view.room.muted, problem);
  const nowPlaying = useMemo(() => reportedPlaying && { ...reportedPlaying, is_playing: isPlaying }, [reportedPlaying, isPlaying]);
  const typing = typeMode.on && live && inputAllowed;
  const someSheet = useSheetOpen();
  const sheetOpen = settingsOpen || inviteOpen || logOpen || someSheet;
  // Phone on its side: a laptop-like layout, touchpad on the left filling the height.
  const twoColumn = landscape && live && inputAllowed;
  // the slim bar stands in for the big keys while those are out of sight
  const [keysRef, keysSeen] = useInView();
  // (on a phone on its side it stands in its own column, where the keys are a short scroll away)
  const miniShown = live && connected && !typing && nowPlaying !== null && (tab === "remote" ? !twoColumn && !keysSeen : !(twoColumn && tab === "keys")); // (beside the touchpad the arrows need all the height)
  // What this phone did is said in the command box while that is in sight, else in the playback
  // bar, else at the foot of the page: always near the thumb. What friends do goes into the header;
  // that being out of sight, to the same places.
  const [topRef, atTop] = useInView();
  const inHeader = !twoColumn && atTop && !sheetOpen && !(paired && tvs.length > 1);
  const passer = twoColumn || sheetOpen || typing ? undefined : view.toasts.findLast((t) => isGlance(t) && !(inHeader && friendly(t)));
  const [boxRef, boxSeen] = useInView();
  const atBox = tab === "remote" && boxSeen && !sheetOpen;
  const [boxBusy, setBoxBusy] = useState(false); // words are in it
  const undoes = (t: Toast) => !!(t.undoTab || t.undoSay);
  const free = atBox && !boxBusy && !twoColumn; // the last thing this phone did, by words or by a button
  const reply = atBox ? view.toasts.findLast((t) => (t.typed || (free && ((t.mine && undoes(t)) || (t === passer && !friendly(t))))) && t.kind !== "error" && !t.suggest && !t.getApp) : undefined;
  const longReply = reply && !isGlance(reply) && !undoes(reply) ? reply : undefined; // to be read, under the field
  const answer = longReply ? undefined : (reply ?? (atBox && !boxBusy ? passer : undefined));
  const inBar = miniShown && !answer ? passer : undefined;
  const saying = (t: Toast) => ({ id: t.id, told: t.told, text: t.by && names.has(t.by) ? `${names.get(t.by)}: ${t.text}` : t.text });
  // ...and once: it does not follow you to the next tab, or into Settings
  const readAtBox = useRef<string[]>([]);
  const { dismiss } = actions;
  useLayoutEffect(() => {
    if (atBox) return;
    readAtBox.current.forEach(dismiss);
    readAtBox.current = [];
  }, [atBox, dismiss]);
  const trouble = longReply ?? (atBox ? view.toasts.findLast((t) => t.typed && t.kind === "error" && (t.suggest || !t.getApp)) : undefined);
  useEffect(() => {
    if (atBox) readAtBox.current = [answer?.id, trouble?.id].filter((id) => id !== undefined);
  }, [atBox, answer?.id, trouble?.id]);
  // the minute before a shutdown stays in sight; everything else that counts has its place below
  const { timers } = view.room;
  const stopping = useMemo(() => timers.filter((t) => t.action === "shutdown"), [timers]);
  const counting = useMemo(() => timers.filter((t) => t.action !== "shutdown"), [timers]);
  const timersRef = useRef<HTMLDivElement>(null);
  const showTimers = () => timersRef.current?.scrollIntoView?.({ block: "center", behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  const cancelTimer = abilities.has("timer_cancel")
    ? (id: string) => {
        const timer = timers.find((t) => t.timer_id === id);
        const again = timer && timerAgain(timer, tvNow(), abilities.has("timer_back"));
        actions.sendButton("timer_cancel", { timer_id: id }, again ? { say: again } : undefined);
      }
    : undefined;
  const [opened] = useState(() => ({ at: Date.now(), knew: [roomId, ...loadTvs().map((t) => t.pairing.roomId)] })); // (at the start of this visit)
  const [jump, setJump] = useState({ by: 0, n: 0 });
  /** A button that shows what it does at once, and lets the TV catch up. */
  const press = (action: QuickAction, boxed = false): boolean => {
    if (!actions.sendButton(action, {}, undefined, boxed)) return false;
    if (action === "play_pause") flipPlaying();
    else if (action === "mute") flipMuted();
    else if (action === "seek_fwd_10" || action === "seek_back_10") setJump((j) => ({ by: action === "seek_fwd_10" ? 10 : -10, n: j.n + 1 }));
    return true;
  };
  useTimersDone(view.room.timers, roomId, tvNow, (t) => {
    if (abilities.has("timer_seen") && t.action === "notify") return; // this TV says itself what rings
    tap(80);
    actions.notify(timeIsUp(t), "bell", true, { more: fiveMore(t, abilities.has("timer_back")) });
  });
  useBells(view.room.ringing, (t) => {
    if (!opened.knew.includes(roomId) && t.ends_at * 1000 + clockAheadMs < opened.at) return; // it rang before this phone was here
    tap(80);
    actions.notify(timeIsUp(t), "bell", true, { timer: t.timer_id, more: fiveMore(t, abilities.has("timer_back")) });
  });
  // said on the bar and still there when that goes: it is not said again somewhere else
  const barId = inBar?.id;
  useEffect(() => {
    if (barId !== undefined) return () => dismiss(barId);
  }, [barId, dismiss]);
  const answerBell = ({ timer }: Toast) => {
    if (timer && view.room.ringing.some((r) => r.timer_id === timer)) actions.sendButton("timer_seen", { timer_id: timer });
  };
  const lights = !live ? "low" : !connected ? "off" : nowPlaying?.is_playing ? "low" : "up";
  const oldProblem = typing ? problem : undefined;
  useEffect(() => {
    if (oldProblem) dismiss(oldProblem); // read by now, and it would lie over the keys
  }, [typing]); // eslint-disable-line react-hooks/exhaustive-deps -- one that comes while typing stays
  // ...and there the tabs and Settings share a row, as long as there is nothing else to say in it
  // (a guest has no touchpad beside the keys, and as little height)
  const oneRow = landscape && live && connected && tvs.length <= 1;
  // The first moment of a visit: a phone that knows its TV is about to say "Connecting…", not
  // "Not paired", and has no use for the way to pair.
  const waking = !woke && view.connection === "idle" && pairParams === null && tvs.length > 0;
  const [barRef, barLoose] = useInView(true); // scrolled: the tabs hold on to the top edge
  const outOfReach = live && view.connection === "unreachable";
  // (a bell cannot be answered without the TV, and what to do about that is under it)
  const toasts = view.toasts.filter((t) => (live ? !(t.bell && outOfReach) : !t.code && !t.bell)).filter((t) => typing || (t !== answer && t !== trouble && t !== inBar && !(free && t.mine && undoes(t)))).map((t) => (t.offline && outOfReach ? { ...t, quiet: true } : guest && t.by && t.undoSay ? { ...t, undoSay: undefined } : t));
  // A passing word ("Paused") takes the app's name's place in the header, while that is in sight
  const [headerSpot, setHeaderSpot] = useState<HTMLElement | null>(null);
  // What was said before a sheet opens is not laid over its buttons (a timer's bell still rings)
  const said = useRef(view.toasts);
  useEffect(() => {
    said.current = view.toasts;
  });
  useLayoutEffect(() => {
    if (sheetOpen) said.current.filter((t) => !t.bell).forEach((t) => dismiss(t.id));
  }, [sheetOpen, dismiss]);
  const glancing = inHeader && toasts.some((t) => isGlance(t) && friendly(t));
  // From a tablet up, a view is two columns; on a phone they follow each other. In both, the first
  // column is what the TV is doing and how to tell it something.
  const columns = "grid grid-cols-1 gap-4 md:grid-cols-2 md:items-start md:gap-5";
  const column = "flex min-w-0 flex-col gap-4 md:gap-5 short:gap-3";
  const guide = (
    <HomeScreenGuide
      owner={paired && !guest && abilities.has("phone_roles")}
      wide={!paired}
      phones={devices.flatMap((d) => (d.device_id === self?.deviceId ? [] : [{ ...d, name: names.get(d.device_id) ?? d.name }]))}
      onOwner={(id) => void actions.sendButton("set_role", { device_id: id, role: "owner" })}
      onDismiss={() => {
        dismissGuide();
        setShowGuide(false);
      }}
    />
  );
  const mini = live && nowPlaying && (
    <MiniPlayer
      docked={twoColumn}
      playing={nowPlaying}
      shown={miniShown}
      level={view.room.volume}
      muted={isMuted}
      said={inBar && saying(inBar)}
      onSaid={dismiss}
      onPress={(action) => {
        tap();
        press(action);
      }}
      onOpen={() => {
        chooseTab("remote");
        window.scrollTo({ top: 0, behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      }}
    />
  );
  const typeEntry = (
    <button
      type="button"
      disabled={!connected}
      onClick={enterTypeMode}
      className="press-soft card-surface flex min-h-14 w-full items-center gap-3 rounded-card px-4 py-3 text-left text-base text-fg-2 disabled:opacity-40 short:hidden"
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
          ? "mx-auto grid w-full max-w-5xl flex-1 grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)] gap-4 sm:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))]"
          : "mx-auto flex w-full max-w-md flex-1 flex-col gap-4 px-4 md:max-w-3xl md:gap-5 md:px-6 lg:max-w-5xl xl:max-w-6xl pb-[calc(env(safe-area-inset-bottom)+6rem)] pt-[calc(env(safe-area-inset-top)+1rem)]"
      }
      data-layout={twoColumn ? "landscape" : "portrait"}
      onPointerDownCapture={pressedInVain}
    >
      <div className="lamp" data-lights={lights} aria-hidden />
      {twoColumn && (
        <div className="sticky top-0 flex h-[var(--vvh,100dvh)] min-h-0 flex-col py-3" data-testid="pad-column">
          {pad("fill")}
        </div>
      )}
      {/* portrait: "contents", so everything below is laid out by <main> as before */}
      <div className={twoColumn ? `flex min-w-0 flex-col gap-4 pt-3 short:gap-3 ${miniShown ? "" : "pb-24"}` : "contents"}>
      <span ref={topRef} className="pointer-events-none absolute top-[calc(env(safe-area-inset-top)+0.75rem)] h-px w-px" aria-hidden />
      <header className={`flex flex-wrap items-center justify-between gap-x-2 gap-y-1 ${oneRow ? "short:fixed short:right-[max(1rem,env(safe-area-inset-right))] short:top-4 short:z-30" : ""}`}>
        <div className={`relative flex min-h-11 min-w-20 flex-1 items-center ${oneRow ? "short:contents" : ""}`}>
          <h1
            className={`${twoColumn ? "max-sm:sr-only" : ""} ${oneRow ? "short:sr-only" : ""} flex items-center gap-2 whitespace-nowrap text-xl font-bold tracking-tight transition-opacity duration-150 ${glancing ? "opacity-0" : ""}`}
          >
            <Mark />
            {APP_NAME}
          </h1>
          <div ref={setHeaderSpot} role="status" aria-live="polite" className="pointer-events-none absolute inset-0" />
        </div>
        <div className="ml-auto flex items-center gap-2">
          {paired && tvs.length > 1 && (
            <label className="keycap flex min-h-11 items-center rounded-key px-3 text-xs has-[select:focus-visible]:ring-2 has-[select:focus-visible]:ring-accent">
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
          <ConnectionBadge view={waking ? { ...view, connection: "connecting" } : view} transport={endpoint.transport} brief={oneRow} phoneOffline={phoneOffline} nudge={nudge} />
          {paired ? (
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              aria-label="Settings"
              className="press keycap relative min-h-11 min-w-11"
            >
              <Icon name="gear" size={18} />
            </button>
          ) : (
            // no Settings before pairing: a pairing that fails can still be looked into
            lastIsError && (
              <button type="button" onClick={() => (setLogFrom("page"), setLogOpen(true))} className="press keycap fade min-h-11 px-3 text-sm font-medium">
                What went wrong?
              </button>
            )
          )}
        </div>
      </header>

      {!waking && <QRScanner
        connection={view.connection}
        hasPairParams={pairParams !== null}
        paired={paired}
        pairing={pairingNow}
        onScan={pairWith}
        onCode={pairWithCode}
        tried={codeTried}
        problem={view.codeProblem === CODE_FAILED ? null : view.codeProblem}
        onRetry={actions.retry}
        phoneOffline={phoneOffline}
        badLink={badLink}
      />}

      {showGuide && !live && !waking && view.connection === "idle" && pairParams === null && <div className="contents short:hidden">{guide}</div>}

      {/* on its side there is no room above the keys: it waits until the phone is upright */}
      <div className="contents short:hidden">
        <Unfold key={live ? "here" : "away"} open={welcome && !twoColumn} inColumn>
          <Welcome
            guest={guest}
            known={view.hasSnapshot}
            onDone={() => {
              if (roomId) markWelcomed(roomId);
              setWelcomedRoom(roomId);
            }}
            onName={canName && !myName ? changeName : undefined}
          />
        </Unfold>
      </div>

      {shared && (
        <aside className="card-surface rise flex items-center gap-3 rounded-card p-3 text-sm" role="status" aria-label="Shared link">
          <Icon name="link" size={18} />
          <span className="min-w-0 flex-1 truncate">
            {paired ? "Opening on the TV: " : "Pair this phone to open "}
            <b>{linkHost(shared)}</b>
          </span>
        </aside>
      )}

      {switchingTo && (
        <aside className="card-surface rise flex items-center gap-3 rounded-card p-3 text-sm" role="status" aria-label="Switching TV">
          <span className="h-2.5 w-2.5 breathe rounded-full bg-accent" aria-hidden />
          <span className="min-w-0 flex-1 truncate">Switching to {switchingTo}…</span>
        </aside>
      )}

      {live && (
        <>
          {update && update !== dismissedUpdate && (
            <aside className="card-surface rise flex items-center gap-3 rounded-card p-3 text-sm" aria-label="Update available">
              <Icon name="download" size={18} />
              <span className="flex-1">
                {APP_NAME} <b>{update}</b> is out.{" "}
                <a href={RELEASES_URL} target="_blank" rel="noopener noreferrer" className="font-semibold text-accent underline underline-offset-2">
                  Get it
                </a>
              </span>
              <button type="button" aria-label="Dismiss update notice" onClick={() => setDismissedUpdate(update)} className="press flex size-11 items-center justify-center rounded-key text-muted">
                <Icon name="close" size={16} />
              </button>
            </aside>
          )}

          {licence && (
            // only a 1.0.0+ PC sends `license`, so Buy never reaches a PC that cannot handle it
            <aside
              className={`card-surface rise flex items-center gap-3 rounded-card p-3 pl-4 text-sm ${licence.status === "expired" ? "ring-2 ring-bad" : ""}`}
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
                className="press min-h-11 rounded-key bg-accent shadow-key px-4 font-semibold text-ink"
              >
                Buy
              </button>
            </aside>
          )}

          {/* the room for the clock and notch is only wanted once the bar holds on to the top edge:
              until then it lies over the header, unseen and out of the way of its buttons */}
          <div ref={barRef} className={`tabs-bar pointer-events-none sticky top-0 z-20 -mb-2 -mt-[calc(env(safe-area-inset-top)+1rem)] pb-2 pt-[calc(env(safe-area-inset-top)+0.5rem)] ${oneRow ? "short:order-first short:-mt-2 short:pr-18" : ""}`} data-stuck={!barLoose}>
          <nav role="tablist" aria-label="Views" onKeyDown={arrowKeys} className="well pointer-events-auto relative grid auto-cols-fr grid-flow-col rounded-bed p-1 md:mx-auto md:w-full md:max-w-md">
            <span
              aria-hidden
              className="tab-pill absolute inset-y-1 left-1 rounded-key bg-key shadow-key"
              style={{ width: `calc((100% - 0.5rem) / ${tabs.length})`, transform: `translateX(${tabIndex * 100}%)` }}
            />
            {tabs.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-label={t.aria}
                aria-selected={tab === t.id}
                aria-controls="view"
                tabIndex={tab === t.id ? 0 : -1}
                onClick={() => chooseTab(t.id)}
                className={`relative min-h-11 rounded-key text-sm font-semibold transition-colors ${tab === t.id ? "text-fg" : "text-muted"}`}
              >
                {t.label}
              </button>
            ))}
          </nav>
          </div>

          <ViewStage key={tab}>
          <div id="view" role="tabpanel" aria-label={tabs[tabIndex]?.aria} className={`view ${twoColumn ? "flex flex-col gap-4 short:gap-3" : columns} ${tab === "saved" && !twoColumn ? "xl:grid-cols-3" : ""}`} style={{ "--from": from } as CSSProperties}>
            {tab === "remote" && (
              <>
              <div className={column}>
                {/* A question takes the place of the picture: the keys, and the box it was asked in, stay put */}
                {view.ask ? (
                  <QuestionCard
                    key={view.ask.id}
                    ask={view.ask}
                    disabled={!connected}
                    listening={voice.active}
                    onAnswer={(choice) => {
                      actions.dismissAsk();
                      sendCommand(choice);
                    }}
                    onDismiss={actions.dismissAsk}
                  />
                ) : (
                <NowPlayingCard
                  playing={nowPlaying}
                  jump={jump}
                  pageUrl={view.room.tab?.url}
                  pending={progress}
                  onSeek={canSlide ? (s) => actions.sendSlider("seek_to", s) : undefined}
                  stale={!connected || !selectPcOnline(view)}
                  fresh={welcome}
                  pick={!view.searched ? null : inputAllowed ? "Pick one with the touchpad, or say “play the first one”." : "Say “play the first one”, or type it below."}
                />
                )}
                <div ref={keysRef}>
                  <Transport
                    playing={isPlaying}
                    idle={!view.room.now_playing}
                    disabled={!connected}
                    onPress={(action) => {
                      tap();
                      press(action);
                    }}
                  />
                </div>
                {canSlide ? (
                  <VolumeSlider
                    level={view.room.volume}
                    muted={isMuted}
                    disabled={!connected}
                    onLevel={(level) => actions.sendSlider("volume_set", level)}
                    onToggleMute={() => press("mute")}
                  />
                ) : (
                  <div className="card-surface rise grid grid-cols-3 gap-2 rounded-card p-2" role="group" aria-label="Volume">
                    {(
                      [
                        ["vol_down", "Volume down", "speakerLow"],
                        ["mute", "Mute", "speakerMute"],
                        ["vol_up", "Volume up", "speakerHigh"],
                      ] as const
                    ).map(([action, label, icon]) => (
                      <button key={action} type="button" disabled={!connected} aria-label={label} onClick={() => actions.sendButton(action)} className="press keycap min-h-12">
                        <Icon name={icon} />
                      </button>
                    ))}
                  </div>
                )}
                {/* while typing, the Type mode field is the only text field (one keyboard target) */}
                {!typing && <div ref={boxRef}><CommandBar answer={answer && { ...saying(answer), ...(undoes(answer) ? { onUndo: () => undo(answer) } : {}) }} trouble={trouble} onAnswered={actions.dismiss} onSuggest={sendCommand} onBusy={setBoxBusy} disabled={!connected} voice={voice} micMode={micMode} onSend={sendTyped} failed={view.failed} /></div>}
                <TimerList guest={guest} timers={stopping} now={tvNow} disabled={!connected} onCancel={cancelTimer} />
              </div>
              {/* above the touchpad: a thumb that comes down on that moves the pointer, not the page.
                  What comes and goes is below them, so that a button stays where the thumb left it */}
              <div className={column}>
                <Favorites
                  rows
                  slots={remoteFavorites}
                  connected={connected}
                  keysAllowed={inputAllowed}
                  abilities={abilities}
                  screenOff={view.room.screen_off}
                  onSend={sendFavorite}
                  onChange={changeGrid("remote")}
                  aside={<NextTimer timers={counting} now={tvNow} onShow={showTimers} />}
                  {...gallery}
                />
                <div ref={timersRef} className="scroll-mb-24 scroll-mt-20">
                  <TimerList guest={guest} timers={counting} now={tvNow} disabled={!connected} onCancel={cancelTimer} />
                </div>
                <Unfold open={!view.room.now_playing} inColumn>
                  <Suggestions disabled={!connected} recents={recents.filter((r) => !Object.values(view.textOf).includes(r))} onSend={sendCommand} />
                </Unfold>
              </div>
              {/* landscape on a phone: the touchpad is already the left half of the screen */}
              {inputAllowed && !twoColumn && <div className={`${column} md:col-start-2 md:row-span-2 md:row-start-1 md:h-full`}>{pad("full")}</div>}
              <div className="md:col-span-2">
                <FriendsBar
                  devices={devices}
                  selfId={self?.deviceId ?? null}
                  unknown={!connected || !selectPcOnline(view)}
                  onInvite={canInvite ? () => setInviteOpen(true) : undefined}
                  onName={canName ? changeName : undefined}
                  myName={myName}
                  onRole={abilities.has("phone_roles") && !guest ? (id, role) => void actions.sendButton("set_role", { device_id: id, role }) : undefined}
                  onRemove={abilities.has("phone_remove") && !guest ? (id) => void actions.sendButton("phone_remove", { device_id: id }) : undefined}
                />
              </div>
              {/* a tip, after everything you came for. On its side a phone has no room. */}
              {connected && !twoColumn && (
                <div className="md:col-span-2 empty:hidden short:hidden">
                  {showGuide ? (
                    !welcome && welcomedRoom !== roomId && guide // one tip at a visit is enough
                  ) : install.available && !installHidden ? (
                    <InstallBanner
                      onInstall={() => void install.install().then((done) => done && setInstallHidden(true))}
                      onDismiss={() => {
                        dismissBanner();
                        setInstallHidden(true);
                      }}
                    />
                  ) : null}
                </div>
              )}
              </>
            )}

            {tab === "saved" && (
              <>
              <div className={column}>
                {abilities.has("tab_list") ? (
                  <TabList
                    tabs={view.room.tabs}
                    disabled={!connected}
                    onShow={(id) => actions.sendButton("tab_activate", { tab_id: id })}
                    onClose={(id) => {
                      const url = view.room.tabs.find((t) => t.id === id)?.url;
                      actions.sendButton("tab_close", { tab_id: id }, url && abilities.has("tab_reopen") ? id : undefined);
                    }}
                    onNewTab={() => actions.sendButton("new_tab")}
                  />
                ) : (
                  abilities.has("tabs") && (
                    // an older PC can't list its tabs: step through them instead
                    <div className="grid grid-cols-3 gap-2" role="group" aria-label="Tabs on the TV">
                      {([["prev_tab", "Prev tab", "tabLeft"], ["new_tab", "New tab", "plus"], ["next_tab", "Next tab", "tabRight"]] as const).map(([action, label, icon]) => (
                        <button key={action} type="button" disabled={!connected} onClick={() => actions.sendButton(action)} className="press keycap min-h-12 gap-2 text-sm font-medium">
                          <Icon name={icon} size={18} />
                          {label}
                        </button>
                      ))}
                    </div>
                  )
                )}
                {view.room.tab && <WatchOnPhone tab={view.room.tab} playing={view.room.now_playing} />}
              </div>
              <div className={`${column} xl:contents`}>
                <div className={column}>
                {canShare && <OpenLink disabled={!connected} onOpen={openLink} onSearch={(words) => sendCommand(`search the web for ${words}`)} />}
                {hasApps && <AppsRow disabled={!connected} onOpen={sendCommand} />}
                </div>
                <BookmarkList items={view.room.bookmarks} disabled={!connected} canSave={!abilities.has("tab_list") || !!view.room.tab} saved={view.room.tab?.saved} onCommand={sendCommand} />
              </div>
              </>
            )}

            {tab === "keys" && (
              <div className={`${column} md:col-span-2`}>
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
                      screenOff={view.room.screen_off}
                      onSend={sendFavorite}
                      onChange={changeGrid("keys")}
                      {...gallery}
                    />
                  );
                  return inputAllowed ? <KeyPad disabled={!connected} onKey={actions.sendKey} mine={mine} /> : mine;
                })()}
              </div>
            )}
          </div>
          </ViewStage>
        </>
      )}
      {twoColumn && tab !== "remote" && mini}
      </div>
      {!twoColumn && mini}
      <Toasts
        raised={(miniShown && !twoColumn) || outOfReach}
        overSheet={sheetOpen}
        toasts={toasts}
        names={names}
        header={inHeader ? headerSpot : null}
        place={sheetOpen || typing ? "top" : twoColumn ? "pad" : "foot"}
        onDismiss={actions.dismiss} onAnswerBell={answerBell} onSuggest={sendCommand} onUndo={undo} />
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
            setLogFrom("settings");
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
          myName={canName ? { name: myName, change: changeName } : undefined}
          onRenameTv={(roomId, label) => setTvs(renameTv(roomId, label))}
          shutdownMs={abilities.has("phone_remove") ? shutdownMs : undefined}
          onPower={canPower ? (action) => actions.sendButton(action) : undefined}
          onScan={(params) => {
            setSettingsOpen(false);
            pairWith(params);
          }}
          onCode={(code, invite) => {
            setSettingsOpen(false);
            pairWithCode(code, invite);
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
          blocked={connected ? view.inviteBlocked : "This phone lost its connection to the TV. The code comes back when it does."}
          deviceCount={devices.length}
          devices={devices}
          guestsByDefault={abilities.has("remove_guests") || abilities.has("phone_roles")}
          canRemoveGuests={abilities.has("remove_guests")}
          rolesHere={abilities.has("phone_roles")}
          onRequest={actions.requestInvite}
          onClose={closeInvite}
        />
      )}
      {logOpen && <LogPanel entries={view.log} names={names} onClear={actions.clearLog} onClose={() => (setLogOpen(false), logFrom === "settings" && setSettingsOpen(true))} />}
    </main>
  );
}
