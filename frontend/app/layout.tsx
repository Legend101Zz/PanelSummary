import type { Metadata, Viewport } from "next";
import "./globals.css";
import "./tokens.css";
import { SignInProvider } from "@/components/account/SignInProvider";
import { BackKeeper } from "@/components/BackKeeper";
import { ThemeColorKeeper } from "@/components/ThemeColorKeeper";
import { MeProvider } from "@/lib/me";
import { THEME_SCRIPT } from "@/lib/theme";
import { VIEW_SCRIPT } from "@/lib/view";

export const metadata: Metadata = {
  title: { default: "PanelSummary", template: "%s | PanelSummary" },
  description: "Turn a book's PDF into a manga adaptation grounded in the book's own text.",
};

// themeColor follows the system setting. A viewer who chose Light or Dark gets one more meta in front of
// these two (lib/theme.ts: the head script below on load, applyTheme afterwards), and the first one wins.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#F4EFE3" },
    { media: "(prefers-color-scheme: dark)", color: "#0E1424" },
  ],
};

// Preloaded so neither the interface nor the first page's lettering waits on a font.
// Dela Gothic One is the title face of the app frame (self-hosted, no font CDN).
// The Zen Kaku faces are the interface, and the lettering faces belong to the page SVG
// (covers and thumbnails show page SVG too).
const PRELOAD = [
  { href: "/fonts/ui/ZenKakuGothicNew-400-latin.woff2", type: "font/woff2" },
  { href: "/fonts/ui/ZenKakuGothicNew-700-latin.woff2", type: "font/woff2" },
  { href: "/fonts/ui/DelaGothicOne-400-latin.woff2", type: "font/woff2" },
  { href: "/fonts/ComicNeue-Regular.ttf", type: "font/ttf" },
  { href: "/fonts/ComicNeue-Bold.ttf", type: "font/ttf" },
  { href: "/fonts/Bangers-Regular.ttf", type: "font/ttf" },
];

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // suppressHydrationWarning: the head script marks <html> with the theme and the remembered view before React runs.
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT + ";" + VIEW_SCRIPT }} />
        {PRELOAD.map((f) => (
          <link key={f.href} rel="preload" href={f.href} as="font" type={f.type} crossOrigin="anonymous" />
        ))}
      </head>
      <body>
        <ThemeColorKeeper />
        <BackKeeper />
        <MeProvider>
          <SignInProvider>{children}</SignInProvider>
        </MeProvider>
      </body>
    </html>
  );
}
