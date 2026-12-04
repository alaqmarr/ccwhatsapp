import { NextResponse } from "next/server";
import { resolveAndTrackRatingRedirect } from "@cc/database";
import { enforcePublicRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const NOT_CONFIGURED_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Classic Concepts Rating Link</title>
    <style>
      body {
        margin: 0;
        min-height: 100vh;
        display: flex;
        align-items: center;
        justify-content: center;
        background: #f8fafc;
        color: #0f172a;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        padding: 24px;
      }
      .card {
        width: 100%;
        max-width: 440px;
        background: #ffffff;
        border: 1px solid #e2e8f0;
        border-radius: 18px;
        padding: 28px;
        box-shadow: 0 10px 30px rgba(15, 23, 42, 0.06);
        text-align: center;
      }
      .badge {
        display: inline-block;
        padding: 4px 12px;
        border-radius: 999px;
        background: #ecfdf5;
        color: #047857;
        font-size: 12px;
        font-weight: 600;
        margin-bottom: 14px;
      }
      h1 {
        margin: 0 0 8px;
        font-size: 20px;
        font-weight: 700;
      }
      p {
        margin: 0 0 20px;
        font-size: 14px;
        line-height: 1.5;
        color: #475569;
      }
      a.btn {
        display: inline-block;
        padding: 10px 18px;
        border-radius: 10px;
        background: #0f172a;
        color: #ffffff;
        text-decoration: none;
        font-size: 13px;
        font-weight: 600;
      }
      a.btn:hover {
        background: #1e293b;
      }
    </style>
  </head>
  <body>
    <main class="card">
      <div style="display:flex;align-items:center;justify-content:center;gap:12px;margin-bottom:14px;flex-wrap:wrap;">
        <img src="/classic-concepts-logo-light.png" alt="Classic Concepts" style="height:30px;width:auto;object-fit:contain;" />
        <span style="width:1px;height:20px;background:#e2e8f0;display:inline-block;"></span>
        <img src="/classic-edge-logo.png" alt="Classic Edge 53" style="height:24px;width:auto;object-fit:contain;" />
      </div>
      <div class="badge">Classic Concepts &amp; Classic Edge 53</div>
      <h1>Customer rating link is being updated</h1>
      <p>
        We are setting up our customer review destination link right now. Thank you for choosing Classic Concepts and Classic Edge 53.
      </p>
      <a class="btn" href="https://www.classicconcepts.in">Visit classicconcepts.in</a>
    </main>
  </body>
</html>`;

export async function GET(req: Request) {
  const limited = enforcePublicRateLimit(req, {
    bucket: "rating-redirect",
    maxRequests: 180,
    windowMs: 60_000,
  });
  if (limited) return limited;

  const url = new URL(req.url);
  const skipTrack = url.searchParams.get("preview") === "1";

  const resolved = await resolveAndTrackRatingRedirect({
    incrementCounter: !skipTrack,
  });

  if (resolved.configured && resolved.targetUrl) {
    const res = NextResponse.redirect(resolved.targetUrl, 307);
    res.headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
    return res;
  }

  return new NextResponse(NOT_CONFIGURED_HTML, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate",
    },
  });
}
