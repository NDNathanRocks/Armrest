import { useCallback, useState } from "react";

/** Whether the element holding `ref` is on screen (true until the browser has looked). */
export function useInView(): [ref: (el: HTMLElement | null) => (() => void) | undefined, seen: boolean] {
  const [seen, setSeen] = useState(true);
  const ref = useCallback((el: HTMLElement | null) => {
    if (!el || typeof IntersectionObserver !== "function") return undefined;
    const watch = new IntersectionObserver(([entry]) => entry && setSeen(entry.isIntersecting));
    watch.observe(el);
    return () => {
      watch.disconnect();
      setSeen(true);
    };
  }, []);
  return [ref, seen];
}
