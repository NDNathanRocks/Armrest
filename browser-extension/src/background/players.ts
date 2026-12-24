/**
 * Which players play / pause is for, when a page has several (an advert or a second video in an
 * embedded frame). Telling every frame to "toggle" would pause one and start the other.
 */
export type MediaAction = "play" | "pause" | "toggle";
export interface FramePlayer {
  frameId: number;
  playing: boolean;
  durationS: number;
}

export function choosePlayers(players: FramePlayer[], action: MediaAction): { action: "play" | "pause"; frameIds: number[] } | null {
  if (players.length === 0) return null;
  const topFirst = [...players].sort((a, b) => a.frameId - b.frameId); // the page itself is frame 0
  const playing = topFirst.filter((p) => p.playing);
  if (playing.length) {
    // pausing means silence: everything that plays stops
    return action === "play" ? { action, frameIds: [playing[0]!.frameId] } : { action: "pause", frameIds: playing.map((p) => p.frameId) };
  }
  const main = topFirst.reduce((best, p) => (p.durationS > best.durationS ? p : best));
  return { action: action === "pause" ? "pause" : "play", frameIds: [main.frameId] };
}
