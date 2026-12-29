"""Self-healing Playwright-over-CDP manager for Microsoft Edge, YouTube and YouTube Music.

Only a fixed allowlist of JS snippets is ever evaluated; LLM output can name one but never
supply code.
"""

from __future__ import annotations

import asyncio
import contextlib
import itertools
import logging
import re
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote, quote_plus, urlparse, urlsplit

import httpx

from agent.policy import url_allowed
from browser_prefs import BrowserPrefs
from executors.base import ActionResult, BrowserSnapshot, MediaCommand, Tier
from executors.page_items import (
    ITEM_NOT_FOUND,
    NO_MEDIA,
    NO_SEARCH_BAR,
    REDIRECT_BLOCKED,
    Candidate,
    pick_item,
)
from executors.site_policy import is_search_page, opens_freely
from executors.subtitles import language_names

log = logging.getLogger(__name__)

SKIP_AD_SELECTORS = ", ".join(
    [
        ".ytp-skip-ad-button",
        ".ytp-ad-skip-button",
        ".ytp-ad-skip-button-modern",
        ".ytp-ad-overlay-close-button",
        # not YouTube's hidden "Skip navigation", nor a player's "Skip forward 10 seconds"
        "button[aria-label^='Skip']"
        + "".join(
            f":not([aria-label*='{word}' i])"
            for word in ("navigation", "content", "forward", "back", "second")
        ),
    ]
)

# The media element a person means: a playing one first, then one with a known length, then the
# biggest. Sites often keep a muted preview or an ad <video> ahead of the real player in the DOM.
JS_PICK_MEDIA = """const pickMedia = () => {
  const all = [...document.querySelectorAll('video, audio')];
  const score = (m) => {
    const r = m.getBoundingClientRect();
    return (!m.paused && !m.ended ? 4 : 0) + (isFinite(m.duration) && m.duration > 0 ? 2 : 0)
      + (r.width * r.height > 0 || m.tagName === 'AUDIO' ? 1 : 0) + Math.min(0.9, (r.width * r.height) / 4e6);
  };
  return all.sort((a, b) => score(b) - score(a))[0] || null;
};"""

# Runs before the page's own scripts (the extension's document_start script in the page's world):
# remembers the handlers a site gives the browser for its media keys, so "next" from the phone
# does exactly what the keyboard's next-track key does. YouTube Music, Spotify, SoundCloud and
# most players register them. The desktop app injects nothing into every page: when a tab has no
# skip button it asks Edge's own media session instead (media_sessions.browser_command).
MEDIA_ACTIONS_KEY = "armrest.mediaActions"
JS_MEDIA_SESSION_HOOK = """() => {
  const ms = navigator.mediaSession;
  const key = Symbol.for('armrest.mediaActions');
  if (!ms || window[key]) return;
  const acts = {};
  Object.defineProperty(window, key, { value: acts });
  const set = ms.setActionHandler;
  ms.setActionHandler = function (action, handler) {
    acts[action] = typeof handler === 'function' ? handler : undefined;
    return set.call(this, action, handler);
  };
}"""

# Each site's own skip buttons; hidden or disabled ones are passed over (YouTube keeps a hidden
# "previous" button, YouTube Music disables "next" during an ad).
NEXT_BUTTONS = ", ".join(
    [
        "ytmusic-player-bar .next-button",
        ".ytp-next-button",
        "[data-testid='control-button-skip-forward']",
        ".skipControl__next",
        "button[data-uia='control-next']",
    ]
)
PREV_BUTTONS = ", ".join(
    [
        "ytmusic-player-bar .previous-button",
        ".ytp-prev-button",
        "[data-testid='control-button-skip-back']",
        ".skipControl__previous",
    ]
)

# Netflix stops playback with an error when the <video> time is changed: use its own player API.
JS_NETFLIX_SEEK = """(a) => {
  try {
    const vp = window.netflix.appContext.state.playerApp.getAPI().videoPlayer;
    const ids = vp.getAllPlayerSessionIds();
    const p = vp.getVideoPlayerBySessionId(ids.find((s) => s.startsWith('watch')) || ids[0]);
    if (!p) return false;
    const ms = a.to !== undefined ? a.to * 1000 : p.getCurrentTime() + a.by * 1000;
    p.seek(Math.max(0, Math.min(ms, p.getDuration() || ms)));
    return true;
  } catch (e) { return false; }
}"""

# Next / previous track. The site's media-key handler first (when the hook above recorded it),
# then its visible button, then any
# visible button named "Next" / "Previous". "Previous" goes to the previous track, not back to
# the start of this one (players do that past ~3 s, which reads as "nothing happened" from the
# sofa). Returns true when something was pressed.
JS_TRACK = (
    "(dir) => {"
    + JS_PICK_MEDIA
    + """
  const next = dir === 'next';
  const usable = (e) => {
    if (!e || e.disabled || e.hasAttribute('disabled') || e.getAttribute('aria-disabled') === 'true') return false;
    const r = e.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) return false;
    const s = getComputedStyle(e);
    return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.05;
  };
  // (Netflix has no previous: back to the start, its own way)
  const netflix = /(^|\\.)netflix\\.com$/.test(location.hostname);
  if (!next && netflix && ("""
    + JS_NETFLIX_SEEK
    + """)({ to: 0 })) return true;
  if (!next && !netflix) {
    const m = pickMedia();
    if (m && isFinite(m.duration) && m.currentTime > 3) { try { m.currentTime = 0; } catch (e) {} }
  }
  const acts = window[Symbol.for('armrest.mediaActions')];
  const handler = acts && acts[next ? 'nexttrack' : 'previoustrack'];
  if (typeof handler === 'function') {
    try { handler({ action: next ? 'nexttrack' : 'previoustrack' }); return true; } catch (e) {}
  }
  let b = [...document.querySelectorAll(next ? """
    + repr(NEXT_BUTTONS)
    + " : "
    + repr(PREV_BUTTONS)
    + """)].find(usable);
  if (!b) {
    const name = next ? /^next( (track|song|episode|video))?( *\\(.*\\))?$/i : /^prev(ious)?( (track|song|episode|video))?( *\\(.*\\))?$/i;
    b = [...document.querySelectorAll('button, [role="button"]')].find((e) =>
      usable(e) && name.test((e.getAttribute('aria-label') || e.getAttribute('title') || '').trim()));
  }
  if (!b) return false;
  (b.querySelector('button') || b).click();
  return true;
}"""
)

JS_SNAPSHOT = (
    "() => {"
    + JS_PICK_MEDIA
    + """
  const v = pickMedia();
  const player = document.querySelector('#movie_player');
  const host = location.hostname;
  const bar = document.querySelector('ytmusic-player-bar');
  const musicTitle = bar && bar.querySelector('.title');
  const og = document.querySelector('meta[property="og:image"]');
  let is_playing = v ? (!v.paused && !v.ended) : null;
  let position_s = v ? v.currentTime : 0;
  let duration_s = (v && isFinite(v.duration)) ? v.duration : 0;
  // YouTube Music plays songs through a hidden <video> (0x0, sometimes without a length or with
  // several copies while it loads). Its player bar is the reliable source: the play/pause button
  // says what it will do next, and the progress bar carries the song's position and length.
  if (bar) {
    const toggle = bar.querySelector('#play-pause-button');
    const label = toggle ? (toggle.getAttribute('title') || toggle.getAttribute('aria-label') || '') : '';
    if (/pause/i.test(label)) is_playing = true;
    else if (/play/i.test(label)) is_playing = false;
    const progress = bar.querySelector('#progress-bar');
    const now = progress && parseFloat(progress.getAttribute('aria-valuenow'));
    const max = progress && parseFloat(progress.getAttribute('aria-valuemax'));
    if (progress && isFinite(max) && max > 0) {
      duration_s = max;
      if (isFinite(now)) position_s = now;
    }
  }
  return {
    url: location.href,
    title: (musicTitle ? musicTitle.textContent : document.title).replace(/ - YouTube( Music)?$/, '').trim(),
    host: host,
    is_playing: is_playing,
    is_fullscreen: !!document.fullscreenElement,
    ad_showing: !!(player && player.classList.contains('ad-showing')),
    position_s: position_s,
    duration_s: duration_s,
    thumbnail_url: og ? og.content : null,
  };
}"""
)

# name -> JS source. The router may only pick a name.
ALLOWLISTED_JS: dict[str, str] = {
    "play": "() => {"
    + JS_PICK_MEDIA
    + " const v = pickMedia(); if (v) { v.play(); return true; } return false; }",
    "pause": "() => {"
    + JS_PICK_MEDIA
    + " const v = pickMedia(); if (v) { v.pause(); return true; } return false; }",
    "skip_ad": """() => {
      const player = document.querySelector('#movie_player');
      const v = document.querySelector('video');
      if (!(player && player.classList.contains('ad-showing')) || !v) return false;
      if (isFinite(v.duration) && v.duration > 0) v.currentTime = v.duration;
      document.querySelectorAll('.ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-skip-ad-button').forEach(b => b.click());
      document.querySelectorAll('.ytp-ad-overlay-slot, ytd-ad-slot-renderer').forEach(n => n.remove());
      return true;
    }""",
    "request_fullscreen": """() => {
      const area = (e) => { const r = e.getBoundingClientRect(); return r.width * r.height; };
      const biggest = (list) => list.sort((a, b) => area(b) - area(a))[0];
      let el = document.querySelector('#movie_player');
      if (!el) {
        const video = biggest([...document.querySelectorAll('video')]);
        if (video) {
          // Fullscreen the player wrapper, not the bare <video>, so the site's own controls stay.
          el = video;
          const va = area(video);
          while (el.parentElement && el.parentElement !== document.body
                 && area(el.parentElement) <= va * 1.25) el = el.parentElement;
        } else {
          // The player lives in a child frame: fullscreen the frame that holds it.
          el = biggest([...document.querySelectorAll('iframe')].filter(f => area(f) > 300 * 150));
        }
      }
      if (!el || !el.requestFullscreen) return false;
      el.requestFullscreen();
      return true;
    }""",
    "next": f"() => ({JS_TRACK})('next')",
    "prev": f"() => ({JS_TRACK})('prev')",
}


FULLSCREEN_SELECTORS = ", ".join(
    [
        ".ytp-fullscreen-button",
        "button[aria-label*='ullscreen' i]",
        "button[aria-label*='full screen' i]",
        "[title*='ullscreen' i]",
        "[title*='full screen' i]",
        ".vjs-fullscreen-control",
        ".plyr__control[data-plyr='fullscreen']",
        ".jw-icon-fullscreen",
        "button[class*='fullscreen' i]",
        "[role='button'][class*='fullscreen' i]",
    ]
)

# The player's own fullscreen button: one that shows, else a real button in a bar that is hidden
# just now (pressed from script it works all the same). Never a hidden label, a link, or "exit".
JS_FULLSCREEN_BUTTON = """(selectors) => {
  const shows = (e) => {
    const r = e.getBoundingClientRect(), s = getComputedStyle(e);
    return r.width > 3 && r.height > 3 && s.visibility !== 'hidden';
  };
  const all = [...document.querySelectorAll(selectors)].filter((e) => !e.disabled
    && !e.closest('a[href]')
    && !/exit|leave/i.test((e.getAttribute('aria-label') || '') + (e.getAttribute('title') || '')));
  return all.find(shows) || all.find((e) => e.matches('button, [role=button]')) || null;
}"""

# Finds the main thing worth hovering/fullscreening: the biggest <video>, else the biggest iframe.
JS_PLAYER_BOX = """() => {
  const boxes = [...document.querySelectorAll('video, iframe')].map(e => {
    const r = e.getBoundingClientRect();
    return {x: r.x, y: r.y, w: r.width, h: r.height};
  }).filter(b => b.w > 200 && b.h > 100 && b.y < innerHeight && b.y + b.h > 0);
  boxes.sort((a, b) => b.w * b.h - a.w * a.h);
  return boxes[0] || {x: 0, y: 0, w: innerWidth, h: innerHeight};
}"""

# One entry per outermost clickable thing, in DOM order, remembered in window.__cjItems so the
# caller can click by index. Inputs and submit buttons are never offered.
JS_COLLECT_ITEMS = """(cap) => {
  const resultSel = 'ytd-video-renderer a#video-title, ytd-rich-item-renderer a#video-title-link,'
    + ' ytmusic-responsive-list-item-renderer a[href^="watch"], ytd-playlist-renderer a#video-title';
  const results = new Set(document.querySelectorAll(resultSel));
  const skip = /^(INPUT|TEXTAREA|SELECT|SCRIPT|STYLE|NOSCRIPT|VIDEO|IFRAME|BODY|HTML)$/;
  const semantic = 'a[href],button:not([type=submit]),[role=button],[role=link],[role=tab],[onclick]';
  const label = /(^|[-_ ])(title|head|header|row|item|card|ep|episode|name|result|entry)([-_ ]|$)/i;
  const items = [], out = [];
  let last = null, scanned = 0;
  for (const el of document.body ? document.body.querySelectorAll('*') : []) {
    if (++scanned > 8000 || items.length >= cap) break;
    if (last && last.contains(el)) continue;
    if (skip.test(el.tagName)) continue;
    let ok = results.has(el) || el.matches(semantic);
    if (!ok) {
      if (el.children.length > 6) continue;
      const t = (el.innerText || '').trim();
      if (!t || t.length > 160) continue;
      ok = getComputedStyle(el).cursor === 'pointer';
      if (!ok && t.length <= 80) {
        // Many sites handle clicks on a parent (event delegation), so rows carry no onclick or
        // pointer cursor. A person still clicks the row's title, so offer headings and row-like
        // blocks too and click the heading inside.
        ok = /^H[1-6]$/.test(el.tagName) || el.tagName === 'LI' || label.test(el.className);
      }
    }
    if (!ok) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    const text = (el.innerText || el.getAttribute('aria-label') || el.title || '').trim();
    if (!text || text.length > 200) continue;
    last = el;
    out.push({index: items.length, text: text.slice(0, 200), group: results.has(el) ? 'result' : '',
              onscreen: r.bottom > 0 && r.top < innerHeight});
    items.push(el.querySelector('h1,h2,h3,h4,h5,h6,a[href]') || el);
  }
  window.__cjItems = items;
  return out;
}"""

# Picking a row's *title* often does nothing (it may just expand a description): the thing that
# plays is a thumbnail/play button or a link in the same row. Titles that are already links or
# buttons are left alone.
JS_PLAY_TARGET = """(el) => {
  if (el.matches('a[href],button,[role=button],[role=link]')) return el;
  const rowTok = /(^|\\s)(ep|episode|item|card|row|entry|result|tile)(\\s|$)/i;
  let row = el.parentElement;
  while (row && row !== document.body && !(row.tagName === 'LI' || rowTok.test(row.className))) {
    row = row.parentElement;
  }
  if (!row || row === document.body) return el;
  const bad = /mark|watched|torrent|expand|descript|check|favou?rite|list|more|menu|download|share|trailer/i;
  const good = /play|still|thumb|poster|cover|watch/i;
  const controls = [...row.querySelectorAll('a[href],button,[role=button]')].filter(c => {
    const r = c.getBoundingClientRect();
    return r.width > 4 && r.height > 4
      && !bad.test(`${c.className} ${c.getAttribute('aria-label') || ''} ${c.title || ''} ${c.getAttribute('href') || ''}`);
  });
  const tag = (c) => `${c.className} ${c.getAttribute('aria-label') || ''} ${c.title || ''}`;
  return controls.find(c => good.test(tag(c))) || controls[0] || el;
}"""

# Tier 1: HTML5 text tracks (sites that attach <track> elements to the <video>).
JS_TEXT_TRACKS = """({state, names}) => {
  const v = document.querySelector('video');
  if (!v || !v.textTracks) return null;
  const tracks = [...v.textTracks].filter(t => t.kind === 'subtitles' || t.kind === 'captions');
  if (!tracks.length) return null;
  const showing = tracks.some(t => t.mode === 'showing');
  if (state === 'off' || (state === 'toggle' && showing)) {
    tracks.forEach(t => { t.mode = 'disabled'; });
    return {state: 'off'};
  }
  const hit = tracks.find(t => {
    const lang = (t.language || '').toLowerCase(), label = (t.label || '').toLowerCase();
    return names.some(n => lang === n || lang.startsWith(n + '-') || label.startsWith(n));
  });
  if (!hit) return {state: 'no_match', available: tracks.map(t => t.language || t.label)};
  tracks.forEach(t => { t.mode = (t === hit) ? 'showing' : 'disabled'; });
  return {state: 'on', language: hit.language};
}"""

# Controls (any player) whose own label says subtitles/captions; menu entries that are not it.
SUBTITLE_CONTROLS = ", ".join(
    [
        "[aria-label*='ubtitle' i]",
        "[aria-label*='aption' i]",
        "[title*='ubtitle' i]",
        "[title*='aption' i]",
        ".vjs-subs-caps-button",
        ".jw-icon-cc",
        "[data-plyr='captions']",
        "button[class*='subtitle' i]",
        "button[class*='caption' i]",
        "[data-testid*='ubtitle' i]",
    ]
)
NOT_THE_SUBTITLE_CONTROL = re.compile(r"upload|download|style|size|colou?r|font|delay|sync", re.I)
OFF_NAMES = ["off", "none", "disable", "no subtitles", "turn off"]

# The entry for a language (or "Off") in the menu a subtitles control just opened.
JS_MENU_ENTRY = """(names) => {
  const all = [...document.querySelectorAll(
    "button,[role=menuitem],[role=menuitemradio],[role=option],[role=radio],li,a")];
  const shown = all.filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
  const label = e => ((e.innerText || e.getAttribute('aria-label') || '').trim().toLowerCase().split('\\n')[0]);
  for (const n of names) {
    const hit = shown.find(e => {
      const t = label(e);
      return t && t.length <= 40 && (n.length <= 3 ? t === n : t.startsWith(n));
    });
    if (hit) return hit;
  }
  return null;
}"""

JS_VIDEO_PAUSED = """() => {
  const v = document.querySelector('video');
  return v ? (v.paused ? 'paused' : 'playing') : null;
}"""
JS_SET_PAUSED = """(wantPaused) => {
  const v = document.querySelector('video');
  if (!v || v.paused === wantPaused) return false;
  if (wantPaused) v.pause(); else v.play();
  return true;
}"""

# Page search: any visible, editable search field; icons that reveal one.
SEARCH_INPUTS = ", ".join(
    [
        "input[type='search']",
        "[role='searchbox']",
        "input[name='q']",
        "input[name='search_query']",
        "input[name*='search' i]",
        "input[id*='search' i]",
        "input[placeholder*='search' i]",
        "input[aria-label*='search' i]",
        "textarea[placeholder*='search' i]",
        "textarea[aria-label*='search' i]",
    ]
)
SEARCH_OPENERS = ", ".join(
    [
        "button[aria-label*='search' i]",
        "[role='button'][aria-label*='search' i]",
        "a[aria-label*='search' i]",
        "button[class*='search' i]",
        "button[title*='search' i]",
    ]
)

JS_VIDEO_STATE = (
    "() => {"
    + JS_PICK_MEDIA
    + """
  const v = pickMedia();
  return v ? {is_playing: !v.paused && !v.ended, position_s: v.currentTime,
              duration_s: isFinite(v.duration) ? v.duration : 0} : null;
}"""
)

# {to} jumps to a time, {by} moves by seconds; clamped to the media's own length.
JS_SEEK = (
    "(a) => {"
    + JS_PICK_MEDIA
    + """
  const v = pickMedia();
  if (!v) return false;
  const end = isFinite(v.duration) && v.duration > 0 ? v.duration : Infinity;
  const t = a.to !== undefined ? a.to : v.currentTime + a.by;
  v.currentTime = Math.max(0, Math.min(t, end));
  return true;
}"""
)

# {rate} sets the speed, {by} changes it; returns the speed now playing (0.25x - 4x).
JS_SPEED = (
    "(a) => {"
    + JS_PICK_MEDIA
    + """
  const v = pickMedia();
  if (!v) return false;
  const want = a.rate !== undefined ? a.rate : v.playbackRate + a.by;
  v.playbackRate = Math.max(0.25, Math.min(4, Math.round(want * 100) / 100));
  return v.playbackRate;
}"""
)

JS_EXIT_FULLSCREEN = """() => {
  if (!document.fullscreenElement) return false;
  document.exitFullscreen();
  return true;
}"""


# Why an address did not open. For good: trying again would only disturb what is on.
_NOT_OPENED = [
    (r"ERR_INTERNET_DISCONNECTED", "The PC is not online right now."),
    (
        r"ERR_(?:NAME_NOT_RESOLVED|CONNECTION_REFUSED|ADDRESS_UNREACHABLE)",
        "I can't find {}. Check the address, and that the PC is online.",
    ),
    (r"ERR_(?:CERT_|SSL_)", "{} did not open: its security certificate is not in order."),
    (r"ERR_ABORTED|Download is starting", "There is no page to show there. It may be a download."),
    (r"Timeout .*exceeded", "{} takes too long to answer."),
    (r"net::ERR_", "{} did not open. Check the address, and that the PC is online."),
]


def _why_not_opened(url: str, exc: BaseException) -> str | None:
    """What to tell the phone, or None when it was not the address (the browser went away)."""
    host = (urlsplit(url).hostname or url).removeprefix("www.")
    said = (text for pattern, text in _NOT_OPENED if re.search(pattern, str(exc)))
    return next((text.format(host) for text in said), None)


def classify_error(exc: BaseException) -> str:
    text = f"{type(exc).__name__} {exc}".lower()
    if "intercepts pointer events" in text or "overlay" in text:
        return "overlay"
    if "cross-origin" in text or ("frame" in text and "detached" in text):
        return "iframe_cross_origin"
    if "timeout" in text:
        return "selector_timeout"
    if "gesture" in text or "fullscreen" in text:
        return "no_user_gesture"
    return "dom_error"


async def _show(page: Any) -> None:
    """Put the tab we just loaded a page into on screen. It already is, unless the user moved to
    another tab in a way we have not seen yet: then the page must not load out of sight."""
    with contextlib.suppress(Exception):
        await asyncio.wait_for(page.bring_to_front(), 3.0)


def _same_site(one: str, other: str) -> bool:
    hosts = [(urlsplit(url).hostname or "").removeprefix("www.") for url in (one, other)]
    return hosts[0] == hosts[1] != ""


def _is_front_page(url: str) -> bool:
    return urlsplit(url).path.rstrip("/") in ("", "/browse", "/home")


def _is_new_tab(url: str) -> bool:
    return url.startswith(("edge://newtab", "chrome://newtab", "about:blank")) or url == ""


async def _close_quietly(page: Any) -> None:
    with contextlib.suppress(Exception):  # already gone
        await asyncio.wait_for(page.close(), 3.0)


HISTORY_TIMEOUT_S = 4.0
SEARCH_DRAWN_S = 6.0


async def step_history(page: Any, by: int) -> bool:
    """Go ``by`` pages through the tab's own history; False when there is none that way.

    Not Playwright's go_back(): it waits for a load that never comes when Edge brings the page
    back whole from memory, so a Back that worked took 8 s and was reported as failed."""
    async with asyncio.timeout(HISTORY_TIMEOUT_S):  # a frozen page never answers
        session = await page.context.new_cdp_session(page)
        try:
            history = await session.send("Page.getNavigationHistory")
            at = history["currentIndex"] + by
            if not 0 <= at < len(history["entries"]):
                return False
            entry = history["entries"][at]
            if at == 0 and _is_new_tab(entry["url"]):
                return False  # the empty page a new tab was opened with: nobody was there
            await session.send("Page.navigateToHistoryEntry", {"entryId": entry["id"]})
        finally:
            with contextlib.suppress(Exception):
                await session.detach()
    with contextlib.suppress(Exception):  # it may redirect: wherever it lands, it has moved
        await page.wait_for_url(entry["url"], wait_until="commit", timeout=5000)
    return True


def blocks_navigation(start_url: str, target_url: str) -> bool:
    """True when loading target_url would move the tab to a different website."""
    target = urlparse(target_url)
    if target.scheme not in ("http", "https"):
        return False  # about:blank, data: and blob: frames are not a site change
    return (target.hostname or "").lower() != (urlparse(start_url).hostname or "").lower()


async def _click_itself(target: Any) -> None:
    """Click a locator/element; if something covers it (a pause screen, an ad layer) click the
    element itself. A forced click at its coordinates would land on whatever is on top."""
    try:
        await target.click(timeout=2500)
    except Exception:
        await target.evaluate("e => e.click()")


async def _safe_count(locator: Any, *, timeout_s: float = 2.0) -> int:
    """locator.count() that treats a frame with no script context (still loading) as empty."""
    try:
        return int(await asyncio.wait_for(locator.count(), timeout_s))
    except Exception:
        return 0


SNAPSHOT_TIMEOUT_S = 3.0
# Fullscreen on a site with ads: how long to look for the player's button (an ad may lie on the
# player, and the controls must be woken again once it is gone), how often to press it, how long
# the player may take to answer (pressed again too early, it would go straight back), and how long
# an ad's tab may take to close.
FULLSCREEN_LOOK_S = 2.5
FULLSCREEN_PRESSES = 3
FULLSCREEN_ANSWER_S = 1.2
AD_TAB_CLOSES_S = 4.5
# A tab that opens on the site itself and only then goes to an ad (or sends the tab it came from
# there, with the film in the new one) does so within this long.
LATE_AD_S = 8.0
# ...and the tab it was opened from at once, if at all: later than this it is someone going on.
SWAPPED_AD_S = 3.0
# Chrome's words for a page left by a link or a form, not by a script of the page.
LEFT_BY_HAND = frozenset({"anchorClick", "formSubmissionGet", "formSubmissionPost"})
FRAME_PROBE_TIMEOUT_S = 1.5
# Learning a tab's CDP target id attaches a session, which waits for the tab's renderer: a busy
# page ("page unresponsive", a runaway ad script) made it wait forever, and since every tab is
# looked up to find the one on screen, one stuck tab froze state sync and every command.
TARGET_ID_TIMEOUT_S = 2.0
# Playwright attaches to every tab on connect and waited 180 s per try for a busy one.
CONNECT_TIMEOUT_MS = 10_000
# A new connection to reach a tab the old one was never told about. The old one stays a while: what
# is still running on it (a command takes 25 s at most) may finish.
FETCH_TIMEOUT_MS = 6_000
FETCH_AGAIN_S = 10.0
RETIRE_AFTER_S = 30.0
# Switching the window back from fullscreen goes through the TV tab's own session.
WINDOW_RESTORE_TIMEOUT_S = 3.0
# Frames that never hold the player: ad and sign-in frames, which often have no script context
# yet and would make every probe wait out its deadline.
_SKIP_FRAME_HOSTS = (
    "doubleclick.net",
    "googlesyndication.com",
    "googleadservices.com",
    "imasdk.googleapis.com",
    "accounts.google.com",
    "google-analytics.com",
    "googletagmanager.com",
    "facebook.com",
    "recaptcha.net",
)


def _frame_worth_probing(url: str) -> bool:
    if not url.startswith(("http://", "https://")):
        return False
    host = urlparse(url).hostname or ""
    return not any(host == h or host.endswith("." + h) for h in _SKIP_FRAME_HOSTS)


async def _frame_video_state(page: Any) -> dict[str, Any] | None:
    """The media state from the child frame that holds the player, or None.

    All frames are asked at once under one deadline: a page with several ad frames used to take
    seconds per snapshot when each frame was asked in turn and waited out its own timeout.
    """
    frames = [f for f in page.frames[1:] if _frame_worth_probing(f.url)]
    if not frames:
        return None

    async def probe(frame: Any) -> dict[str, Any] | None:
        try:
            value = await asyncio.wait_for(frame.evaluate(JS_VIDEO_STATE), FRAME_PROBE_TIMEOUT_S)
        except Exception:
            return None
        return value if isinstance(value, dict) else None

    results = await asyncio.gather(*(probe(f) for f in frames))
    found = [r for r in results if r is not None]
    with_length = [r for r in found if r.get("duration_s")]
    if with_length:
        return with_length[0]
    return found[0] if found else None


async def _first_in_frames(
    page: Any, js: str, arg: Any = None, *, frame_timeout_s: float = 2.0
) -> Any:
    """Run js in the main frame, then each child frame, until one returns something truthy.

    A freshly created player iframe can sit without a script context for a long time and
    Playwright's evaluate waits for it forever, so every frame gets its own short deadline.
    """
    for frame in page.frames:
        try:
            call = frame.evaluate(js, arg) if arg is not None else frame.evaluate(js)
            value = await asyncio.wait_for(call, frame_timeout_s)
        except Exception:  # timed out, navigated away or detached: try the next frame
            continue
        if value:
            return value
    return False


def _source_for(url: str) -> str:
    host = urlparse(url).hostname or ""
    if host.startswith("music.youtube"):
        return "ytmusic"
    if host.endswith("youtube.com") or host == "youtu.be":
        return "youtube"
    return "other"


# "click on Season 1": the best visible element showing exactly these words. Looks at the text a
# person sees (own text, aria-label, title, button values, a <select>'s chosen option) and prefers
# the smallest exact match, climbing to the nearest clickable parent. An option inside a <select>
# comes back as {select, option} so the caller can choose it instead of clicking.
JS_FIND_TEXT = r"""(want) => {
  const norm = (s) => (s || '').replace(/[\u2018\u2019\u02bc]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
  const target = norm(want);
  if (!target) return null;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const st = getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) > 0.05;
  };
  const clickable = (el) => {
    for (let n = el, up = 0; n && up < 4; n = n.parentElement, up++) {
      const tag = n.tagName;
      if (['A', 'BUTTON', 'SELECT', 'INPUT', 'SUMMARY', 'LABEL'].includes(tag)) return n;
      if (n.getAttribute('role') && /button|tab|link|option|menuitem|combobox/.test(n.getAttribute('role'))) return n;
      if (n.hasAttribute('onclick') || n.tabIndex >= 0 || getComputedStyle(n).cursor === 'pointer') return n;
    }
    return el;
  };
  const labels = (el) => {
    const out = [];
    const own = Array.from(el.childNodes).filter((c) => c.nodeType === 3).map((c) => c.textContent).join(' ');
    out.push(own, el.getAttribute('aria-label'), el.getAttribute('title'), el.getAttribute('placeholder'));
    if (el.tagName === 'INPUT' && ['button', 'submit'].includes(el.type)) out.push(el.value);
    if (el.tagName === 'SELECT' && el.selectedOptions[0]) out.push(el.selectedOptions[0].textContent);
    if (el.children.length === 0 || ['A', 'BUTTON', 'LI', 'SPAN', 'DIV', 'H1', 'H2', 'H3', 'LABEL'].includes(el.tagName)) {
      if (el.innerText && el.innerText.length < 80) out.push(el.innerText);
    }
    return out.map(norm).filter(Boolean);
  };
  for (const sel of document.querySelectorAll('select')) {
    for (const opt of sel.options) {
      if (norm(opt.textContent) === target && visible(sel) && !(sel.selectedOptions[0] === opt)) {
        return { kind: 'option', select: sel, value: opt.value };
      }
    }
  }
  let best = null;
  let bestScore = 0;
  for (const el of document.querySelectorAll('body *')) {
    if (!visible(el)) continue;
    for (const text of labels(el)) {
      let score = 0;
      if (text === target) score = 100;
      else if (text.startsWith(target + ' ') || text.endsWith(' ' + target)) score = 40;
      else if (text.includes(target) && text.length < target.length * 2.5) score = 20;
      if (!score) continue;
      const r = el.getBoundingClientRect();
      score -= Math.min(30, (r.width * r.height) / 20000);
      if (score > bestScore) { bestScore = score; best = el; }
    }
  }
  return best ? { kind: 'element', el: clickable(best) } : null;
}"""

SEARCH_ENGINES = {
    "bing": "https://www.bing.com/search?q={q}",
    "google": "https://www.google.com/search?q={q}",
    "duckduckgo": "https://duckduckgo.com/?q={q}",
}


@dataclass
class _Lookup:
    """A tab's target-id lookup in flight. `waited`: someone already gave it its one short wait."""

    page: Any
    task: asyncio.Task[str | None]
    waited: bool = False


class EdgeCDP:
    def __init__(
        self,
        cdp_url: str,
        *,
        ensure_edge: Callable[[], Awaitable[bool]] | None = None,
        connect_attempts: int = 3,
        prefs: BrowserPrefs | None = None,
    ) -> None:
        self._prefs = prefs
        # Keyed by id(page), and each entry keeps the page itself: Python reuses the id of a closed
        # tab's object for a new one, and a stale entry must never be read as the new tab's.
        self._hooked: dict[int, Any] = {}  # tabs that already report their popups to us
        self._judging: set[int] = set()  # popups not yet allowed or closed
        self._popup_tasks: set[asyncio.Future[None]] = set()
        self._late_tasks: set[asyncio.Task[None]] = set()
        self.turned_away: set[str] = set()  # ids of the adverts closed here: nobody misses those
        self._target_ids: dict[int, tuple[Any, str]] = {}  # id(page) -> (page, CDP target id)
        self._lookups: dict[int, _Lookup] = {}  # id(page) -> its lookup while it has not answered
        self._listed_urls: dict[str, str] = {}  # target id -> address, from the last /json/list
        self._watched: Any = None  # the context whose new tabs we look up as they open
        self._http: httpx.AsyncClient | None = None  # kept open for the frequent tab_signature
        self._cdp_url = cdp_url
        self._ensure_edge = ensure_edge
        self._attempts = connect_attempts
        self._pw: Any = None
        self._browser: Any = None
        self._page_ref: Any = None
        self._opened_at = -SEARCH_DRAWN_S  # when navigate() last loaded a page (monotonic)
        self._lock = asyncio.Lock()
        self._unfetchable: set[str] = set()  # tabs that a new connection does not show either
        self._fetch_again_at = 0.0  # no new connection before this (monotonic): the last failed
        self._tab_order: list[str] = []  # tab ids as they were opened, from the connections before
        self._retiring: set[asyncio.Task[None]] = set()  # old connections about to be closed
        self._window_fs: int | None = None  # Edge window we made fullscreen: undo when video exits

    # ------------------------------------------------------------------ connection

    async def _connect(self) -> None:
        from playwright.async_api import async_playwright

        async with self._lock:
            if self._browser is not None and self._browser.is_connected():
                return
            if self._pw is None:
                self._pw = await async_playwright().start()
            last: BaseException | None = None
            for attempt in range(self._attempts):
                try:
                    self._browser = await self._open_connection(CONNECT_TIMEOUT_MS)
                    return
                except Exception as exc:
                    last = exc
                    if self._ensure_edge is not None:
                        await self._ensure_edge()  # watchdog relaunches Edge if it is gone
                    await asyncio.sleep(0.5 * 2**attempt)
            raise ConnectionError(f"cannot reach Edge CDP at {self._cdp_url}") from last

    async def _open_connection(self, timeout_ms: int = FETCH_TIMEOUT_MS) -> Any:
        return await self._pw.chromium.connect_over_cdp(self._cdp_url, timeout=timeout_ms)

    async def _untold_tab(self, pages: list[Any], order: list[str]) -> str | None:
        """The tab on screen, when Playwright was never told about it.

        Edge keeps the next new-tab page loaded out of sight. Playwright turns that away (it is
        not a page yet) and hears nothing when the New tab button puts it on screen, so all that
        the user opens in it is missing from `context.pages`. An advert's tab can be missing too,
        for a moment, but Playwright is attached to that one and about to tell us."""
        ids = {t for t in await asyncio.gather(*(self._target_id(p) for p in pages)) if t}
        ahead = list(itertools.takewhile(lambda target: target not in ids, order))
        ahead = [
            t
            for t in ahead
            if t not in self._unfetchable
            and (url := self._listed_urls.get(t)) is not None
            and (url.startswith(("http://", "https://")) or _is_new_tab(url))
        ]
        if not ahead or self._popup_tasks:
            return None
        try:
            async with asyncio.timeout(TARGET_ID_TIMEOUT_S):
                session = await self._browser.new_browser_cdp_session()
                try:
                    targets = (await session.send("Target.getTargets"))["targetInfos"]
                finally:
                    await session.detach()
        except Exception:
            return None
        untold = {t["targetId"] for t in targets if t["type"] == "page" and not t["attached"]}
        return next((t for t in ahead if t in untold), None)

    async def _fetch_tab(self, tab_id: str) -> None:
        """Connect anew: a new connection is told about every tab there is."""
        seen = self._browser
        async with self._lock:
            if self._browser is not seen:
                return  # somebody else just did
            if time.monotonic() < self._fetch_again_at:
                raise ConnectionError("the tab on the TV isn't answering")
            try:
                fresh = await self._open_connection()
            except Exception as exc:
                self._fetch_again_at = time.monotonic() + FETCH_AGAIN_S
                # the tab we had is not the one on screen: better to do nothing than to act there
                raise ConnectionError("the tab on the TV isn't answering") from exc
            log.info("connected to Edge again: the tab on screen was missing")
            before = [p for context in seen.contexts[:1] for p in context.pages]
            self._tab_order = [
                t
                for t in await asyncio.gather(*(self._target_id(p) for p in self._in_order(before)))
                if t is not None
            ]
            self._browser, self._page_ref = fresh, None
            self._hooked.clear()  # the old connection's tabs report their popups to nobody now
            task = asyncio.ensure_future(self._retire(seen))
            self._retiring.add(task)
            task.add_done_callback(self._retiring.discard)
            pages = list(fresh.contexts[0].pages) if fresh.contexts else []
            if fresh.contexts:
                self._watch(fresh.contexts[0])
            ids = await asyncio.gather(*(self._target_id(p) for p in pages))
            if tab_id not in ids and None not in ids:
                self._unfetchable.add(tab_id)

    def _in_order(self, pages: list[Any]) -> list[Any]:
        """The tabs as they were opened: a new connection lists those it finds in any order."""
        place = {tab_id: n for n, tab_id in enumerate(self._tab_order)}

        def at(page: Any) -> int:
            known = self._target_ids.get(id(page))
            return place.get(known[1], len(place)) if known and known[0] is page else len(place)

        return sorted(pages, key=at)  # (stable: tabs opened since then follow, in their own order)

    async def _retire(self, browser: Any) -> None:
        await asyncio.sleep(RETIRE_AFTER_S)
        with contextlib.suppress(Exception):
            await browser.close()  # only our connection: Edge itself stays open

    async def close(self) -> None:
        for task in [*self._retiring, *self._late_tasks]:
            task.cancel()
        if self._http is not None:
            await self._http.aclose()
            self._http = None
        if self._pw is not None:
            await self._pw.stop()
            self._pw = self._browser = self._page_ref = None

    async def _page(self) -> Any:
        """The tab on the TV right now. The user may switch tabs with the touchpad, a keyboard or
        by hand, so this follows the tab Edge shows instead of the one we last used."""
        await self._connect()
        sticky = self._page_ref
        if sticky is not None and sticky.is_closed():
            sticky = None
        order = await self._recent_tabs()
        if not order and sticky is not None:
            return sticky  # Edge could not say which tab is shown: keep what we had
        context, pages = await self._open_pages()
        untold = await self._untold_tab(context.pages, order)
        if untold is not None:
            await self._fetch_tab(untold)
            sticky = self._page_ref
            context, pages = await self._open_pages()
        page = await self._most_recent(pages, order)
        if page is not None and page is sticky:
            return page
        if page is None and sticky is not None:
            return sticky
        if page is None:
            media = [p for p in pages if _source_for(p.url) != "other"]
            web = [p for p in pages if p.url.startswith(("http://", "https://"))]
            if media:
                page = media[-1]
            elif web:
                page = web[0]  # the oldest tab is the one the TV was already showing
            else:
                page = pages[-1] if pages else await context.new_page()
        self._adopt(page)  # ad scripts open popups when the player is clicked: close them
        return page

    async def _open_pages(self) -> tuple[Any, list[Any]]:
        context = (
            self._browser.contexts[0]
            if self._browser.contexts
            else await self._browser.new_context()
        )
        self._watch(context)
        # A tab a site just opened is not ours until _on_popup has judged it (ads get closed).
        return context, [
            p
            for p in self._in_order(context.pages)
            if not p.is_closed() and id(p) not in self._judging
        ]

    async def _recent_tabs(self) -> list[str]:
        """Tab target ids, the one shown last first. Edge's /json/list keeps this order (a tab
        moves to the front when it is shown, by a click, Ctrl+Tab or us), and reading it has no
        side effects. Playwright fakes focus for every tab, so the page itself cannot tell."""
        try:
            async with httpx.AsyncClient(timeout=1.5) as client:
                listed = (await client.get(f"{self._cdp_url}/json/list")).json()
            pages = [t for t in listed if t.get("type") == "page"]
            self._listed_urls = {str(t["id"]): str(t.get("url", "")) for t in pages}
            return [str(t["id"]) for t in pages]
        except Exception:
            return []

    async def _listed_tabs(self) -> list[dict[str, str]] | None:
        """Edge's tabs from /json/list, the one shown last first, without touching any page.
        Edge's own pages (settings, devtools, other extensions) are left out, a new tab page
        is kept. None when Edge does not answer."""
        try:
            if self._http is None:
                self._http = httpx.AsyncClient(timeout=1.0)
            listed = (await self._http.get(f"{self._cdp_url}/json/list")).json()
        except Exception:
            return None
        tabs = []
        for t in listed:
            url = str(t.get("url", ""))
            if t.get("type") != "page" or not (
                url.startswith(("http://", "https://")) or _is_new_tab(url)
            ):
                continue
            tabs.append({"id": str(t.get("id", "")), "url": url, "title": str(t.get("title", ""))})
        return tabs

    async def tab_signature(self) -> str | None:
        """Edge's tabs (the one shown first) with their addresses and titles: no page is
        touched, so this is cheap enough to check every second or two. It changes when the
        user switches, opens or closes a tab, a page navigates, or the song or video changes
        (sites put that in the title). None when Edge does not answer."""
        tabs = await self._listed_tabs()
        if tabs is None:
            return None
        return "\n".join(f"{t['id']}|{t['url']}|{t['title']}" for t in tabs)

    async def tab_list(self) -> list[dict[str, str]] | None:
        """For the phone's tab list: id, url, title of each tab, the one on screen first."""
        return await self._listed_tabs()

    async def activate_tab(self, tab_id: str) -> ActionResult:
        """Put one of Edge's tabs on screen (the phone's tab list) and drive it from now on."""
        return await self._tab_endpoint("activate", tab_id)

    async def _keep_a_tab(self) -> None:
        """Before closing one: Edge ends with its last tab, and the TV would go dark until the
        watchdog has started it again."""
        if len(await self._recent_tabs()) == 1:
            with contextlib.suppress(Exception):
                async with httpx.AsyncClient(timeout=2.0) as client:
                    await client.put(f"{self._cdp_url}/json/new?{quote('edge://newtab/', safe='')}")

    async def close_tab_by_id(self, tab_id: str) -> ActionResult:
        # (two phones may close the same one: the second must not open a stray tab)
        if any(t["id"] == tab_id for t in await self._listed_tabs() or []):
            await self._keep_a_tab()
        return await self._tab_endpoint("close", tab_id)

    async def open_tab(self, url: str) -> ActionResult:
        """A page in a tab of its own, on screen (undo closing one)."""
        listed = await self._listed_tabs()
        if listed is None and self._ensure_edge is not None:
            await self._ensure_edge()  # somebody closed Edge: it starts again for this
            listed = await self._listed_tabs()
        if listed is None or self._http is None:
            return ActionResult(False, "dom", "The browser isn't answering.", "no_browser")
        try:
            resp = await self._http.put(f"{self._cdp_url}/json/new?{quote(url, safe='')}")
            made = str(resp.json()["id"])
        except Exception:
            return ActionResult(False, "dom", "The browser isn't answering.", "no_browser")
        return await self._tab_endpoint("activate", made)

    async def _tab_endpoint(self, what: str, tab_id: str) -> ActionResult:
        tabs = await self._listed_tabs()
        if tabs is None:
            return ActionResult(False, "dom", "The browser isn't answering.", "no_browser")
        if not any(t["id"] == tab_id for t in tabs):
            return ActionResult(False, "dom", "That tab is no longer open.", "no_tab")
        assert self._http is not None
        try:
            # Edge's own tab endpoints: they work even while the page in that tab is busy
            resp = await self._http.get(f"{self._cdp_url}/json/{what}/{tab_id}")
        except Exception:
            return ActionResult(False, "dom", "The browser isn't answering.", "no_browser")
        if resp.status_code != 200:
            return ActionResult(False, "dom", "That tab is no longer open.", "no_tab")
        driven = self._page_ref
        known = self._target_ids.get(id(driven)) if driven is not None else None
        if what == "close":
            if known is not None and known[0] is driven and known[1] == tab_id:
                self._page_ref = None  # the next command follows the tab Edge shows now
            return ActionResult(True, "dom")
        page = next((p for p, t in self._target_ids.values() if t == tab_id), None)
        self._page_ref = page  # None: the next command finds it as the tab Edge shows
        if page is not None:
            self._adopt(page)
        return ActionResult(True, "dom")

    async def _lookup_target_id(self, page: Any) -> str | None:
        try:
            session = await page.context.new_cdp_session(page)
            try:
                info = await session.send("Target.getTargetInfo")
            finally:
                await session.detach()
            return str(info["targetInfo"]["targetId"])
        except Exception:
            return None

    def _watch(self, context: Any) -> None:
        """Look each new tab up as it opens (a blank tab answers at once), not later, when the
        site loading in it (YouTube Music, say) may keep it too busy to answer for a while."""
        if context is self._watched:
            return
        self._watched = context

        def opened(page: Any) -> None:
            self._start_lookup(page)
            self._hook(page)  # every tab's adverts, also those of a tab no command went to yet

        on = getattr(context, "on", None)
        if on is not None:
            on("page", opened)
        for page in list(getattr(context, "pages", [])):
            opened(page)

    def _start_lookup(self, page: Any) -> _Lookup | None:
        key = id(page)
        known = self._target_ids.get(key)
        if known is not None and known[0] is page:
            return None
        running = self._lookups.get(key)
        if running is not None and running.page is page:
            return running
        lookup = _Lookup(page, asyncio.ensure_future(self._lookup_target_id(page)))
        self._lookups[key] = lookup
        return lookup

    async def _target_id(self, page: Any) -> str | None:
        """The tab's CDP target id, or None while the tab does not answer.

        A busy tab's lookup is left running in the background (never started twice) and only
        waited for briefly once, so it costs one short wait, not one per poll."""
        key = id(page)
        known = self._target_ids.get(key)
        if known is not None and known[0] is page:
            return known[1]
        lookup = self._start_lookup(page)
        if lookup is None:
            return None
        if not lookup.waited:
            lookup.waited = True
            await asyncio.wait({lookup.task}, timeout=TARGET_ID_TIMEOUT_S)
        if not lookup.task.done():
            return None
        if self._lookups.get(key) is lookup:
            del self._lookups[key]
        found = lookup.task.result()
        if found is not None:
            self._target_ids[key] = (page, found)
        return found

    async def _most_recent(self, pages: list[Any], order: list[str]) -> Any:
        """The page among `pages` that Edge showed last, or None if that cannot be told."""
        if not order or not pages:
            return None
        live = {id(p): p for p in pages}
        for key in [k for k, (p, _) in self._target_ids.items() if live.get(k) is not p]:
            del self._target_ids[key]  # closed tabs
        for key in [k for k, look in self._lookups.items() if live.get(k) is not look.page]:
            self._lookups.pop(key).task.cancel()
        ids = await asyncio.gather(*(self._target_id(p) for p in pages))  # one wait, not one each
        by_id = {t: p for t, p in zip(ids, pages, strict=True) if t is not None}
        unknown = [p for t, p in zip(ids, pages, strict=True) if t is None]
        for target in order:
            if target in by_id:
                return by_id[target]
            if not unknown:
                continue  # every tab answered, so this one is not a tab we drive (Edge's own UI)
            # The tab Edge shows has not answered yet (a site still loading keeps it busy). Never
            # fall back to an older tab here: that is how fullscreen went to the previous tab.
            url = self._listed_urls.get(target)
            same = [p for p in unknown if url and p.url == url]
            if len(same) == 1:
                return same[0]
            if not same and len(unknown) == 1:
                # its address here can lag behind Edge's while it is busy, but it is the only
                # tab that has not answered, so it is the one shown
                return unknown[0]
            return None  # several busy tabs: cannot tell which; the caller keeps the tab it had
        return None

    @contextlib.asynccontextmanager
    async def _hold_origin(self, page: Any) -> AsyncIterator[list[str]]:
        """While an in-page action runs, undo any redirect of the tab to a different site.

        Yields the list of URLs the site tried to send us to so the caller can tell the user.
        Request interception is deliberately not used: it stalls cross-origin player iframes.
        """
        start, hijacks = page.url, list[str]()
        if self._free_to_open(start):  # a search page, or ad blocking is off: let it open things
            yield hijacks
            return

        def on_nav(frame: Any) -> None:
            if frame == page.main_frame and blocks_navigation(start, frame.url):
                hijacks.append(frame.url)

        page.on("framenavigated", on_nav)
        try:
            yield hijacks
        finally:
            page.remove_listener("framenavigated", on_nav)
            if hijacks or blocks_navigation(start, page.url):
                hijacks.append(page.url)
                try:
                    undone = await step_history(page, -1)
                except Exception:
                    undone = False
                if not undone:
                    await page.goto(start, wait_until="domcontentloaded", timeout=8000)

    async def _guard(
        self, fn: Callable[[Any], Awaitable[ActionResult]], tier: Tier = "dom"
    ) -> ActionResult:
        try:
            page = await self._page()
            return await fn(page)
        except Exception as exc:
            return ActionResult(
                False, tier, f"{type(exc).__name__}: {str(exc)[:160]}", classify_error(exc)
            )

    # ------------------------------------------------------------------ actions

    async def navigate(self, url: str, *, to_search: bool = False) -> ActionResult:
        if not url_allowed(url):  # defense in depth: the agent already checks this
            return ActionResult(False, "dom", "I can't open that address.", "blocked")

        async def go(page: Any) -> ActionResult:
            self._going_elsewhere()
            if urlsplit(url).path in ("", "/") and not _is_new_tab(page.url):
                page, as_it_is = await self._tab_for_site(page, url, reuse=not to_search)
                if as_it_is:
                    self._adopt(page)
                    await _show(page)
                    return ActionResult(True, "dom")
                self._adopt(page)
            await page.goto(url, wait_until="domcontentloaded", timeout=15000)
            self._opened_at = time.monotonic()
            await _show(page)
            return ActionResult(True, "dom")

        return await self._guard(go)

    async def _tab_for_site(self, page: Any, url: str, *, reuse: bool) -> tuple[Any, bool]:
        """ "Open Netflix" must not cost anyone the film they are in: the tab that has Netflix open
        already comes on screen, and a film that is on is paused and keeps its tab. Returns the
        tab, and True when it shows the site already and nothing is to be loaded."""
        film = await self.snapshot()
        in_film, here = bool(film.is_playing or film.duration_s), _same_site(page.url, url)
        if in_film and here and _is_front_page(page.url):  # a preview, or music that plays on
            return page, True
        if film.is_playing:
            await _first_in_frames(page, ALLOWLISTED_JS["pause"])
        if reuse and (in_film or not here):
            others = [p for p in page.context.pages if p is not page and _same_site(p.url, url)]
            if others:
                return others[-1], True
        return (await page.context.new_page() if in_film else page), False

    async def search_and_play(self, query: str, source: str, *, play: bool = True) -> ActionResult:
        """Search; with play=False stop on the results page so the user can choose what to open."""

        async def go(page: Any) -> ActionResult:
            self._going_elsewhere()
            if source == "ytmusic":
                await page.goto(
                    f"https://music.youtube.com/search?q={quote_plus(query)}",
                    wait_until="domcontentloaded",
                    timeout=15000,
                )
                first = page.locator("ytmusic-responsive-list-item-renderer a[href^='watch']").first
            else:
                await page.goto(
                    f"https://www.youtube.com/results?search_query={quote_plus(query)}",
                    wait_until="domcontentloaded",
                    timeout=15000,
                )
                first = page.locator("ytd-video-renderer a#video-title").first
            await first.wait_for(timeout=8000)
            if not play:
                return ActionResult(True, "dom")
            await first.click(timeout=5000)
            await page.wait_for_selector("video", timeout=10000)
            await page.evaluate(ALLOWLISTED_JS["play"])
            return ActionResult(True, "dom")

        return await self._guard(go)

    async def list_items(self, limit: int = 40) -> list[Candidate]:
        """Clickable things on the page, on-screen ones first, for the router and for picking."""
        try:
            page = await self._page()
            raw = await page.evaluate(JS_COLLECT_ITEMS, 200)
        except Exception:
            return []
        shown = [r for r in raw if r["onscreen"]] or raw
        return [Candidate(r["index"], r["text"], r["group"]) for r in shown[:limit]]

    async def click_item(
        self,
        *,
        index: int | None = None,
        text: str | None = None,
        episode: int | None = None,
        result: int | None = None,
    ) -> ActionResult:
        async def click(page: Any) -> ActionResult:
            raw = await page.evaluate(JS_COLLECT_ITEMS, 200)
            items = [Candidate(r["index"], r["text"], r["group"]) for r in raw]
            picked = pick_item(items, index=index, text=text, episode=episode, result=result)
            if picked is None:
                return ActionResult(False, "dom", ITEM_NOT_FOUND, "item_not_found")
            target = await page.evaluate_handle(
                f"(i) => ({JS_PLAY_TARGET})(window.__cjItems[i])", picked
            )
            handle = target.as_element()
            if handle is None:
                return ActionResult(False, "dom", ITEM_NOT_FOUND, "item_not_found")
            await handle.scroll_into_view_if_needed(timeout=3000)
            async with self._hold_origin(page) as blocked:
                try:
                    await handle.click(timeout=4000)
                except Exception:
                    await handle.evaluate("(e) => e.click()")  # covered by an overlay
                await asyncio.sleep(1.0)  # let a single-page app swap views before we report back
            if blocked:
                return ActionResult(False, "dom", REDIRECT_BLOCKED, "off_site")
            return ActionResult(True, "dom")

        return await self._guard(click)

    async def _visible_in_frames(self, page: Any, selector: str, *, limit: int = 8) -> Any:
        """The first visible, enabled match for selector in any frame (main frame first)."""
        for frame in page.frames:
            matches = frame.locator(selector)
            for i in range(min(await _safe_count(matches), limit)):
                el = matches.nth(i)
                try:
                    if await asyncio.wait_for(el.is_visible(), 1.5) and await el.is_enabled():
                        return el
                except Exception:
                    continue
        return None

    async def open_saved(self, url: str) -> ActionResult:
        """Open a page the user saved, in the tab being shown (not limited to media sites)."""
        if urlparse(url).scheme not in ("http", "https"):
            return ActionResult(False, "dom", "I can only open web pages.", "blocked")

        async def go(page: Any) -> ActionResult:
            self._going_elsewhere()
            film = None if _is_new_tab(page.url) else await self.snapshot()
            in_film = film is not None and bool(film.is_playing or film.duration_s)
            # a film keeps its tab, as with "open Netflix"; a page of its own site is the next pick
            shown = (
                await page.context.new_page() if in_film and not _same_site(page.url, url) else page
            )
            try:
                await shown.goto(url, wait_until="domcontentloaded", timeout=20000)
            except BaseException as exc:  # (or the command ran out of time)
                if shown is not page:  # nothing opened: back to the film, which never stopped
                    await _close_quietly(shown)
                    await _show(page)
                if isinstance(exc, Exception) and (why := _why_not_opened(url, exc)):
                    return ActionResult(False, "dom", why, "item_not_found")
                raise
            if shown is not page:
                if film is not None and film.is_playing:
                    await _first_in_frames(page, ALLOWLISTED_JS["pause"])
                self._adopt(shown)
            await _show(shown)
            return ActionResult(True, "dom")

        return await self._guard(go)

    async def click_text(self, text: str) -> ActionResult:
        """Click the thing on screen that says ``text`` (or pick it in a dropdown showing others)."""
        script = (
            "(w) => { window.__cjText = ("
            + JS_FIND_TEXT
            + ")(w); return window.__cjText && window.__cjText.kind; }"
        )

        async def run(page: Any) -> ActionResult:
            for frame in page.frames:
                try:
                    kind = await asyncio.wait_for(frame.evaluate(script, text), 2.0)
                except Exception:
                    continue  # it navigated away while we looked, or never answers
                if not kind:
                    continue
                if kind == "option":
                    select = (
                        await frame.evaluate_handle("() => window.__cjText.select")
                    ).as_element()
                    value = await frame.evaluate("() => window.__cjText.value")
                    if select is None:
                        continue
                    await select.select_option(value=value, timeout=3000)
                    return ActionResult(True, "dom")
                handle = (await frame.evaluate_handle("() => window.__cjText.el")).as_element()
                if handle is None:
                    continue
                await handle.scroll_into_view_if_needed(timeout=3000)
                async with self._hold_origin(page) as blocked:
                    try:
                        await handle.click(timeout=4000)
                    except Exception:
                        await handle.evaluate("(e) => e.click()")  # covered by an overlay
                    await asyncio.sleep(0.8)
                if blocked:
                    return ActionResult(False, "dom", REDIRECT_BLOCKED, "off_site")
                return ActionResult(True, "dom")
            return ActionResult(
                False, "dom", f"I can't see '{text}' on the page.", "text_not_found"
            )

        return await self._guard(run)

    async def open_search_tab(self, query: str, engine: str = "bing") -> ActionResult:
        """A question for the web: a fresh tab on the Edge/Bing results page (Copilot summarises)."""

        async def go(page: Any) -> ActionResult:
            fresh = await page.context.new_page()
            await fresh.goto(
                SEARCH_ENGINES.get(engine, SEARCH_ENGINES["bing"]).format(q=quote_plus(query)),
                wait_until="domcontentloaded",
                timeout=15000,
            )
            await fresh.bring_to_front()
            self._adopt(fresh)
            return ActionResult(True, "dom")

        return await self._guard(go)

    async def page_search(self, query: str) -> ActionResult:
        """Type the query into the page's own search bar and submit it."""

        async def go(page: Any) -> ActionResult:
            # just opened: many sites draw their search a moment after the page has loaded
            until = self._opened_at + SEARCH_DRAWN_S
            while (box := await self._visible_in_frames(page, SEARCH_INPUTS)) is None:
                if (
                    time.monotonic() >= until
                    or await self._visible_in_frames(page, SEARCH_OPENERS) is not None
                ):
                    break
                await asyncio.sleep(0.3)
            if box is None:  # a magnifier icon that reveals the field
                opener = await self._visible_in_frames(page, SEARCH_OPENERS)
                if opener is not None:
                    async with self._hold_origin(page):
                        await opener.click(timeout=2500)
                    await asyncio.sleep(0.5)
                    box = await self._visible_in_frames(page, SEARCH_INPUTS)
            if box is None:
                return ActionResult(False, "dom", NO_SEARCH_BAR, "no_search_bar")
            async with self._hold_origin(page) as hijacked:
                with contextlib.suppress(Exception):  # covered by a modal? fill() focuses anyway
                    await box.click(timeout=1500)
                await box.fill(query, timeout=3000)
                await box.press("Enter", timeout=3000)
                await asyncio.sleep(0.8)
            if hijacked:
                return ActionResult(False, "dom", REDIRECT_BLOCKED, "off_site")
            return ActionResult(True, "dom")

        return await self._guard(go)

    async def set_subtitles(self, state: str, lang: str) -> ActionResult:
        """Turn subtitles on/off in the wanted language: text tracks, YouTube, then any control
        labelled subtitles/captions (the common case: a custom player in an iframe)."""
        names = [n.lower() for n in language_names(lang)]

        async def run(page: Any) -> ActionResult:
            tracks = await _first_in_frames(page, JS_TEXT_TRACKS, {"state": state, "names": names})
            if isinstance(tracks, dict) and tracks.get("state") in ("on", "off"):
                return ActionResult(True, "js", observed=tracks)
            if await self._youtube_subtitles(page, state, names):
                return ActionResult(True, "dom")
            await self.wake_controls()  # many players remove their control bar while idle
            for attempt in range(2):
                if await self._generic_subtitles(page, state, names):
                    return ActionResult(True, "dom")
                if attempt == 0:
                    await asyncio.sleep(0.4)
                    await self.wake_controls()
            return ActionResult(False, "dom", "no subtitles control found", "no_subtitle_control")

        return await self._guard(run)

    async def _youtube_subtitles(self, page: Any, state: str, names: list[str]) -> bool:
        button = page.locator(".ytp-subtitles-button").first
        if not await _safe_count(button):
            return False
        try:
            if not await button.is_visible():  # YouTube hides it on videos without captions
                return False
            was_on = (await button.get_attribute("aria-pressed")) == "true"
            want = {"on": True, "off": False}.get(state, not was_on)
            if was_on != want:
                async with self._hold_origin(page):
                    await button.click(timeout=2500)
            if want and names[0] != "english":  # English is what YouTube picks for most viewers
                await self._pick_in_menu(page, ".ytp-settings-button", "subtitles", names)
                await self._close_youtube_menu(page)
            return True
        except Exception:
            return False

    async def _close_youtube_menu(self, page: Any) -> None:
        """YouTube keeps its settings popup open after a pick on some layouts."""
        try:
            await asyncio.sleep(0.3)
            menu = page.locator(".ytp-settings-menu").first
            if await menu.is_visible():
                await page.locator(".ytp-settings-button").first.click(timeout=1500)
        except Exception:
            log.debug("youtube settings menu was already closed", exc_info=True)

    async def _pick_in_menu(self, page: Any, opener: str, section: str, names: list[str]) -> None:
        """Best effort: settings gear -> the section ("Subtitles/CC") -> the language entry."""
        await page.locator(opener).first.click(timeout=2000)
        await page.locator(".ytp-menuitem", has_text=re.compile(section, re.I)).first.click(
            timeout=2000
        )
        entry = page.locator(
            ".ytp-menuitem", has_text=re.compile(rf"^\s*{re.escape(names[0])}", re.I)
        )
        await entry.first.click(timeout=2000)

    async def _close_subtitle_menu(
        self, page: Any, frame: Any, wanted: list[str], was: Any
    ) -> None:
        """Leave the video on screen, not the language list: if the menu is still open, close it
        (Esc, unless that would also leave fullscreen; else a click on the video) and put the
        video back as it was playing or paused."""
        try:
            for attempt in range(2):
                await asyncio.sleep(0.5)
                still_open = (await frame.evaluate_handle(JS_MENU_ENTRY, wanted)).as_element()
                if still_open is None:
                    break
                fullscreen = bool(await page.evaluate("() => !!document.fullscreenElement"))
                if attempt == 0 and not fullscreen:
                    await page.keyboard.press("Escape")
                else:
                    box = await page.evaluate(JS_PLAYER_BOX)
                    await page.mouse.click(box["x"] + box["w"] / 2, box["y"] + box["h"] / 3)
            if was in ("paused", "playing"):  # a click on the video may have toggled playback
                await _first_in_frames(page, JS_SET_PAUSED, was == "paused")
        except Exception:
            log.warning("could not close the subtitle menu", exc_info=True)

    async def _generic_subtitles(self, page: Any, state: str, names: list[str]) -> bool:
        control, frame = None, None
        for candidate in page.frames:
            matches = candidate.locator(SUBTITLE_CONTROLS)
            for i in range(min(await _safe_count(matches), 8)):
                el = matches.nth(i)
                try:
                    label = await asyncio.wait_for(
                        el.evaluate(
                            "e => (e.getAttribute('aria-label') || e.title || e.innerText || '').trim()"
                        ),
                        1.5,
                    )
                    if NOT_THE_SUBTITLE_CONTROL.search(label) or not await el.is_visible():
                        continue
                except Exception:
                    continue
                control, frame = el, candidate
                break
            if control is not None:
                break
        if control is None or frame is None:
            return False
        signature = "e => [e.className, e.getAttribute('aria-pressed'), e.getAttribute('data-state')].join('|')"
        pressed = await control.get_attribute("aria-pressed")
        before = await control.evaluate(signature)
        want_off = state == "off" or (state == "toggle" and pressed == "true")
        wanted = OFF_NAMES if want_off else names
        # The menu may already be open (left that way): then clicking the control would close it.
        entry = (await frame.evaluate_handle(JS_MENU_ENTRY, wanted)).as_element()
        if entry is None:
            async with self._hold_origin(page):
                await _click_itself(control)
            await asyncio.sleep(0.5)
            entry = (await frame.evaluate_handle(JS_MENU_ENTRY, wanted)).as_element()
        if entry is not None:  # the control opened a menu: choose the language (or "Off")
            was = await _first_in_frames(page, JS_VIDEO_PAUSED)
            async with self._hold_origin(page):
                await _click_itself(entry)
            await self._close_subtitle_menu(page, frame, wanted, was)
            return True
        # No menu: only a plain toggle button can have done it, and then the button changes
        # (class or aria state). A control that did nothing is a failure, not a success.
        return bool(await control.evaluate(signature) != before)

    async def _player_frame(self, page: Any) -> Any:
        """The <iframe> in the page that holds the film, or None when the page plays it itself.
        The biggest frame is no guide: that is often a see-through ad on top of the player."""

        async def media(frame: Any) -> tuple[int, Any]:
            try:
                state = await asyncio.wait_for(
                    frame.evaluate(JS_VIDEO_STATE), FRAME_PROBE_TIMEOUT_S
                )
            except Exception:
                return 0, frame
            return (0 if state is None else 2 if state["duration_s"] else 1), frame

        frames = [page.main_frame, *(f for f in page.frames[1:] if _frame_worth_probing(f.url))]
        found = await asyncio.gather(*(media(f) for f in frames))
        rank, frame = max(found, key=lambda one: one[0])  # (the page itself, when it is a tie)
        if not rank or frame == page.main_frame:
            return None
        while frame.parent_frame != page.main_frame:
            frame = frame.parent_frame
        return await frame.frame_element()

    async def wake_controls(self) -> None:
        """Move the pointer over the player: most players hide their control bar until it moves."""
        try:
            page = await self._page()
            await page.bring_to_front()
            holder = await self._player_frame(page)
            at = await holder.bounding_box() if holder is not None else None
            box = (
                {"x": at["x"], "y": at["y"], "w": at["width"], "h": at["height"]}
                if at
                else await page.evaluate(JS_PLAYER_BOX)
            )
            cx, cy = box["x"] + box["w"] / 2, box["y"] + box["h"] / 2
            for dx, dy in ((-40, -15), (30, 20), (0, 0)):
                await page.mouse.move(cx + dx, cy + dy, steps=5)
            await asyncio.sleep(0.2)
        except Exception:
            log.warning("wake_controls failed", exc_info=True)

    async def settle_fullscreen(self) -> tuple[int, int] | None:
        """After the page went fullscreen, make the Edge *window* fullscreen too (that is what
        hides the tab strip and address bar) and say where the pointer can rest out of the way:
        Edge slides its toolbar back in when the real pointer sits near the top edge."""
        try:
            page = await self._page()
            session = await page.context.new_cdp_session(page)
            try:
                win = await session.send("Browser.getWindowForTarget")
                bounds = win.get("bounds", {})
                if bounds.get("windowState") != "fullscreen":
                    await session.send(
                        "Browser.setWindowBounds",
                        {"windowId": win["windowId"], "bounds": {"windowState": "fullscreen"}},
                    )
                    self._window_fs = win["windowId"]
                    await asyncio.sleep(0.4)
                    win = await session.send("Browser.getWindowForTarget")
                    bounds = win.get("bounds", {})
            finally:
                await session.detach()
            width, height = int(bounds.get("width", 0)), int(bounds.get("height", 0))
            if width <= 0 or height <= 0:
                return None
            return int(bounds.get("left", 0)) + width // 2, int(
                bounds.get("top", 0)
            ) + height * 4 // 5
        except Exception:
            log.warning("settle_fullscreen failed", exc_info=True)
            return None

    async def _restore_window(self, page: Any) -> None:
        """The video left fullscreen (Esc, it ended): bring back the tab strip we hid. Only a
        window we fullscreened ourselves; one the user put in F11 mode stays as it is."""
        window_id, self._window_fs = self._window_fs, None
        try:
            async with asyncio.timeout(WINDOW_RESTORE_TIMEOUT_S):  # a busy tab: give up, not hang
                session = await page.context.new_cdp_session(page)
                try:
                    await session.send(
                        "Browser.setWindowBounds",
                        {"windowId": window_id, "bounds": {"windowState": "normal"}},
                    )
                finally:
                    await session.detach()
        except Exception:
            log.warning("could not restore the Edge window", exc_info=True)

    async def _leave_window_fullscreen(self, page: Any) -> bool:
        """ "Exit fullscreen" also means the Edge window (ours or F11): show the tabs again."""
        self._window_fs = None
        try:
            session = await page.context.new_cdp_session(page)
            try:
                win = await session.send("Browser.getWindowForTarget")
                if win.get("bounds", {}).get("windowState") != "fullscreen":
                    return False
                await session.send(
                    "Browser.setWindowBounds",
                    {"windowId": win["windowId"], "bounds": {"windowState": "normal"}},
                )
                return True
            finally:
                await session.detach()
        except Exception:
            log.warning("could not leave window fullscreen", exc_info=True)
            return False

    async def click_selector(self, selector: str, timeout_ms: int) -> ActionResult:
        async def click(page: Any) -> ActionResult:
            await page.locator(selector).first.click(timeout=timeout_ms)
            return ActionResult(True, "dom")

        return await self._guard(click)

    async def media_command(self, cmd: MediaCommand) -> ActionResult:
        async def run(page: Any) -> ActionResult:
            name: str = cmd
            if cmd == "play_pause":
                snap = await self.snapshot()
                name = "pause" if snap.is_playing else "play"
            ok = await _first_in_frames(page, ALLOWLISTED_JS[name])
            return ActionResult(
                bool(ok),
                "dom",
                None if ok else NO_MEDIA,
                None if ok else "no_media",
            )

        return await self._guard(run)

    async def _seek(self, how: dict[str, float]) -> ActionResult:
        async def run(page: Any) -> ActionResult:
            ok = False
            if (urlparse(page.url).hostname or "").endswith("netflix.com"):
                # a page that hangs must not hold up every later seek
                ok = bool(await asyncio.wait_for(page.evaluate(JS_NETFLIX_SEEK, how), 2.0))
            ok = ok or bool(await _first_in_frames(page, JS_SEEK, how))
            return ActionResult(ok, "dom", None if ok else NO_MEDIA, None if ok else "no_media")

        return await self._guard(run)

    async def seek(self, delta_s: int) -> ActionResult:
        return await self._seek({"by": delta_s})

    async def seek_to(self, position_s: float) -> ActionResult:
        """Jump to an absolute time (the timeline slider). Clamped to the media's own length."""
        return await self._seek({"to": position_s})

    async def set_speed(
        self, rate: float | None = None, delta: float | None = None
    ) -> ActionResult:
        """Playback speed: an exact rate ("1.25x") or a step up/down. Reports the speed set."""
        how = {"rate": rate} if rate is not None else {"by": delta or 0.0}

        async def run(page: Any) -> ActionResult:
            now = await _first_in_frames(page, JS_SPEED, how)
            if not now:
                return ActionResult(False, "dom", NO_MEDIA, "no_media")
            return ActionResult(True, "dom", observed={"rate": float(now)})

        return await self._guard(run)

    async def close_tab(self) -> ActionResult:
        async def run(page: Any) -> ActionResult:
            await self._keep_a_tab()
            await page.close()
            self._page_ref = None
            return ActionResult(True, "dom")

        return await self._guard(run)

    async def browser_action(self, action: str) -> ActionResult:
        """Back / forward / reload, tab switching, and scrolling for the current tab."""

        async def run(page: Any) -> ActionResult:
            if action in ("back", "forward"):
                self._going_elsewhere()
                # not held to the site it starts on: the last page is often on another one
                try:
                    moved = await step_history(page, -1 if action == "back" else 1)
                except TimeoutError:
                    return ActionResult(
                        False, "dom", "The page on the TV isn't answering.", "timeout"
                    )
                if not moved:
                    return ActionResult(
                        False, "dom", f"There is no page to go {action} to.", "no_history"
                    )
                return ActionResult(True, "dom")
            if action == "reload":
                await page.reload(wait_until="domcontentloaded", timeout=15000)
                return ActionResult(True, "dom")
            if action in ("scroll_up", "scroll_down"):
                box = await page.evaluate(JS_PLAYER_BOX)  # a viewport-sized box when no player
                await page.mouse.move(box["x"] + box["w"] / 2, box["y"] + box["h"] / 2)
                await page.mouse.wheel(0, 600 if action == "scroll_down" else -600)
                return ActionResult(True, "dom")
            if action in ("new_tab", "duplicate_tab"):
                url = page.url if action == "duplicate_tab" else "edge://newtab/"
                if not url.startswith(("http://", "https://", "edge://")):
                    url = "edge://newtab/"  # about:blank and the like: a copy is just a new tab
                fresh = await page.context.new_page()
                with contextlib.suppress(Exception):
                    await fresh.goto(url, wait_until="domcontentloaded", timeout=15000)
                await fresh.bring_to_front()
                self._adopt(fresh)
                return ActionResult(True, "dom")
            if action == "exit_fullscreen":
                left = False
                for frame in page.frames:  # the main frame first; a player frame may own it
                    with contextlib.suppress(Exception):
                        call = frame.evaluate(JS_EXIT_FULLSCREEN)
                        left = bool(await asyncio.wait_for(call, 2.0)) or left
                window_left = await self._leave_window_fullscreen(page)
                if not (left or window_left):
                    return ActionResult(True, "dom", observed={"already": True})
                await asyncio.sleep(0.3)
                return ActionResult(True, "dom")
            if action in ("next_tab", "prev_tab"):
                _, tabs = await self._open_pages()  # no ad's tab that is about to close
                if len(tabs) < 2:
                    return ActionResult(True, "dom")  # nothing to switch to
                step = 1 if action == "next_tab" else -1
                target = tabs[(tabs.index(page) + step) % len(tabs)]
                await target.bring_to_front()
                self._adopt(target)
                return ActionResult(True, "dom")
            return ActionResult(False, "dom", "I can't do that.", "unsupported")

        return await self._guard(run)

    def _adopt(self, page: Any) -> None:
        """Make this the tab we control from now on (and keep closing its ad popups)."""
        self._page_ref = page
        self._hook(page)

    def _hook(self, page: Any) -> None:
        if self._hooked.get(id(page)) is not page:
            self._hooked[id(page)] = page
            page.on("popup", lambda popup: self._judge(page, popup))
            page.on("close", lambda _: self._unhook(page))

    def _unhook(self, page: Any) -> None:
        if self._hooked.get(id(page)) is page:
            del self._hooked[id(page)]

    def _judge(self, opener: Any, popup: Any) -> None:
        opened_from = opener.url  # now: the ad may take this tab's place in a moment
        if self._hooked.get(id(opener)) is not opener:
            return  # a tab of the connection before this one: the new one tells us as well
        self._judging.add(id(popup))  # at once, so _page never picks it up in the meantime
        task = asyncio.ensure_future(self._on_popup(opener, popup, opened_from))
        self._popup_tasks.add(task)  # asyncio itself keeps only a weak reference
        task.add_done_callback(self._popup_tasks.discard)

    def _adblock(self) -> bool:
        return self._prefs.adblock if self._prefs is not None else True

    def _free_to_open(self, url: str) -> bool:
        return is_search_page(url) or not self._adblock()

    async def _late_ad(self, opener: Any, popup: Any, site: str) -> None:
        """The site opened a tab of its own. If one of the two leaves for another site right
        after, that one is the ad: close it, and the film is in the other."""
        began, by_hand = time.monotonic(), asyncio.Event()

        def going(event: dict[str, Any]) -> None:
            if event.get("reason") in LEFT_BY_HAND:
                by_hand.set()

        with contextlib.suppress(Exception):  # it ends with its tab
            session = await popup.context.new_cdp_session(popup)
            session.on("Page.frameRequestedNavigation", going)
            await asyncio.wait_for(session.send("Page.enable"), 2.0)
        while (since := time.monotonic() - began) < LATE_AD_S:
            if popup.is_closed() or opener.is_closed() or by_hand.is_set():
                return
            swapped = since < SWAPPED_AD_S and self._page_ref is popup
            for page, film in ((popup, opener), (opener, popup))[: 2 if swapped else 1]:
                if blocks_navigation(site, page.url) and not opens_freely(
                    site, page.url, adblock=self._adblock()
                ):
                    self._adopt(film)
                    await _show(film)
                    await self._turn_away(page)
                    return
            await asyncio.sleep(0.2)

    def _going_elsewhere(self) -> None:
        """A phone asked for another page: a tab that leaves its site now is no ad."""
        for task in self._late_tasks:
            task.cancel()

    async def _turn_away(self, page: Any) -> None:
        """Close an ad's tab, and make sure of it: a page may be too busy to answer."""
        tab_id = None
        with contextlib.suppress(Exception):
            if (tab_id := await self._target_id(page)) is not None:
                self.turned_away.add(tab_id)
        await _close_quietly(page)
        if tab_id is not None:
            with contextlib.suppress(Exception):
                if any(t["id"] == tab_id for t in await self._listed_tabs() or []):
                    await self._tab_endpoint("close", tab_id)

    async def _on_popup(self, opener: Any, popup: Any, opened_from: str | None = None) -> None:
        """A page opened a tab. Search results are the user's choice, and so is anything while ad
        blocking is off; otherwise only a tab on the same site survives. ``opened_from`` is where
        the page was when it did: it may be on its way to an ad itself."""
        site = opener.url if opened_from is None else opened_from
        try:
            free = allow = self._free_to_open(site)
            if not allow:
                # another site is an ad as soon as its address is known: do not wait for its page
                with contextlib.suppress(Exception):
                    await popup.wait_for_url(
                        lambda url: not _is_new_tab(url), wait_until="commit", timeout=4000
                    )
                allow = opens_freely(site, popup.url, adblock=True)
                if allow:  # its own site may still send it on to an ad
                    with contextlib.suppress(Exception):
                        await popup.wait_for_load_state("domcontentloaded", timeout=4000)
                    allow = opens_freely(site, popup.url, adblock=True)
            if allow:
                await popup.bring_to_front()
                self._adopt(popup)
                self._judging.discard(id(popup))
                if not free:
                    task = asyncio.ensure_future(self._late_ad(opener, popup, site))
                    self._late_tasks.add(task)
                    task.add_done_callback(self._late_tasks.discard)
                return
        except Exception:
            pass  # the tab vanished while we looked at it
        await self._turn_away(popup)
        self._judging.discard(id(popup))

    async def close_ad_dom(self) -> ActionResult:
        async def run(page: Any) -> ActionResult:
            button = await self._visible_in_frames(page, SKIP_AD_SELECTORS)
            if button is None:
                return ActionResult(False, "dom", "no skip control found", "selector_timeout")
            await _click_itself(button)
            return ActionResult(True, "dom")

        return await self._guard(run)

    async def close_ad_js(self) -> ActionResult:
        async def run(page: Any) -> ActionResult:
            ok = await page.evaluate(ALLOWLISTED_JS["skip_ad"])
            return ActionResult(
                bool(ok),
                "js",
                None if ok else "ad not skippable via JS",
                None if ok else "iframe_cross_origin",
            )

        return await self._guard(run, "js")

    async def _fullscreen_button(self, page: Any) -> Any:
        """The player's fullscreen button, in the page or in the frame that holds the player."""

        async def look(frame: Any) -> Any:
            try:
                call = frame.evaluate_handle(JS_FULLSCREEN_BUTTON, FULLSCREEN_SELECTORS)
                return (await asyncio.wait_for(call, FRAME_PROBE_TIMEOUT_S)).as_element()
            except Exception:  # an ad frame that never finished loading, or just went away
                return None

        frames = [page.main_frame, *(f for f in page.frames[1:] if _frame_worth_probing(f.url))]
        found = await asyncio.gather(*(look(f) for f in frames))
        return next((button for button in found if button is not None), None)

    async def _ad_tabs_closed(self, page: Any) -> None:
        """A press on some players opens an ad in a new tab: wait until it is closed again."""
        if not self._popup_tasks:
            return
        await asyncio.wait(set(self._popup_tasks), timeout=AD_TAB_CLOSES_S)
        await _show(page)

    async def _stays_fullscreen(self, page: Any) -> bool:
        """The player answered the press, and no ad's tab threw it out again."""
        until = time.monotonic() + FULLSCREEN_ANSWER_S
        while not await page.evaluate("() => !!document.fullscreenElement"):
            if self._judging or time.monotonic() > until:
                return False
            await asyncio.sleep(0.1)
        await asyncio.sleep(0.3)
        await self._ad_tabs_closed(page)
        return bool(await page.evaluate("() => !!document.fullscreenElement"))

    async def fullscreen_dom(self) -> ActionResult:
        """Press the player's own button. An ad may lie on the player, or open in a new tab at the
        first press; the controls hide again meanwhile. So look, press, check, and wake them anew."""

        async def run(page: Any) -> ActionResult:
            until, presses = time.monotonic() + FULLSCREEN_LOOK_S, 0
            while presses < FULLSCREEN_PRESSES:
                await self._ad_tabs_closed(page)
                button = await self._fullscreen_button(page)
                if button is not None:
                    async with self._hold_origin(page):  # ad scripts hijack clicks on some players
                        # from script first: no ad can be in the way of that, and none gets the click
                        with contextlib.suppress(Exception):  # the bar went away under the press
                            if presses % 2:
                                await button.click(timeout=1000)
                            else:
                                await button.evaluate("e => e.click()")
                    presses += 1
                    if await self._stays_fullscreen(page):
                        return ActionResult(True, "dom")
                elif time.monotonic() > until:
                    break
                await self.wake_controls()
            if presses:
                return ActionResult(False, "dom", "the fullscreen button did nothing", "no_effect")
            return ActionResult(False, "dom", "no fullscreen control found", "selector_timeout")

        return await self._guard(run)

    async def fullscreen_js(self) -> ActionResult:
        async def run(page: Any) -> ActionResult:
            holder = await self._player_frame(page)
            if holder is not None:  # (Playwright's evaluate counts as a user gesture)
                await holder.evaluate("e => { e.requestFullscreen().catch(() => {}); }")
            else:
                # requestFullscreen needs a user gesture; CDP can assert one.
                session = await page.context.new_cdp_session(page)
                try:
                    await session.send(
                        "Runtime.evaluate",
                        {
                            "expression": f"({ALLOWLISTED_JS['request_fullscreen']})()",
                            "userGesture": True,
                        },
                    )
                finally:
                    await session.detach()
            # The call only starts the request; report what actually happened, not that no
            # exception was raised (a pending or rejected request is not a success).
            await asyncio.sleep(0.3)
            entered = bool(await page.evaluate("() => !!document.fullscreenElement"))
            if not entered and await page.evaluate(
                "() => { const a = document.activeElement;"
                " return !(a && (/^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) || a.isContentEditable)); }"
            ):
                # Nearly every player binds "f"; a real key event counts as a user gesture.
                await page.keyboard.press("f")
                await asyncio.sleep(0.4)
                entered = bool(await page.evaluate("() => !!document.fullscreenElement"))
            if entered:
                return ActionResult(True, "js")
            return ActionResult(False, "js", "fullscreen did not engage", "no_user_gesture")

        return await self._guard(run, "js")

    async def eval_allowlisted(self, name: str) -> ActionResult:
        if name not in ALLOWLISTED_JS:
            return ActionResult(False, "js", f"script {name!r} is not allowlisted")

        async def run(page: Any) -> ActionResult:
            ok = await page.evaluate(ALLOWLISTED_JS[name])
            return ActionResult(bool(ok), "js")

        return await self._guard(run, "js")

    # ------------------------------------------------------------------ state / recovery

    async def snapshot(self) -> BrowserSnapshot:
        try:
            page = await self._page()
            data = await asyncio.wait_for(page.evaluate(JS_SNAPSHOT), SNAPSHOT_TIMEOUT_S)
            if not data["duration_s"]:  # no real player up here: it may be in a child frame
                inner = await _frame_video_state(page)
                # a frame with a real length wins; a lengthless one only fills in a main frame
                # that has no media at all (an ad frame must not turn "nothing" into "paused")
                if inner is not None and (inner["duration_s"] or data["is_playing"] is None):
                    data = {**data, **inner}
            tabs = len([p for p in page.context.pages if not p.is_closed()])
            if self._window_fs is not None and not data["is_fullscreen"]:
                await self._restore_window(page)
        except Exception:
            return BrowserSnapshot(tab_count=0)
        return BrowserSnapshot(
            url=data["url"],
            title=data["title"],
            source=_source_for(data["url"]),  # type: ignore[arg-type]
            is_playing=data["is_playing"],
            is_fullscreen=data["is_fullscreen"],
            ad_showing=data["ad_showing"],
            position_s=data["position_s"],
            duration_s=data["duration_s"],
            thumbnail_url=data["thumbnail_url"],
            tab_count=tabs,
        )

    async def refocus(self) -> None:
        try:
            await (await self._page()).bring_to_front()
        except Exception:
            log.warning("refocus failed", exc_info=True)

    async def reload(self) -> None:
        try:
            await (await self._page()).reload(wait_until="domcontentloaded", timeout=15000)
        except Exception:
            log.warning("reload failed", exc_info=True)

    async def dismiss_overlays(self) -> None:
        try:
            page = await self._page()
            await page.keyboard.press("Escape")
            await self.close_ad_dom()
        except Exception:
            log.warning("dismiss_overlays failed", exc_info=True)
