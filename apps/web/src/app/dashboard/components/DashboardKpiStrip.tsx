"use client";

import React from "react";
import { Bot, CheckCircle2, Flame, Mail } from "lucide-react";
import { WhatsAppLogoIcon } from "@cc/ui";
import { Kpi } from "./DashboardPrimitives";
import type { DashboardData } from "./types";

export const DashboardKpiStrip = React.memo(function DashboardKpiStrip({ data }: { data: DashboardData }) {
  const { me, snapshot } = data;
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
      <Kpi
        label="My open chats"
        value={me.openChats}
        hint={`${me.repliesToday} replies sent today`}
        icon={<WhatsAppLogoIcon className="w-4 h-4" />}
        tone="emerald"
        href="/dashboard/inbox?filter=MINE"
      />
      <Kpi
        label="Resolved today"
        value={me.resolvedToday}
        hint={`${me.resolved7d} resolved in last 7 days`}
        icon={<CheckCircle2 className="w-4 h-4" />}
        tone="sky"
      />
      <Kpi
        label="Active hot leads"
        value={snapshot.hotLeads}
        hint={`${snapshot.callbacksPending} callback requests`}
        icon={<Flame className="w-4 h-4" />}
        tone="rose"
        href="/dashboard/inbox?filter=ACTIVE"
      />
      <Kpi
        label="Web enquiries"
        value={snapshot.websiteEnquiriesNew ?? 0}
        hint={`${snapshot.websiteEnquiriesTotal ?? 0} total enquiries`}
        icon={<Mail className="w-4 h-4" />}
        tone="amber"
        href="/dashboard/enquiries"
      />
      <Kpi
        label="Auto-reply (ACRIO)"
        value={snapshot.acrioHandling}
        hint="Handled automatically"
        icon={<Bot className="w-4 h-4" />}
        tone="violet"
        href="/dashboard/inbox?filter=ACRIO"
      />
    </div>
  );
});
