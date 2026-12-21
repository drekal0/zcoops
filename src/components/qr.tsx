"use client";
// A QR code with a "Download PNG" button. The visible code is SVG (sharp at
// any size); the download comes from a hidden 1024 px canvas, big enough to
// print on a poster.
import { useRef } from "react";
import { QRCodeCanvas, QRCodeSVG } from "qrcode.react";

export function QrBlock({ value, size = 168, filename, caption }: {
  value: string; size?: number; filename: string; caption?: React.ReactNode;
}) {
  const canvasWrap = useRef<HTMLDivElement>(null);

  function download() {
    const canvas = canvasWrap.current?.querySelector("canvas");
    if (!canvas) return;
    const a = document.createElement("a");
    a.href = canvas.toDataURL("image/png");
    a.download = filename.endsWith(".png") ? filename : `${filename}.png`;
    a.click();
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}>
      <div style={{ background: "#fff", borderRadius: 12, padding: 8, lineHeight: 0, border: "1px solid var(--line)" }}>
        <QRCodeSVG value={value} size={size} bgColor="#ffffff" fgColor="#0f1115" level="M" />
      </div>
      {caption && <div className="muted" style={{ fontSize: 12.5, textAlign: "center", maxWidth: size + 40 }}>{caption}</div>}
      <button className="ghost" style={{ padding: "7px 14px", fontSize: 13.5 }} onClick={download}>Download PNG</button>
      <div ref={canvasWrap} style={{ display: "none" }} aria-hidden="true">
        <QRCodeCanvas value={value} size={1024} bgColor="#ffffff" fgColor="#0f1115" level="M" includeMargin />
      </div>
    </div>
  );
}
