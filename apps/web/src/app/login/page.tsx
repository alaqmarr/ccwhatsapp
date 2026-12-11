import { redirect } from "next/navigation";
import { getAppBootContext } from "@/lib/session";
import { LoginClient } from "./LoginClient";

export const dynamic = "force-dynamic";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const [{ setup, user }, params] = await Promise.all([
    getAppBootContext(),
    searchParams,
  ]);
  const rawNext = String(params?.next || "").trim();
  const safeNext =
    rawNext.startsWith("/") && !rawNext.startsWith("//") ? rawNext : "";

  if (!setup.hasDevAccount) {
    redirect("/setup");
  }

  if (user) {
    if (user.status === "ACTIVE") {
      if (safeNext) {
        redirect(safeNext);
      }
      redirect(user.role === "CLIENT" ? "/dashboard/pricing" : "/dashboard/inbox");
    }
    redirect("/onboarding");
  }

  return <LoginClient nextPath={safeNext} />;
}
