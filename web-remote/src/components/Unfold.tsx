import { useEffect, useState, type ReactNode } from "react";

/** How long .unfold takes in index.css, and a little more. */
const CLOSE_MS = 260;

/** Content that opens and closes in place. Closed, it is not on the page at all. */
export function Unfold({ open, id, children }: { open: boolean; id: string; children: ReactNode }) {
  const [here, setHere] = useState(open);
  if (open && !here) setHere(true);
  const moves = typeof document.body.animate === "function";
  useEffect(() => {
    if (open || !here) return;
    const gone = setTimeout(() => setHere(false), CLOSE_MS);
    return () => clearTimeout(gone);
  }, [open, here]);
  if (!open && (!here || !moves)) return null;
  return (
    <div id={id} className="unfold" data-open={open} inert={!open}>
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  );
}
