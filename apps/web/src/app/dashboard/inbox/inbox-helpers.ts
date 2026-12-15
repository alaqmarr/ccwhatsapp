import {
  formatDateTimeShortIst,
  formatThreadTimeIst,
  TRACKING_PUBLIC_ORIGIN,
} from "@cc/ui";
import {
  extractMessageMedia,
  inferKindFromMeta,
  type MediaAttachmentKind,
  type NormalizedMessageMedia,
  type StagedComposerAttachment,
} from "@/components/media-tools/types";
import type {
  ChatMessage,
  CustomerSharedMediaRecord,
  QuotedMessageRef,
  StaffOption,
  TeamMemberPhotoEntry,
} from "@/lib/inbox-server-data";

/** Toast text after saving a note: says who was pinged and whether ACRIO is answering. */
export function describeNoteResult(data: {
  mentioned?: { id: string; name: string }[];
  askedAcrio?: boolean;
  accidentalReplyDetected?: boolean;
}): string {
  if (data?.accidentalReplyDetected) {
    return "Heads up: Saved as an Internal Note, not a WhatsApp reply! Click 'Send in Chat' on the note to send it to the customer.";
  }
  const parts = ["Internal note saved."];
  const names = (data?.mentioned || []).map((m) => m.name);
  if (names.length > 0) parts.push(`Pinged ${names.join(", ")}.`);
  if (data?.askedAcrio) parts.push("ACRIO will answer in a private note shortly.");
  return parts.join(" ");
}

/** Builds a merged corrected customer quote when a short note ("sorry 3mm thickness") corrects a quoted outbound message. */
export function buildClientMergedCorrection(noteText: string, refBody: string): string | null {
  const cleanNote = String(noteText || "").trim();
  const cleanRef = String(refBody || "").trim();
  if (!cleanNote || !cleanRef || cleanNote.toLowerCase() === cleanRef.toLowerCase()) return null;

  const noteDim = cleanNote.match(/\b(\d+(?:\.\d+)?\s*(?:mm|cm|inch|inches|in|ft))(?:\s*(thickness|thick))?\b/i);
  const refDim = cleanRef.match(/\b(\d+(?:\.\d+)?\s*(?:mm|cm|inch|inches|in|ft))(?:\s*(thickness|thick))?\b/i);
  if (
    noteDim &&
    refDim &&
    noteDim[1].replace(/\s+/g, "").toLowerCase() !== refDim[1].replace(/\s+/g, "").toLowerCase()
  ) {
    const newDim = noteDim[2]
      ? `${noteDim[1]} ${noteDim[2]}`
      : refDim[2]
      ? `${noteDim[1]} ${refDim[2]}`
      : noteDim[1];
    const replaced = cleanRef.replace(refDim[0], newDim).replace(/[,;\s]+$/, "");
    return /^sorry\b/i.test(cleanNote) && !/^sorry\b/i.test(replaced)
      ? `Sorry, ${replaced}`
      : replaced;
  }
  return null;
}

/** True when the text explicitly tags @ACRIO or a teammate by full name or first name. */
export function hasTeamMention(text: string, people: { name: string }[]): boolean {
  const names = new Set<string>(["ACRIO"]);
  for (const p of people) {
    const clean = String(p.name || "").trim();
    if (!clean) continue;
    names.add(clean);
    const first = clean.split(/\s+/)[0] || "";
    if (first.length >= 2) names.add(first);
  }
  return Array.from(names).some((name) => {
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[\\s(])@${esc}(?![A-Za-z0-9_])`, "i").test(text);
  });
}

/**
 * True ONLY when the user explicitly tags @ACRIO or an active teammate by name.
 * Bare "@", prices like "@315/-", handles, or emails stay in WhatsApp Reply mode for the client.
 */
export function shouldRouteTextAsInternalNote(
  text: string,
  people: { name: string }[]
): boolean {
  return hasTeamMention(text, people);
}

/** Makes @ACRIO and @Teammate names bold inside note text. */
export function emphasizeMentions(text: string, people: { name: string }[]): string {
  let out = text;
  const names = ["ACRIO", ...people.map((p) => p.name)].sort((a, b) => b.length - a.length);
  for (const name of names) {
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(
      new RegExp(`(^|[\\s(])@${esc}(?![A-Za-z0-9_])`, "gi"),
      (_m, lead) => `${lead}*@${name}*`
    );
  }
  return out;
}

export interface MessageCtaButton {
  label: string;
  url: string;
  footerText?: string | null;
  orderId?: string | null;
  providerName?: string | null;
  awbNumber?: string | null;
}

export function extractCtaButton(m: ChatMessage): MessageCtaButton | null {
  const raw = m.metadata?.ctaButton;
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const label = String(obj.label || "").trim();
  const url = String(obj.url || "").trim();
  if (!label || !url) return null;
  return {
    label,
    url,
    footerText: obj.footerText ? String(obj.footerText) : null,
    orderId: obj.orderId ? String(obj.orderId) : null,
    providerName: obj.providerName ? String(obj.providerName) : null,
    awbNumber: obj.awbNumber ? String(obj.awbNumber) : null,
  };
}

export interface MessageLocationPin {
  latitude: number;
  longitude: number;
  name: string;
  address: string;
  mapsUrl: string;
}

export function extractLocationPin(m: ChatMessage): MessageLocationPin | null {
  const raw = m.metadata?.locationPin;
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const lat = Number(obj.latitude);
  const lng = Number(obj.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return {
    latitude: lat,
    longitude: lng,
    name: String(obj.name || "Classic Concepts Acrylic Private Limited").trim(),
    address: String(obj.address || "").trim(),
    mapsUrl: String(obj.mapsUrl || `https://maps.google.com/?q=${lat},${lng}`).trim(),
  };
}

export function extractQuotedReply(
  m: ChatMessage,
  allMessages?: ChatMessage[],
  messagesById?: ReadonlyMap<string, ChatMessage>
): QuotedMessageRef | null {
  const raw = m.metadata?.replyTo;
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const messageId = obj.messageId ? String(obj.messageId) : null;
  const waMessageId = obj.waMessageId ? String(obj.waMessageId) : null;
  const body = String(obj.body || "").trim();

  const rawType = String(obj.mediaType || "").trim().toUpperCase();
  let mediaType: QuotedMessageRef["mediaType"] =
    rawType === "IMAGE" ||
    rawType === "VIDEO" ||
    rawType === "AUDIO" ||
    rawType === "DOCUMENT"
      ? (rawType as QuotedMessageRef["mediaType"])
      : null;
  let mediaUrl = obj.mediaUrl ? String(obj.mediaUrl).trim() : null;
  let fileName = obj.fileName ? String(obj.fileName).trim() : null;
  let mimeType = obj.mimeType ? String(obj.mimeType).trim() : null;

  if (!mediaUrl && (messagesById || (allMessages && allMessages.length > 0))) {
    const orig =
      (messagesById &&
        ((messageId && messagesById.get(messageId)) ||
          (waMessageId && messagesById.get(waMessageId)))) ||
      (allMessages
        ? allMessages.find(
            (cand) =>
              (messageId && cand.id === messageId) ||
              (waMessageId && cand.waMessageId && cand.waMessageId === waMessageId)
          )
        : undefined);
    if (orig) {
      const origMedia = extractMessageMedia(orig);
      if (origMedia) {
        mediaType = mediaType || origMedia.mediaType;
        mediaUrl = origMedia.url;
        fileName = fileName || origMedia.fileName;
        mimeType = mimeType || origMedia.mimeType;
      }
    }
  }

  if (!body && !mediaUrl && !mediaType) return null;

  return {
    messageId,
    waMessageId,
    senderName: String(obj.senderName || "Message"),
    senderType: obj.senderType ? String(obj.senderType) : "",
    direction: obj.direction ? String(obj.direction) : "",
    body,
    mediaType,
    mediaUrl,
    fileName,
    mimeType,
  };
}

export function formatShortThreadTime(iso: string, serverNowMs?: number): string {
  return formatThreadTimeIst(iso, serverNowMs);
}

export function formatWindowCountdown(
  expiresIso: string | null,
  nowMs: number
): {
  open: boolean;
  label: string;
  remainingMinutes: number | null;
  shortLabel: string;
} {
  if (!expiresIso) {
    return {
      open: false,
      label: "Chat window expired",
      remainingMinutes: null,
      shortLabel: "",
    };
  }
  const diffMs = new Date(expiresIso).getTime() - nowMs;
  if (Number.isNaN(diffMs) || diffMs <= 0) {
    return {
      open: false,
      label: "Chat window expired",
      remainingMinutes: null,
      shortLabel: "",
    };
  }
  const totalMinutes = Math.max(1, Math.floor(diffMs / 60000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  const timeText =
    hours > 0
      ? minutes > 0
        ? `${hours}h ${minutes}m`
        : `${hours}h`
      : `${totalMinutes}m`;
  return {
    open: true,
    label: `Chat window expires in ${timeText}`,
    remainingMinutes: totalMinutes,
    shortLabel: timeText,
  };
}

export function formatWaitingDuration(
  waitingSinceIso: string | null,
  nowMs: number
): { minutes: number; text: string } | null {
  if (!waitingSinceIso) return null;
  const start = new Date(waitingSinceIso).getTime();
  if (Number.isNaN(start)) return null;
  const elapsedSec = Math.max(0, Math.floor((nowMs - start) / 1000));
  const mins = Math.floor(elapsedSec / 60);
  const secs = elapsedSec % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    const remMins = mins % 60;
    return { minutes: mins, text: `${hrs}h ${remMins}m` };
  }
  if (mins > 0) {
    return { minutes: mins, text: `${mins}m ${secs}s` };
  }
  return { minutes: 0, text: `${secs}s` };
}

export function formatResponseSpeed(seconds: number | null): string | null {
  if (seconds === null || seconds === undefined) return null;
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return s > 0 ? `${m}m ${s}s` : `${m}m`;
}

export function formatDateTimeShort(iso: string | null | undefined): string {
  return formatDateTimeShortIst(iso);
}

export const CANNED_QUICK_REPLIES = [
  {
    cmd: "/welcome",
    title: "Warm Welcome",
    body: "Hello! Thank you for reaching out to Classic Concepts. Please share the product, size, and quantity you need so we can send pricing right away.",
  },
  {
    cmd: "/podiums",
    title: "Acrylic Podiums Info",
    body: "We make clear, frosted, and LED-lit acrylic podiums in standard and custom heights, with logo engraving and safe wooden crate shipping across India. How many podiums do you need?",
  },
  {
    cmd: "/awards",
    title: "Awards & Mementos",
    body: "We make custom acrylic awards, plaques, and corporate mementos with UV printing or laser engraving. Share your event date, quantity, and logo to get design options.",
  },
  {
    cmd: "/machines",
    title: "Classic Edge 53 Machines",
    body: "We supply Classic Edge 53 diamond polishing machines, flame polishers, acrylic benders, and genuine diamond tools across India. Which sheet thickness and daily volume are you working with?",
  },
  {
    cmd: "/custom",
    title: "Custom Size Quote",
    body: "Sure, we make custom sizes and thicknesses in our Hyderabad workshop. Please share the length x width x height, thickness (mm), and quantity needed.",
  },
  {
    cmd: "/track",
    title: "Order Tracking Portal",
    body: `You can check live dispatch and courier tracking anytime at ${TRACKING_PUBLIC_ORIGIN}. You can also reply here with your order number and I will pull the latest update.`,
  },
  {
    cmd: "/gst",
    title: "GST Billing & Dispatch",
    body: "Yes, we provide a full GST tax invoice on all orders. Kindly share your company GSTIN, billing address, and delivery pincode to prepare the proforma invoice.",
  },
] as const;

export function getInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "CC";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

export type ResolvedNoteAttachment =
  | {
      id: string;
      kind: MediaAttachmentKind;
      media: NormalizedMessageMedia;
      staged: StagedComposerAttachment;
      caption?: string;
    }
  | {
      id: string;
      kind: "LOCATION";
      title: string;
      address: string;
      latitude: number | null;
      longitude: number | null;
      mapsUrl: string;
      caption?: string;
    };

export function isSystemIntakeNote(m: ChatMessage): boolean {
  const meta = (m.metadata || {}) as Record<string, unknown>;
  if (
    Boolean(
      meta.callQueueId ||
        meta.isLeadIntakeNote ||
        meta.isSystemStatusNote ||
        meta.assignmentConfirmedByStaffId
    )
  ) {
    return true;
  }
  const body = String(m.body || "").trim();
  return /^(?:\*?Call \/ External Query Intake\b|.+?\b(?:assigned this lead to|confirmed assignment via WhatsApp|accepted and claimed this chat first via WhatsApp|shared a lead update with)\b)/i.test(
    body
  );
}

export function stripRedundantPanelAttachmentLine(text: string): string {
  return String(text || "")
    .replace(
      /(?:^|\n)\s*(?:\([^)]*(?:Attachments saved to Client Panel|Shared items saved to Client Panel|Attached directly below)[^)]*\)|(?:Attachments saved to Client Panel|Shared items saved to Client Panel|Attached directly below)[^\n]*)/gi,
      ""
    )
    .trim();
}

export function normalizeTranslationTextKey(text: string): string {
  return String(text || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function normalizeUrlDedupKey(url: string): string {
  const clean = url.trim();
  if (!clean) return "";
  return clean.startsWith("/api/media/") ? clean.split("?")[0] : clean;
}

function buildDownloadUrlForMedia(url: string, fileName: string): string {
  if (url.startsWith("/api/media/")) {
    return `${url}${url.includes("?") ? "&" : "?"}download=1&filename=${encodeURIComponent(fileName)}`;
  }
  return url;
}

export function extractNoteAttachments(
  m: ChatMessage,
  sharedMediaVault?: CustomerSharedMediaRecord[],
  allMessages?: ChatMessage[]
): ResolvedNoteAttachment[] {
  const results: ResolvedNoteAttachment[] = [];
  const seenKeys = new Set<string>();

  const pushUniqueMedia = (
    id: string,
    media: NormalizedMessageMedia,
    staged: StagedComposerAttachment,
    caption?: string
  ) => {
    const key =
      (staged.waMediaId ? `wa:${staged.waMediaId}` : "") ||
      (staged.mediaId ? `id:${staged.mediaId}` : "") ||
      `url:${normalizeUrlDedupKey(media.url)}`;
    if (!media.url || seenKeys.has(key)) return;
    seenKeys.add(key);
    results.push({
      id,
      kind: media.mediaType,
      media,
      staged,
      caption: caption?.trim() || undefined,
    });
  };

  const pushUniqueLocation = (
    id: string,
    loc: {
      title: string;
      address: string;
      latitude: number | null;
      longitude: number | null;
      mapsUrl: string;
      caption?: string;
    }
  ) => {
    const key = loc.mapsUrl
      ? `map:${loc.mapsUrl}`
      : `coord:${loc.latitude ?? ""},${loc.longitude ?? ""}:${loc.title}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    results.push({
      id,
      kind: "LOCATION",
      title: loc.title || "Shared Location",
      address: loc.address || "",
      latitude: loc.latitude,
      longitude: loc.longitude,
      mapsUrl:
        loc.mapsUrl ||
        (loc.latitude !== null && loc.longitude !== null
          ? `https://maps.google.com/?q=${loc.latitude},${loc.longitude}`
          : ""),
      caption: loc.caption?.trim() || undefined,
    });
  };

  const meta = (m.metadata || {}) as Record<string, unknown>;
  const rawAttList = Array.isArray(meta.attachments) ? meta.attachments : [];
  rawAttList.forEach((raw, idx) => {
    if (!raw || typeof raw !== "object") return;
    const obj = raw as Record<string, unknown>;
    const rawKind = String(obj.kind || obj.itemKind || obj.mediaType || "").toUpperCase();
    if (rawKind === "LOCATION") {
      const lat =
        obj.latitude !== undefined && obj.latitude !== null && Number.isFinite(Number(obj.latitude))
          ? Number(obj.latitude)
          : null;
      const lng =
        obj.longitude !== undefined && obj.longitude !== null && Number.isFinite(Number(obj.longitude))
          ? Number(obj.longitude)
          : null;
      const mapsUrl = String(obj.mapsUrl || "").trim();
      if (!mapsUrl && (lat === null || lng === null)) return;
      pushUniqueLocation(`${m.id}_att_${idx}`, {
        title: String(obj.title || "Shared Location").trim(),
        address: String(obj.address || obj.locationAddress || "").trim(),
        latitude: lat,
        longitude: lng,
        mapsUrl,
        caption: obj.caption ? String(obj.caption) : undefined,
      });
      return;
    }

    const mediaId = obj.mediaId ? String(obj.mediaId).trim() : undefined;
    const waMediaId = obj.waMediaId ? String(obj.waMediaId).trim() : undefined;
    const url = String(
      obj.url ||
        obj.mediaUrl ||
        (mediaId ? `/api/media/${encodeURIComponent(mediaId)}` : "") ||
        (waMediaId ? `/api/media/${encodeURIComponent(waMediaId)}` : "")
    ).trim();
    if (!url) return;

    const fileName = String(
      obj.fileName ||
        obj.filename ||
        obj.title ||
        url.split("/").pop()?.split("?")[0] ||
        "attachment"
    ).trim();
    const mimeType = String(obj.mimeType || "").trim();
    const mediaType = inferKindFromMeta(rawKind, mimeType, url, fileName);
    const sizeBytes =
      typeof obj.sizeBytes === "number" && obj.sizeBytes > 0 ? obj.sizeBytes : null;

    pushUniqueMedia(
      `${m.id}_att_${idx}`,
      {
        mediaType,
        url,
        downloadUrl: buildDownloadUrlForMedia(url, fileName),
        fileName,
        mimeType,
        sizeBytes,
        productName: null,
        variantName: null,
      },
      {
        mediaId,
        waMediaId,
        mediaType,
        url,
        fileName,
        mimeType: mimeType || undefined,
        sizeBytes: sizeBytes || undefined,
      },
      obj.caption ? String(obj.caption) : undefined
    );
  });

  const singleMedia = extractMessageMedia(m);
  if (singleMedia) {
    const extractedId = singleMedia.url.startsWith("/api/media/")
      ? decodeURIComponent(singleMedia.url.replace("/api/media/", "").split("?")[0])
      : undefined;
    pushUniqueMedia(`${m.id}_single`, singleMedia, {
      mediaId: extractedId,
      waMediaId: extractedId,
      mediaType: singleMedia.mediaType,
      url: singleMedia.url,
      fileName: singleMedia.fileName,
      mimeType: singleMedia.mimeType || undefined,
      sizeBytes: singleMedia.sizeBytes || undefined,
    });
  }

  // Retroactive resolution for existing intake notes whose attachments live in sharedMediaVault
  const mentionsSavedPanel = /(?:Attachments saved to Client Panel|Shared items saved to Client Panel)/i.test(
    String(m.body || "")
  );
  if (
    results.length === 0 &&
    sharedMediaVault &&
    sharedMediaVault.length > 0 &&
    (isSystemIntakeNote(m) || mentionsSavedPanel)
  ) {
    const noteMs = new Date(m.createdAt).getTime();
    const intakeNotes = (allMessages || []).filter(
      (msg) =>
        (msg.direction === "INTERNAL" || msg.messageType === "INTERNAL_NOTE") &&
        (isSystemIntakeNote(msg) ||
          /(?:Attachments saved to Client Panel|Shared items saved to Client Panel)/i.test(
            String(msg.body || "")
          ))
    );
    const candidates = sharedMediaVault.filter((v) => v.sourceType === "OWNER_FORWARD");
    const pool =
      candidates.length > 0
        ? candidates
        : sharedMediaVault.filter((v) => {
            const vMs = new Date(v.createdAt).getTime();
            return Number.isFinite(noteMs) && Number.isFinite(vMs) && Math.abs(vMs - noteMs) <= 10 * 60 * 1000;
          });

    for (const v of pool) {
      const vMs = new Date(v.createdAt).getTime();
      if (intakeNotes.length > 1 && Number.isFinite(vMs) && Number.isFinite(noteMs)) {
        let closestId = m.id;
        let closestDiff = Math.abs(vMs - noteMs);
        for (const other of intakeNotes) {
          const oMs = new Date(other.createdAt).getTime();
          if (!Number.isFinite(oMs)) continue;
          const diff = Math.abs(vMs - oMs);
          if (diff < closestDiff) {
            closestDiff = diff;
            closestId = other.id;
          }
        }
        if (closestId !== m.id) continue;
        if (closestDiff > 2 * 60 * 60 * 1000) continue;
      }

      if (v.itemKind === "LOCATION") {
        pushUniqueLocation(`${m.id}_vault_${v.id}`, {
          title: v.title || "Shared Location",
          address: v.locationAddress || "",
          latitude: v.latitude,
          longitude: v.longitude,
          mapsUrl: v.mapsUrl || "",
          caption: v.caption || "",
        });
      } else {
        const preview = vaultItemToPreviewMedia(v);
        if (preview) {
          pushUniqueMedia(
            `${m.id}_vault_${v.id}`,
            preview,
            {
              mediaId: v.localMediaId || undefined,
              waMediaId: v.waMediaId || undefined,
              mediaType: preview.mediaType,
              url: preview.url,
              fileName: preview.fileName,
              mimeType: preview.mimeType || undefined,
              sizeBytes: preview.sizeBytes || undefined,
            },
            v.caption || ""
          );
        }
      }
    }
  }

  return results;
}

export function vaultItemToPreviewMedia(
  item: CustomerSharedMediaRecord
): NormalizedMessageMedia | null {
  if (item.itemKind === "LOCATION" || !item.mediaUrl) return null;
  return {
    mediaType: item.itemKind,
    url: item.mediaUrl,
    downloadUrl: item.downloadUrl || item.mediaUrl,
    fileName: item.title || item.itemKind.toLowerCase(),
    mimeType: item.mimeType || "",
    sizeBytes: item.fileSizeBytes ?? null,
    productName: null,
    variantName: null,
  };
}

export function mergeChatAndVaultSharedMedia(
  messages: ChatMessage[],
  vaultItems: CustomerSharedMediaRecord[] | undefined,
  customerPhone: string
): CustomerSharedMediaRecord[] {
  const byKey = new Map<string, CustomerSharedMediaRecord>();
  const dedupKey = (rec: CustomerSharedMediaRecord) => {
    if (rec.waMediaId) return `wa:${rec.waMediaId}`;
    if (rec.localMediaId) return `loc:${rec.localMediaId}`;
    if (rec.mediaUrl && rec.mediaUrl.startsWith("/api/media/")) {
      return `url:${rec.mediaUrl.split("?")[0]}`;
    }
    if (rec.itemKind === "LOCATION" && rec.mapsUrl) return `map:${rec.mapsUrl}`;
    if (rec.messageId) return `msg:${rec.messageId}:${rec.itemKind}`;
    return `id:${rec.id}`;
  };

  for (const v of vaultItems || []) {
    byKey.set(dedupKey(v), v);
  }

  for (const m of messages) {
    if (m.messageType === "INTERNAL_NOTE") continue;
    const isOutbound = m.direction === "OUTBOUND";
    const sourceType = isOutbound ? "STAFF_SHARED" : "CLIENT_DIRECT";
    const sourceLabel = isOutbound
      ? `Sent by ${m.senderName || "Staff"}`
      : `Sent by ${m.senderName || "Client"}`;

    const med = extractMessageMedia(m);
    if (med) {
      const extractedId = med.url.startsWith("/api/media/")
        ? decodeURIComponent(med.url.replace("/api/media/", "").split("?")[0])
        : null;
      const rec: CustomerSharedMediaRecord = {
        id: `live_med_${m.id}`,
        customerPhone,
        conversationId: null,
        messageId: m.id,
        waMediaId: extractedId,
        localMediaId: extractedId,
        mediaUrl: med.url,
        downloadUrl: med.downloadUrl,
        itemKind: med.mediaType,
        title: med.fileName,
        caption: /^\[(?:image|video|document|audio|voice note)\]$/i.test(m.body.trim())
          ? ""
          : m.body.trim(),
        mimeType: med.mimeType,
        fileSizeBytes: med.sizeBytes,
        latitude: null,
        longitude: null,
        locationAddress: "",
        mapsUrl: "",
        sourceType,
        sourceLabel,
        receivedViaPhone: "",
        receivedViaName: m.senderName || "",
        assignedStaffId: null,
        assignedStaffName: null,
        leadContext: "",
        createdAt: m.createdAt,
      };
      const k = dedupKey(rec);
      if (!byKey.has(k)) byKey.set(k, rec);
    }

    const pin = extractLocationPin(m);
    if (pin) {
      const rec: CustomerSharedMediaRecord = {
        id: `live_loc_${m.id}`,
        customerPhone,
        conversationId: null,
        messageId: m.id,
        waMediaId: null,
        localMediaId: null,
        mediaUrl: null,
        downloadUrl: null,
        itemKind: "LOCATION",
        title: pin.name,
        caption: pin.address,
        mimeType: "",
        fileSizeBytes: null,
        latitude: pin.latitude,
        longitude: pin.longitude,
        locationAddress: pin.address,
        mapsUrl: pin.mapsUrl,
        sourceType,
        sourceLabel,
        receivedViaPhone: "",
        receivedViaName: m.senderName || "",
        assignedStaffId: null,
        assignedStaffName: null,
        leadContext: "",
        createdAt: m.createdAt,
      };
      const k = dedupKey(rec);
      if (!byKey.has(k)) byKey.set(k, rec);
    }
  }

  return Array.from(byKey.values()).sort((a, b) =>
    b.createdAt.localeCompare(a.createdAt)
  );
}

export interface MessageAiTranslationData {
  sourceLanguage: string;
  sourceLanguageCode: string;
  englishText: string;
  translatedAt?: string;
  direction?: "INBOUND_TO_EN" | "OUTBOUND_NATIVE";
}

export interface CustomerDetectedLanguage {
  languageCode: string;
  languageName: string;
  script: "NATIVE" | "ROMANIZED" | "ENGLISH";
}

export const SUPPORTED_INBOX_LANGUAGES: Array<{
  code: string;
  name: string;
  nativeLabel: string;
  script: "NATIVE" | "ROMANIZED" | "ENGLISH";
}> = [
  { code: "en", name: "English", nativeLabel: "English", script: "ENGLISH" },
  { code: "hi", name: "Hindi", nativeLabel: "हिन्दी", script: "NATIVE" },
  { code: "mr", name: "Marathi", nativeLabel: "मराठी", script: "NATIVE" },
  { code: "te", name: "Telugu", nativeLabel: "తెలుగు", script: "NATIVE" },
  { code: "ta", name: "Tamil", nativeLabel: "தமிழ்", script: "NATIVE" },
  { code: "kn", name: "Kannada", nativeLabel: "ಕನ್ನಡ", script: "NATIVE" },
  { code: "ml", name: "Malayalam", nativeLabel: "മലയാളം", script: "NATIVE" },
  { code: "gu", name: "Gujarati", nativeLabel: "ગુજરાતી", script: "NATIVE" },
  { code: "bn", name: "Bengali", nativeLabel: "বাংলা", script: "NATIVE" },
  { code: "pa", name: "Punjabi", nativeLabel: "ਪੰਜਾਬੀ", script: "NATIVE" },
  { code: "or", name: "Odia", nativeLabel: "ଓଡ଼ିଆ", script: "NATIVE" },
  { code: "as", name: "Assamese", nativeLabel: "অসমীয়া", script: "NATIVE" },
  { code: "ur", name: "Urdu", nativeLabel: "اردو", script: "NATIVE" },
  { code: "ne", name: "Nepali", nativeLabel: "नेपाली", script: "NATIVE" },
  { code: "si", name: "Sinhala", nativeLabel: "සිංහල", script: "NATIVE" },
  { code: "ar", name: "Arabic", nativeLabel: "العربية", script: "NATIVE" },
  { code: "es", name: "Spanish", nativeLabel: "Español", script: "NATIVE" },
  { code: "fr", name: "French", nativeLabel: "Français", script: "NATIVE" },
  { code: "de", name: "German", nativeLabel: "Deutsch", script: "NATIVE" },
  { code: "pt", name: "Portuguese", nativeLabel: "Português", script: "NATIVE" },
  { code: "ru", name: "Russian", nativeLabel: "Русский", script: "NATIVE" },
  { code: "zh", name: "Chinese", nativeLabel: "中文", script: "NATIVE" },
  { code: "ja", name: "Japanese", nativeLabel: "日本語", script: "NATIVE" },
  { code: "ko", name: "Korean", nativeLabel: "한국어", script: "NATIVE" },
];

const CLIENT_MARATHI_MARKERS = [
  "मराठी",
  "आहे",
  "आहेत",
  "तुम्ही",
  "पाहिजे",
  "मला",
  "सांगा",
  "आम्ही",
  "कसे",
  "करायचे",
  "किती",
  "काय",
  "कुठे",
  "पाठवा",
  "किंमत",
  "माहिती",
  "नक्की",
  "होय",
  "नाही",
  "हवे",
  "लागेल",
  "तुमचे",
  "आमचे",
  "घ्या",
  "द्या",
];

const CLIENT_NEPALI_MARKERS = [
  "नेपाली",
  "छैन",
  "हुन्छ",
  "तपाईं",
  "कति",
  "पठाउनुहोस्",
  "चाहियो",
];

const CLIENT_HINDI_MARKERS = [
  "हिंदी",
  "हिन्दी",
  "है",
  "हैं",
  "मुझे",
  "चाहिए",
  "कितना",
  "कितने",
  "बताइए",
  "बताओ",
  "क्या",
  "नहीं",
  "भेजो",
  "भेजिए",
  "आपका",
  "हमारा",
  "कैसे",
  "कीमत",
  "मेरा",
  "मेरी",
  "मेरे",
  "सकते",
];

const CLIENT_ROMANIZED_MR = [
  "mala",
  "pahije",
  "aahe",
  "tumhi",
  "amhi",
  "sanga",
  "pathva",
  "marathi",
  "kimmat",
  "mahiti",
  "kiti",
  "kasa",
  "hava",
  "have",
];

const CLIENT_ROMANIZED_TE = [
  "kavali",
  "entha",
  "cheppandi",
  "pampandi",
  "pampinchandi",
  "telugu",
  "meeru",
  "unnaya",
  "undha",
  "undi",
  "namaskaram",
  "eroju",
  "iroju",
  "e rju",
  "repu",
  "repa",
  "pampista",
  "pampistha",
  "pampistunna",
  "pampincha",
  "chesta",
  "chestha",
  "chestunna",
  "cheyandi",
  "chesa",
  "chesanu",
  "ledhu",
  "ledu",
  "ante",
  "aypothe",
  "ayipothe",
  "ayindi",
  "ayyindi",
  "avtundi",
  "avthundi",
  "unnaru",
  "unnam",
  "garu",
  "andi",
  "nenu",
  "memu",
  "miku",
  "meeku",
  "naku",
  "naaku",
  "vachindi",
  "vastundi",
  "vasthundi",
  "ivvandi",
  "chudandi",
  "koncham",
  "ippudu",
  "tarvata",
  "ninna",
  "monna",
  "enti",
  "emiti",
  "ela",
  "eppudu",
  "ekkada",
  "enduku",
  "mari",
  "inka",
  "kuda",
  "aithe",
  "ayithe",
  "sare",
  "cheppu",
  "matladali",
  "matladandi",
  "teliyadu",
  "dhanyavadalu",
];

const CLIENT_ROMANIZED_TA = [
  "venum",
  "evlo",
  "evvalavu",
  "sollunga",
  "anuppunga",
  "tamil",
  "neenga",
  "irukka",
  "vanakkam",
];

const CLIENT_ROMANIZED_KN = [
  "beku",
  "eshtu",
  "heli",
  "kalisi",
  "kannada",
  "neevu",
  "namaskara",
];

const CLIENT_ROMANIZED_ML = [
  "venam",
  "ethra",
  "parayu",
  "ayakkamo",
  "malayalam",
  "ningal",
  "namaskaram",
];

const CLIENT_ROMANIZED_GU = [
  "joie",
  "ketla",
  "moklo",
  "gujarati",
  "tame",
  "chhe",
  "nathi",
  "bhav",
];

const CLIENT_ROMANIZED_BN = [
  "lagbe",
  "koto",
  "bolun",
  "pathan",
  "bangla",
  "bengali",
  "apni",
  "ache",
];

const CLIENT_ROMANIZED_HI = [
  "namaste",
  "mujhe",
  "chahiye",
  "chahie",
  "banwana",
  "bataiye",
  "batao",
  "kitna",
  "kitne",
  "kitni",
  "kimat",
  "keemat",
  "kya aap",
  "kya",
  "bhej do",
  "bhejo",
  "bhejenge",
  "bhaiya",
  "karna hai",
  "karna",
  "karke",
  "karne",
  "karega",
  "karegi",
  "karenge",
  "karo",
  "kar denge",
  "kar diya",
  "kar do",
  "milega",
  "milegi",
  "milenge",
  "aap",
  "aapka",
  "aapko",
  "apko",
  "aapke",
  "hamara",
  "hamare",
  "humara",
  "mein",
  "hai",
  "hain",
  "aur",
  "nahi",
  "nahin",
  "jayega",
  "jayegi",
  "jayenge",
  "ho jayega",
  "ho jayegi",
  "ho gaya",
  "ho gayi",
  "hoga",
  "hogi",
  "honge",
  "hota",
  "hoti",
  "hote",
  "lagta",
  "lagti",
  "lagega",
  "lagegi",
  "chalega",
  "chalegi",
  "pata chalega",
  "pata",
  "jab",
  "pura",
  "poora",
  "puri",
  "kyunki",
  "kyuki",
  "kyonki",
  "kyun",
  "kyon",
  "woh",
  "uske",
  "uska",
  "uski",
  "usme",
  "iske",
  "iska",
  "iski",
  "isme",
  "abhi",
  "baad",
  "pehle",
  "bahut",
  "bohot",
  "sirf",
  "bhi",
  "toh",
  "kuch",
  "raha",
  "rahi",
  "rahe",
  "rahega",
  "rahegi",
  "diya",
  "dega",
  "degi",
  "denge",
  "liye",
  "wala",
  "wali",
  "wale",
  "yeh",
  "lekin",
  "agar",
  "phir",
  "yaha",
  "waha",
  "kaha",
  "kaise",
  "sakta",
  "sakti",
  "sakte",
  "padega",
  "padegi",
  "jaise",
  "waise",
  "theek",
  "thik",
  "bilkul",
  "zaroor",
  "jarur",
  "dhanyawad",
  "shukriya",
  "batayenge",
];

const CLIENT_ROMANIZED_EU = [
  "hola",
  "gracias",
  "quiero",
  "precio",
  "cuanto",
  "buenos",
  "buenas",
  "necesito",
  "cotizacion",
  "bonjour",
  "merci",
  "beaucoup",
  "voudrais",
  "devis",
  "combien",
  "salut",
  "danke",
  "bitte",
  "ich",
  "brauche",
  "preis",
  "obrigado",
  "obrigada",
  "preciso",
  "orcamento",
  "ciao",
  "grazie",
  "prezzo",
  "terima",
  "kasih",
  "harga",
  "berapa",
  "selamat",
];

const STRONG_SINGLE_FOREIGN_LANG: Record<string, { code: string; name: string }> = {
  eroju: { code: "te", name: "Telugu" },
  iroju: { code: "te", name: "Telugu" },
  aypothe: { code: "te", name: "Telugu" },
  ayipothe: { code: "te", name: "Telugu" },
  pampista: { code: "te", name: "Telugu" },
  pampistha: { code: "te", name: "Telugu" },
  pampistunna: { code: "te", name: "Telugu" },
  pampinchandi: { code: "te", name: "Telugu" },
  pampandi: { code: "te", name: "Telugu" },
  chesta: { code: "te", name: "Telugu" },
  chestha: { code: "te", name: "Telugu" },
  chestunna: { code: "te", name: "Telugu" },
  cheyandi: { code: "te", name: "Telugu" },
  ledhu: { code: "te", name: "Telugu" },
  repu: { code: "te", name: "Telugu" },
  repa: { code: "te", name: "Telugu" },
  kavali: { code: "te", name: "Telugu" },
  cheppandi: { code: "te", name: "Telugu" },
  dhanyavadalu: { code: "te", name: "Telugu" },
  namaskaram: { code: "te", name: "Telugu" },
  chudandi: { code: "te", name: "Telugu" },
  ivvandi: { code: "te", name: "Telugu" },
  avtundi: { code: "te", name: "Telugu" },
  avthundi: { code: "te", name: "Telugu" },
  chahiye: { code: "hi", name: "Hindi" },
  chahie: { code: "hi", name: "Hindi" },
  namaste: { code: "hi", name: "Hindi" },
  dhanyawad: { code: "hi", name: "Hindi" },
  shukriya: { code: "hi", name: "Hindi" },
  bataiye: { code: "hi", name: "Hindi" },
  bhejo: { code: "hi", name: "Hindi" },
  bhejenge: { code: "hi", name: "Hindi" },
  bhaiya: { code: "hi", name: "Hindi" },
  mujhe: { code: "hi", name: "Hindi" },
  banwana: { code: "hi", name: "Hindi" },
  venum: { code: "ta", name: "Tamil" },
  sollunga: { code: "ta", name: "Tamil" },
  anuppunga: { code: "ta", name: "Tamil" },
  vanakkam: { code: "ta", name: "Tamil" },
  evvalavu: { code: "ta", name: "Tamil" },
  eshtu: { code: "kn", name: "Kannada" },
  namaskara: { code: "kn", name: "Kannada" },
  pahije: { code: "mr", name: "Marathi" },
  pathva: { code: "mr", name: "Marathi" },
  tumhi: { code: "mr", name: "Marathi" },
  ketla: { code: "gu", name: "Gujarati" },
  moklo: { code: "gu", name: "Gujarati" },
  gracias: { code: "es", name: "Spanish" },
  bonjour: { code: "fr", name: "French" },
  merci: { code: "fr", name: "French" },
  obrigado: { code: "pt", name: "Portuguese" },
  obrigada: { code: "pt", name: "Portuguese" },
  danke: { code: "de", name: "German" },
};

const COMMON_ENGLISH_WORDS = new Set([
  "the","be","to","of","and","a","in","that","have","i","it","for","not","on","with","he","as","you","do","at",
  "this","but","his","by","from","they","we","say","her","she","or","an","will","my","one","all","would","there","their",
  "what","so","up","out","if","about","who","get","which","go","me","when","make","can","like","time","no","just","him",
  "know","take","people","into","year","your","good","some","could","them","see","other","than","then","now","look","only",
  "come","its","over","think","also","back","after","use","two","how","our","work","first","well","way","even","new","want",
  "because","any","these","give","day","most","us","is","are","was","were","been","being","has","had","did","does","done",
  "am","may","might","must","shall","should","very","much","more","many","such","here","where","why","each","every","both",
  "few","same","own","still","too","yes","no","ok","okay","hi","hello","hey","sir","mam","madam","team","dear","please",
  "pls","plz","thanks","thank","you","welcome","sorry","regards","today","tomorrow","yesterday","morning","afternoon",
  "evening","night","soon","later","today","now","right","away","help","need","needs","needed","share","shared","sharing",
  "send","sent","sending","check","checked","checking","confirm","confirmed","confirmation","order","orders","ordered",
  "quote","quotation","quoted","price","prices","pricing","cost","rate","rates","amount","total","gst","tax","bill",
  "invoice","payment","paid","pay","pending","due","advance","balance","shipping","ship","shipped","dispatch","dispatched",
  "delivery","deliver","delivered","tracking","track","courier","package","box","crate","packing","packed","size","sizes",
  "dimension","dimensions","height","width","length","depth","thickness","mm","cm","inch","inches","feet","ft","clear",
  "frosted","black","white","gold","silver","led","light","acrylic","sheet","sheets","podium","podiums","stand","stands",
  "award","awards","trophy","trophies","memento","mementos","plaque","plaques","sign","signage","display","frame","frames",
  "logo","design","designs","sample","samples","photo","photos","image","images","video","videos","pdf","file","files",
  "document","documents","catalog","catalogue","link","links","website","url","number","phone","call","calling","called",
  "whatsapp","message","messages","reply","replied","wait","waiting","ready","stock","available","custom","customized",
  "print","printed","printing","uv","laser","cut","cutting","engrave","engraved","engraving","polish","polishing","machine",
  "machines","diamond","tool","tools","bender","quality","best","good","great","nice","fine","sure","noted","update",
  "updated","status","details","detail","info","information","address","pincode","city","state","hyderabad","india",
  "mumbai","delhi","bangalore","chennai","kolkata","pune","classic","concepts","edge","product","products","model",
  "models","item","items","piece","pieces","pcs","qty","quantity","bulk","discount","minimum","moq","days","hours",
  "week","month","within","before","after","until","from","around","about","approx","minimum","maximum","final","exact",
  "still","yet","already","only","once","again","back","forward","further","regarding","question","query","enquiry",
  "inquiry","request","requested","looking","buy","purchase","buying","looking","let","keep","hold","make","made",
  "making","manufacture","manufacturer","factory","direct","workshop","office","sales","support","customer","client",
  "partner","company","business","name","mail","email","receipt","slip","screenshot","attach","attached","attachment",
  "voice","note","audio","read","seen","open","closed","window","template","approved","trying","try","issue","problem",
  "error","failed","working","works","work","possible","impossible","different","same","similar","small","medium","large",
  "big","tall","short","wide","heavy","weight","kg","kgs","gram","grams","pack","set","unit","units","per","for","via",
  "through","between","under","above","below","next","previous","last","current","recent","early","late","fast","quick",
  "quickly","urgently","urgent","immediately","asap","find","found","given","taken","getting","coming","going","having",
  "telling","asked","asking","told","tell","say","saying","said","talk","talked","talking","spoke","speak","speaking",
  "meet","meeting","visit","visiting","pick","pickup","drop","dropped","collect","collected","receive","received",
  "receiving","start","started","starting","finish","finished","finishing","complete","completed","completing","process",
  "processing","production","craft","crafted","approve","approved","approval","cancel","cancelled","change","changed",
  "modify","modified","fix","fixed","resolve","resolved","solve","solved","connect","connected","connecting",
]);

function isCommonEnglishWordToken(word: string): boolean {
  if (!word) return false;
  if (COMMON_ENGLISH_WORDS.has(word)) return true;
  for (const suffix of ["ing", "ed", "es", "ly", "tion", "ment", "ness", "able", "ful", "less", "er", "est", "s"]) {
    if (word.length > suffix.length + 2 && word.endsWith(suffix)) {
      const stem = word.slice(0, -suffix.length);
      if (COMMON_ENGLISH_WORDS.has(stem) || COMMON_ENGLISH_WORDS.has(`${stem}e`)) {
        return true;
      }
    }
  }
  return false;
}

export function detectClientNonEnglishHint(
  rawText: string | null | undefined
): CustomerDetectedLanguage | null {
  const text = String(rawText || "").trim();
  if (!text) return null;

  if (/[\u0900-\u097F]/.test(text)) {
    const tokens = new Set(
      text
        .split(/[\s।,.?!:;"'()]+/)
        .map((s) => s.trim())
        .filter(Boolean)
    );
    let mrScore = /ळ/.test(text) ? 2 : 0;
    for (const w of CLIENT_MARATHI_MARKERS) if (tokens.has(w)) mrScore += 1;
    let neScore = 0;
    for (const w of CLIENT_NEPALI_MARKERS) if (tokens.has(w)) neScore += 1;
    let hiScore = 0;
    for (const w of CLIENT_HINDI_MARKERS) if (tokens.has(w)) hiScore += 1;

    if (mrScore > hiScore && mrScore >= neScore) {
      return { languageCode: "mr", languageName: "Marathi", script: "NATIVE" };
    }
    if (neScore > hiScore && neScore > mrScore) {
      return { languageCode: "ne", languageName: "Nepali", script: "NATIVE" };
    }
    if (hiScore > 0) {
      return { languageCode: "hi", languageName: "Hindi", script: "NATIVE" };
    }
    return { languageCode: "und", languageName: "Devanagari", script: "NATIVE" };
  }
  if (/[\u0C00-\u0C7F]/.test(text)) {
    return { languageCode: "te", languageName: "Telugu", script: "NATIVE" };
  }
  if (/[\u0B80-\u0BFF]/.test(text)) {
    return { languageCode: "ta", languageName: "Tamil", script: "NATIVE" };
  }
  if (/[\u0C80-\u0CFF]/.test(text)) {
    return { languageCode: "kn", languageName: "Kannada", script: "NATIVE" };
  }
  if (/[\u0D00-\u0D7F]/.test(text)) {
    return { languageCode: "ml", languageName: "Malayalam", script: "NATIVE" };
  }
  if (/[\u0A80-\u0AFF]/.test(text)) {
    return { languageCode: "gu", languageName: "Gujarati", script: "NATIVE" };
  }
  if (/[\u0980-\u09FF]/.test(text)) {
    if (/[ৰৱ]|অসমীয়া/.test(text)) {
      return { languageCode: "as", languageName: "Assamese", script: "NATIVE" };
    }
    return { languageCode: "bn", languageName: "Bengali", script: "NATIVE" };
  }
  if (/[\u0A00-\u0A7F]/.test(text)) {
    return { languageCode: "pa", languageName: "Punjabi", script: "NATIVE" };
  }
  if (/[\u0B00-\u0B7F]/.test(text)) {
    return { languageCode: "or", languageName: "Odia", script: "NATIVE" };
  }
  if (/[\u0600-\u06FF]/.test(text)) {
    const isUrdu = /[ٹڈڑئےہںکگپچژ]/.test(text);
    return {
      languageCode: isUrdu ? "ur" : "ar",
      languageName: isUrdu ? "Urdu" : "Arabic",
      script: "NATIVE",
    };
  }
  if (/[\u0D80-\u0DFF]/.test(text)) {
    return { languageCode: "si", languageName: "Sinhala", script: "NATIVE" };
  }
  if (/[\u0400-\u04FF]/.test(text)) {
    return { languageCode: "ru", languageName: "Russian", script: "NATIVE" };
  }
  if (/[\uAC00-\uD7AF]/.test(text)) {
    return { languageCode: "ko", languageName: "Korean", script: "NATIVE" };
  }
  if (/[\u3040-\u30FF]/.test(text)) {
    return { languageCode: "ja", languageName: "Japanese", script: "NATIVE" };
  }
  if (/[\u4E00-\u9FFF]/.test(text)) {
    return { languageCode: "zh", languageName: "Chinese", script: "NATIVE" };
  }
  if (/[\u0E00-\u0E7F]/.test(text)) {
    return { languageCode: "th", languageName: "Thai", script: "NATIVE" };
  }
  if (/[\u0370-\u03FF]/.test(text)) {
    return { languageCode: "el", languageName: "Greek", script: "NATIVE" };
  }
  if (/[\u0590-\u05FF]/.test(text)) {
    return { languageCode: "he", languageName: "Hebrew", script: "NATIVE" };
  }
  if (/[\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u024F\u1E00-\u1EFF]/.test(text)) {
    return { languageCode: "und", languageName: "Non-English", script: "NATIVE" };
  }

  const lower = text.toLowerCase();
  const countMatches = (markers: string[]) =>
    markers.filter((m) =>
      new RegExp(`\\b${m.replace(/\s+/g, "\\s+")}\\b`, "i").test(lower)
    ).length;

  if (countMatches(CLIENT_ROMANIZED_MR) >= 2) {
    return { languageCode: "mr", languageName: "Marathi", script: "ROMANIZED" };
  }
  if (countMatches(CLIENT_ROMANIZED_TE) >= 2) {
    return { languageCode: "te", languageName: "Telugu", script: "ROMANIZED" };
  }
  if (countMatches(CLIENT_ROMANIZED_TA) >= 2) {
    return { languageCode: "ta", languageName: "Tamil", script: "ROMANIZED" };
  }
  if (countMatches(CLIENT_ROMANIZED_KN) >= 2) {
    return { languageCode: "kn", languageName: "Kannada", script: "ROMANIZED" };
  }
  if (countMatches(CLIENT_ROMANIZED_ML) >= 2) {
    return { languageCode: "ml", languageName: "Malayalam", script: "ROMANIZED" };
  }
  if (countMatches(CLIENT_ROMANIZED_GU) >= 2) {
    return { languageCode: "gu", languageName: "Gujarati", script: "ROMANIZED" };
  }
  if (countMatches(CLIENT_ROMANIZED_BN) >= 2) {
    return { languageCode: "bn", languageName: "Bengali", script: "ROMANIZED" };
  }
  if (countMatches(CLIENT_ROMANIZED_HI) >= 2) {
    return { languageCode: "hi", languageName: "Hindi", script: "ROMANIZED" };
  }
  if (countMatches(CLIENT_ROMANIZED_EU) >= 2) {
    return { languageCode: "und", languageName: "Non-English", script: "ROMANIZED" };
  }

  const scrubbed = lower
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, " ")
    .replace(/@[a-z0-9_.-]+/g, " ");
  const rawTokens = scrubbed.match(/[a-z0-9]+/g) || [];
  for (const tok of rawTokens) {
    const strongHit = STRONG_SINGLE_FOREIGN_LANG[tok];
    if (strongHit) {
      return {
        languageCode: strongHit.code,
        languageName: strongHit.name,
        script: "ROMANIZED",
      };
    }
  }

  const alphaWords = rawTokens.filter((tok) => /^[a-z]{2,}$/.test(tok));
  const totalAlphaChars = alphaWords.reduce((acc, w) => acc + w.length, 0);
  if (alphaWords.length >= 3 && totalAlphaChars >= 12) {
    let englishHits = 0;
    for (const w of alphaWords) {
      if (isCommonEnglishWordToken(w)) englishHits += 1;
    }
    if (englishHits / alphaWords.length <= 0.45) {
      return {
        languageCode: "und",
        languageName: "Non-English",
        script: "ROMANIZED",
      };
    }
  }

  return null;
}

/**
 * Verifies that a stored or proposed `englishText` is a genuine English translation
 * of `sourceText`, rejecting empty text, exact duplicates of non-English messages,
 * native non-Latin script, or Romanized transliteration (e.g. Hinglish).
 */
export function isValidEnglishTranslation(
  sourceText: string | null | undefined,
  englishText: string | null | undefined
): boolean {
  const cleanEn = String(englishText || "").trim();
  if (!cleanEn) return false;
  const enHint = detectClientNonEnglishHint(cleanEn);
  if (enHint) return false;
  const cleanSrc = String(sourceText || "").trim();
  if (
    cleanSrc &&
    normalizeTranslationTextKey(cleanEn) === normalizeTranslationTextKey(cleanSrc) &&
    Boolean(detectClientNonEnglishHint(cleanSrc))
  ) {
    return false;
  }
  return true;
}

const STANDALONE_MEDIA_PLACEHOLDER_RE =
  /^\[(?:Image|Photo|Voice\s*Note|Audio(?:\s+[^\]]*)?|Video(?:\s+[^\]]*)?|Document(?:\s+[^\]]*)?|File|Attachment|Sticker|Location)\](?:\s+[^\n]+)?$/i;

/**
 * Returns true when `body` is empty or just a bracketed media placeholder
 * (e.g. `[Image]`, `[Voice Note]`, `[Document] spec.pdf`) so we do not show
 * redundant placeholder text inside the chat bubble underneath the media card.
 */
export function isStandaloneMediaPlaceholder(
  body: string | null | undefined,
  mediaType?: string | null
): boolean {
  const clean = String(body || "").trim();
  if (!clean) return true;
  if (/^\[(?:Image|Photo|Voice\s*Note|Audio|Video|Document|File|Attachment|Sticker|Location)\]$/i.test(clean)) {
    return true;
  }
  if (/^\[(?:Document|Video|Audio|Attachment|File)\]\s+\S+/i.test(clean) && !clean.includes("\n")) {
    return true;
  }
  if (
    mediaType === "AUDIO" &&
    /^\[(?:Voice\s*Note|Audio)\]$/i.test(clean)
  ) {
    return true;
  }
  return STANDALONE_MEDIA_PLACEHOLDER_RE.test(clean) && /^\[[^\]]+\]$/.test(clean.split(/\s+/)[0] || "");
}

/**
 * Converts bracketed media placeholders into natural human-readable preview
 * strings for thread lists (e.g. `Sent a voice message`, `Sent an image`),
 * leaving real text messages and captions untouched.
 */
export function formatMediaPreviewLabel(
  rawPreview: string | null | undefined
): string {
  const clean = String(rawPreview || "").trim();
  if (!clean) return "";

  if (/^\[(?:Voice\s*Note|Audio)\]$/i.test(clean) || /^\[Audio\]\s+/i.test(clean)) {
    return "Sent a voice message";
  }
  if (/^\[(?:Image|Photo)\]$/i.test(clean)) {
    return "Sent an image";
  }
  if (/^\[Video\](?:\s+.*)?$/i.test(clean)) {
    return "Sent a video";
  }
  const docMatch = clean.match(/^\[Document\]\s+(.+)$/i);
  if (docMatch?.[1]) {
    return `Sent a document: ${docMatch[1].trim()}`;
  }
  if (/^\[Document\]$/i.test(clean) || /^\[File\]$/i.test(clean)) {
    return "Sent a document";
  }
  if (/^\[Sticker\]$/i.test(clean)) {
    return "Sent a sticker";
  }
  if (/^\[Location\]$/i.test(clean)) {
    return "Shared a location";
  }
  if (/^\[Attachment\]$/i.test(clean)) {
    return "Sent an attachment";
  }
  const reactionMatch = clean.match(/^\[Reaction\]\s*(.+)$/i);
  if (reactionMatch?.[1]) {
    return `Reacted ${reactionMatch[1].trim()} to your message`;
  }
  if (/^\[Reaction removed\]$/i.test(clean)) {
    return "Removed a reaction";
  }
  if (/^Reacted\s+.+\s+to\s+your\s+message$/i.test(clean) || /^Removed\s+a\s+reaction$/i.test(clean)) {
    return clean;
  }
  return clean;
}

export interface MessageReactionPill {
  emoji: string;
  count: number;
  senders: string[];
}

export interface ParsedMessageReaction {
  emoji: string;
  targetMessageId: string | null;
  targetWaMessageId: string | null;
  isRemoval: boolean;
}

export function extractMessageReaction(
  m: Pick<ChatMessage, "body" | "metadata">
): ParsedMessageReaction | null {
  const rawMeta =
    m.metadata?.reaction && typeof m.metadata.reaction === "object"
      ? (m.metadata.reaction as Record<string, unknown>)
      : null;
  const rawReply =
    m.metadata?.replyTo && typeof m.metadata.replyTo === "object"
      ? (m.metadata.replyTo as Record<string, unknown>)
      : null;

  const targetMessageId = rawReply?.messageId
    ? String(rawReply.messageId).trim() || null
    : null;
  const targetWaMessageId =
    (rawMeta?.messageId ? String(rawMeta.messageId).trim() : "") ||
    (rawReply?.waMessageId ? String(rawReply.waMessageId).trim() : "") ||
    null;

  if (rawMeta) {
    const emoji = String(rawMeta.emoji || "").trim();
    return {
      emoji,
      targetMessageId,
      targetWaMessageId,
      isRemoval: emoji.length === 0,
    };
  }

  const trimmed = String(m.body || "").trim();
  const legacyMatch = trimmed.match(/^\[Reaction\]\s*(.+)$/i);
  if (legacyMatch?.[1]) {
    return {
      emoji: legacyMatch[1].trim(),
      targetMessageId,
      targetWaMessageId,
      isRemoval: false,
    };
  }
  const friendlyMatch = trimmed.match(/^Reacted\s+(.+?)\s+to\s+your\s+message$/i);
  if (friendlyMatch?.[1]) {
    return {
      emoji: friendlyMatch[1].trim(),
      targetMessageId,
      targetWaMessageId,
      isRemoval: false,
    };
  }
  if (/^\[Reaction removed\]$/i.test(trimmed) || /^Removed\s+a\s+reaction$/i.test(trimmed)) {
    return {
      emoji: "",
      targetMessageId,
      targetWaMessageId,
      isRemoval: true,
    };
  }
  return null;
}

/**
 * Maps WhatsApp emoji reaction rows onto their target messages (like native WhatsApp),
 * absorbing reaction events that target a message present in the loaded timeline.
 */
export function groupReactionsForMessages(
  messages: ReadonlyArray<ChatMessage>
): {
  reactionsByMessageId: Map<string, MessageReactionPill[]>;
  absorbedReactionIds: Set<string>;
} {
  const reactionsByMessageId = new Map<string, MessageReactionPill[]>();
  const absorbedReactionIds = new Set<string>();
  if (!messages || messages.length === 0) {
    return { reactionsByMessageId, absorbedReactionIds };
  }

  const targetByAnyId = new Map<string, string>();
  const parsedByMsgId = new Map<string, ParsedMessageReaction>();

  for (const m of messages) {
    const parsed = extractMessageReaction(m);
    if (parsed) {
      parsedByMsgId.set(m.id, parsed);
      continue;
    }
    targetByAnyId.set(m.id, m.id);
    if (m.waMessageId) {
      targetByAnyId.set(m.waMessageId, m.id);
    }
  }

  const perTargetSender = new Map<string, Map<string, { emoji: string; senderName: string }>>();

  for (const m of messages) {
    const parsed = parsedByMsgId.get(m.id);
    if (!parsed) continue;

    const resolvedTargetId =
      (parsed.targetMessageId && targetByAnyId.get(parsed.targetMessageId)) ||
      (parsed.targetWaMessageId && targetByAnyId.get(parsed.targetWaMessageId)) ||
      null;

    if (!resolvedTargetId) {
      if (parsed.isRemoval) {
        absorbedReactionIds.add(m.id);
      }
      continue;
    }

    absorbedReactionIds.add(m.id);
    const senderName = String(m.senderName || "Customer").trim() || "Customer";
    const senderKey = `${String(m.direction || "INBOUND")}:${senderName.toLowerCase()}`;
    let senderMap = perTargetSender.get(resolvedTargetId);
    if (!senderMap) {
      senderMap = new Map();
      perTargetSender.set(resolvedTargetId, senderMap);
    }

    if (parsed.isRemoval) {
      senderMap.delete(senderKey);
    } else {
      senderMap.set(senderKey, { emoji: parsed.emoji, senderName });
    }
  }

  for (const [targetId, senderMap] of perTargetSender.entries()) {
    if (senderMap.size === 0) continue;
    const byEmoji = new Map<string, string[]>();
    for (const entry of senderMap.values()) {
      const list = byEmoji.get(entry.emoji) || [];
      list.push(entry.senderName);
      byEmoji.set(entry.emoji, list);
    }
    const pills: MessageReactionPill[] = Array.from(byEmoji.entries()).map(
      ([emoji, senders]) => ({
        emoji,
        count: senders.length,
        senders,
      })
    );
    reactionsByMessageId.set(targetId, pills);
  }

  return { reactionsByMessageId, absorbedReactionIds };
}

export type VoiceParticipantRoleMeta = "CLASSIC_CONCEPTS" | "CUSTOMER" | "OTHER";

export interface VoiceTranscriptMetadata {
  transcript?: string;
  englishSummary?: string;
  requirementSummary?: string;
  englishTranslation?: string;
  isMultiSpeakerCall?: boolean;
  participants?: Array<{ speaker: string; role: VoiceParticipantRoleMeta }>;
  dialogueTurns?: Array<{
    speaker: string;
    role: VoiceParticipantRoleMeta;
    text: string;
  }>;
  staffActionItems?: string[];
  keySpecs?: string[];
  pairedContextNote?: string;
  smartCorrections?: string[];
  needsTranslation?: boolean;
  detectedLanguage?: string;
}

const VOICE_NON_LATIN_SCRIPT_RE = /[\u0900-\u0D7F\u0600-\u06FF]/;
const VOICE_WHISPER_NOISE_RE =
  /सब्सक्राइब|thank you for watching|thanks for watching|like and share|subscribe/i;

/**
 * True when an existing voice transcript metadata object is still raw non-English
 * script, marked "Detected automatically", missing smart English translation, missing
 * requirement summary or multi-speaker recognition on a long recording, or contains Whisper noise.
 */
export function needsVoiceTranscriptUpgrade(
  vt: VoiceTranscriptMetadata | null | undefined
): boolean {
  if (!vt) return false;
  const rawTranscript = String(vt.transcript || "").trim();
  const displayText = String(
    vt.englishTranslation || vt.englishSummary || ""
  ).trim();
  if (!rawTranscript && !displayText) return false;

  if (vt.needsTranslation) return true;
  if (
    vt.detectedLanguage &&
    vt.detectedLanguage.trim().toLowerCase() === "detected automatically"
  ) {
    return true;
  }
  if (displayText && VOICE_NON_LATIN_SCRIPT_RE.test(displayText)) {
    return true;
  }
  if (displayText && VOICE_WHISPER_NOISE_RE.test(displayText)) {
    return true;
  }
  if (
    !vt.requirementSummary &&
    rawTranscript.length > 180 &&
    (!vt.englishSummary || vt.englishSummary === rawTranscript)
  ) {
    return true;
  }
  if (typeof vt.isMultiSpeakerCall !== "boolean" && rawTranscript.length > 180) {
    return true;
  }
  if (!vt.englishTranslation && rawTranscript) {
    if (Boolean(detectClientNonEnglishHint(rawTranscript))) return true;
    if (
      vt.englishSummary === rawTranscript &&
      rawTranscript.length > 120
    ) {
      return true;
    }
  }
  return false;
}

const NON_HUMAN_STAFF_SENDER_RE =
  /^(?:acrio|system|classic\s*concepts|wait-time\s*escalation|acrio\s*auto-handler|bot|auto|internal\s*note)$/i;

function cleanSenderNameForPhoto(rawName: string): string {
  return String(rawName || "")
    .replace(/\s+via\s+acrio\b/gi, "")
    .replace(/\s*\([^)]*\)\s*/g, " ")
    .replace(/\s*•\s*.*$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function splitSignificantNameWords(name: string): string[] {
  const words = name
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  const noSingleInitial = words.filter((w) => w.length > 1);
  return noSingleInitial.length >= 2 ? noSingleInitial : words;
}

function surnameDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a || !b) return 99;
  const cols = b.length + 1;
  const dp: number[] = Array.from({ length: cols }, (_, idx) => idx);
  for (let i = 1; i <= a.length; i += 1) {
    let prevDiag = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const temp = dp[j]!;
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prevDiag + cost);
      prevDiag = temp;
    }
  }
  return dp[b.length]!;
}

/**
 * Resolves a human staff member's official Classic Concepts photo URL for message bubbles,
 * notes, and live presence indicators. Returns `null` for ACRIO/system senders.
 */
export function resolveStaffPhotoForSender(
  senderName: string | null | undefined,
  staffList?: StaffOption[],
  teamPhotos?: TeamMemberPhotoEntry[]
): string | null {
  const cleaned = cleanSenderNameForPhoto(String(senderName || ""));
  if (!cleaned || NON_HUMAN_STAFF_SENDER_RE.test(cleaned)) {
    return null;
  }

  const candidates: Array<{ name: string; photoUrl: string }> = [];
  for (const s of staffList || []) {
    if (s.photoUrl) {
      candidates.push({ name: s.name, photoUrl: s.photoUrl });
    }
  }
  for (const t of teamPhotos || []) {
    if (t.photoUrl) {
      candidates.push({ name: t.name, photoUrl: t.photoUrl });
    }
  }
  if (candidates.length === 0) return null;

  const targetExact = cleaned.toLowerCase();
  for (const c of candidates) {
    if (cleanSenderNameForPhoto(c.name).toLowerCase() === targetExact) {
      return c.photoUrl;
    }
  }

  const targetWords = splitSignificantNameWords(cleaned);
  if (targetWords.length === 0) return null;
  const targetJoined = targetWords.join(" ");

  for (const c of candidates) {
    const candWords = splitSignificantNameWords(cleanSenderNameForPhoto(c.name));
    if (candWords.join(" ") === targetJoined) {
      return c.photoUrl;
    }
    if (targetWords.length >= 2 && candWords.length >= 2) {
      const shorter = targetWords.length <= candWords.length ? targetWords : candWords;
      const longerSet = new Set(
        targetWords.length <= candWords.length ? candWords : targetWords
      );
      if (shorter.every((w) => longerSet.has(w))) {
        return c.photoUrl;
      }
    }
  }

  if (targetWords.length >= 2) {
    const firstT = targetWords[0]!;
    const lastT = targetWords[targetWords.length - 1]!;
    for (const c of candidates) {
      const candWords = splitSignificantNameWords(cleanSenderNameForPhoto(c.name));
      if (candWords.length < 2) continue;
      if (
        firstT === candWords[0] &&
        surnameDistance(lastT, candWords[candWords.length - 1]!) <= 2
      ) {
        return c.photoUrl;
      }
    }
  }

  const firstT = targetWords[0]!;
  if (firstT.length >= 3) {
    const seenUrls = new Set<string>();
    const matches: string[] = [];
    for (const c of candidates) {
      const candWords = splitSignificantNameWords(cleanSenderNameForPhoto(c.name));
      if (candWords[0] === firstT && !seenUrls.has(c.photoUrl)) {
        seenUrls.add(c.photoUrl);
        matches.push(c.photoUrl);
      }
    }
    if (matches.length === 1) {
      return matches[0] || null;
    }
  }

  return null;
}
