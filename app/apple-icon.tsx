import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          justifyContent: "center",
          background: "linear-gradient(145deg, #020617 0%, #0f172a 60%, #064e3b 100%)",
          fontFamily: "sans-serif",
        }}
      >
        <div
          style={{
            fontSize: 64,
            fontWeight: 800,
            letterSpacing: -3,
            lineHeight: 1,
            display: "flex",
          }}
        >
          <span style={{ color: "#34d399" }}>N</span>
          <span style={{ color: "#f8fafc" }}>Q</span>
        </div>
        <div
          style={{
            marginTop: 6,
            fontSize: 18,
            fontWeight: 700,
            letterSpacing: 3,
            color: "#94a3b8",
          }}
        >
          BIAS
        </div>
      </div>
    ),
    { ...size }
  );
}
