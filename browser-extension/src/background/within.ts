/**
 * Run it, but give up waiting after ``ms``, or when ``stop`` is aborted: a page that hangs must not
 * hold up what comes next.
 */
export async function within<T>(ms: number, run: () => Promise<T>, stop?: AbortSignal): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("page_busy")), ms);
    stop?.addEventListener("abort", () => reject(new Error("stopped")), { once: true });
  });
  try {
    return await Promise.race([run(), late]);
  } finally {
    clearTimeout(timer);
  }
}
