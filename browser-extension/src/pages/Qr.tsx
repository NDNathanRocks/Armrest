import { useMemo } from "react";
import { encode } from "uqr";

/** A QR code as one SVG path (crisp at any size, works offline: nothing is fetched). */
export function Qr({ text, label }: { text: string; label: string }) {
  const qr = useMemo(() => encode(text, { ecc: "M", border: 2 }), [text]);
  const path = useMemo(() => {
    let d = "";
    qr.data.forEach((row, y) =>
      row.forEach((on, x) => {
        if (on) d += `M${x} ${y}h1v1h-1z`;
      }),
    );
    return d;
  }, [qr]);
  return (
    <svg viewBox={`0 0 ${qr.size} ${qr.size}`} className="h-full w-full rounded-card bg-[#fff]" role="img" aria-label={label} shapeRendering="crispEdges">
      <path d={path} fill="#14211c" />
    </svg>
  );
}
