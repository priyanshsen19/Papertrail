import type { Metadata, Viewport } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Papertrail — answers from your documents, with sources",
  description: "Upload your documents and ask questions. Every answer cites the page it came from.",
};

// viewport-fit=cover lets the app use the full screen on notched phones; the
// composer pads itself clear of the home bar (.pb-safe).
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#faf8f5",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">{children}</body>
    </html>
  );
}
