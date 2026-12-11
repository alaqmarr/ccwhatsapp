import React from "react";
import { fetchGoApiOnServer } from "@/lib/go-ssr";
import { getInitialTeamsPayload } from "@/lib/inbox-server-data";
import type {
  EcosystemHealth,
  EmailDispatchLog,
  SmtpSummary,
} from "./types";
import { TeamsClient } from "./TeamsClient";

type TeamsPayload = Awaited<ReturnType<typeof getInitialTeamsPayload>> & {
  canManageSmtp?: boolean;
  smtpSummary?: SmtpSummary | null;
  emailLogs?: EmailDispatchLog[];
  ecosystemHealth?: EcosystemHealth | null;
};

export async function TeamsDataBoundary({
  canManage,
}: {
  canManage: boolean;
}) {
  const payload = await fetchGoApiOnServer<TeamsPayload>("/api/teams", () =>
    getInitialTeamsPayload(canManage)
  );

  return (
    <TeamsClient
      initialTeams={payload.teams}
      initialActiveStaff={payload.activeStaff}
      initialCanManage={Boolean(payload.canManage ?? canManage)}
      initialSyncInfo={payload.syncInfo}
      initialCanManageSmtp={payload.canManageSmtp}
      initialSmtpSummary={payload.smtpSummary}
      initialEmailLogs={payload.emailLogs}
      initialEcosystemHealth={payload.ecosystemHealth}
    />
  );
}
