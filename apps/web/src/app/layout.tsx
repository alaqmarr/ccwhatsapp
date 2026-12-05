import "./globals.css";
import type { Metadata, Viewport } from "next";
import {
  Inter,
  JetBrains_Mono,
  Noto_Sans_Devanagari,
  Plus_Jakarta_Sans,
} from "next/font/google";
import { Theme } from "@astryxdesign/core/theme";
import { GlobalTooltipProvider } from "@cc/ui";
import { AppUpdateBanner } from "@/components/AppUpdateBanner";
import { QueryProvider } from "@/components/QueryProvider";
import { defaultThemeSlug, themes } from "@/lib/astryx-themes";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

const plusJakarta = Plus_Jakarta_Sans({
  subsets: ["latin"],
  weight: ["500", "600", "700", "800"],
  variable: "--font-jakarta",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-jetbrains-mono",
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
      className={`${inter.variable} ${plusJakarta.variable} ${jetbrainsMono.variable} ${notoDevanagari.variable}`}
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
