"use client";

import React, { useEffect, useMemo, useState } from "react";
import { ArrowRight, ExternalLink, MapPin, Paperclip, UserPlus, X } from "lucide-react";
import type { NormalizedMessageMedia } from "@/components/media-tools/types";
import type {
  ConversationDetailBundle,
  CustomerSharedMediaRecord,
  StaffOption,
} from "@/lib/inbox-server-data";
import { vaultItemToPreviewMedia } from "./inbox-helpers";

export interface SaveCustomerProfilePayload {
  name: string;
  email: string;
  gstNumber: string;
  companyName: string;
  organizationType: string;
  city: string;
  acrioSegment: string;
  preferredStaffId: string;
  preferredStaffName: string;
  tags: string[];
  notes: string;
}

const PRESET_CUSTOMER_TAGS = [
  "VIP",
  "Bulk Buyer",
  "Podiums",
  "Machines",
  "Custom Acrylic",
  "GST Invoice",
  "Follow Up",
] as const;

function formatRoleLabel(role: string): string {
  return role
    .split("_")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(" ");
}

export const RightDrawerProfileTab = React.memo(function RightDrawerProfileTab({
  detail,
  staffList,
  unifiedMedia = [],
  onOpenMediaTab,
  onOpenPreview,
  onSaveProfile,
  onAddCollaborator,
  onRemoveCollaborator,
}: {
  detail: ConversationDetailBundle;
  staffList: StaffOption[];
  unifiedMedia?: CustomerSharedMediaRecord[];
  onOpenMediaTab?: () => void;
  onOpenPreview?: (media: NormalizedMessageMedia) => void;
  onSaveProfile: (payload: SaveCustomerProfilePayload) => Promise<void>;
  onAddCollaborator: (staffId: string) => Promise<void>;
  onRemoveCollaborator: (staffId: string) => Promise<void>;
}) {
  const activeConv = detail.conversation;
  const activeCollaborators = activeConv.collaborators || [];
  const cust = detail.customer;

  const [collabToAdd, setCollabToAdd] = useState("");
  const [editName, setEditName] = useState(
    cust?.name || activeConv.customerName || ""
  );
  const [editEmail, setEditEmail] = useState(cust?.email || "");
  const [editGstNumber, setEditGstNumber] = useState(cust?.gstNumber || "");
  const [editCompany, setEditCompany] = useState(cust?.companyName || "");
  const [editOrgType, setEditOrgType] = useState(
    cust?.organizationType || "Business"
  );
  const [editCity, setEditCity] = useState(cust?.city || "");
  const [editSegment, setEditSegment] = useState(
    cust?.acrioSegment || "New WhatsApp Lead"
  );
  const [editPreferredStaffId, setEditPreferredStaffId] = useState(
    cust?.preferredStaffId || ""
  );
  const [editTags, setEditTags] = useState<string[]>(cust?.tags || []);
  const [newTagInput, setNewTagInput] = useState("");
  const [editNotes, setEditNotes] = useState(cust?.notes || "");
  const [saving, setSaving] = useState(false);
  const [addingCollab, setAddingCollab] = useState(false);

  // Sync form defaults only when switching chats or initial customer hydration completes
  useEffect(() => {
    setCollabToAdd("");
    setEditName(cust?.name || activeConv.customerName || "");
    setEditEmail(cust?.email || "");
    setEditGstNumber(cust?.gstNumber || "");
    setEditCompany(cust?.companyName || "");
    setEditOrgType(cust?.organizationType || "Business");
    setEditCity(cust?.city || "");
    setEditSegment(cust?.acrioSegment || "New WhatsApp Lead");
    setEditPreferredStaffId(cust?.preferredStaffId || "");
    setEditTags(cust?.tags || []);
    setNewTagInput("");
    setEditNotes(cust?.notes || "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeConv.id, cust?.id]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      const prefStaff = staffList.find((s) => s.id === editPreferredStaffId);
      await onSaveProfile({
        name: editName.trim(),
        email: editEmail.trim(),
        gstNumber: editGstNumber.trim(),
        companyName: editCompany,
        organizationType: editOrgType,
        city: editCity,
        acrioSegment: editSegment,
        preferredStaffId: editPreferredStaffId || "",
        preferredStaffName: prefStaff?.name || "",
        tags: editTags,
        notes: editNotes,
      });
    } finally {
      setSaving(false);
    }
  }

  const {
    latestContext,
    latestSourceLabel,
    visualMediaCount,
    locationCount,
    docAudioCount,
    previewVisuals,
    previewLocations,
  } = useMemo(() => {
    let firstLeadContext = "";
    let firstCaption = "";
    let visCount = 0;
    let locCount = 0;
    let daCount = 0;
    const visuals: CustomerSharedMediaRecord[] = [];
    const locs: CustomerSharedMediaRecord[] = [];

    for (const item of unifiedMedia) {
      if (!firstLeadContext && item.leadContext) firstLeadContext = item.leadContext;
      if (!firstCaption && item.caption) firstCaption = item.caption;
      if (item.itemKind === "IMAGE" || item.itemKind === "VIDEO") {
        visCount += 1;
        if (item.itemKind === "IMAGE" && item.mediaUrl && visuals.length < 3) {
          visuals.push(item);
        }
      } else if (item.itemKind === "LOCATION") {
        locCount += 1;
        if (item.mapsUrl && locs.length < 2) {
          locs.push(item);
        }
      } else if (item.itemKind === "DOCUMENT" || item.itemKind === "AUDIO") {
        daCount += 1;
      }
    }

    return {
      latestContext:
        firstLeadContext ||
        firstCaption ||
        detail.assignments?.[0]?.reason ||
        detail.relations?.[0]?.summary ||
        "",
      latestSourceLabel:
        unifiedMedia[0]?.sourceLabel ||
        (detail.assignments?.[0]?.assignedByName
          ? `Assigned by ${detail.assignments[0].assignedByName}`
          : ""),
      visualMediaCount: visCount,
      locationCount: locCount,
      docAudioCount: daCount,
      previewVisuals: visuals,
      previewLocations: locs,
    };
  }, [unifiedMedia, detail.assignments, detail.relations]);

  return (
    <div className="space-y-4">
      {(unifiedMedia.length > 0 || latestContext) && (
        <div className="p-2.5 rounded-lg bg-emerald-50/70 border border-emerald-200 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-950">
              <Paperclip className="w-3.5 h-3.5 text-[#008069]" />
              <span>Shared with us &amp; Context</span>
            </span>
            {onOpenMediaTab && (
              <button
                type="button"
                onClick={onOpenMediaTab}
                className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-[#008069] hover:underline cursor-pointer shrink-0"
              >
                <span>Media ({unifiedMedia.length})</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            )}
          </div>

          {unifiedMedia.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 text-[11px]">
              {visualMediaCount > 0 && (
                <span className="px-1.5 py-0.5 rounded bg-white border border-emerald-200 font-semibold text-emerald-900 tabular-nums">
                  {visualMediaCount} photo{visualMediaCount === 1 ? "" : "s"}/video
                </span>
              )}
              {locationCount > 0 && (
                <span className="px-1.5 py-0.5 rounded bg-white border border-emerald-200 font-semibold text-emerald-900 tabular-nums">
                  {locationCount} location{locationCount === 1 ? "" : "s"}
                </span>
              )}
              {docAudioCount > 0 && (
                <span className="px-1.5 py-0.5 rounded bg-white border border-emerald-200 font-semibold text-emerald-900 tabular-nums">
                  {docAudioCount} file{docAudioCount === 1 ? "" : "s"}/voice
                </span>
              )}
              {latestSourceLabel && (
                <span className="px-1.5 py-0.5 rounded bg-white/80 text-neutral-700 font-medium truncate max-w-full">
                  {latestSourceLabel}
                </span>
              )}
            </div>
          )}

          {latestContext && (
            <p className="text-[11px] text-neutral-700 leading-snug line-clamp-3 bg-white/80 rounded px-2 py-1.5 border border-emerald-100">
              {latestContext}
            </p>
          )}

          {(previewVisuals.length > 0 || previewLocations.length > 0) && (
            <div className="flex flex-wrap items-center gap-1.5">
              {previewVisuals.map((item) => {
                const preview = vaultItemToPreviewMedia(item);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() =>
                      preview && onOpenPreview
                        ? onOpenPreview(preview)
                        : onOpenMediaTab?.()
                    }
                    title={`${item.title} (${item.sourceLabel})`}
                    className="w-10 h-10 rounded border border-emerald-200 overflow-hidden bg-white cursor-pointer hover:ring-2 hover:ring-[#00a884] shrink-0"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={item.mediaUrl!}
                      alt={item.title}
                      loading="lazy"
                      decoding="async"
                      className="w-full h-full object-cover"
                    />
                  </button>
                );
              })}
              {previewLocations.map((loc) => (
                <a
                  key={loc.id}
                  href={loc.mapsUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white border border-emerald-200 hover:bg-emerald-100/60 text-[11px] font-medium text-[#008069] max-w-[165px]"
                >
                  <MapPin className="w-3 h-3 shrink-0" />
                  <span className="truncate">{loc.title}</span>
                  <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                </a>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="p-2.5 rounded-xl bg-neutral-50 border border-neutral-200/80 space-y-2">
        <div className="flex items-center justify-between text-[11px] font-semibold text-neutral-900">
          <span className="inline-flex items-center gap-1">
            <UserPlus className="w-3.5 h-3.5 text-[#008069]" />
            <span>Shared Access (Co-handlers)</span>
          </span>
          <span className="text-[11px] font-normal text-neutral-600">
            Owner: {activeConv.assignedStaffName || "ACRIO"}
          </span>
        </div>
        {activeCollaborators.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {activeCollaborators.map((c) => (
              <span
                key={c.staffId}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-white border border-neutral-200 text-[11px] font-medium text-neutral-800"
              >
                <span>{c.staffName}</span>
                <button
                  type="button"
                  onClick={() => void onRemoveCollaborator(c.staffId)}
                  title="Remove co-handler access"
                  aria-label={`Remove ${c.staffName} from shared access`}
                  className="min-w-[24px] min-h-[24px] inline-flex items-center justify-center rounded text-neutral-500 hover:text-red-600 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="flex items-center gap-1.5 min-w-0">
          <select
            aria-label="Tag teammate for shared access"
            value={collabToAdd}
            disabled={addingCollab}
            onChange={(e) => setCollabToAdd(e.target.value)}
            className="flex-1 min-w-0 w-full rounded-lg border border-neutral-200 bg-white px-2 py-1 text-[11px] disabled:opacity-50"
          >
            <option value="">Tag teammate for access...</option>
            {staffList
              .filter(
                (s) =>
                  s.id !== activeConv.assignedStaffId &&
                  !activeCollaborators.some((c) => c.staffId === s.id)
              )
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({formatRoleLabel(s.role)})
                </option>
              ))}
          </select>
          <button
            type="button"
            disabled={!collabToAdd || addingCollab}
            onClick={async () => {
              const sid = collabToAdd;
              if (!sid || addingCollab) return;
              setAddingCollab(true);
              try {
                await onAddCollaborator(sid);
                setCollabToAdd("");
              } finally {
                setAddingCollab(false);
              }
            }}
            className="cc-btn cc-btn-sm cc-btn-primary text-[11px] font-semibold cursor-pointer disabled:opacity-40"
          >
            <span>{addingCollab ? "Adding..." : "Add"}</span>
          </button>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="space-y-3">
        <div className="grid grid-cols-1 gap-2.5">
          <div>
            <label
              htmlFor="cc-prof-name"
              className="block text-[11px] font-medium text-neutral-700 mb-0.5"
            >
              Contact Name
            </label>
            <input
              id="cc-prof-name"
              type="text"
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              placeholder="Customer full name"
              className="w-full rounded-md border border-neutral-300 px-2.5 py-1.5 text-xs"
            />
          </div>
          <div>
            <label
              htmlFor="cc-prof-email"
              className="block text-[11px] font-medium text-neutral-700 mb-0.5"
            >
              Email
            </label>
            <input
              id="cc-prof-email"
              type="email"
              value={editEmail}
              onChange={(e) => setEditEmail(e.target.value)}
              placeholder="buyer@company.com"
              className="w-full rounded-md border border-neutral-300 px-2.5 py-1.5 text-xs"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label
              htmlFor="cc-prof-company"
              className="block text-[11px] font-medium text-neutral-700 mb-0.5"
            >
              Company / Org
            </label>
            <input
              id="cc-prof-company"
              type="text"
              value={editCompany}
              onChange={(e) => setEditCompany(e.target.value)}
              placeholder="Taj Deccan / St. Ann's"
              className="w-full rounded-md border border-neutral-300 px-2.5 py-1.5 text-xs"
            />
          </div>
          <div>
            <label
              htmlFor="cc-prof-city"
              className="block text-[11px] font-medium text-neutral-700 mb-0.5"
            >
              City
            </label>
            <input
              id="cc-prof-city"
              type="text"
              value={editCity}
              onChange={(e) => setEditCity(e.target.value)}
              placeholder="Hyderabad"
              className="w-full rounded-md border border-neutral-300 px-2.5 py-1.5 text-xs"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label
              htmlFor="cc-prof-orgtype"
              className="block text-[11px] font-medium text-neutral-700 mb-0.5"
            >
              Business Type
            </label>
            <select
              id="cc-prof-orgtype"
              value={editOrgType}
              onChange={(e) => setEditOrgType(e.target.value)}
              className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-xs bg-white"
            >
              <option value="Hotel/Hospitality">Hotel / Banquet</option>
              <option value="School/College">School / College</option>
              <option value="Corporate">Corporate Office</option>
              <option value="Signage Fabricator">Fabricator / CNC</option>
              <option value="Retail/Showroom">Retail / Showroom</option>
              <option value="Event Agency">Event Agency</option>
              <option value="Business">Other Business</option>
            </select>
          </div>
          <div>
            <label
              htmlFor="cc-prof-gst"
              className="block text-[11px] font-medium text-neutral-700 mb-0.5"
            >
              GST Number
            </label>
            <input
              id="cc-prof-gst"
              type="text"
              value={editGstNumber}
              onChange={(e) => setEditGstNumber(e.target.value.toUpperCase())}
              placeholder="36AAACC1234F1Z5"
              className="w-full rounded-md border border-neutral-300 px-2.5 py-1.5 text-xs font-mono uppercase"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label
              htmlFor="cc-prof-segment"
              className="block text-[11px] font-medium text-neutral-700 mb-0.5"
            >
              Lead Stage
            </label>
            <select
              id="cc-prof-segment"
              value={editSegment}
              onChange={(e) => setEditSegment(e.target.value)}
              className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-xs bg-white"
            >
              <option value="New WhatsApp Lead">New Lead</option>
              <option value="Quoted / Interested">Quoted / Interested</option>
              <option value="Hot Prospect">Hot Prospect</option>
              <option value="Repeat Buyer">Repeat Buyer</option>
              <option value="Distributor / Dealer">Distributor / Dealer</option>
              <option value="Institutional Buyer">Institutional Buyer</option>
              <option value="Won / Customer">Won / Customer</option>
            </select>
          </div>
          <div>
            <label
              htmlFor="cc-prof-staff"
              className="block text-[11px] font-medium text-neutral-700 mb-0.5"
            >
              Preferred Staff
            </label>
            <select
              id="cc-prof-staff"
              value={editPreferredStaffId}
              onChange={(e) => setEditPreferredStaffId(e.target.value)}
              className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-xs bg-white"
            >
              <option value="">No preference</option>
              {staffList.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="cc-prof-custom-tag"
            className="block text-[11px] font-medium text-neutral-700"
          >
            Customer Tags
          </label>
          <div className="flex flex-wrap gap-1">
            {PRESET_CUSTOMER_TAGS.map((preset) => {
              const on = editTags.includes(preset);
              return (
                <button
                  key={preset}
                  type="button"
                  aria-pressed={on}
                  onClick={() =>
                    setEditTags((prev) =>
                      prev.includes(preset)
                        ? prev.filter((x) => x !== preset)
                        : [...prev, preset]
                    )
                  }
                  className={`cc-btn cc-btn-sm rounded-md text-[11px] font-medium border cursor-pointer ${
                    on
                      ? "bg-[#e8f5f0] border-[#008069] text-[#008069]"
                      : "bg-white border-neutral-200 text-[#54656f] hover:bg-neutral-50"
                  }`}
                >
                  <span>{preset}</span>
                </button>
              );
            })}
            {editTags
              .filter(
                (t) =>
                  !(PRESET_CUSTOMER_TAGS as readonly string[]).includes(t)
              )
              .map((custom) => (
                <span
                  key={custom}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-neutral-100 border border-neutral-300 text-[11px] text-neutral-800"
                >
                  <span>{custom}</span>
                  <button
                    type="button"
                    aria-label={`Remove tag ${custom}`}
                    onClick={() =>
                      setEditTags((p) => p.filter((x) => x !== custom))
                    }
                    className="cursor-pointer hover:text-red-600"
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                </span>
              ))}
          </div>
          <div className="flex items-center gap-1.5">
            <input
              id="cc-prof-custom-tag"
              aria-label="Add custom tag"
              type="text"
              value={newTagInput}
              onChange={(e) => setNewTagInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  const t = newTagInput.trim();
                  if (t && !editTags.includes(t)) {
                    setEditTags((p) => [...p, t]);
                  }
                  setNewTagInput("");
                }
              }}
              placeholder="Add custom tag + Enter"
              className="flex-1 rounded border border-neutral-300 px-2 py-1 text-[11px]"
            />
            <button
              type="button"
              onClick={() => {
                const t = newTagInput.trim();
                if (t && !editTags.includes(t)) {
                  setEditTags((p) => [...p, t]);
                }
                setNewTagInput("");
              }}
              className="cc-btn cc-btn-sm cc-btn-secondary text-[11px] font-medium cursor-pointer"
            >
              Add
            </button>
          </div>
        </div>

        <div>
          <label
            htmlFor="cc-prof-notes"
            className="block text-[11px] font-medium text-neutral-700 mb-0.5"
          >
            Permanent Customer Notes
          </label>
          <textarea
            id="cc-prof-notes"
            rows={3}
            value={editNotes}
            onChange={(e) => setEditNotes(e.target.value)}
            placeholder="Preferred thickness, delivery site, machine models owned..."
            className="w-full rounded-md border border-neutral-300 px-2.5 py-1.5 text-xs"
          />
        </div>

        <button
          type="submit"
          disabled={saving}
          className="cc-btn cc-btn-primary w-full justify-center cursor-pointer disabled:opacity-60"
        >
          {saving ? "Saving..." : "Save Customer Details"}
        </button>
      </form>
    </div>
  );
});
