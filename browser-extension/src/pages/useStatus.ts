import { useEffect, useRef, useState } from "react";
import type { UiRequest, UiStatus } from "../background/ui";

/** The service worker's status, live, and a way to ask it to do things. */
export function useStatus(): { status: UiStatus | null; send: (req: UiRequest) => void } {
  const [status, setStatus] = useState<UiStatus | null>(null);
  const port = useRef<chrome.runtime.Port | null>(null);
  useEffect(() => {
    let alive = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const open = () => {
      const p = chrome.runtime.connect({ name: "ui" });
      port.current = p;
      p.onMessage.addListener((msg: UiStatus) => setStatus(msg));
      // the service worker restarted: reconnect
      p.onDisconnect.addListener(() => {
        if (alive) retry = setTimeout(open, 500);
      });
    };
    open();
    return () => {
      alive = false;
      clearTimeout(retry);
      port.current?.disconnect();
    };
  }, []);
  return { status, send: (req) => port.current?.postMessage(req) };
}

/** Ask for access to pages (an optional permission; needs the click that called it). */
export async function requestPageAccess(): Promise<boolean> {
  return chrome.permissions.request({ origins: ["<all_urls>"] });
}
