"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import {
  Check,
  Clock,
  ShoppingBag,
  Megaphone,
  Workflow,
  IndianRupee,
  ShieldCheck,
  HelpCircle,
} from "lucide-react";
import type { AuthenticatedUser } from "@cc/auth";
import { WhatsAppLogoIcon } from "@cc/ui";

const ONBOARDING_MODULES: Array<{
  id: string;
  title: string;
  icon: React.ComponentType<{ className?: string }>;
  summary: string;
  points: string[];
  tip: string;
}> = [
  {
    id: "approval_flow",
    title: "1. Account Verification & Approval",
    icon: ShieldCheck,
    summary:
      "How team members join the WhatsApp desk and get approved.",
    points: [
      "Every staff member registers with an active WhatsApp phone number and their email address.",
      "Once you enter the 6-digit email code, your account is sent to an administrator for approval.",
      "While you wait for approval, you can read through this guide so you know where everything is.",
    ],
    tip: "Keep your registered WhatsApp number reachable during work hours so teammates can reach you on urgent orders.",
  },
  {
    id: "inbox_24h",
    title: "2. Replying to Customers & the 24-Hour Chat Window",
    icon: WhatsAppLogoIcon,
    summary:
      "How free WhatsApp chat replies work compared to template messages.",
    points: [
      "Whenever a customer sends us a message on WhatsApp, the chat window stays open for 24 hours.",
      "All normal replies sent by our staff inside this 24-hour window are completely free (₹0.00).",
      "If the chat window expires after 24 hours, WhatsApp requires sending an approved template message to restart the chat.",
    ],
    tip: "Check 'Chat window expires in ...' at the top of the chat so you reply while normal chat is still open and free.",
  },
  {
    id: "acrio_copilot",
    title: "3. Automated ACRIO Replies & Sales Team Handoff",
    icon: HelpCircle,
    summary:
      "ACRIO replies automatically only when a chat is assigned to ACRIO AI (such as new incoming chats or when staff hand a chat back to ACRIO).",
    points: [
      "When a customer initiates a new conversation, the chat is handled by ACRIO AI and ACRIO answers product and machine questions automatically using Classic Concepts and Classic Edge 53 catalogs.",
      "If the customer asks to speak to support or ACRIO cannot resolve the query, ACRIO connects the chat to our Sales Team (default).",
      "Once a chat is assigned to our staff or Sales Team, ACRIO stays completely off so automated message fees do not apply. Staff can click 'Assign to ACRIO AI' anytime if they want ACRIO to handle incoming replies again.",
    ],
    tip: "Click 'Take Over Chat' to step in personally (free ₹0.00 replies), or 'Assign to ACRIO AI' only when you want ACRIO to take over.",
  },
  {
    id: "customer_360",
    title: "4. Customer Details, Orders & Internal Team Notes",
    icon: ShoppingBag,
    summary:
      "Checking customer history and leaving private notes for colleagues.",
    points: [
      "On the right side of every chat, you can see the customer's company name, city, past orders, and website enquiries from both classicconcepts.in and classicedge53.com.",
      "Switch your reply box to 'Internal Team Note' to write a private yellow note for your teammates that is never sent to the customer on WhatsApp.",
      "Internal team notes are completely free and help Sales and Fabrication stay aligned on custom sizes or pricing.",
    ],
    tip: "Always check past orders and internal notes before quoting a repeat buyer.",
  },
  {
    id: "assignments_automations",
    title: "5. Everyday WhatsApp Shortcuts & Team Handoff",
    icon: Workflow,
    summary:
      "Fast everyday tools built right into Chats so staff work just like WhatsApp Web.",
    points: [
      "Press Ctrl+V (or drag and drop) anywhere inside a chat to attach screenshots, product photos, PDFs, or Corel/CAD files right away.",
      "Click the Copy icon on any customer photo to copy it to your clipboard, record voice notes with the Mic button, or press Ctrl+F to search inside a chat.",
      "Type @teammate or @ACRIO in the message box to leave a private team note without sending anything to the customer.",
    ],
    tip: "Press Ctrl+K anywhere in the app to jump straight to Chats, Contacts, Orders, or Web Enquiries.",
  },
  {
    id: "marketing_links",
    title: "6. Customer Lists & Short Links (ccapl.cc)",
    icon: Megaphone,
    summary:
      "Creating targeted broadcast lists with ACRIO and sharing clean 6-character short links.",
    points: [
      "In 'Broadcasts & Short Links', type who you want to reach in plain English (for example, 'Hotels and banquets') and ACRIO will gather matching contacts.",
      "Every product and custom destination gets an ultra-short link like https://ccapl.cc/p0d@9A for catalogs, quotes, or payment pages.",
      "Every click on a ccapl.cc short link is counted so you know how many customers opened it.",
    ],
    tip: "Short ccapl.cc links look much cleaner inside a WhatsApp message than long website addresses.",
  },
  {
    id: "pricing_categories",
    title: "7. Message Charges (Only ACRIO & Templates Are Billed)",
    icon: IndianRupee,
    summary:
      "Normal staff chat is free. Charges apply only to ACRIO automated replies and templated messages.",
    points: [
      "Normal WhatsApp chat replies by staff inside the 24-hour window and Internal Team Notes are completely free (₹0.00).",
      "ACRIO automated replies and Utility or Verification template messages cost ₹0.30 per message.",
      "Marketing template messages (promotions, festival offers, and catalog broadcasts) cost ₹0.95 per message.",
    ],
    tip: "Admins can review exact monthly ACRIO and template message costs under 'Cost Breakdown'.",
  },
];

export function OnboardingClient({
  initialUser,
}: {
  initialUser: AuthenticatedUser;
}) {
  const router = useRouter();
  const [completedSteps, setCompletedSteps] = useState<string[]>(
    initialUser.onboardingSteps || []
  );
  const [activeIdx, setActiveIdx] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");

  const activeModule = ONBOARDING_MODULES[activeIdx];
  const allDone = completedSteps.length >= ONBOARDING_MODULES.length;

  async function markStepAndNext(stepId: string, finishAll = false) {
    if (saving) return;
    setSaving(true);
    setSaveError("");
    try {
      const next = Array.from(new Set([...completedSteps, stepId]));
      const res = await fetch("/api/onboarding", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          stepId,
          markAllComplete:
            finishAll || next.length >= ONBOARDING_MODULES.length,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        setSaveError(
          data?.error || "Could not save your progress. Please try again."
        );
        return;
      }
      setCompletedSteps(next);
      if (finishAll) {
        if (initialUser.role === "CLIENT") {
          router.replace("/dashboard/pricing");
        } else if (initialUser.status === "ACTIVE") {
          router.replace("/dashboard/inbox");
        }
      } else if (activeIdx < ONBOARDING_MODULES.length - 1) {
        setActiveIdx(activeIdx + 1);
      }
    } catch {
      setSaveError("Network error while saving progress. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  const ActiveIcon = activeModule.icon;

  return (
    <div className="w-full px-4 sm:px-6 py-5 sm:py-6 space-y-5">
      {/* Top Bar / Approval Notice */}
      {initialUser.status === "PENDING_APPROVAL" ? (
        <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <Clock className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
            <div>
              <h1 className="font-display text-sm font-semibold text-amber-950">
                Waiting for Admin Approval
              </h1>
              <p className="text-xs text-amber-900 mt-0.5">
                Your email (<strong>{initialUser.email}</strong>) and WhatsApp number (
                <strong>{initialUser.whatsappNumber}</strong>) are verified. Read through
                how the desk works below while your account is approved.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => router.refresh()}
            className="cc-btn cc-btn-sm min-h-11 sm:min-h-8 bg-white border border-amber-300 hover:bg-amber-100 text-amber-950 cursor-pointer shrink-0"
          >
            Refresh Status
          </button>
        </div>
      ) : initialUser.status === "UNVERIFIED_EMAIL" ? (
        <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <Clock className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
            <div>
              <h1 className="font-display text-sm font-semibold text-amber-950">
                Please Verify Your Email First
              </h1>
              <p className="text-xs text-amber-900 mt-0.5">
                Open the verification link sent to <strong>{initialUser.email}</strong> so
                your admin can approve your account.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => router.refresh()}
            className="cc-btn cc-btn-sm min-h-11 sm:min-h-8 bg-white border border-amber-300 hover:bg-amber-100 text-amber-950 cursor-pointer shrink-0"
          >
            Refresh Status
          </button>
        </div>
      ) : initialUser.status === "REJECTED" || initialUser.status === "SUSPENDED" ? (
        <div className="p-4 rounded-xl bg-rose-50 border border-rose-200 flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <Clock className="w-5 h-5 text-rose-700 shrink-0 mt-0.5" />
            <div>
              <h1 className="font-display text-sm font-semibold text-rose-950">
                {initialUser.status === "SUSPENDED"
                  ? "Account Paused by Admin"
                  : "Account Request Not Approved"}
              </h1>
              <p className="text-xs text-rose-900 mt-0.5">
                Your account (<strong>{initialUser.email}</strong>) is currently{" "}
                {initialUser.status === "SUSPENDED" ? "paused" : "not active"}. Contact your
                team admin to enable access.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => router.refresh()}
            className="cc-btn cc-btn-sm min-h-11 sm:min-h-8 bg-white border border-rose-300 hover:bg-rose-100 text-rose-950 cursor-pointer shrink-0"
          >
            Refresh Status
          </button>
        </div>
      ) : (
        <div className="border-b border-neutral-200 pb-4 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-xl sm:text-2xl font-semibold tracking-tight text-neutral-900">
              How to Use the Classic Concepts WhatsApp Desk
            </h1>
            <p className="text-[13.5px] leading-relaxed text-neutral-600 mt-0.5">
              Go through each short topic below, or open Customer Chats whenever you are ready.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs font-medium tabular-nums text-neutral-600">
              {completedSteps.length} of {ONBOARDING_MODULES.length} read
            </span>
            {initialUser.status === "ACTIVE" && (
              <button
                type="button"
                disabled={saving}
                onClick={() => markStepAndNext(activeModule.id, true)}
                className="cc-btn cc-btn-primary min-h-11 sm:min-h-9 cursor-pointer disabled:opacity-60"
              >
                <WhatsAppLogoIcon size={14} />
                <span>
                  {initialUser.role === "CLIENT" ? "Open Rate Card" : "Open Customer Chats"}
                </span>
              </button>
            )}
          </div>
        </div>
      )}

      {saveError && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-700"
        >
          {saveError}
        </div>
      )}

      {/* Full-Width Split Guide */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-4 bg-white rounded-xl border border-neutral-200 divide-y divide-neutral-200 overflow-hidden shadow-2xs">
          {ONBOARDING_MODULES.map((mod, idx) => {
            const Icon = mod.icon;
            const done = completedSteps.includes(mod.id);
            const isCurrent = idx === activeIdx;
            return (
              <button
                key={mod.id}
                type="button"
                onClick={() => setActiveIdx(idx)}
                className={`w-full text-left px-4 py-3 min-h-11 flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                  isCurrent ? "bg-[#e8f5f0]/60" : "hover:bg-neutral-50"
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    className={`w-7 h-7 rounded-md flex items-center justify-center shrink-0 ${
                      done
                        ? "bg-[#e8f5f0] text-[#008069]"
                        : isCurrent
                        ? "bg-[#008069] text-white"
                        : "bg-neutral-100 text-neutral-600"
                    }`}
                  >
                    {done ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Icon className="w-3.5 h-3.5" />
                    )}
                  </div>
                  <span
                    className={`text-xs ${
                      isCurrent
                        ? "font-semibold text-neutral-900"
                        : "font-medium text-neutral-700"
                    }`}
                  >
                    {mod.title}
                  </span>
                </div>
              </button>
            );
          })}
        </div>

        <div className="lg:col-span-8 bg-white rounded-xl border border-neutral-200 p-4 sm:p-6 flex flex-col justify-between space-y-5 sm:space-y-6 min-w-0 shadow-2xs">
          <div className="space-y-4">
            <div className="flex items-center gap-3 border-b border-neutral-200 pb-4">
              <div className="w-9 h-9 rounded-lg bg-[#e8f5f0] text-[#008069] flex items-center justify-center shrink-0">
                <ActiveIcon className="w-5 h-5" />
              </div>
              <div>
                <div className="text-xs text-neutral-600">
                  Step {activeIdx + 1} of {ONBOARDING_MODULES.length}
                </div>
                <h2 className="font-display text-base font-semibold text-neutral-900">
                  {activeModule.title}
                </h2>
              </div>
            </div>

            <p className="text-sm text-neutral-900">{activeModule.summary}</p>

            <ul className="divide-y divide-neutral-200 border-y border-neutral-200">
              {activeModule.points.map((pt, i) => (
                <li
                  key={i}
                  className="py-2.5 flex items-start gap-2.5 text-sm text-neutral-900"
                >
                  <Check className="w-4 h-4 text-[#008069] shrink-0 mt-0.5" />
                  <span>{pt}</span>
                </li>
              ))}
            </ul>

            <div className="p-3.5 rounded-lg bg-sky-50/70 border border-sky-200 text-xs text-sky-950">
              <strong>Helpful tip:</strong> {activeModule.tip}
            </div>
          </div>

          <div className="pt-4 border-t border-neutral-200 flex items-center justify-between gap-3">
            <button
              type="button"
              disabled={activeIdx === 0}
              onClick={() => setActiveIdx((p) => Math.max(0, p - 1))}
              className="cc-btn cc-btn-secondary min-h-11 sm:min-h-9 disabled:opacity-40 cursor-pointer"
            >
              Previous
            </button>

            {activeIdx < ONBOARDING_MODULES.length - 1 ? (
              <button
                type="button"
                disabled={saving}
                onClick={() => markStepAndNext(activeModule.id, false)}
                className="cc-btn cc-btn-primary min-h-11 sm:min-h-9 cursor-pointer disabled:opacity-60"
              >
                Next Step
              </button>
            ) : (
              <button
                type="button"
                disabled={saving}
                onClick={() => markStepAndNext(activeModule.id, true)}
                className="cc-btn cc-btn-primary min-h-11 sm:min-h-9 cursor-pointer disabled:opacity-60"
              >
                {initialUser.status === "ACTIVE"
                  ? "Finish & Open Customer Chats"
                  : allDone
                  ? "Guide Completed (Waiting for Approval)"
                  : "Finish Guide"}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
