"use client";

import React, { useState } from "react";
import {
  Award,
  FileAudio,
  FileText,
  Loader2,
  PhoneCall,
  Shuffle,
  Upload,
} from "lucide-react";
import {
  formatSec,
  type AssignmentMode,
  type RankedStaff,
  type StaffMember,
} from "./call-queue-types";

function formatStaffRoleLabel(role: string): string {
  switch (String(role || "").trim().toUpperCase()) {
    case "SUPERADMIN":
      return "Super Admin";
    case "ADMIN":
      return "Admin";
    case "MANAGER":
      return "Manager";
    case "DEV":
      return "Developer";
    case "STAFF":
      return "Staff";
    default: {
      const normalized = String(role || "")
        .trim()
        .toLowerCase()
        .replace(/[_-]+/g, " ")
        .split(/\s+/)
        .filter(Boolean)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" ");
      return normalized || "Staff";
    }
  }
}

export const CallIntakeSection = React.memo(function CallIntakeSection({
  staffList,
  rankedStaff,
  onNotify,
  onCreated,
}: {
  staffList: StaffMember[];
  rankedStaff: RankedStaff[];
  onNotify: (msg: string) => void;
  onCreated: () => Promise<void>;
}) {
  const [customerPhone, setCustomerPhone] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [source, setSource] = useState("Direct Call / Online Source");
  const [productTopic, setProductTopic] = useState("");
  const [priority, setPriority] = useState<"NORMAL" | "HIGH" | "URGENT">(
    "NORMAL"
  );
  const [notes, setNotes] = useState("");
  const [assignmentMode, setAssignmentMode] =
    useState<AssignmentMode>("AUTO_PERFORMANCE");
  const [manualStaffId, setManualStaffId] = useState("");
  const [recordingUrl, setRecordingUrl] = useState("");
  const [recordingFileName, setRecordingFileName] = useState("");
  const [recordingMimeType, setRecordingMimeType] = useState("");
  const [attachmentUrl, setAttachmentUrl] = useState("");
  const [attachmentName, setAttachmentName] = useState("");
  const [uploadingAudio, setUploadingAudio] = useState(false);
  const [uploadingFile, setUploadingFile] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  async function handleUploadMedia(file: File, kind: "audio" | "file") {
    if (kind === "audio") setUploadingAudio(true);
    else setUploadingFile(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await fetch("/api/media/upload", { method: "POST", body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok || !data.attachment) {
        onNotify(data.error || "Upload failed.");
        return;
      }
      if (kind === "audio") {
        setRecordingUrl(String(data.attachment.url || ""));
        setRecordingFileName(String(data.attachment.fileName || file.name));
        setRecordingMimeType(
          String(data.attachment.mimeType || file.type || "audio/mpeg")
        );
        onNotify("Call recording attached.");
      } else {
        setAttachmentUrl(String(data.attachment.url || ""));
        setAttachmentName(String(data.attachment.fileName || file.name));
        onNotify("File attached.");
      }
    } catch {
      onNotify("Network error while uploading file. Please try again.");
    } finally {
      setUploadingAudio(false);
      setUploadingFile(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!customerPhone.trim() && !notes.trim() && !recordingUrl.trim()) {
      onNotify("Enter customer phone, call notes, or upload a recording.");
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch("/api/call-queue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create",
          customerPhone,
          customerName,
          source,
          productTopic,
          priority,
          notes,
          assignmentMode,
          manualStaffId:
            assignmentMode === "MANUAL" ? manualStaffId : undefined,
          recordingUrl,
          recordingFileName,
          recordingMimeType,
          attachmentUrl,
          attachmentName,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        onNotify(data.error || "Could not add call query.");
        return;
      }
      const assignedTo = data.item?.assignedStaffName
        ? `Assigned to ${data.item.assignedStaffName}`
        : "Placed in Open Pool";
      onNotify(`Call query logged. ${assignedTo}.`);
      setCustomerPhone("");
      setCustomerName("");
      setProductTopic("");
      setNotes("");
      setRecordingUrl("");
      setRecordingFileName("");
      setRecordingMimeType("");
      setAttachmentUrl("");
      setAttachmentName("");
      await onCreated();
    } catch {
      onNotify("Network error while saving call query. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
      <form
        onSubmit={handleSubmit}
        className="lg:col-span-2 rounded-xl border border-neutral-200 bg-white p-5 space-y-4 shadow-2xs"
      >
        <div className="flex items-center justify-between border-b border-neutral-100 pb-3">
          <h2 className="text-sm font-semibold text-neutral-900 flex items-center gap-2">
            <PhoneCall className="w-4 h-4 text-[#008069]" />
            <span>Log Call Recording & Client Details</span>
          </h2>
          <span className="text-[11px] text-neutral-500">
            Auto-syncs into Contacts & Chat notes
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label htmlFor="cq-phone" className="block text-[11px] font-medium text-neutral-700 mb-1">
              Client Phone Number
            </label>
            <input
              id="cq-phone"
              type="tel"
              value={customerPhone}
              onChange={(e) => setCustomerPhone(e.target.value)}
              placeholder="+91 98480 55112"
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs font-mono"
            />
          </div>
          <div>
            <label htmlFor="cq-name" className="block text-[11px] font-medium text-neutral-700 mb-1">
              Client Name / Company
            </label>
            <input
              id="cq-name"
              type="text"
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              placeholder="Ramesh / ABC Events"
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label htmlFor="cq-source" className="block text-[11px] font-medium text-neutral-700 mb-1">
              Source Channel
            </label>
            <select
              id="cq-source"
              value={source}
              onChange={(e) => setSource(e.target.value)}
              className="w-full rounded-lg border border-neutral-300 px-2.5 py-2 text-xs bg-white"
            >
              <option value="Direct Call / Online Source">
                Direct Call / Online Source
              </option>
              <option value="IndiaMart Call">IndiaMart Call</option>
              <option value="JustDial Lead">JustDial Lead</option>
              <option value="Google Business Call">Google Business Call</option>
              <option value="Website Callback">Website Callback</option>
              <option value="Exhibition / Walk-in">Exhibition / Walk-in</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="sm:col-span-2">
            <label htmlFor="cq-topic" className="block text-[11px] font-medium text-neutral-700 mb-1">
              Product / Requirement Summary
            </label>
            <input
              id="cq-topic"
              type="text"
              value={productTopic}
              onChange={(e) => setProductTopic(e.target.value)}
              placeholder="e.g. 10 acrylic podiums with logo print or YN-JW1200 machine"
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label htmlFor="cq-priority" className="block text-[11px] font-medium text-neutral-700 mb-1">
              Urgency
            </label>
            <select
              id="cq-priority"
              value={priority}
              onChange={(e) =>
                setPriority(e.target.value as "NORMAL" | "HIGH" | "URGENT")
              }
              className="w-full rounded-lg border border-neutral-300 px-2.5 py-2 text-xs bg-white"
            >
              <option value="NORMAL">Normal</option>
              <option value="HIGH">High Priority</option>
              <option value="URGENT">Urgent Callback</option>
            </select>
          </div>
        </div>

        <div>
          <label htmlFor="cq-notes" className="block text-[11px] font-medium text-neutral-700 mb-1">
            Detailed Notes for Team
          </label>
          <textarea
            id="cq-notes"
            rows={3}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Write what the caller asked for, budget, delivery city, quantity, and callback timing..."
            className="w-full rounded-lg border border-neutral-300 p-2.5 text-xs"
          />
        </div>

        {/* Call Recording & File Upload */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-3 rounded-lg bg-neutral-50 border border-neutral-200">
          <div className="space-y-2">
            <div className="text-[11px] font-semibold text-neutral-800 flex items-center gap-1.5">
              <FileAudio className="w-3.5 h-3.5 text-[#008069]" />
              <span>Call Recording (Audio Upload)</span>
            </div>
            <label
              htmlFor="cq-audio-upload"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[44px] sm:min-h-8 rounded-md border border-neutral-300 bg-white hover:bg-neutral-100 text-xs font-medium cursor-pointer focus-within:ring-2 focus-within:ring-[#008069]/30"
            >
              {uploadingAudio ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Upload className="w-3.5 h-3.5 text-[#008069]" />
              )}
              <span>
                {recordingFileName
                  ? `Replace (${recordingFileName})`
                  : "Upload Call Recording"}
              </span>
              <input
                id="cq-audio-upload"
                type="file"
                accept="audio/*,.mp3,.wav,.m4a,.ogg,.aac,.amr"
                className="sr-only"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleUploadMedia(f, "audio");
                }}
              />
            </label>
            {recordingUrl && (
              <audio controls preload="none" src={recordingUrl} className="w-full h-8" />
            )}
          </div>

          <div className="space-y-2">
            <div className="text-[11px] font-semibold text-neutral-800 flex items-center gap-1.5">
              <FileText className="w-3.5 h-3.5 text-blue-600" />
              <span>Optional Attachment / Photo / PDF</span>
            </div>
            <label
              htmlFor="cq-file-upload"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 min-h-[44px] sm:min-h-8 rounded-md border border-neutral-300 bg-white hover:bg-neutral-100 text-xs font-medium cursor-pointer focus-within:ring-2 focus-within:ring-[#008069]/30"
            >
              {uploadingFile ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Upload className="w-3.5 h-3.5 text-blue-600" />
              )}
              <span>
                {attachmentName
                  ? `Attached: ${attachmentName}`
                  : "Upload File / Screenshot"}
              </span>
              <input
                id="cq-file-upload"
                type="file"
                className="sr-only"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleUploadMedia(f, "file");
                }}
              />
            </label>
          </div>
        </div>

        {/* Assignment Strategy */}
        <div className="space-y-2">
          <span id="cq-assign-label" className="block text-[11px] font-semibold text-neutral-800">
            How should this call query be assigned?
          </span>
          <div
            role="group"
            aria-labelledby="cq-assign-label"
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-xs"
          >
            {(
              [
                {
                  key: "AUTO_PERFORMANCE",
                  label: "By Performance Score",
                  sub: "Top available score + lowest load",
                },
                {
                  key: "AUTO_RANDOM",
                  label: "Random Teammate",
                  sub: "Fair random pick from active staff",
                },
                {
                  key: "PREFERRED_OR_PAST",
                  label: "Past / Preferred Staff",
                  sub: "Same person who handled them before",
                },
                {
                  key: "OPEN_POOL",
                  label: "Open Pool",
                  sub: "Let any teammate pick it up",
                },
                {
                  key: "MANUAL",
                  label: "Choose Teammate",
                  sub: "Assign directly right now",
                },
              ] as const
            ).map((opt) => (
              <button
                key={opt.key}
                type="button"
                onClick={() => setAssignmentMode(opt.key)}
                className={`text-left p-2.5 min-h-[44px] sm:min-h-0 rounded-lg border cursor-pointer transition ${
                  assignmentMode === opt.key
                    ? "border-[#00a884] bg-[#e7fce3]/70 text-neutral-900"
                    : "border-neutral-200 bg-white hover:bg-neutral-50 text-neutral-700"
                }`}
              >
                <div className="font-semibold text-[11.5px]">{opt.label}</div>
                <div className="text-[11px] text-neutral-500">{opt.sub}</div>
              </button>
            ))}
          </div>

          {assignmentMode === "MANUAL" && (
            <select
              required
              aria-label="Select teammate to assign"
              value={manualStaffId}
              onChange={(e) => setManualStaffId(e.target.value)}
              className="w-full sm:w-72 rounded-lg border border-neutral-300 px-3 py-2 min-h-[44px] sm:min-h-9 text-xs bg-white"
            >
              <option value="">Select teammate...</option>
              {staffList.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({formatStaffRoleLabel(s.role)})
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={submitting || uploadingAudio || uploadingFile}
            className="cc-btn cc-btn-primary min-h-[44px] sm:min-h-9 px-5 py-2.5 cursor-pointer disabled:opacity-50"
          >
            {submitting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : assignmentMode === "AUTO_RANDOM" ? (
              <Shuffle className="w-3.5 h-3.5" />
            ) : (
              <Award className="w-3.5 h-3.5" />
            )}
            <span>{submitting ? "Dispatching..." : "Dispatch Call Query"}</span>
          </button>
        </div>
      </form>

      {/* Performance Leaderboard Sidebar */}
      <div className="rounded-xl border border-neutral-200 bg-white p-4 space-y-3 shadow-2xs">
        <div className="flex items-center justify-between border-b border-neutral-100 pb-2.5">
          <h3 className="text-xs font-bold text-neutral-900 flex items-center gap-1.5">
            <Award className="w-4 h-4 text-amber-500" />
            <span>Live Staff Performance Ranking</span>
          </h3>
          <span className="text-[11px] text-neutral-500">30d score</span>
        </div>
        <p className="text-[11px] text-neutral-600">
          Used when dispatching queries with Performance mode. Balances resolved
          chats, reply speed, and open workload.
        </p>
        <div className="space-y-2 max-h-[360px] overflow-y-auto pr-1">
          {rankedStaff.length === 0 ? (
            <p className="text-xs text-neutral-500">
              No active staff metrics yet.
            </p>
          ) : (
            rankedStaff.map((st, idx) => (
              <div
                key={st.staffId}
                className="p-2.5 rounded-lg border border-neutral-200 bg-neutral-50/70 space-y-1"
              >
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-neutral-900 truncate">
                    #{idx + 1} {st.staffName}
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-900 text-[11px] font-bold">
                    Score {st.performanceScore}
                  </span>
                </div>
                <div className="flex items-center justify-between text-[11px] text-neutral-600">
                  <span>{st.resolved30d} resolved</span>
                  <span>Avg reply: {formatSec(st.avgFirstResponseSec)}</span>
                  <span>{st.openLoad} open</span>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
});
