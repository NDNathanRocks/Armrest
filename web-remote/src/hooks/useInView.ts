import { useCallback, useState } from "react";

/**
 * Whether the element holding `ref` is on screen (true until the browser has looked).
 * ``sticky``: whether it is still in its own place, and does not hold on to the top edge.
 */
export function useInView(sticky = false): [ref: (el: HTMLElement | null) => (() => void) | undefined, seen: boolean] {
  const [seen, setSeen] = useState(true);
  const ref = useCallback((el: HTMLElement | null) => {
    if (!el || typeof IntersectionObserver !== "function") return undefined;
    const watch = new IntersectionObserver(([entry]) => entry && setSeen(sticky ? entry.boundingClientRect.top >= 1 : entry.isIntersecting), sticky ? { rootMargin: "-1px 0px 0px 0px", threshold: 1 } : {});
    watch.observe(el);
    return () => {
      watch.disconnect();
      setSeen(true);
    };
  }, [sticky]);
  return [ref, seen];
}
