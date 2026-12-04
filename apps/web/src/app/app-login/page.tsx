import Link from "next/link";
import { redirect } from "next/navigation";
import { createAppHandoffCode } from "@cc/database";
import { getAppBootContext } from "@/lib/session";
import { AppLoginRedirectClient } from "./AppLoginRedirectClient";

export const dynamic = "force-dynamic";

function isAllowedAppRedirect(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (/^ccwaapp:\/\/[a-zA-Z0-9._~:/?#[\]@!$&'()*+,;=-]*$/i.test(trimmed)) {
    return true;
  }
  if (/^exp:\/\/[a-zA-Z0-9._~:/?#[\]@!$&'()*+,;=-]*$/i.test(trimmed)) {
    return true;
  }
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
    ) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

export default async function AppLoginPage({
  searchParams,
}: {
  searchParams: Promise<{ redirect?: string; client?: string }>;
}) {
  const params = await searchParams;
  const rawRedirect = String(params.redirect || "ccwaapp://auth").trim();
  const client = params.client === "mobile" ? "mobile" : "desktop";

  if (!isAllowedAppRedirect(rawRedirect)) {
    return (
      <div className="min-h-dvh w-full bg-[#f0f2f5] flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-white rounded-2xl border border-neutral-200 p-6 text-center space-y-3">
          <h1 className="text-base font-semibold text-neutral-900">
            Invalid app sign-in link
          </h1>
          <p className="text-xs text-neutral-600">
            Please start sign-in from the Classic Concepts desktop or mobile app.
          </p>
          <div className="pt-2 flex flex-wrap items-center justify-center gap-2">
            <Link href="/login" className="cc-btn cc-btn-primary">
              Go to Staff Sign In
            </Link>
            <Link href="/dashboard" className="cc-btn cc-btn-secondary">
              Open Dashboard
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const { setup, user } = await getAppBootContext();
  if (!setup.hasDevAccount) {
    redirect("/setup");
  }

  if (!user) {
    const nextPath = `/app-login?redirect=${encodeURIComponent(rawRedirect)}&client=${client}`;
    redirect(`/login?next=${encodeURIComponent(nextPath)}`);
  }

  if (user.status !== "ACTIVE") {
    redirect("/onboarding");
  }

  const code = await createAppHandoffCode(user.id, client);
  const sep = rawRedirect.includes("?") ? "&" : "?";
  const targetUrl = `${rawRedirect}${sep}code=${encodeURIComponent(code)}`;

  return (
    <AppLoginRedirectClient
      targetUrl={targetUrl}
      userName={user.name}
      userEmail={user.email}
    />
  );
}
