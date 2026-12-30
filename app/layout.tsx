import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "NQ Dashboard",
  description:
    "NQ Dashboard: czy dzisiaj tradować MNQ, Bank Holiday, godzina zamknięcia i kluczowe newsy makro.",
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
