"use client";

import React from "react";
import { Check, Copy, Download, FlaskConical, Mail, ShieldCheck } from "lucide-react";

const JUSTDIAL_FIELDS = [
  { name: "leadid", type: "varchar(255)", desc: "Unique Justdial Lead ID" },
  { name: "leadtype", type: "varchar(255)", desc: "company / category" },
  { name: "prefix", type: "varchar(10)", desc: "Mr, Ms, Dr" },
  { name: "name", type: "varchar(255)", desc: "Caller name" },
  { name: "mobile", type: "varchar(50)", desc: "Caller mobile number" },
  { name: "phone", type: "varchar(50)", desc: "Caller landline number" },
  { name: "email", type: "varchar(255)", desc: "Caller email address" },
  { name: "date", type: "date", desc: "Lead date (YYYY-MM-DD)" },
  { name: "category", type: "varchar(255)", desc: "Category caller searched for" },
  { name: "city", type: "varchar(255)", desc: "City name" },
  { name: "area", type: "varchar(255)", desc: "Caller area name" },
  { name: "brancharea", type: "varchar(255)", desc: "Branch area details" },
  { name: "dncmobile", type: "int (0 or 1)", desc: "1 = mobile in DND, 0 = non DND" },
  { name: "dncphone", type: "int (0 or 1)", desc: "1 = landline in DND, 0 = non DND" },
  { name: "company", type: "varchar(255)", desc: "Company name" },
  { name: "pincode", type: "varchar(50)", desc: "Caller pincode" },
  { name: "time", type: "time", desc: "Lead time (HH:MM:SS)" },
  { name: "branchpin", type: "varchar(50)", desc: "Branch pincode" },
  { name: "parentid", type: "varchar(255)", desc: "Parent ID or contract ID" },
];

export function JustdialApiGuidePanel({
  integration,
  copiedKey,
  testingLead,
  isDev = false,
  onCopy,
  onSendTestLead,
}: {
  integration: {
    endpointUrl: string;
    guidePdfUrl: string;
    feedbackEmail: string;
  };
  copiedKey: string;
  testingLead: boolean;
  isDev?: boolean;
  onCopy: (id: string, value: string) => void;
  onSendTestLead: () => void;
}) {
  return (
    <div className="rounded-2xl border border-neutral-200 bg-white p-5 space-y-4 cc-bubble-surface">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-neutral-900 flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#008069]" />
            <span>{isDev ? "Justdial Lead Push Webhook Setup" : "Justdial Lead Connection Setup"}</span>
          </h2>
          {isDev ? (
            <p className="text-xs text-neutral-600 mt-0.5">
              Share the webhook URL and PDF setup guide with your Justdial account team. Accepts GET, POST (form), and POST (JSON) with zero extra parameters and replies with plain text{" "}
              <code className="px-1.5 py-0.5 rounded bg-neutral-100 font-semibold text-neutral-900">
                RECEIVED
              </code>
              .
            </p>
          ) : (
            <p className="text-xs text-neutral-600 mt-0.5">
              Share the feedback email and setup guide PDF with your Justdial account manager so new caller leads appear here automatically.
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={testingLead}
            onClick={onSendTestLead}
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-0 cursor-pointer disabled:opacity-50"
          >
            <FlaskConical className="w-3.5 h-3.5 text-[#008069]" />
            <span>{testingLead ? "Adding..." : "Add Sample Lead"}</span>
          </button>
          <a
            href={integration.guidePdfUrl}
            target="_blank"
            rel="noreferrer"
            download="Classic-Concepts-Justdial-Leads-API-Guide.pdf"
            className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-0"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{isDev ? "Download Justdial PDF" : "Download Setup Guide"}</span>
          </a>
        </div>
      </div>

      <div className="rounded-xl border border-neutral-200 bg-white grid grid-cols-1 lg:grid-cols-3 divide-y lg:divide-y-0 lg:divide-x divide-neutral-200">
        {isDev ? (
          <div className="lg:col-span-2 p-3.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <span className="px-2 py-0.5 rounded bg-[#e7fce3] text-[#008069] text-[11px] font-bold">
                  GET
                </span>
                <span className="px-2 py-0.5 rounded bg-[#e7fce3] text-[#008069] text-[11px] font-bold">
                  POST FORM
                </span>
                <span className="px-2 py-0.5 rounded bg-[#e7fce3] text-[#008069] text-[11px] font-bold">
                  POST JSON
                </span>
              </div>
              <button
                type="button"
                onClick={() => onCopy("jd_url", integration.endpointUrl)}
                className="inline-flex items-center gap-1 min-h-[44px] sm:min-h-0 px-2 text-[11px] font-semibold text-neutral-700 hover:text-neutral-950 cursor-pointer"
              >
                {copiedKey === "jd_url" ? (
                  <Check className="w-3.5 h-3.5 text-[#008069]" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedKey === "jd_url" ? "Copied URL" : "Copy Webhook URL"}</span>
              </button>
            </div>
            <div className="font-mono text-xs sm:text-[13px] font-semibold text-[#008069] break-all">
              {integration.endpointUrl}
            </div>
            <p className="text-[11px] text-neutral-600">
              Returns HTTP 200 plain text <code className="font-semibold">RECEIVED</code> on every valid lead (including repeat retries for the same <code>leadid</code>).
            </p>
          </div>
        ) : (
          <div className="lg:col-span-2 p-3.5 space-y-1.5">
            <div className="text-xs font-semibold text-neutral-800">
              Automatic Lead Delivery
            </div>
            <p className="text-xs text-neutral-600 leading-relaxed">
              Once your Justdial account manager enables lead forwarding using the Setup Guide PDF, caller details, phone numbers, and DND status will appear here automatically. You can also click <strong>Add Sample Lead</strong> above to test your team workflow.
            </p>
          </div>
        )}

        <div className="p-3.5 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-neutral-600">
              <Mail className="w-3.5 h-3.5 text-[#008069]" />
              <span>Active Lead Feedback Email</span>
            </div>
            <button
              type="button"
              onClick={() => onCopy("jd_email", integration.feedbackEmail)}
              className="inline-flex items-center gap-1 min-h-[44px] sm:min-h-0 px-1.5 text-[11px] font-semibold text-neutral-700 hover:text-neutral-950 cursor-pointer"
            >
              {copiedKey === "jd_email" ? (
                <Check className="w-3.5 h-3.5 text-[#008069]" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copiedKey === "jd_email" ? "Copied" : "Copy"}</span>
            </button>
          </div>
          <div className="font-mono text-xs font-semibold text-neutral-900 break-all">
            {integration.feedbackEmail}
          </div>
          <p className="text-[11px] text-neutral-600 leading-snug">
            Share this active email address with Justdial as required for lead feedback.
          </p>
        </div>
      </div>

      {isDev && (
        <details className="rounded-xl border border-neutral-200 bg-neutral-50/60 px-3.5 py-2.5">
          <summary className="text-xs font-semibold text-neutral-800 cursor-pointer select-none">
            View all 19 supported Justdial parameters
          </summary>
          <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-[11px]">
            {JUSTDIAL_FIELDS.map((f) => (
              <div
                key={f.name}
                className="rounded-lg bg-white border border-neutral-200 px-2.5 py-1.5"
              >
                <div className="flex items-center justify-between gap-1">
                  <code className="font-mono font-bold text-[#008069]">
                    {f.name}
                  </code>
                  <span className="text-[11px] text-neutral-600">{f.type}</span>
                </div>
                <div className="text-neutral-600 truncate" title={f.desc}>
                  {f.desc}
                </div>
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
