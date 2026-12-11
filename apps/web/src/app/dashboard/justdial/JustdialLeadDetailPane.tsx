"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowLeft,
  Calendar,
  CheckCircle2,
  Clock,
  ExternalLink,
  Mail,
  Phone,
  PhoneIncoming,
  Trash2,
  UserCheck,
} from "lucide-react";
import type { JustdialLeadRecord, JustdialLeadStatus } from "@cc/database";
import { WhatsAppLogoIcon, formatDateTimeIst } from "@cc/ui";
import { getJustdialStatusBadgeClass } from "./JustdialLeadListPane";

const STATUS_OPTIONS: JustdialLeadStatus[] = [
  "New",
  "Contacted",
  "Quoted",
  "Converted",
  "Closed",
];

function formatJustdialLeadType(leadtype?: string | null): string {
  const clean = (leadtype || "").trim().toLowerCase();
  if (!clean) return "Justdial Lead";
  if (clean === "category") return "Category Lead";
  if (clean === "company") return "Company Lead";
  return `${clean.charAt(0).toUpperCase()}${clean.slice(1)} Lead`;
}

export interface JustdialLeadDetailPaneProps {
  selectedLead: JustdialLeadRecord | null;
  mobileShowDetail: boolean;
  currentUserId: string;
  isDev: boolean;
  canDeleteLead: boolean;
  busyAction: string | null;
  staffList: Array<{ id: string; name: string; role: string }>;
  onMobileBack: () => void;
  onPostAction: (
    payload: Record<string, unknown>,
    busyKey: string,
    successMsg?: string
  ) => Promise<Record<string, unknown>>;
  onNavigateToChat: (conversationId: string) => void;
}

export const JustdialLeadDetailPane = React.memo(function JustdialLeadDetailPane({
  selectedLead,
  mobileShowDetail,
  currentUserId,
  isDev,
  canDeleteLead,
  busyAction,
  staffList,
  onMobileBack,
  onPostAction,
  onNavigateToChat,
}: JustdialLeadDetailPaneProps) {
  const [notesDraft, setNotesDraft] = useState(selectedLead?.notes || "");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    setNotesDraft(selectedLead?.notes || "");
    setConfirmDeleteId(null);
  }, [selectedLead?.id, selectedLead?.notes]);

  return (
    <div
      className={`${
        mobileShowDetail ? "block" : "hidden lg:block"
      } lg:col-span-7 bg-white rounded-2xl border border-neutral-200 cc-bubble-surface overflow-hidden`}
    >
      <div className="lg:hidden px-4 py-3 border-b border-neutral-200 bg-neutral-50 flex items-center">
        <button
          type="button"
          onClick={onMobileBack}
          className="cc-btn cc-btn-secondary min-h-[44px] text-xs font-semibold cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Justdial Leads</span>
        </button>
      </div>

      {!selectedLead ? (
        <div className="p-12 text-center text-neutral-500 space-y-2">
          <PhoneIncoming className="w-10 h-10 mx-auto text-neutral-500" />
          <div className="text-sm font-semibold text-neutral-700">
            Select a Justdial lead from the left to view full caller details
          </div>
        </div>
      ) : (
        <div className="p-5 sm:p-6 space-y-5">
          {/* Top Summary */}
          <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-neutral-200">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="px-2.5 py-0.5 rounded-full bg-[#e8f5f0] border border-[#008069]/30 text-[#008069] text-xs font-bold">
                  {formatJustdialLeadType(selectedLead.leadtype)}
                </span>
                <span
                  className={`px-2.5 py-0.5 rounded-full text-xs font-bold ${getJustdialStatusBadgeClass(
                    selectedLead.status
                  )}`}
                >
                  {selectedLead.status}
                </span>
                {selectedLead.claimedByName && (
                  <span className="px-2.5 py-0.5 rounded-full bg-sky-50 border border-sky-200 text-sky-800 text-xs font-semibold">
                    Claimed by {selectedLead.claimedByName}
                  </span>
                )}
              </div>

              <h2 className="text-xl font-bold text-neutral-900">
                {[selectedLead.prefix, selectedLead.name]
                  .filter(Boolean)
                  .join(" ")
                  .trim() ||
                  selectedLead.company ||
                  "Justdial Caller"}
              </h2>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-neutral-600">
                <span className="font-mono text-neutral-800 font-semibold">
                  Lead ID: {selectedLead.leadid}
                </span>
                <span>
                  Received {formatDateTimeIst(selectedLead.receivedAt)}
                  {isDev && selectedLead.requestMethod
                    ? ` via ${selectedLead.requestMethod}`
                    : ""}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busyAction === "claim"}
                onClick={() =>
                  void onPostAction(
                    {
                      action:
                        selectedLead.claimedById === currentUserId
                          ? "unclaim"
                          : "claim",
                      id: selectedLead.id,
                    },
                    "claim"
                  )
                }
                className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-0 cursor-pointer disabled:opacity-50"
              >
                <UserCheck className="w-3.5 h-3.5 text-[#008069]" />
                <span>
                  {selectedLead.claimedById === currentUserId
                    ? "Release Claim"
                    : "Claim Lead"}
                </span>
              </button>

              {selectedLead.conversationId ? (
                <Link
                  href={`/dashboard/inbox?chat=${encodeURIComponent(
                    selectedLead.conversationId
                  )}`}
                  className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-0"
                >
                  <WhatsAppLogoIcon size={14} />
                  <span>Open WhatsApp Chat</span>
                  <ExternalLink className="w-3 h-3" />
                </Link>
              ) : (
                (selectedLead.normalizedPhone ||
                  selectedLead.mobile ||
                  selectedLead.phone) && (
                  <button
                    type="button"
                    disabled={busyAction === "chat"}
                    onClick={async () => {
                      const res = await onPostAction(
                        {
                          action: "start_whatsapp_chat",
                          id: selectedLead.id,
                        },
                        "chat"
                      );
                      if (res?.ok && typeof res.conversationId === "string") {
                        onNavigateToChat(res.conversationId);
                      }
                    }}
                    className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-0 cursor-pointer disabled:opacity-50"
                  >
                    <WhatsAppLogoIcon size={14} />
                    <span>
                      {busyAction === "chat"
                        ? "Opening Chat..."
                        : "Open in WhatsApp Chat"}
                    </span>
                  </button>
                )
              )}
            </div>
          </div>

          {/* DND Compliance Banner */}
          {(selectedLead.dncmobile === 1 || selectedLead.dncphone === 1) && (
            <div className="rounded-xl bg-rose-50 border border-rose-200 px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-rose-900">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div>
                <div className="font-bold">DND Flag Active</div>
                <p className="mt-0.5">
                  Justdial marked{" "}
                  {selectedLead.dncmobile === 1 && selectedLead.dncphone === 1
                    ? "both mobile and landline"
                    : selectedLead.dncmobile === 1
                    ? "mobile number"
                    : "landline number"}{" "}
                  as DND (Do Not Disturb). This contact has been kept out of bulk marketing lists automatically. Only follow up directly on their active enquiry.
                </p>
              </div>
            </div>
          )}

          {/* Primary Contact & Category Details */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
            <div className="space-y-1">
              <div className="text-[11px] font-semibold text-neutral-600">
                Searched Category
              </div>
              <div className="text-sm font-bold text-[#008069]">
                {selectedLead.category || "Not specified"}
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-[11px] font-semibold text-neutral-600">
                Company
              </div>
              <div className="text-sm font-semibold text-neutral-900">
                {selectedLead.company || "Not provided"}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold text-neutral-600">
                Mobile &amp; Landline
              </div>
              <div className="flex flex-wrap items-center gap-3">
                {selectedLead.mobile ? (
                  <a
                    href={`tel:${selectedLead.normalizedPhone || selectedLead.mobile}`}
                    className="inline-flex items-center gap-1 font-mono font-bold text-[#008069] hover:underline"
                  >
                    <Phone className="w-3.5 h-3.5" />
                    <span>{selectedLead.mobile}</span>
                  </a>
                ) : (
                  <span className="text-neutral-600">No mobile</span>
                )}
                {selectedLead.phone && (
                  <a
                    href={`tel:${selectedLead.phone}`}
                    className="inline-flex items-center gap-1 font-mono font-semibold text-neutral-700 hover:underline"
                  >
                    <Phone className="w-3.5 h-3.5" />
                    <span>{selectedLead.phone}</span>
                  </a>
                )}
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-[11px] font-semibold text-neutral-600">
                Email
              </div>
              {selectedLead.email ? (
                <a
                  href={`mailto:${selectedLead.email}`}
                  className="inline-flex items-center gap-1 font-semibold text-[#008069] hover:underline break-all"
                >
                  <Mail className="w-3.5 h-3.5 shrink-0" />
                  <span>{selectedLead.email}</span>
                </a>
              ) : (
                <span className="text-neutral-600">Not provided</span>
              )}
            </div>
          </div>

          {/* All Justdial Metadata Details */}
          <div className="border-t border-neutral-200 pt-4 space-y-2.5">
            <div className="text-xs font-bold text-neutral-800">
              Location, Timing &amp; Justdial Reference Fields
            </div>
            <dl className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-2 text-xs">
              <div>
                <dt className="text-[11px] text-neutral-600">City</dt>
                <dd className="font-semibold text-neutral-900">
                  {selectedLead.city || "N/A"}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] text-neutral-600">Caller Area &amp; Pincode</dt>
                <dd className="font-semibold text-neutral-900">
                  {[selectedLead.area, selectedLead.pincode]
                    .filter((v) => v && v !== "0")
                    .join(" • ") || "N/A"}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] text-neutral-600">Branch Area &amp; Pin</dt>
                <dd className="font-semibold text-neutral-900">
                  {[selectedLead.brancharea, selectedLead.branchpin]
                    .filter(Boolean)
                    .join(" • ") || "N/A"}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] text-neutral-600 flex items-center gap-1">
                  <Calendar className="w-3 h-3" />
                  <span>Lead Date</span>
                </dt>
                <dd className="font-mono font-semibold text-neutral-900">
                  {selectedLead.leadDate || "N/A"}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] text-neutral-600 flex items-center gap-1">
                  <Clock className="w-3 h-3" />
                  <span>Lead Time</span>
                </dt>
                <dd className="font-mono font-semibold text-neutral-900">
                  {selectedLead.leadTime || "N/A"}
                </dd>
              </div>
              <div>
                <dt className="text-[11px] text-neutral-600">Parent / Contract ID</dt>
                <dd
                  className="font-mono font-semibold text-neutral-900 truncate"
                  title={selectedLead.parentid}
                >
                  {selectedLead.parentid || "N/A"}
                </dd>
              </div>
            </dl>
          </div>

          {/* Workflow Controls */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 border-t border-neutral-200 pt-4">
            <div>
              <label
                htmlFor="justdial-lead-status"
                className="block text-xs font-semibold text-neutral-700 mb-1"
              >
                Lead Status
              </label>
              <select
                id="justdial-lead-status"
                value={selectedLead.status}
                disabled={busyAction === "status"}
                onChange={(e) =>
                  void onPostAction(
                    {
                      action: "update_status",
                      id: selectedLead.id,
                      status: e.target.value,
                    },
                    "status",
                    `Marked lead as ${e.target.value}.`
                  )
                }
                className="w-full min-h-[44px] sm:min-h-0 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-semibold text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
              >
                {STATUS_OPTIONS.map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="justdial-assigned-staff"
                className="block text-xs font-semibold text-neutral-700 mb-1"
              >
                Assigned Staff Member
              </label>
              <select
                id="justdial-assigned-staff"
                value={selectedLead.assignedStaffId || ""}
                disabled={busyAction === "assign"}
                onChange={(e) =>
                  void onPostAction(
                    {
                      action: "assign",
                      id: selectedLead.id,
                      staffId: e.target.value || null,
                    },
                    "assign",
                    "Updated assigned staff member."
                  )
                }
                className="w-full min-h-[44px] sm:min-h-0 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs font-semibold text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
              >
                <option value="">Unassigned</option>
                {staffList.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Staff Notes */}
          <div className="space-y-2">
            <label
              htmlFor="justdial-followup-notes"
              className="block text-xs font-semibold text-neutral-700"
            >
              Team Follow-up Notes
            </label>
            <textarea
              id="justdial-followup-notes"
              rows={3}
              value={notesDraft}
              onChange={(e) => setNotesDraft(e.target.value)}
              placeholder="Write call outcome, quote sent, or next follow-up details..."
              className="w-full rounded-xl border border-neutral-300 bg-white px-3 py-2 text-xs text-neutral-900 placeholder:text-neutral-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                {canDeleteLead &&
                  (confirmDeleteId === selectedLead.id ? (
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busyAction === "delete"}
                        onClick={async () => {
                          await onPostAction(
                            { action: "delete", id: selectedLead.id },
                            "delete",
                            "Lead removed."
                          );
                          setConfirmDeleteId(null);
                        }}
                        className="cc-btn cc-btn-sm min-h-[44px] sm:min-h-0 bg-rose-600 hover:bg-rose-700 text-white cursor-pointer"
                      >
                        Confirm Delete
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-0 cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(selectedLead.id)}
                      className="cc-btn cc-btn-sm min-h-[44px] sm:min-h-0 border border-rose-200 bg-white text-rose-700 hover:bg-rose-50 hover:text-rose-900 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete Lead</span>
                    </button>
                  ))}
              </div>

              <button
                type="button"
                disabled={busyAction === "notes"}
                onClick={() =>
                  void onPostAction(
                    {
                      action: "save_notes",
                      id: selectedLead.id,
                      notes: notesDraft,
                    },
                    "notes",
                    "Saved lead notes."
                  )
                }
                className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-0 cursor-pointer disabled:opacity-50"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{busyAction === "notes" ? "Saving..." : "Save Notes"}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});
