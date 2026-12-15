"use client";

import React from "react";
import Link from "next/link";
import {
  Bot,
  CheckCircle2,
  Clock,
  ExternalLink,
  IndianRupee,
  TrendingUp,
  UserCheck,
} from "lucide-react";
import {
  ClassicConceptsMark,
  ClassicEdgeMark,
  WhatsAppLogoIcon,
  WhatsAppMessageTicks,
} from "@cc/ui";
import { formatDuration, type AnalyticsResponse } from "./analytics-types";

export const AnalyticsKpiGrid = React.memo(function AnalyticsKpiGrid({
  data,
  isDev = false,
}: {
  data: AnalyticsResponse;
  isDev?: boolean;
}) {
  const showDevMetrics = Boolean(
    isDev || data.pricingMode === "dev_actual_and_margin"
  );

  return (
    <>
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white rounded-xl border border-neutral-200/90 p-4 space-y-2 shadow-2xs">
          <div className="flex items-center justify-between text-xs font-medium text-neutral-500">
            <span>Avg Human First Response</span>
            <Clock className="w-4 h-4 text-[#008069]" />
          </div>
          <div className="metric-value text-[28px] font-bold text-neutral-900">
            {formatDuration(data.kpis.avgHumanFirstResponseSeconds)}
          </div>
          <div className="text-xs text-neutral-500 flex flex-wrap items-center justify-between gap-1 tabular-nums">
            <span>
              Median:{" "}
              <strong className="font-semibold text-neutral-700">
                {formatDuration(data.kpis.medianHumanFirstResponseSeconds)}
              </strong>
            </span>
            {data.kpis.slaUnder5MinPct === null ? (
              <span className="text-neutral-500">No replies yet</span>
            ) : (
              <span className="text-emerald-700 font-semibold">
                {data.kpis.slaUnder5MinPct}% under 5m
              </span>
            )}
          </div>
        </div>

        <div className="bg-white rounded-xl border border-neutral-200/90 p-4 space-y-2 shadow-2xs">
          <div className="flex items-center justify-between text-xs font-medium text-neutral-500">
            <span>Team Assignments &amp; Replies</span>
            <UserCheck className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="metric-value text-[28px] font-bold text-neutral-900">
            {data.kpis.humanRespondedCount}{" "}
            <span className="font-sans text-xs font-medium tracking-normal text-neutral-500">
              / {data.kpis.humanAssignmentsCount} assigned
            </span>
          </div>
          <div className="text-xs text-neutral-500 flex items-center justify-between tabular-nums">
            <span>Response rate: {data.kpis.humanResponseRatePct}%</span>
            <span
              className={
                data.kpis.autoEscalationsCount > 0
                  ? "text-red-700 font-semibold"
                  : "text-neutral-500"
              }
            >
              {data.kpis.autoEscalationsCount} escalated ({data.kpis.escalationRatePct}%)
            </span>
          </div>
        </div>

        <div className="bg-white rounded-xl border border-neutral-200/90 p-4 space-y-2 shadow-2xs">
          <div className="flex items-center justify-between text-xs font-medium text-neutral-500">
            <span>Customer Conversations</span>
            <WhatsAppLogoIcon size={15} className="text-[#25d366]" />
          </div>
          <div className="metric-value text-[28px] font-bold text-neutral-900">
            {data.kpis.totalConversations}{" "}
            <span className="font-sans text-xs font-semibold tracking-normal text-emerald-700">
              ({data.kpis.resolutionRatePct}% resolved)
            </span>
          </div>
          <div className="text-xs text-neutral-500 flex items-center justify-between tabular-nums">
            <span>
              Open: {data.kpis.openConversations + data.kpis.assignedConversations}
            </span>
            <span className="text-[#008069] font-semibold">
              Resolved: {data.kpis.resolvedConversations}
            </span>
          </div>
        </div>

        <div className="bg-white rounded-xl border border-neutral-200/90 p-4 space-y-2 shadow-2xs">
          <div className="flex items-center justify-between text-xs font-medium text-neutral-500">
            <span>Auto-Reply (ACRIO)</span>
            <Bot className="w-4 h-4 text-[#008069]" />
          </div>
          <div className="metric-value text-[28px] font-bold text-neutral-900">
            {data.kpis.acrioAutonomousRatePct}%{" "}
            <span className="font-sans text-xs font-medium tracking-normal text-neutral-500">
              handled without handoff
            </span>
          </div>
          <div className="text-xs text-neutral-500 flex items-center justify-between tabular-nums">
            <span>{data.kpis.acrioRepliesCount} auto-replies sent</span>
            {showDevMetrics ? (
              <span>
                In:{" "}
                <strong className="text-neutral-800">
                  {(data.kpis.aiTokensIn ?? 0).toLocaleString("en-IN")}
                </strong>{" "}
                • Out:{" "}
                <strong className="text-[#008069]">
                  {(data.kpis.aiTokensOut ?? 0).toLocaleString("en-IN")}
                </strong>
              </span>
            ) : (
              <span className="text-[#008069] font-medium">
                {data.kpis.acrioAutonomousChats} resolved on first reply
              </span>
            )}
          </div>
        </div>

        <div className="bg-white rounded-xl border border-neutral-200/90 p-4 space-y-2 shadow-2xs">
          <div className="flex items-center justify-between text-xs font-medium text-neutral-500">
            <span>Messages Sent &amp; Received</span>
            <TrendingUp className="w-4 h-4 text-sky-600" />
          </div>
          <div className="metric-value text-[28px] font-bold text-neutral-900">
            {data.kpis.inboundMessagesCount + data.kpis.outboundMessagesCount}
          </div>
          <div className="text-xs text-neutral-500 flex items-center justify-between tabular-nums">
            <span>
              In: {data.kpis.inboundMessagesCount} • Out: {data.kpis.outboundMessagesCount}
            </span>
            <span className="text-emerald-700 font-semibold">
              {data.kpis.freeStaffRepliesCount} staff replies
            </span>
          </div>
        </div>

        <div className="bg-white rounded-xl border border-neutral-200/90 p-4 space-y-2 shadow-2xs">
          <div className="flex items-center justify-between text-xs font-medium text-neutral-500">
            <span>WhatsApp Read &amp; Delivery Rate</span>
            <WhatsAppMessageTicks status="READ" showLabel={false} size={15} />
          </div>
          <div className="metric-value text-[28px] font-bold text-neutral-900">
            {data.kpis.outboundReadRatePct}%{" "}
            <span className="font-sans text-xs font-semibold tracking-normal text-[#0088cc]">
              Read
            </span>
          </div>
          <div className="text-xs text-neutral-500 flex items-center justify-between tabular-nums">
            <span>Delivered+: {data.kpis.outboundDeliveryRatePct}%</span>
            <span>Failed: {data.tickFunnel.failed}</span>
          </div>
        </div>

        <div className="bg-white rounded-xl border border-neutral-200/90 p-4 space-y-2 shadow-2xs">
          <div className="flex items-center justify-between text-xs font-medium text-neutral-500">
            <span>Orders Logged on WhatsApp</span>
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          </div>
          <div className="metric-value text-[28px] font-bold text-neutral-900">
            ₹{data.kpis.ordersRevenueInr.toLocaleString("en-IN")}
          </div>
          <div className="text-xs text-neutral-500 flex items-center justify-between tabular-nums">
            <span>{data.kpis.ordersCount} orders in period</span>
            <span className="text-emerald-700 font-semibold">
              {data.kpis.optedInCustomers}/{data.kpis.totalCustomers} opted in
            </span>
          </div>
        </div>

        {data.canViewBilling ? (
          <div className="bg-white rounded-xl border border-neutral-200/90 p-4 space-y-2 shadow-2xs">
            <div className="flex items-center justify-between text-xs font-medium text-neutral-500">
              <span>Message Cost Breakdown</span>
              <IndianRupee className="w-4 h-4 text-neutral-700" />
            </div>
            <div className="metric-value text-[28px] font-bold text-neutral-900">
              ₹{(data.kpis.clientBilledInr ?? 0).toFixed(2)}
            </div>
            <div className="text-xs text-neutral-500 flex items-center justify-between tabular-nums">
              <span>ACRIO + Templates</span>
              <Link
                href="/dashboard/pricing"
                className="text-[#008069] font-semibold hover:underline"
              >
                Open Cost Breakdown →
              </Link>
            </div>
          </div>
        ) : (
          <div className="bg-white rounded-xl border border-neutral-200/90 p-4 space-y-2 shadow-2xs">
            <div className="flex items-center justify-between text-xs font-medium text-neutral-500">
              <span>Broadcasts &amp; Short Links</span>
              <ExternalLink className="w-4 h-4 text-[#00a884]" />
            </div>
            <div className="metric-value text-[28px] font-bold text-neutral-900">
              {data.topLinks.reduce((sum, l) => sum + l.clicksCount, 0)}{" "}
              <span className="font-sans text-xs font-medium tracking-normal text-neutral-500">
                link clicks
              </span>
            </div>
            <div className="text-xs text-neutral-500 flex items-center justify-between tabular-nums">
              <span>{data.broadcastSummary.sent} broadcast msgs sent</span>
              <span className="text-emerald-700 font-semibold">
                {data.kpis.templateMessagesCount} templates
              </span>
            </div>
          </div>
        )}
      </div>

      {showDevMetrics && data.aiTokenSummary && (
        <div className="bg-white rounded-xl border border-neutral-200 p-4 md:p-5 space-y-3 shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Bot className="w-4 h-4 text-[#008069]" />
              <h2 className="text-sm font-semibold text-neutral-900">
                AI Token Usage Summary (Claude Haiku 5.5 • Selected Period)
              </h2>
            </div>
            <span className="text-xs text-neutral-500 font-mono">
              All-Time Total: In{" "}
              {(data.aiTokenSummary.allTimeTokensIn ?? 0).toLocaleString("en-IN")} • Out{" "}
              {(data.aiTokenSummary.allTimeTokensOut ?? 0).toLocaleString("en-IN")} (
              {(data.aiTokenSummary.allTimeTokensTotal ?? 0).toLocaleString("en-IN")} tokens)
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
            <div className="p-3 rounded-lg bg-sky-50/70 border border-sky-200">
              <div className="text-sky-800 font-semibold text-[11px]">
                Total Tokens In
              </div>
              <div className="text-xl font-bold text-sky-950 mt-1 font-mono tabular-nums">
                {(data.aiTokenSummary.periodTokensIn ?? 0).toLocaleString("en-IN")}
              </div>
              <div className="text-[11px] text-neutral-500 mt-0.5">Prompt + catalog input</div>
            </div>

            <div className="p-3 rounded-lg bg-[#e8f5f0]/70 border border-[#a7dfd0]">
              <div className="text-[#008069] font-semibold text-[11px]">
                Total Tokens Out
              </div>
              <div className="text-xl font-bold text-[#005c4b] mt-1 font-mono tabular-nums">
                {(data.aiTokenSummary.periodTokensOut ?? 0).toLocaleString("en-IN")}
              </div>
              <div className="text-[11px] text-neutral-500 mt-0.5">Generated AI output</div>
            </div>

            <div className="p-3 rounded-lg bg-neutral-50 border border-neutral-200">
              <div className="text-neutral-600 font-semibold text-[11px]">
                Combined In + Out
              </div>
              <div className="text-xl font-bold text-neutral-900 mt-1 font-mono tabular-nums">
                {(data.aiTokenSummary.periodTokensTotal ?? 0).toLocaleString("en-IN")}
              </div>
              <div className="text-[11px] text-neutral-500 mt-0.5">
                {data.aiTokenSummary.periodLiveAiCalls} live AI calls
              </div>
            </div>

            <div className="p-3 rounded-lg bg-emerald-50/50 border border-emerald-200">
              <div className="text-emerald-800 font-semibold text-xs flex items-center gap-1.5">
                <WhatsAppLogoIcon size={13} />
                <span>WhatsApp Hub (ACRIO)</span>
              </div>
              <div className="text-xs font-bold text-emerald-950 mt-1.5 font-mono tabular-nums">
                In:{" "}
                {(data.aiTokenSummary.byWebsite?.WHATSAPP_HUB?.inputTokens ?? 0).toLocaleString("en-IN")}
              </div>
              <div className="text-xs font-bold text-emerald-950 font-mono tabular-nums">
                Out:{" "}
                {(data.aiTokenSummary.byWebsite?.WHATSAPP_HUB?.outputTokens ?? 0).toLocaleString("en-IN")}
              </div>
            </div>

            <div className="p-3 rounded-lg bg-blue-50/50 border border-blue-200">
              <div className="text-blue-800 font-semibold text-xs flex items-center gap-1.5">
                <ClassicConceptsMark size={14} />
                <span>classicconcepts.in</span>
              </div>
              <div className="text-xs font-bold text-blue-950 mt-1.5 font-mono tabular-nums">
                In:{" "}
                {(data.aiTokenSummary.byWebsite?.CLASSIC_CONCEPTS?.inputTokens ?? 0).toLocaleString("en-IN")}
              </div>
              <div className="text-xs font-bold text-blue-950 font-mono tabular-nums">
                Out:{" "}
                {(data.aiTokenSummary.byWebsite?.CLASSIC_CONCEPTS?.outputTokens ?? 0).toLocaleString("en-IN")}
              </div>
            </div>

            <div className="p-3 rounded-lg bg-amber-50/50 border border-amber-200">
              <div className="text-amber-800 font-semibold text-xs flex items-center gap-1.5">
                <ClassicEdgeMark size={14} />
                <span>classicedge53.com</span>
              </div>
              <div className="text-xs font-bold text-amber-950 mt-1.5 font-mono tabular-nums">
                In:{" "}
                {(data.aiTokenSummary.byWebsite?.CLASSIC_EDGE_53?.inputTokens ?? 0).toLocaleString("en-IN")}
              </div>
              <div className="text-xs font-bold text-amber-950 font-mono tabular-nums">
                Out:{" "}
                {(data.aiTokenSummary.byWebsite?.CLASSIC_EDGE_53?.outputTokens ?? 0).toLocaleString("en-IN")}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
});
