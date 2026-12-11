"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  Copy,
  Download,
  ExternalLink,
  FileAudio,
  FileText,
  Image as ImageIcon,
  Lock,
  MapPin,
  Plus,
  Truck,
  Video,
} from "lucide-react";
import {
  AiThinkingOrb,
  TRACKING_PUBLIC_ORIGIN,
  WhatsAppFormattedText,
  formatDateIst,
  formatDateShortIst,
} from "@cc/ui";
import type {
  NormalizedMessageMedia,
  StagedComposerAttachment,
} from "@/components/media-tools/types";
import { MentionTextarea } from "@/components/MentionTextarea";
import type {
  ChatMessage,
  ConversationDetailBundle,
  CustomerSharedMediaRecord,
  StaffOption,
} from "@/lib/inbox-server-data";
import {
  emphasizeMentions,
  extractNoteAttachments,
  formatDateTimeShort,
  formatResponseSpeed,
  stripRedundantPanelAttachmentLine,
  vaultItemToPreviewMedia,
} from "./inbox-helpers";

function humanizeEnum(raw?: string | null): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  return s
    .toLowerCase()
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function formatEscalationLevel(raw?: string | null): string {
  const upper = String(raw || "").trim().toUpperCase();
  if (upper === "P0") return "First Responder";
  if (upper === "P1") return "Escalation Backup";
  if (upper === "P2") return "Lead / Urgent";
  return humanizeEnum(raw);
}

export const RightDrawerOrdersTab = React.memo(function RightDrawerOrdersTab({
  detail,
  onAddOrder,
  onOpenTrackPopoverForOrder,
}: {
  detail: ConversationDetailBundle;
  onAddOrder: (order: {
    itemsSummary: string;
    quantity: number;
    totalAmountInr: number;
  }) => Promise<boolean | void>;
  onOpenTrackPopoverForOrder: (prefill: {
    orderId: string;
    itemsSummary: string;
  }) => void;
}) {
  const [newOrderItems, setNewOrderItems] = useState("");
  const [newOrderQty, setNewOrderQty] = useState(1);
  const [newOrderAmount, setNewOrderAmount] = useState("");
  const [saving, setSaving] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!newOrderItems.trim() || saving) return;
    setSaving(true);
    try {
      const ok = await onAddOrder({
        itemsSummary: newOrderItems,
        quantity: newOrderQty,
        totalAmountInr: Number(newOrderAmount || 0),
      });
      if (ok !== false) {
        setNewOrderItems("");
        setNewOrderQty(1);
        setNewOrderAmount("");
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      <form
        onSubmit={handleSubmit}
        className="p-3 rounded-lg bg-[#f8f9fa] border border-[#e9edef] space-y-2.5"
      >
        <div className="text-xs font-semibold text-neutral-800 flex items-center gap-1.5">
          <Plus className="w-3.5 h-3.5" />
          <span>Add New Order</span>
        </div>
        <input
          type="text"
          required
          aria-label="Items or machine model ordered"
          value={newOrderItems}
          onChange={(e) => setNewOrderItems(e.target.value)}
          placeholder="Items or machine model ordered"
          className="w-full rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-xs"
        />
        <div className="grid grid-cols-2 gap-2">
          <input
            type="number"
            min={1}
            aria-label="Order quantity"
            value={newOrderQty}
            onChange={(e) => setNewOrderQty(Number(e.target.value))}
            placeholder="Qty"
            className="w-full rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-xs"
          />
          <input
            type="number"
            min={0}
            aria-label="Total amount in rupees"
            value={newOrderAmount}
            onChange={(e) => setNewOrderAmount(e.target.value)}
            placeholder="Total ₹"
            className="w-full rounded-md border border-neutral-300 bg-white px-2.5 py-1.5 text-xs"
          />
        </div>
        <button
          type="submit"
          disabled={saving || !newOrderItems.trim()}
          className="cc-btn cc-btn-sm cc-btn-primary w-full justify-center cursor-pointer disabled:opacity-50"
        >
          {saving ? "Saving..." : "Save Order"}
        </button>
      </form>

      {detail.orders.length === 0 ? (
        <p className="text-xs text-neutral-500 text-center py-4">
          No orders recorded for this customer yet.
        </p>
      ) : (
        <div className="space-y-2.5">
          {detail.orders.map((o) => {
            const linkedTrack = (detail.orderTrackings || []).find(
              (t) => t.orderId.toUpperCase() === o.orderNumber.toUpperCase()
            );
            return (
              <div
                key={o.id}
                className="p-3 rounded-lg border border-neutral-200 space-y-1.5"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-mono font-semibold text-neutral-900">
                    {o.orderNumber}
                  </span>
                  <span className="text-xs font-semibold text-emerald-700">
                    ₹{o.totalAmountInr.toLocaleString("en-IN")}
                  </span>
                </div>
                <p className="text-xs text-neutral-700">{o.itemsSummary}</p>
                <div className="flex items-center justify-between text-[11px] text-neutral-500 pt-1">
                  <span>Qty: {o.quantity}</span>
                  <span className="px-1.5 py-0.5 rounded bg-neutral-100 text-neutral-700 font-medium">
                    {humanizeEnum(linkedTrack?.shipmentStatus || o.fulfillmentStatus)}
                  </span>
                </div>
                {linkedTrack && (
                  <div className="text-[11px] font-mono text-[#008069] truncate">
                    {linkedTrack.providerName}
                    {linkedTrack.awbNumber ? ` • AWB ${linkedTrack.awbNumber}` : ""}
                  </div>
                )}
                <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-neutral-100">
                  <a
                    href={`${TRACKING_PUBLIC_ORIGIN}/${encodeURIComponent(o.orderNumber)}`}
                    target="_blank"
                    rel="noreferrer"
                    className="text-[11px] font-mono text-neutral-600 hover:text-[#008069] truncate"
                  >
                    track.ccapl.cc/{o.orderNumber}
                  </a>
                  <button
                    type="button"
                    onClick={() =>
                      onOpenTrackPopoverForOrder({
                        orderId: o.orderNumber,
                        itemsSummary: o.itemsSummary,
                      })
                    }
                    className="cc-btn cc-btn-sm bg-[#e8f5f0] hover:bg-[#d8efe6] border border-emerald-200 text-[#008069] text-[11px] font-semibold cursor-pointer shrink-0"
                  >
                    <Truck className="w-3 h-3" />
                    <span>Track Button</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});

export const RightDrawerNotesTab = React.memo(function RightDrawerNotesTab({
  internalNotes,
  sharedMediaVault,
  staffList,
  summarizingChat,
  onGenerateSummary,
  onSaveQuickNote,
  onOpenPreview,
  onPhoneClick,
}: {
  internalNotes: ChatMessage[];
  sharedMediaVault?: CustomerSharedMediaRecord[];
  staffList: StaffOption[];
  summarizingChat: boolean;
  onGenerateSummary: () => void;
  onSaveQuickNote: (noteText: string) => Promise<boolean | void>;
  onOpenPreview?: (media: NormalizedMessageMedia) => void;
  onPhoneClick: (phone: string, rawDisplay: string) => void;
}) {
  const [quickNoteDraft, setQuickNoteDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const mentionPeople = useMemo(
    () =>
      staffList.map((s) => ({
        id: s.id,
        name: s.name,
        role: s.role,
      })),
    [staffList]
  );
  const reversedNotes = useMemo(
    () => [...internalNotes].reverse(),
    [internalNotes]
  );

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const text = quickNoteDraft.trim();
    if (!text || saving) return;
    setSaving(true);
    try {
      const ok = await onSaveQuickNote(text);
      if (ok !== false) {
        setQuickNoteDraft("");
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3.5">
      <div className="p-2.5 rounded-xl bg-emerald-50/60 border border-emerald-200/80 flex items-center justify-between gap-2">
        <div className="text-[11px] text-emerald-950 font-medium">
          Need a recap? Let ACRIO post a private summary note.
        </div>
        <button
          type="button"
          disabled={summarizingChat}
          onClick={onGenerateSummary}
          className="shrink-0 cc-btn cc-btn-sm cc-btn-primary cursor-pointer disabled:opacity-50"
        >
          <AiThinkingOrb
            state="weaving"
            size={20}
            theme="dark"
            paused={!summarizingChat}
            label="Generate ACRIO summary"
          />
          <span>{summarizingChat ? "Summarizing..." : "Generate Summary"}</span>
        </button>
      </div>

      <form
        onSubmit={handleSubmit}
        className="p-3 rounded-lg bg-[#fef9e7] border border-amber-200 space-y-2"
      >
        <div className="text-xs font-semibold text-amber-950 flex items-center gap-1.5">
          <Lock className="w-3.5 h-3.5 text-amber-700" />
          <span>Add Internal Team Note</span>
        </div>
        <MentionTextarea
          rows={2}
          placement="bottom"
          people={mentionPeople}
          value={quickNoteDraft}
          onChange={(v) => setQuickNoteDraft(v)}
          placeholder="Private note. Type @ to ping a teammate or ask @ACRIO a question..."
          className="w-full rounded-md border border-amber-300 bg-white px-2.5 py-1.5 text-xs"
        />
        <button
          type="submit"
          disabled={!quickNoteDraft.trim() || saving}
          className="w-full py-1.5 rounded-md bg-amber-600 hover:bg-amber-700 text-white text-xs font-medium cursor-pointer disabled:opacity-50"
        >
          {saving ? "Posting..." : "Post Internal Note"}
        </button>
      </form>

      {internalNotes.length === 0 ? (
        <p className="text-xs text-neutral-500 text-center py-4">
          No internal team notes yet on this chat.
        </p>
      ) : (
        <div className="space-y-2">
          {reversedNotes.map((n) => {
            const noteAtts = extractNoteAttachments(n, sharedMediaVault, internalNotes);
            const displayBody =
              noteAtts.length > 0 ? stripRedundantPanelAttachmentLine(n.body) : n.body;
            return (
              <div
                key={n.id}
                className="p-2.5 rounded-lg bg-[#fef3c7]/70 border border-amber-200 space-y-1.5"
              >
                <div className="flex items-center justify-between text-[11px] font-semibold text-amber-950">
                  <span>{n.senderName}</span>
                  <span className="font-normal text-amber-800">
                    {formatDateShortIst(n.createdAt)}
                  </span>
                </div>
                {displayBody.trim().length > 0 && (
                  <WhatsAppFormattedText
                    text={emphasizeMentions(displayBody, staffList)}
                    className="text-xs text-amber-950"
                    onPhoneClick={onPhoneClick}
                  />
                )}
                {noteAtts.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {noteAtts.map((att) =>
                      att.kind === "LOCATION" ? (
                        <a
                          key={att.id}
                          href={att.mapsUrl || "#"}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-amber-300 text-[11px] font-semibold text-[#008069]"
                        >
                          <MapPin className="w-3 h-3" />
                          <span className="truncate max-w-[160px]">{att.title}</span>
                        </a>
                      ) : (
                        <button
                          key={att.id}
                          type="button"
                          onClick={() => onOpenPreview?.(att.media)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white hover:bg-neutral-50 border border-amber-300 text-[11px] font-semibold text-amber-950 cursor-pointer"
                        >
                          {att.kind === "AUDIO" ? (
                            <FileAudio className="w-3 h-3 text-[#008069]" />
                          ) : att.kind === "IMAGE" ? (
                            <ImageIcon className="w-3 h-3 text-[#008069]" />
                          ) : att.kind === "VIDEO" ? (
                            <Video className="w-3 h-3 text-[#008069]" />
                          ) : (
                            <FileText className="w-3 h-3 text-[#008069]" />
                          )}
                          <span className="truncate max-w-[160px]">{att.media.fileName}</span>
                        </button>
                      )
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});

type MediaVaultFilter = "ALL" | "VISUAL" | "LOCATION" | "DOCUMENT" | "AUDIO";

export const RightDrawerMediaTab = React.memo(function RightDrawerMediaTab({
  items,
  customerPhone,
  onOpenPreview,
  onCopyToast,
  onAttachSelected,
}: {
  items: CustomerSharedMediaRecord[];
  customerPhone?: string;
  onOpenPreview: (media: NormalizedMessageMedia) => void;
  onCopyToast?: (msg: string) => void;
  onAttachSelected?: (atts: StagedComposerAttachment[]) => void;
}) {
  const [filter, setFilter] = useState<MediaVaultFilter>("ALL");
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const { visualCount, locationCount, docCount, audioCount, hasAttachable } =
    useMemo(() => {
      let vis = 0;
      let loc = 0;
      let doc = 0;
      let aud = 0;
      let attachable = false;
      for (const i of items) {
        if (i.itemKind === "IMAGE" || i.itemKind === "VIDEO") vis += 1;
        else if (i.itemKind === "LOCATION") loc += 1;
        else if (i.itemKind === "DOCUMENT") doc += 1;
        else if (i.itemKind === "AUDIO") aud += 1;
        if (i.itemKind !== "LOCATION" && i.mediaUrl) attachable = true;
      }
      return {
        visualCount: vis,
        locationCount: loc,
        docCount: doc,
        audioCount: aud,
        hasAttachable: attachable,
      };
    }, [items]);

  const visibleItems = useMemo(
    () =>
      items.filter((i) => {
        if (filter === "ALL") return true;
        if (filter === "VISUAL")
          return i.itemKind === "IMAGE" || i.itemKind === "VIDEO";
        return i.itemKind === filter;
      }),
    [items, filter]
  );

  const attachableSelected = useMemo(
    () =>
      items.filter(
        (i) =>
          selectedIdSet.has(i.id) &&
          i.itemKind !== "LOCATION" &&
          Boolean(i.mediaUrl)
      ),
    [items, selectedIdSet]
  );

  function toggleSelectedId(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div className="space-y-0.5 min-w-0">
          <h4 className="text-xs font-semibold text-neutral-900">
            Client Shared Media &amp; Uploaded Files ({items.length})
          </h4>
          {customerPhone && (
            <p className="text-[11px] text-neutral-500">
              Saved permanently for {customerPhone} across owner &amp; staff chats.
            </p>
          )}
        </div>
        {onAttachSelected && hasAttachable && (
          <button
            type="button"
            onClick={() => {
              if (selectMode) setSelectedIds([]);
              setSelectMode((v) => !v);
            }}
            className={`px-2 py-1 rounded-md text-[11px] font-semibold border cursor-pointer shrink-0 ${
              selectMode
                ? "bg-[#e7fce3] text-[#008069] border-[#00a884]"
                : "bg-white text-neutral-700 border-neutral-300 hover:bg-neutral-50"
            }`}
          >
            {selectMode ? "Done" : "Select Multiple"}
          </button>
        )}
      </div>

      {selectMode && attachableSelected.length > 0 && onAttachSelected && (
        <div className="p-2 rounded-lg bg-[#e7fce3] border border-[#00a884]/40 flex items-center justify-between gap-2 text-[11px]">
          <span className="font-semibold text-[#008069]">
            {attachableSelected.length} selected
          </span>
          <button
            type="button"
            onClick={() => {
              const atts = attachableSelected.map((it) => ({
                mediaId: it.localMediaId || undefined,
                waMediaId: it.waMediaId || undefined,
                mediaType: (it.itemKind === "VIDEO"
                  ? "VIDEO"
                  : it.itemKind === "AUDIO"
                  ? "AUDIO"
                  : it.itemKind === "DOCUMENT"
                  ? "DOCUMENT"
                  : "IMAGE") as "IMAGE" | "VIDEO" | "AUDIO" | "DOCUMENT",
                url: it.mediaUrl || "",
                fileName: it.title || "file",
                mimeType: it.mimeType || undefined,
              }));
              onAttachSelected(atts);
              setSelectedIds([]);
              setSelectMode(false);
            }}
            className="px-2.5 py-1 rounded bg-[#00a884] hover:bg-[#008f6f] text-white font-semibold cursor-pointer"
          >
            Attach to Chat ({attachableSelected.length})
          </button>
        </div>
      )}

      {items.length > 0 && (
        <div className="flex flex-wrap items-center gap-1">
          {(
            [
              { key: "ALL", label: `All (${items.length})` },
              { key: "VISUAL", label: `Photos/Video (${visualCount})`, count: visualCount },
              { key: "LOCATION", label: `Locations (${locationCount})`, count: locationCount },
              { key: "DOCUMENT", label: `Files (${docCount})`, count: docCount },
              { key: "AUDIO", label: `Voice (${audioCount})`, count: audioCount },
            ] as const
          )
            .filter((pill) => pill.key === "ALL" || pill.count > 0)
            .map((pill) => (
              <button
                key={pill.key}
                type="button"
                aria-pressed={filter === pill.key}
                onClick={() => setFilter(pill.key)}
                className={`cc-btn cc-btn-sm rounded-md text-[11px] font-medium cursor-pointer transition-colors ${
                  filter === pill.key
                    ? "bg-[#e7fce3] text-[#008069] border border-[#00a884]/40"
                    : "bg-neutral-100 text-neutral-600 hover:bg-neutral-200 border border-transparent"
                }`}
              >
                <span>{pill.label}</span>
              </button>
            ))}
        </div>
      )}

      {visibleItems.length === 0 ? (
        <p className="text-xs text-neutral-500 py-4 text-center">
          No locations, photos, PDFs, videos, or voice notes saved for this client yet.
        </p>
      ) : (
        <div className="space-y-2">
          {visibleItems.map((item) => {
            const previewMedia = vaultItemToPreviewMedia(item);
            const contextNote =
              item.caption || item.leadContext || "";
            const isSelectable =
              selectMode && item.itemKind !== "LOCATION" && Boolean(item.mediaUrl);
            const isChecked = selectedIdSet.has(item.id);
            return (
              <div
                key={item.id}
                onClick={() => {
                  if (isSelectable) toggleSelectedId(item.id);
                }}
                className={`p-2.5 rounded-lg border space-y-1.5 transition-colors ${
                  isSelectable ? "cursor-pointer" : ""
                } ${
                  isChecked
                    ? "border-[#00a884] bg-[#e7fce3]/60"
                    : "border-neutral-200 bg-neutral-50/70"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2 min-w-0 flex-1">
                    {isSelectable && (
                      <input
                        type="checkbox"
                        aria-label={`Select ${item.title}`}
                        checked={isChecked}
                        onChange={() => toggleSelectedId(item.id)}
                        onClick={(e) => e.stopPropagation()}
                        className="mt-1 accent-[#00a884] w-4 h-4 shrink-0 cursor-pointer"
                      />
                    )}
                    {item.itemKind === "IMAGE" && item.mediaUrl ? (
                      <button
                        type="button"
                        onClick={() => previewMedia && onOpenPreview(previewMedia)}
                        className="w-11 h-11 rounded border border-neutral-200 bg-white overflow-hidden shrink-0 cursor-pointer hover:ring-2 hover:ring-[#00a884]"
                        title="Open image preview"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={item.mediaUrl}
                          alt={item.title}
                          loading="lazy"
                          decoding="async"
                          className="w-full h-full object-cover"
                        />
                      </button>
                    ) : (
                      <div
                        className={`w-9 h-9 rounded border flex items-center justify-center shrink-0 ${
                          item.itemKind === "LOCATION"
                            ? "bg-emerald-50 border-emerald-200 text-[#008069]"
                            : "bg-white border-neutral-200 text-[#008069]"
                        }`}
                      >
                        {item.itemKind === "LOCATION" ? (
                          <MapPin className="w-4 h-4" />
                        ) : item.itemKind === "IMAGE" ? (
                          <ImageIcon className="w-4 h-4" />
                        ) : item.itemKind === "VIDEO" ? (
                          <Video className="w-4 h-4" />
                        ) : item.itemKind === "AUDIO" ? (
                          <FileAudio className="w-4 h-4" />
                        ) : (
                          <FileText className="w-4 h-4" />
                        )}
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-neutral-900 truncate">
                        {item.title}
                      </div>
                      <div className="text-[11px] text-neutral-500 flex flex-wrap items-center gap-1">
                        <span className="font-medium text-[#008069]">
                          {item.sourceLabel}
                        </span>
                        <span>• {formatDateShortIst(item.createdAt)}</span>
                      </div>
                      {item.itemKind === "LOCATION" && item.locationAddress && (
                        <div className="text-[11px] text-neutral-600 mt-0.5 line-clamp-2">
                          {item.locationAddress}
                        </div>
                      )}
                      {item.itemKind === "LOCATION" &&
                        item.latitude !== null &&
                        item.longitude !== null && (
                          <div className="text-[11px] font-mono text-neutral-600">
                            {item.latitude.toFixed(5)}, {item.longitude.toFixed(5)}
                          </div>
                        )}
                    </div>
                  </div>

                  {item.itemKind === "LOCATION" ? (
                    <div className="flex items-center gap-1 shrink-0">
                      {item.mapsUrl && (
                        <a
                          href={item.mapsUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white border border-emerald-300 hover:bg-emerald-50 text-[11px] font-semibold text-[#008069]"
                        >
                          <span>Maps</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                      {item.mapsUrl && (
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard?.writeText(item.mapsUrl);
                            onCopyToast?.("Copied Google Maps link.");
                          }}
                          title="Copy location link"
                          aria-label="Copy location link"
                          className="min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 p-1.5 rounded bg-white border border-neutral-300 hover:bg-neutral-100 text-neutral-600 inline-flex items-center justify-center cursor-pointer"
                        >
                          <Copy className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="flex items-center gap-1 shrink-0">
                      {previewMedia && (
                        <button
                          type="button"
                          onClick={() => onOpenPreview(previewMedia)}
                          className="px-2 py-1 rounded bg-white border border-neutral-300 hover:bg-neutral-100 text-[11px] font-semibold text-neutral-800 cursor-pointer"
                        >
                          Open
                        </button>
                      )}
                      {item.downloadUrl && (
                        <a
                          href={item.downloadUrl}
                          download={item.title}
                          target="_blank"
                          rel="noreferrer"
                          title="Download file"
                          aria-label={`Download ${item.title}`}
                          className="min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 p-1.5 rounded bg-white border border-neutral-300 hover:bg-neutral-100 text-neutral-600 inline-flex items-center justify-center"
                        >
                          <Download className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  )}
                </div>

                {contextNote && (
                  <div className="text-[11px] text-neutral-700 bg-white rounded px-2 py-1 border border-neutral-200/80 line-clamp-3">
                    {contextNote}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
});

export const RightDrawerHistoryTab = React.memo(function RightDrawerHistoryTab({
  detail,
}: {
  detail: ConversationDetailBundle;
}) {
  const activeConv = detail.conversation;
  const assignments = detail.assignments || [];

  return (
    <div className="space-y-4">
      <div>
        <div className="flex items-center justify-between mb-2">
          <h4 className="text-xs font-semibold text-neutral-800">
            Assignment &amp; First-Response Log
          </h4>
          <Link
            href="/dashboard/analytics"
            className="text-[11px] font-medium text-[#008069] hover:underline"
          >
            Full Analytics
          </Link>
        </div>
        {assignments.length === 0 ? (
          <p className="text-xs text-neutral-500">No assignments logged yet.</p>
        ) : (
          <div className="space-y-2">
            {assignments.map((asg) => {
              const isSys = asg.toStaffId === "ACRIO";
              return (
                <div
                  key={asg.id}
                  className="p-2.5 rounded-lg bg-neutral-50 border border-neutral-200 space-y-1.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-neutral-900 truncate">
                      {isSys
                        ? "Auto-reply (ACRIO)"
                        : `${asg.toStaffName} (${formatEscalationLevel(asg.escalationLevel)})`}
                    </span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[11px] font-semibold ${
                        asg.firstResponseAt
                          ? "bg-emerald-100 text-emerald-800"
                          : asg.outcome === "ESCALATED"
                          ? "bg-red-100 text-red-800"
                          : asg.outcome === "ACTIVE"
                          ? "bg-amber-100 text-amber-900"
                          : "bg-neutral-200 text-neutral-700"
                      }`}
                    >
                      {asg.firstResponseAt
                        ? `Replied in ${formatResponseSpeed(
                            asg.firstResponseSeconds
                          )}`
                        : humanizeEnum(asg.outcome)}
                    </span>
                  </div>
                  <div className="text-[11px] text-neutral-600 space-y-0.5">
                    <div>
                      <span className="text-neutral-500">Team:</span>{" "}
                      {asg.toTeamName} • by {asg.assignedByName}
                    </div>
                    <div>
                      <span className="text-neutral-500">Assigned:</span>{" "}
                      <strong>{formatDateTimeShort(asg.assignedAt)}</strong>
                    </div>
                    <div>
                      <span className="text-neutral-500">First response:</span>{" "}
                      {asg.firstResponseAt ? (
                        <strong className="text-emerald-800">
                          {formatDateTimeShort(asg.firstResponseAt)} (
                          {formatResponseSpeed(asg.firstResponseSeconds)})
                        </strong>
                      ) : asg.outcome === "ACTIVE" ? (
                        <span className="text-neutral-600">Not replied yet</span>
                      ) : (
                        <span>None before {humanizeEnum(asg.outcome).toLowerCase()}</span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div>
        <h4 className="text-xs font-semibold text-neutral-700 mb-2">
          Past WhatsApp Interactions
        </h4>
        {detail.relations.length === 0 ? (
          <p className="text-xs text-neutral-500">No earlier closed interactions.</p>
        ) : (
          <div className="space-y-2">
            {detail.relations.map((r) => (
              <div
                key={r.id}
                className="p-2.5 rounded-md bg-neutral-50 border border-neutral-200 space-y-1"
              >
                <div className="flex items-center justify-between text-[11px] text-neutral-500">
                  <span className="font-medium text-neutral-800">
                    {humanizeEnum(r.relationType)}
                  </span>
                  <span>{formatDateIst(r.occurredAt)}</span>
                </div>
                <p className="text-xs text-neutral-700">{r.summary}</p>
              </div>
            ))}
          </div>
        )}
      </div>

      <div>
        <h4 className="text-xs font-semibold text-neutral-700 mb-2 flex items-center justify-between">
          <span>Website Enquiries (CC &amp; CE53)</span>
          <ExternalLink className="w-3 h-3 text-neutral-500" />
        </h4>
        {detail.websiteEnquiries.length === 0 ? (
          <p className="text-xs text-neutral-500">
            No matching website form submissions for this phone/email.
          </p>
        ) : (
          <div className="space-y-2">
            {detail.websiteEnquiries.map((eq) => (
              <div
                key={eq.id}
                className="p-2.5 rounded-md bg-blue-50/50 border border-blue-200 space-y-1"
              >
                <div className="flex items-center justify-between text-[11px] text-blue-800 font-medium">
                  <span>{eq.source}</span>
                  <span>{formatDateIst(eq.createdAt)}</span>
                </div>
                <p className="text-xs text-neutral-800">{eq.message}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
});
