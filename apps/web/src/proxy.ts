import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

const TRACKING_HOSTS = new Set(["track.ccapl.cc", "track.ccapl.in"]);
const RATE_HOSTS = new Set(["rate.ccapl.cc", "rate.ccapl.in"]);
const SHORTLINK_HOSTS = new Set(["ccapl.cc", "www.ccapl.cc"]);
const API_HOSTS = new Set(["api.ccapl.cc", "api.ccapl.in"]);
const RESERVED_APP_SEGMENTS = new Set([
  "login",
  "app-login",
  "register",
  "dashboard",
  "onboarding",
  "setup",
  "tracking",
  "rate",
  "orders",
  "api",
  "v1",
  "l",
  "_next",
  "favicon.ico",
  "robots.txt",
  "sitemap.xml",
]);

const PUBLIC_ECOSYSTEM_ORIGINS = new Set([
  "https://classicconcepts.in",
  "https://www.classicconcepts.in",
  "https://classicedge53.com",
  "https://www.classicedge53.com",
  "https://chat.ccapl.cc",
  "https://whatsapp.ccapl.cc",
  "https://ccapl.cc",
  "https://www.ccapl.cc",
]);

function isTrustedAppHost(host: string): boolean {
  const h = host.toLowerCase();
  return (
    h === "localhost" ||
    h === "127.0.0.1" ||
    h === "ccapl.cc" ||
    h === "ccapl.in" ||
    h === "classicconcepts.in" ||
    h === "classicedge53.com" ||
    h.endsWith(".ccapl.cc") ||
    h.endsWith(".ccapl.in") ||
    h.endsWith(".classicconcepts.in") ||
    h.endsWith(".classicedge53.com")
  );
}

export function proxy(request: NextRequest) {
  const origin = request.headers.get("origin") || "";
  const isLocalOrigin =
    origin.startsWith("http://localhost:") ||
    origin.startsWith("http://127.0.0.1:");
  const isNativeOrigin =
    origin.startsWith("app://") ||
    origin.startsWith("capacitor://") ||
    (process.env.NODE_ENV !== "production" && isLocalOrigin);
  const isUtmCollectEndpoint =
    request.nextUrl.pathname === "/api/utm-analytics/collect";
  const isAllowedWebsiteOrigin =
    isUtmCollectEndpoint &&
    PUBLIC_ECOSYSTEM_ORIGINS.has(origin.toLowerCase());

  if (
    request.nextUrl.pathname.startsWith("/api/") &&
    (isNativeOrigin || isAllowedWebsiteOrigin)
  ) {
    if (request.method === "OPTIONS") {
      return new NextResponse(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": origin,
          "Access-Control-Allow-Methods": isUtmCollectEndpoint
            ? "POST,OPTIONS"
            : "GET,POST,PATCH,PUT,DELETE,OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Authorization",
          Vary: "Origin",
          ...(isUtmCollectEndpoint
            ? {}
            : { "Access-Control-Allow-Credentials": "true" }),
        },
      });
    }
    const nextRes = NextResponse.next();
    nextRes.headers.set("Access-Control-Allow-Origin", origin);
    nextRes.headers.set("Vary", "Origin");
    if (!isUtmCollectEndpoint) {
      nextRes.headers.set("Access-Control-Allow-Credentials", "true");
    }
    return nextRes;
  }

  const forwardedHostRaw = (request.headers.get("x-forwarded-host") || "")
    .split(",")[0]
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, "");
  const headerHost = (request.headers.get("host") || "")
    .split(",")[0]
    .trim()
    .toLowerCase()
    .replace(/:\d+$/, "");
  const rawHost =
    forwardedHostRaw && isTrustedAppHost(forwardedHostRaw)
      ? forwardedHostRaw
      : headerHost;

  const { pathname, search } = request.nextUrl;

  // 0. Dedicated External API Domain: api.ccapl.cc -> /v1/* routes
  const isApiHost = API_HOSTS.has(rawHost) || rawHost.startsWith("api.");
  if (isApiHost) {
    if (pathname.startsWith("/v1/") || pathname.startsWith("/api/")) {
      return NextResponse.next();
    }
    return NextResponse.json(
      {
        ok: true,
        service: "Classic Concepts External API v1",
        endpoints: [
          "POST /v1/orders/insert",
          "POST /v1/orders/update/{id}",
          "POST /v1/quotations/insert",
          "GET/POST /v1/justdial/leads",
        ],
      },
      { status: 200 }
    );
  }

  // 1. Order Tracking Domain: track.ccapl.cc / track.ccapl.in -> /tracking & /tracking/{id}
  const isTrackingHost =
    TRACKING_HOSTS.has(rawHost) || rawHost.startsWith("track.");

  if (isTrackingHost) {
    if (
      pathname.startsWith("/_next") ||
      pathname.startsWith("/api/") ||
      pathname === "/tracking" ||
      pathname.startsWith("/tracking/") ||
      /\.[a-z0-9]{2,6}$/i.test(pathname)
    ) {
      return NextResponse.next();
    }

    if (pathname === "/") {
      const dest = request.nextUrl.clone();
      dest.pathname = "/tracking";
      dest.search = search;
      return NextResponse.rewrite(dest);
    }

    const dest = request.nextUrl.clone();
    dest.pathname = `/tracking${pathname}`;
    dest.search = search;
    return NextResponse.rewrite(dest);
  }

  // 1b. Customer Rating Link Domain: rate.ccapl.cc / rate.ccapl.in -> /rate
  const isRateHost = RATE_HOSTS.has(rawHost) || rawHost.startsWith("rate.");
  if (isRateHost) {
    if (
      pathname.startsWith("/_next") ||
      pathname.startsWith("/api/") ||
      pathname === "/rate" ||
      pathname.startsWith("/rate/") ||
      /\.[a-z0-9]{2,6}$/i.test(pathname)
    ) {
      return NextResponse.next();
    }

    const dest = request.nextUrl.clone();
    dest.pathname = "/rate";
    dest.search = search;
    return NextResponse.rewrite(dest);
  }

  // 2. Ultra-Short Shareable Link Domain: ccapl.cc/{6-char-id} -> /l/{6-char-id}
  const isShortLinkHost = SHORTLINK_HOSTS.has(rawHost);
  if (isShortLinkHost) {
    if (
      pathname.startsWith("/_next") ||
      pathname.startsWith("/api/") ||
      pathname.startsWith("/l/") ||
      /\.[a-z0-9]{2,6}$/i.test(pathname)
    ) {
      return NextResponse.next();
    }

    if (pathname === "/") {
      return NextResponse.redirect("https://www.classicconcepts.in");
    }

    // Single-segment short code e.g. ccapl.cc/Ab3@9k
    const singleSeg = pathname.replace(/^\/+|\/+$/g, "");
    if (singleSeg && !singleSeg.includes("/")) {
      const dest = request.nextUrl.clone();
      dest.pathname = `/l/${singleSeg}`;
      dest.search = search;
      return NextResponse.rewrite(dest);
    }
  }

  // 3. Also support direct /{6-char-id} on chat.ccapl.cc, whatsapp.ccapl.cc, or localhost (:3007)
  // whenever it is a non-reserved single path segment without a file extension.
  const trimmedSeg = pathname.replace(/^\/+|\/+$/g, "");
  if (
    trimmedSeg &&
    !trimmedSeg.includes("/") &&
    trimmedSeg.length >= 4 &&
    trimmedSeg.length <= 16 &&
    !RESERVED_APP_SEGMENTS.has(trimmedSeg.toLowerCase()) &&
    !/\.[a-z0-9]{2,5}$/i.test(trimmedSeg)
  ) {
    const dest = request.nextUrl.clone();
    dest.pathname = `/l/${trimmedSeg}`;
    dest.search = search;
    return NextResponse.rewrite(dest);
  }

  if (pathname.startsWith("/dashboard")) {
    const reqHeaders = new Headers(request.headers);
    reqHeaders.set("x-cc-next-path", `${pathname}${search}`);
    const res = NextResponse.next({ request: { headers: reqHeaders } });
    res.headers.set("X-Accel-Buffering", "no");
    return res;
  }
  return NextResponse.next();
}

export const config = {
  matcher: [
    "/((?!api/|v1/|l/|_next/static|_next/image|favicon.ico).*)",
    "/api/utm-analytics/collect",
    {
      source: "/api/:path*",
      has: [
        {
          type: "header",
          key: "origin",
          value: "^(http://(localhost|127\\.0\\.0\\.1):|app://|capacitor://|file://).*",
        },
      ],
    },
  ],
};
