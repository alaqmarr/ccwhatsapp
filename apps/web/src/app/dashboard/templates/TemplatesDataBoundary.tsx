import type React from "react";
import type { AuthenticatedUser } from "@cc/auth";
import { fetchGoApiOnServer } from "@/lib/go-ssr";
import { loadTemplatesPayload } from "@/lib/loaders/crm";
import { TemplatesClient } from "./TemplatesClient";

export async function TemplatesDataBoundary({
  user,
}: {
  user: AuthenticatedUser;
}) {
  const initialData = await fetchGoApiOnServer("/api/templates", () =>
    loadTemplatesPayload(user)
  );
  return (
    <TemplatesClient
      initialData={
        initialData as React.ComponentProps<typeof TemplatesClient>["initialData"]
      }
    />
  );
}
