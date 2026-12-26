/** "co.uk", "com.au": the site's own name comes before both. */
const SHARED_ENDING = /^(?:ac|co|com|edu|go|gov|ne|net|or|org)$/;

/** The letter a site goes by: "music.youtube.com" is Y, "bbc.co.uk" is B. */
export function siteLetter(host: string): string {
  const parts = host.split(".");
  const name = parts.length > 2 && SHARED_ENDING.test(parts.at(-2)!) ? parts.at(-3) : parts.at(-2);
  return (name ?? host).charAt(0);
}
