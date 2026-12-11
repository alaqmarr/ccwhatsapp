import type React from "react";
import type { AuthenticatedUser } from "@cc/auth";
import { fetchGoApiOnServer } from "@/lib/go-ssr";
import {
  loadAiTrainingPayload,
  loadCompanyDocumentsPayload,
} from "@/lib/loaders/operations";
import { AiTrainingClient } from "./AiTrainingClient";

export async function AiTrainingDataBoundary({
  user,
}: {
  user: AuthenticatedUser;
}) {
  const [training, docs] = await Promise.all([
    fetchGoApiOnServer("/api/ai-training", () => loadAiTrainingPayload(user)),
    fetchGoApiOnServer("/api/company-documents", () =>
      loadCompanyDocumentsPayload()
    ),
  ]);

  const initialData = {
    ...training,
    documents: docs.documents ?? (training as { documents?: unknown }).documents ?? [],
    websiteDocuments:
      docs.websiteDocuments ??
      (training as { websiteDocuments?: unknown }).websiteDocuments ??
      [],
  };

  return (
    <AiTrainingClient
      initialData={
        initialData as React.ComponentProps<typeof AiTrainingClient>["initialData"]
      }
    />
  );
}
