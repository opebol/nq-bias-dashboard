import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "NQ Macro Bias Dashboard",
  description: "Główny procentowy bias dla Nasdaq 100 (NQ) oparty o makro, korelacje i Gemini AI.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="pl">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
