import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = {
  title: "0xFour · Markets",
  description: "Sealed launches and open trading on BNB Chain.",
  icons: {
    icon: [
      { url: "/favicon.ico?v=cat2", sizes: "16x16 32x32 48x48 64x64", type: "image/x-icon" },
      { url: "/orbit-cat-32.png", sizes: "32x32", type: "image/png" },
      { url: "/orbit-cat.svg", sizes: "any", type: "image/svg+xml" },
    ],
    apple: "/0xfour.png?v=orbit",
  },
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" data-theme="light">
      <body>{children}</body>
    </html>
  );
}
