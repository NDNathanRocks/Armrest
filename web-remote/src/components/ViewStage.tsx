import { useState, type ReactNode } from "react";

/**
 * Holds a view while it slides in. Rows that reach the screen's edge would push the page wider
 * during the slide, so it is cut off at the edge until the slide itself reports its end (a timer
 * beside it could run out first on a busy phone). At rest nothing hides a row that is too wide.
 */
export function ViewStage({ children }: { children: ReactNode }) {
  const [settled, setSettled] = useState(false);
  return (
    <div
      className={`-mx-4 px-4 md:mx-0 md:px-0 ${settled ? "" : "overflow-x-clip"}`}
      onAnimationEnd={(e) => {
        if (e.target === e.currentTarget.firstElementChild) setSettled(true); // the view, not something in it
      }}
    >
      {children}
    </div>
  );
}
