import { useEffect, useState, type ReactNode } from "react";

/** How long .unfold takes in index.css, and a little more. */
const CLOSE_MS = 260;

interface Props {
  open: boolean;
  id?: string;
  /** It stands in the app's column of cards: the gap above it opens and closes with it. */
  inColumn?: boolean;
  children: ReactNode;
}

/** Content that opens and closes in place. Closed, it is not on the page at all. */
export function Unfold({ open, id, inColumn = false, children }: Props) {
  const [here, setHere] = useState(open);
  const [still, setStill] = useState(open); // there from the start: it does not make an entrance
  if (open && !here) setHere(true);
  const moves = typeof document.body.animate === "function";
  useEffect(() => {
    if (open || !here) return;
    const gone = setTimeout(() => {
      setHere(false);
      setStill(false);
    }, CLOSE_MS);
    return () => clearTimeout(gone);
  }, [open, here]);
  if (!open && (!here || !moves)) return null;
  return (
    <div id={id} className={`unfold ${inColumn ? "in-column -mx-4 -mt-4 md:-mt-5 short:-mt-3" : ""}`} data-open={open} data-still={still || undefined} inert={!open}>
      <div className="min-h-0 overflow-hidden">{inColumn ? <div className="px-4 pb-2 pt-4 md:pt-5 short:pt-3">{children}</div> : children}</div>
    </div>
  );
}
