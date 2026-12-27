import { useEffect, useRef, useState } from "react";
import { APP_NAME } from "../brand";
import { normalizeCode, type PairParams } from "../connection/roomConnection";
import { readPairCode, readPairParams } from "./QRScanner";
import { Icon } from "./Icon";

interface Props {
  onScan: (params: PairParams) => void;
  /** ``invite``: from the QR on a friend's phone, not typed. */
  onCode: (code: string, invite: boolean) => void;
  /** A pairing is under way: the buttons wait. */
  busy?: boolean;
  /** The code that was just refused: it stays in the field, to be put right. */
  refused?: string | null;
  /** Why, when it was not the code's fault (the TV could not be reached). */
  problem?: string | null;
  /** The code form opened or closed: the page around it can make room. */
  onTyping?: (typing: boolean) => void;
}

/**
 * Pair from inside the app: scan the TV's QR with the camera, or type the code under it. A
 * phone's camera app opens the QR in the browser, which an iPhone home-screen app never sees.
 */
export function PairPanel({ onScan, onCode, busy = false, refused = null, problem = null, onTyping }: Props) {
  const [chosen, show] = useState<"buttons" | "scan" | "code">(refused ? "code" : "buttons");
  const [closed, setClosed] = useState<string | null>(null);
  // a code that was refused is shown with the reason, however it got here, until that is closed
  const mode = chosen === "buttons" && refused && !busy && refused !== closed ? "code" : chosen;
  const setMode = (next: "buttons" | "scan" | "code") => {
    show(next);
    onTyping?.(next === "code");
  };
  if (mode === "scan") {
    return (
      <Scanner
        onFound={(found) => {
          setMode("buttons");
          if ("code" in found) onCode(found.code, true); // a friend's phone showed its invite QR
          else onScan(found);
        }}
        onCancel={() => setMode("buttons")}
        onTypeInstead={() => setMode("code")}
      />
    );
  }
  if (mode === "code") {
    return <CodeForm busy={busy} refused={refused} problem={problem} onCode={(code) => onCode(code, false)} onCancel={() => (setClosed(refused), setMode("buttons"))} />;
  }
  // at a computer the code is typed: nobody holds a laptop up to the TV
  const desk = window.matchMedia?.("(pointer: fine)").matches ?? false;
  const first = "bg-accent shadow-key text-ink";
  return (
    <div className="mt-5 grid gap-2">
      <button
        type="button"
        disabled={busy}
        onClick={() => setMode("scan")}
        className={`press flex min-h-12 items-center justify-center gap-2 rounded-key font-semibold disabled:opacity-50 ${desk ? "keycap order-1" : first}`}
      >
        <Icon name="camera" size={20} />
        Scan the code on the TV
      </button>
      <button
        type="button"
        disabled={busy}
        onClick={() => setMode("code")}
        className={`press min-h-12 rounded-key font-semibold disabled:opacity-50 ${desk ? first : "keycap"}`}
      >
        {desk ? "Enter the code from the TV" : "Type the code instead"}
      </button>
    </div>
  );
}

/** "K7QM4X" -> "K7QM-4X": the dash appears as you type, like on the TV. */
export function formatCodeInput(typed: string): string {
  const raw = typed.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
  return raw.length > 4 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw;
}

/** The TV never uses these: too easily taken for one another (pc-daemon/pair_codes.py). */
const LOOKALIKES = /[01IO]/;

function CodeForm({ busy, refused, problem, onCode, onCancel }: { busy: boolean; refused: string | null; problem: string | null; onCode: (code: string) => void; onCancel: () => void }) {
  const [text, setText] = useState(formatCodeInput(refused ?? ""));
  const code = normalizeCode(text);
  const wrong = !busy && refused !== null && text === formatCodeInput(refused);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (wrong) field.current?.focus(); // ready to be put right
  }, [wrong]);
  const trouble = LOOKALIKES.test(text)
    ? "Codes never use 0, 1, I or O. Look at that letter again: it may be a Q, D, L or J."
    : wrong
      ? (problem ?? "The TV did not accept this code. Compare it with the one on screen.")
      : null;
  return (
    <form
      className="mt-5 grid grid-cols-1 gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (code) onCode(code);
      }}
    >
      <label className={`grid grid-cols-1 gap-2 text-sm ${wrong ? "shake" : ""}`}>
        <span className="text-fg-2">The code under the QR on the TV</span>
        <input
          value={text}
          onChange={(e) => setText(formatCodeInput(e.target.value))}
          placeholder="like K7QM-4XPA"
          ref={field}
          aria-label="Pairing code"
          autoFocus
          autoCapitalize="characters"
          autoComplete="one-time-code"
          spellCheck={false}
          inputMode="text"
          aria-invalid={trouble !== null}
          aria-describedby={trouble ? "code-refused" : undefined}
          className="field h-16 leading-[3.75rem] w-full min-w-0 px-2 text-center indent-[0.12em] text-[clamp(1.375rem,7.2vw,1.875rem)] font-semibold tabular-nums tracking-[0.12em] placeholder:text-base placeholder:font-normal placeholder:tracking-normal"
        />
      </label>
      {trouble && (
        <p id="code-refused" role="alert" className="text-sm font-medium text-bad">
          {trouble}
        </p>
      )}
      <p className="text-xs text-muted">
        No code on the TV? Tap <b>Invite a friend</b> on a paired phone, or open <b>{APP_NAME}</b> on the PC, choose
        Phones, then <b>Show it on the TV</b>. A code works once, for 10 minutes.
      </p>
      <div className="flex gap-2">
        <button type="button" onClick={onCancel} className="press keycap min-h-12 flex-1 rounded-key">
          Back
        </button>
        <button
          type="submit"
          disabled={!code || busy}
          className="press min-h-12 flex-[2] rounded-key bg-accent shadow-key font-semibold text-ink disabled:opacity-40"
        >
          {busy ? "Pairing…" : "Pair"}
        </button>
      </div>
    </form>
  );
}

/** Frames are decoded at this width: enough for the TV's QR from the sofa, quick on an old phone. */
const SCAN_WIDTH = 960;
const SCAN_EVERY_MS = 150;

/** The invite link a friend's phone shows (?code=K7QM4XPA), or null for anything else. */
export function pairCodeFromScan(text: string): string | null {
  try {
    return readPairCode(new URL(text.trim()).search);
  } catch {
    return null;
  }
}

/** The pairing link inside a scanned QR, or null for anything else. */
export function pairParamsFromScan(text: string): PairParams | null {
  try {
    return readPairParams(new URL(text.trim()).search);
  } catch {
    return null;
  }
}

function Scanner({
  onFound,
  onCancel,
  onTypeInstead,
}: {
  onFound: (found: PairParams | { code: string }) => void;
  onCancel: () => void;
  onTypeInstead: () => void;
}) {
  const video = useRef<HTMLVideoElement | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [wrongQr, setWrongQr] = useState(false);
  const found = useRef(onFound);
  useEffect(() => {
    found.current = onFound;
  });

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const canvas = document.createElement("canvas");

    const start = async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setProblem("This browser can't use the camera here. Type the code instead.");
        return;
      }
      // The decoder loads while the camera permission prompt is up, so neither waits for the other.
      const decoder = import("jsqr").then((m) => m.default).catch(() => null);
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
          audio: false,
        });
      } catch {
        setProblem("The camera is blocked. Allow it in your browser settings, or type the code instead.");
        return;
      }
      if (stopped || !video.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      video.current.srcObject = stream;
      await video.current.play().catch(() => undefined);
      // jsQR runs everywhere, so it is the only decoder. The browser's BarcodeDetector was tried
      // first in 0.6.0, but on many Android phones it exists and silently never finds anything (it
      // needs a Google download that may be missing), which left people stuck on this screen.
      const jsQR = await decoder;
      if (!jsQR) {
        // the decoder chunk did not load (offline, or the app updated under us): say so instead of
        // showing a camera view that never finds anything
        stream.getTracks().forEach((t) => t.stop());
        setProblem("The scanner could not load. Check your connection and try again, or type the code instead.");
        return;
      }
      const tick = () => {
        if (stopped) return;
        const v = video.current;
        let text: string | null = null;
        if (v && v.readyState >= 2 && v.videoWidth > 0) {
          const scale = Math.min(1, SCAN_WIDTH / v.videoWidth); // decodes in a few ms at this size
          canvas.width = Math.round(v.videoWidth * scale);
          canvas.height = Math.round(v.videoHeight * scale);
          const ctx = canvas.getContext("2d", { willReadFrequently: true });
          if (ctx) {
            ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
            const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
            text = jsQR(img.data, img.width, img.height, { inversionAttempts: "attemptBoth" })?.data ?? null;
          }
        }
        if (text) {
          const code = pairCodeFromScan(text);
          const params = code ? { code } : pairParamsFromScan(text);
          if (params) {
            navigator.vibrate?.(30);
            found.current(params);
            return;
          }
          setWrongQr(true);
        }
        timer = setTimeout(tick, SCAN_EVERY_MS);
      };
      tick();
    };
    void start();
    return () => {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  return (
    <div className="mt-5 grid gap-3">
      {problem ? (
        <p className="rounded-card bg-warn/10 p-4 text-sm text-warn ring-1 ring-warn/30" role="alert">
          {problem}
        </p>
      ) : (
        <div className="relative overflow-hidden rounded-card bg-[#000]">
          <video ref={video} muted playsInline aria-label="Camera" className="aspect-square w-full object-cover" />
          <div aria-hidden className="pointer-events-none absolute inset-[18%] rounded-card border-2 border-accent" />
          <p className="absolute inset-x-0 bottom-0 bg-[#000]/70 p-3 text-center text-sm text-[#fff]" role="status">
            {wrongQr ? "That isn't the TV's pairing code" : "Point the camera at the QR on the TV"}
          </p>
        </div>
      )}
      <div className="flex gap-2">
        <button type="button" onClick={onCancel} className="press keycap min-h-12 flex-1 rounded-key">
          Cancel
        </button>
        <button type="button" onClick={onTypeInstead} className={`press keycap min-h-12 flex-[2] rounded-key font-semibold ${problem ? "keycap-lit" : ""}`}>
          Type the code instead
        </button>
      </div>
    </div>
  );
}
