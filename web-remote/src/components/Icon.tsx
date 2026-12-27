import type { ReactNode } from "react";

/** Line icons for the remote, drawn to match the design (one stroke weight, no emoji). */
const PATHS = {
  lamp: (
    <>
      <path d="M8.5 3h7l3.5 8H5z" fill="currentColor" fillOpacity="0.25" />
      <path d="M12 11v9M8.5 20.5h7M15.5 11v3" />
    </>
  ),
  note: (
    <>
      <path d="M9 17.5V5.5l10-2v12" />
      <circle cx="6.5" cy="17.5" r="2.5" fill="currentColor" />
      <circle cx="16.5" cy="15.5" r="2.5" fill="currentColor" />
    </>
  ),
  mic: (
    <>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
    </>
  ),
  alert: <path d="M12 7.5v5.500M12 16.300h.01M20.500 12a8.500 8.500 0 1 1-17 0 8.500 8.500 0 0 1 17 0z" />,
  undo: <path d="M4 9h10a5 5 0 0 1 0 10h-3M8 5 4 9l4 4" />,
  send: <path d="M5 12h14M13 6l6 6-6 6" />,
  play: <polygon points="7,5 19,12 7,19" fill="currentColor" />,
  pause: (
    <>
      <rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor" />
      <rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor" />
    </>
  ),
  prev: (
    <>
      <polygon points="19,5 9,12 19,19" fill="currentColor" />
      <line x1="6" y1="5" x2="6" y2="19" />
    </>
  ),
  next: (
    <>
      <polygon points="5,5 15,12 5,19" fill="currentColor" />
      <line x1="18" y1="5" x2="18" y2="19" />
    </>
  ),
  back10: (
    <>
      <path d="M4 12.6a8 8 0 1 0 2.6-5.9M4 4v4.2h4.2" />
      <path strokeWidth="1.4" d="M9.6 11.6l1.2-1v5.2M14.2 10.6c1 0 1.6 1 1.6 2.6s-.6 2.6-1.6 2.6-1.6-1-1.6-2.6.6-2.6 1.6-2.6z" />
    </>
  ),
  fwd10: (
    <>
      <path d="M20 12.6a8 8 0 1 1-2.6-5.9M20 4v4.2h-4.2" />
      <path strokeWidth="1.4" d="M8.6 11.6l1.2-1v5.2M13.2 10.6c1 0 1.6 1 1.6 2.6s-.6 2.6-1.6 2.6-1.6-1-1.6-2.6.6-2.6 1.6-2.6z" />
    </>
  ),
  fullscreen: <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />,
  cc: (
    <>
      <rect x="3" y="5" width="18" height="14" rx="3" />
      <path d="M10.6 10.5a2 2 0 1 0 0 3M16.6 10.5a2 2 0 1 0 0 3" />
    </>
  ),
  volDown: (
    <>
      <path d="M4 10v4h4l5 4V6L8 10H4z" />
      <path d="M17 12h4" />
    </>
  ),
  volUp: (
    <>
      <path d="M4 10v4h4l5 4V6L8 10H4z" />
      <path d="M17 12h4M19 10v4" />
    </>
  ),
  mute: (
    <>
      <path d="M4 10v4h4l5 4V6L8 10H4z" />
      <path d="M17 9l4 6M21 9l-4 6" />
    </>
  ),
  skipAd: (
    <>
      <polygon points="5,5 15,12 5,19" fill="currentColor" />
      <line x1="18" y1="5" x2="18" y2="19" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6L6 18" />,
  moon: <path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" />,
  back: <path d="M15 6l-6 6 6 6" />,
  forward: <path d="M9 6l6 6-6 6" />,
  reload: <path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5" />,
  plus: <path d="M12 5v14M5 12h14" />,
  tabLeft: <path d="M10 6l-6 6 6 6M20 6v12" />,
  tabRight: <path d="M14 6l6 6-6 6M4 6v12" />,
  up: <path d="M6 15l6-6 6 6" />,
  down: <path d="M6 9l6 6 6-6" />,
  rightClick: (
    <>
      <rect x="6" y="3" width="12" height="18" rx="6" />
      <path d="M12 3v7h6" />
      <path d="M12.6 3.6h4.4v5.8h-4.4z" fill="currentColor" stroke="none" />
    </>
  ),
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </>
  ),
  drop: <path d="M12 3.2c3.4 3.8 6 7 6 10.4a6 6 0 0 1-12 0c0-3.4 2.6-6.6 6-10.4zM9 14a3 3 0 0 0 3 3" />,
  heart: <path d="M12 20s-7.5-4.6-7.5-10.2A4.3 4.3 0 0 1 12 7.2a4.3 4.3 0 0 1 7.5 2.6C19.5 15.4 12 20 12 20z" />,
  phone: (
    <>
      <rect x="7" y="2.5" width="10" height="19" rx="2.5" />
      <path d="M11 18.5h2" />
    </>
  ),
  speaker: <path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5zM15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" />,
  tv: (
    <>
      <rect x="3" y="5" width="18" height="12" rx="2" />
      <path d="M8 21h8M12 17v4" />
    </>
  ),
  chevronDown: <path d="M6 9l6 6 6-6" />,
  search: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4.5 4.5" />
    </>
  ),
  zoomIn: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4.5 4.5M8.5 11h5M11 8.5v5" />
    </>
  ),
  zoomOut: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4.5 4.5M8.5 11h5" />
    </>
  ),
  zoomReset: (
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4.5 4.5" />
      <path strokeWidth="1.5" d="M8.6 9v4M13.4 9v4M11 9.8v.01M11 12.3v.01" />
    </>
  ),
  windows: (
    <>
      <rect x="3" y="7" width="13" height="11" rx="2" />
      <path d="M8 7V5.5A1.5 1.5 0 0 1 9.5 4H19.5A1.5 1.5 0 0 1 21 5.5V13a1.5 1.5 0 0 1-1.5 1.5H16" />
    </>
  ),
  backspace: <path d="M21 6H9l-6 6 6 6h12zM12.5 9.5l5 5M17.5 9.5l-5 5" />,
  enter: <path d="M19 5v7a2 2 0 0 1-2 2H6M10 10l-4 4 4 4" />,
  tabKey: <path d="M4 12h14M14 8l4 4-4 4M20 6v12" />,
  gear: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
    </>
  ),
  speakerMute: (
    <>
      <path d="M4 10v4h4l5 4V6L8 10H4z" />
      <path d="M16.5 9.5l4 5M20.5 9.5l-4 5" />
    </>
  ),
  speakerLow: (
    <>
      <path d="M4 10v4h4l5 4V6L8 10H4z" />
      <path d="M16.5 9.5a3.5 3.5 0 0 1 0 5" />
    </>
  ),
  speakerHigh: (
    <>
      <path d="M4 10v4h4l5 4V6L8 10H4z" />
      <path d="M16.5 9.5a3.5 3.5 0 0 1 0 5M19 7a7 7 0 0 1 0 10" />
    </>
  ),
  pencil: <path d="M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  keyboard: (
    <>
      <rect x="3" y="6" width="18" height="12" rx="3" />
      <path d="M7 10h.01M11 10h.01M15 10h.01M18 10h.01M8 14h8" />
    </>
  ),
  trash: <path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13" />,
  refresh: <path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5" />,
  download: <path d="M12 4v11M7 11l5 5 5-5M5 20h14" />,
  stop: <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" />,
  exitFullscreen: <path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5" />,
  copy: (
    <>
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" />
    </>
  ),
  speed: <path d="M4 17a8 8 0 1 1 16 0M12 17l4-5" />,
  camera: (
    <>
      <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
      <circle cx="12" cy="13" r="3.5" />
    </>
  ),
  power: <path d="M12 3v8M7 6.3a7 7 0 1 0 10 0" />,
  lock: (
    <>
      <rect x="5" y="11" width="14" height="9" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </>
  ),
  bell: <path d="M6 16.500V11a6 6 0 0 1 12 0v5.500l1.500 2h-15zM10 21h4" />,
  timer: <path d="M12 21a7.500 7.500 0 1 0 0-15 7.500 7.500 0 0 0 0 15zM12 9.500v4l2.500 1.500M9.500 3h5M12 3v3" />,
  link: <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" />,
  share: <path d="M12 4v11M8 8l4-4 4 4M5 13v6h14v-6" />,
  chat: <path d="M5 5h14v10H10l-4 4v-4H5z" />,
  list: <path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01" />,
  /** a phone with an arrow coming in: "watch on this phone" */
  phoneIn: (
    <>
      <rect x="7" y="3" width="10" height="18" rx="2.5" />
      <path d="M12 7.5v6M9.5 11l2.5 2.5 2.5-2.5M11 17.5h2" />
    </>
  ),
} satisfies Record<string, ReactNode>;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 22 }: { name: IconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}
