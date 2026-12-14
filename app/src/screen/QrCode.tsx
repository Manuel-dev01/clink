import { useMemo } from "react";
import qrcode from "qrcode-generator";

/**
 * Crisp QR code as one SVG path in the stage's ink, on paper. The quiet zone is two modules;
 * the paper panel around it carries the rest.
 */
export function QrCode({ text, label, className = "" }: { text: string; label: string; className?: string }) {
  const { n, d } = useMemo(() => {
    const q = qrcode(0, "M");
    q.addData(text);
    q.make();
    const n = q.getModuleCount();
    let d = "";
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
    return { n, d };
  }, [text]);
  return (
    <svg className={`qr-svg ${className}`} role="img" aria-label={label} viewBox={`-2 -2 ${n + 4} ${n + 4}`} shapeRendering="crispEdges">
      <rect x={-2} y={-2} width={n + 4} height={n + 4} fill="#f7f5f0" />
      <path d={d} fill="#0f0d0b" />
    </svg>
  );
}
