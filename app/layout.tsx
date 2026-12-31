import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "NQ Dashboard",
  description: "MNQ Session Checker • Trading Journal • Payouts • AI Coach",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "NQ Dashboard",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
  viewportFit: "cover",
  themeColor: "#040c0c",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="pl" className="overflow-x-clip">
      <body className="min-h-screen w-full max-w-full overflow-x-clip bg-[#040c0c] text-slate-100 antialiased">
        {children}
      </body>
    </html>
  );
}
