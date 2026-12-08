import { useEffect, useRef, useState } from "react";
import type { UiRequest, UiStatus } from "../background/ui";

/** The service worker's status, live, and a way to ask it to do things. */
export function useStatus(): { status: UiStatus | null; send: (req: UiRequest) => void; keyResult: "ok" | "bad" | null } {
  const [status, setStatus] = useState<UiStatus | null>(null);
  const [keyResult, setKeyResult] = useState<"ok" | "bad" | null>(null);
  const port = useRef<chrome.runtime.Port | null>(null);
  useEffect(() => {
    let alive = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const open = () => {
      const p = chrome.runtime.connect({ name: "ui" });
      port.current = p;
      p.onMessage.addListener((msg: UiStatus | { keyResult: "ok" | "bad" }) => {
        if ("keyResult" in msg) setKeyResult(msg.keyResult);
        else setStatus(msg);
      });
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
  return { status, send: (req) => port.current?.postMessage(req), keyResult };
}

/** Ask for an optional permission (needs the click that called it). */
export async function requestPermission(kind: "pages" | "input"): Promise<boolean> {
  return chrome.permissions.request(kind === "pages" ? { origins: ["<all_urls>"] } : { permissions: ["debugger"] });
}

export async function removePermission(kind: "pages" | "input"): Promise<boolean> {
  return chrome.permissions.remove(kind === "pages" ? { origins: ["<all_urls>"] } : { permissions: ["debugger"] });
}
