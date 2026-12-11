import type React from "react";
import type { AuthenticatedUser } from "@cc/auth";
import { fetchGoApiOnServer } from "@/lib/go-ssr";
import { loadContactsPayload } from "@/lib/loaders/crm";
import { ContactsClient } from "./ContactsClient";

export async function ContactsDataBoundary({
  user,
}: {
  user: AuthenticatedUser;
}) {
  const initialData = await fetchGoApiOnServer("/api/contacts?limit=200", () =>
    loadContactsPayload(user, { limit: 200 })
  );
  return (
    <ContactsClient
      initialData={
        initialData as React.ComponentProps<typeof ContactsClient>["initialData"]
      }
    />
  );
}
