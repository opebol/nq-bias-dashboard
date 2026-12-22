import { ImageResponse } from "next/og";

export const size = { width: 512, height: 512 };
export const contentType = "image/png";

export default function Icon() {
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
          color: "#f8fafc",
          fontFamily: "sans-serif",
          borderRadius: 96,
        }}
      >
        <div
          style={{
            fontSize: 168,
            fontWeight: 800,
            letterSpacing: -8,
            lineHeight: 1,
            display: "flex",
          }}
        >
          <span style={{ color: "#34d399" }}>N</span>
          <span style={{ color: "#f8fafc" }}>Q</span>
        </div>
        <div
          style={{
            marginTop: 18,
            fontSize: 44,
            fontWeight: 700,
            letterSpacing: 6,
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
