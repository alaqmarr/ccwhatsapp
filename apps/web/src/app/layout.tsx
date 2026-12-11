import "./globals.css";
import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { IBM_Plex_Mono, Noto_Sans_Devanagari } from "next/font/google";
import { Theme } from "@astryxdesign/core/theme";
import { GlobalTooltipProvider } from "@cc/ui";
import { AppUpdateBanner } from "@/components/AppUpdateBanner";
import { QueryProvider } from "@/components/QueryProvider";
import { defaultThemeSlug, themes } from "@/lib/astryx-themes";

const satoshi = localFont({
  src: [
    {
      path: "./fonts/Satoshi-Variable.woff2",
      weight: "300 900",
      style: "normal",
    },
  ],
  variable: "--font-satoshi",
  display: "swap",
});

const switzer = localFont({
  src: [
    {
      path: "./fonts/Switzer-Variable.woff2",
      weight: "100 900",
      style: "normal",
    },
  ],
  variable: "--font-switzer",
  display: "swap",
});

const ibmPlexMono = IBM_Plex_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-ibm-plex-mono",
  display: "swap",
});

const notoDevanagari = Noto_Sans_Devanagari({
  subsets: ["devanagari"],
  weight: ["400", "500", "600"],
  variable: "--font-devanagari",
  display: "swap",
});

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#ffffff",
};

export const metadata: Metadata = {
  title: "Classic Concepts Internal Staff & Order Portal",
  description:
    "Internal employee CRM and order management portal for Classic Concepts (classicconcepts.in) and Classic Edge 53 (classicedge53.com). Authorized staff only.",
  icons: {
    icon: "/classic-concepts-icon.png",
    shortcut: "/classic-concepts-icon.png",
    apple: "/classic-concepts-icon.png",
  },
  robots: {
    index: false,
    follow: false,
    nocache: true,
    googleBot: {
      index: false,
      follow: false,
      noimageindex: true,
    },
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="en"
      className={`${switzer.variable} ${satoshi.variable} ${ibmPlexMono.variable} ${notoDevanagari.variable}`}
    >
      <body className="min-h-dvh w-full font-sans antialiased bg-neutral-50 text-neutral-900">
        <Theme theme={themes[defaultThemeSlug]} mode="light">
          <QueryProvider>
            <GlobalTooltipProvider />
            <AppUpdateBanner />
            {children}
          </QueryProvider>
        </Theme>
      </body>
    </html>
  );
}
