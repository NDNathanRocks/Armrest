/** What the person holds (or sits at), for "Watch on this phone". */
export function thisDevice(): "phone" | "tablet" | "computer" {
  const is = (query: string) => window.matchMedia?.(query).matches ?? false;
  return is("(pointer: fine)") ? "computer" : is("(width >= 48rem) and (height >= 30rem)") ? "tablet" : "phone";
}
