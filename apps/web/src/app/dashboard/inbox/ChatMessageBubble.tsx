"use client";

import React, { useState } from "react";
import {
  ClipboardList,
  Copy,
  CornerUpLeft,
  ExternalLink,
  Film,
  GraduationCap,
  Languages,
  Loader2,
  MapPin,
  Megaphone,
  RefreshCw,
  StickyNote,
} from "lucide-react";
import {
  AiThinkingOrb,
  ThinkingLine,
  WhatsAppFormattedText,
  WhatsAppMessageTicks,
  explainMetaWhatsAppError,
  formatTimeIst,
  sanitizeLeakedAiJsonText,
  stripWhatsAppFormatting,
} from "@cc/ui";
import { MessageMediaRenderer } from "@/components/media-tools/MessageMediaCard";
import {
  extractMessageMedia,
  type NormalizedMessageMedia,
} from "@/components/media-tools/types";
import type {
  ChatMessage,
  QuotedMessageRef,
  StaffOption,
  TeamMemberPhotoEntry,
} from "@/lib/inbox-server-data";
import {
  detectClientNonEnglishHint,
  extractCtaButton,
  extractLocationPin,
  extractMessageReaction,
  extractQuotedReply,
  isStandaloneMediaPlaceholder,
  isValidEnglishTranslation,
  resolveStaffPhotoForSender,
  type MessageAiTranslationData,
  type MessageReactionPill,
  type VoiceTranscriptMetadata,
} from "./inbox-helpers";
import { VoiceNoteInsightCard } from "./VoiceNoteInsightCard";
import { QuotedReplyCard } from "./QuotedReplyCard";
import { StaffAvatar } from "./StaffAvatar";

export const ChatMessageBubble = React.memo(function ChatMessageBubble({
  message: m,
  allMessages,
  messagesById,
  reactions,
  staffList,
  teamPhotos,
  isHighlighted,
  aiTranslation,
  isTranslating,
  onTranslateMessage,
  onStartReplyToMessage,
  onStartNoteReplyToMessage,
  onJumpToQuotedMessage,
  onOpenMediaPreview,
  onOpenNewChatWithPhone,
  onCopyToast,
  onRetryFailedMessage,
  onOpenTemplateDialog,
  onTranscribeVoiceNote,
  isTranscribingVoice,
  onExtractMediaSpecs,
  isExtractingSpecs,
  onCorrectAcrioMessage,
}: {
  message: ChatMessage;
  allMessages?: ChatMessage[];
  messagesById?: ReadonlyMap<string, ChatMessage>;
  reactions?: MessageReactionPill[];
  staffList?: StaffOption[];
  teamPhotos?: TeamMemberPhotoEntry[];
  isHighlighted: boolean;
  aiTranslation?: MessageAiTranslationData | null;
  isTranslating?: boolean;
  onTranslateMessage?: (msgId: string) => void;
  onStartReplyToMessage: (m: ChatMessage) => void;
  onStartNoteReplyToMessage: (m: ChatMessage) => void;
  onJumpToQuotedMessage: (quoted: QuotedMessageRef) => void;
  onOpenMediaPreview: (media: NormalizedMessageMedia) => void;
  onOpenNewChatWithPhone: (phone: string, rawDisplay: string) => void;
  onCopyToast: (msg: string) => void;
  onRetryFailedMessage?: (messageId: string, opts?: { asDocument?: boolean }) => void;
  onOpenTemplateDialog?: () => void;
  onTranscribeVoiceNote?: (msgId: string, forceRetranscribe?: boolean) => void;
  isTranscribingVoice?: boolean;
  onExtractMediaSpecs?: (msgId: string) => void;
  isExtractingSpecs?: boolean;
  onCorrectAcrioMessage?: (m: ChatMessage) => void;
}) {
  const [hideTranslation, setHideTranslation] = useState(false);
  const [mobileActionsOpen, setMobileActionsOpen] = useState(false);
  const [failedAdThumbUrl, setFailedAdThumbUrl] = useState<string | null>(null);
  const isOutbound = m.direction === "OUTBOUND";
  const quotedReply = extractQuotedReply(m, allMessages, messagesById);
  const ctaButton = extractCtaButton(m);
  const locationPin = extractLocationPin(m);
  const msgMedia = extractMessageMedia(m);
  const parsedReaction = extractMessageReaction(m);
  const hasReactions = Boolean(reactions && reactions.length > 0);
  const savedTranslation =
    aiTranslation ||
    ((m.metadata?.aiTranslation as MessageAiTranslationData | undefined) ?? null);
  const hasTranslation = isValidEnglishTranslation(
    m.body,
    savedTranslation?.englishText
  );
  const canTranslateManual =
    !hasTranslation &&
    Boolean(onTranslateMessage) &&
    String(m.body || "").trim().length >= 3 &&
    !isStandaloneMediaPlaceholder(m.body, msgMedia?.mediaType);

  const isAcrioBubble = m.billingCategory === "ACRIO";
  const isTemplateBubble = m.messageType === "TEMPLATE";
  const isBusinessAppEcho =
    isOutbound && !isAcrioBubble && Boolean(m.metadata?.externalOutbound);
  const tplPreview = isTemplateBubble
    ? (m.metadata?.templatePreview as
        | {
            name?: string;
            category?: string;
            headerType?: string;
            headerText?: string | null;
            headerMediaUrl?: string | null;
            bodyText?: string | null;
            footerText?: string | null;
            buttons?: Array<{
              type?: string;
              text?: string;
              url?: string;
              phoneNumber?: string;
            }>;
          }
        | undefined)
    : undefined;
  const tplRawBody = isOutbound ? sanitizeLeakedAiJsonText(m.body) : m.body;
  const isGenericTemplatePlaceholder =
    /^(?:WhatsApp (?:utility|marketing|authentication)?\s*template message sent(?: to customer)?\.?|WhatsApp message sent from business account\.?|Template message: .*)$/i.test(
      tplRawBody.trim()
    );
  const rawTemplateBody =
    isTemplateBubble && isGenericTemplatePlaceholder && tplPreview?.bodyText?.trim()
      ? tplPreview.bodyText.trim()
      : tplRawBody;
  const displayTemplateBody = (() => {
    if (!isTemplateBubble || !tplPreview) return rawTemplateBody;
    let bodyLines = rawTemplateBody.replace(/\r\n/g, "\n").split("\n");
    const hdr = String(tplPreview.headerText || "").trim();
    if (hdr && bodyLines.length > 1) {
      const firstNonEmpty = bodyLines.findIndex((l) => l.trim().length > 0);
      if (firstNonEmpty >= 0 && bodyLines[firstNonEmpty].trim().toLowerCase() === hdr.toLowerCase()) {
        bodyLines = bodyLines.slice(firstNonEmpty + 1);
      }
    }
    const ftr = String(tplPreview.footerText || "").trim();
    if (ftr && bodyLines.length > 1) {
      let lastNonEmpty = -1;
      for (let i = bodyLines.length - 1; i >= 0; i -= 1) {
        if (bodyLines[i].trim().length > 0) {
          lastNonEmpty = i;
          break;
        }
      }
      if (lastNonEmpty >= 0 && bodyLines[lastNonEmpty].trim().toLowerCase() === ftr.toLowerCase()) {
        bodyLines = bodyLines.slice(0, lastNonEmpty);
      }
    }
    return bodyLines.join("\n").trim();
  })();
  const isAcrioSender =
    isAcrioBubble || /^acrio\b/i.test(String(m.senderName || "").trim());
  const replyAvatarPhotoUrl =
    isOutbound && !isAcrioSender
      ? resolveStaffPhotoForSender(m.senderName, staffList, teamPhotos)
      : null;

  return (
    <div
      id={`chat-msg-${m.id}`}
      className={`group flex ${isOutbound ? "justify-end items-end gap-2" : "justify-start"} ${
        hasReactions ? "mb-3.5" : ""
      }`}
    >
      <div
        onDoubleClick={() => onStartReplyToMessage(m)}
        onClick={(ev) => {
          if (typeof window !== "undefined" && window.innerWidth >= 640) return;
          const target = ev.target as HTMLElement | null;
          if (target?.closest("a,button,video,audio,input")) return;
          setMobileActionsOpen((v) => !v);
        }}
        className={`rounded-2xl px-3.5 py-2 cc-bubble-surface relative transition-colors duration-200 min-w-0 [overflow-wrap:anywhere] ${
          isOutbound
            ? "max-w-[calc(100%-2.5rem)] sm:max-w-[78%] lg:max-w-[68%]"
            : "max-w-[92%] sm:max-w-[80%] lg:max-w-[70%]"
        } ${
          isHighlighted
            ? "ring-2 ring-[#00a884] bg-[#fff8d6] text-[#111b21]"
            : isOutbound
            ? "bg-[#d9fdd3] text-[#111b21] rounded-tr-xs"
            : "bg-white text-[#111b21] rounded-tl-xs"
        }`}
      >
        {/* Floating hover quick-action pill (sits cleanly above bubble header with bridge so cursor never drops hover) */}
        <div
          className={`hidden sm:inline-flex items-center gap-0.5 w-max whitespace-nowrap [overflow-wrap:normal] absolute -top-[28px] z-30 rounded-full bg-white border border-[#d1d7db] shadow-[0_6px_18px_-4px_rgba(17,27,33,0.18),0_2px_6px_-2px_rgba(17,27,33,0.08)] p-0.5 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto transition-opacity duration-150 after:content-[''] after:absolute after:inset-x-0 after:-bottom-3 after:h-3 ${
            isOutbound ? "right-2" : "left-2"
          }`}
        >
          <button
            type="button"
            onClick={(ev) => {
              ev.stopPropagation();
              onStartReplyToMessage(m);
            }}
            data-tooltip="Quote & reply to customer"
            data-tooltip-shortcut="2x Click"
            className="cc-press cc-btn h-6 px-2.5 rounded-full text-[11px] font-medium text-[#54656f] hover:text-[#111b21] hover:bg-[#f0f2f5] cursor-pointer"
          >
            <CornerUpLeft className="w-3 h-3" />
            <span>Reply</span>
          </button>
          <button
            type="button"
            onClick={(ev) => {
              ev.stopPropagation();
              onStartNoteReplyToMessage(m);
            }}
            data-tooltip="Quote this message in a private team note"
            className="cc-press cc-btn h-6 px-2.5 rounded-full text-[11px] font-medium text-amber-800 hover:bg-amber-50 cursor-pointer"
          >
            <StickyNote className="w-3 h-3" />
            <span>Note</span>
          </button>
          {canTranslateManual && (
            <button
              type="button"
              onClick={(ev) => {
                ev.stopPropagation();
                onTranslateMessage?.(m.id);
              }}
              data-tooltip={hasTranslation ? "Refresh English translation" : "Translate message to English"}
              className="cc-press cc-btn h-6 px-2.5 rounded-full text-[11px] font-medium text-[#008069] hover:bg-emerald-50 cursor-pointer"
            >
              <Languages className="w-3 h-3" />
              <span>Translate</span>
            </button>
          )}
          {isAcrioBubble && onCorrectAcrioMessage && (
            <button
              type="button"
              onClick={(ev) => {
                ev.stopPropagation();
                onCorrectAcrioMessage(m);
              }}
              data-tooltip="Save a better answer to ACRIO Training"
              className="cc-press cc-btn h-6 px-2.5 rounded-full text-[11px] font-medium text-[#008069] hover:bg-emerald-50 cursor-pointer"
            >
              <GraduationCap className="w-3 h-3" />
              <span>Correct AI</span>
            </button>
          )}
          <button
            type="button"
            onClick={(ev) => {
              ev.stopPropagation();
              void navigator.clipboard?.writeText(stripWhatsAppFormatting(m.body));
              onCopyToast("Message text copied.");
            }}
            data-tooltip="Copy message text"
            aria-label="Copy message text"
            className="cc-press w-6 h-6 rounded-full inline-flex items-center justify-center text-[#54656f] hover:text-[#111b21] hover:bg-[#f0f2f5] cursor-pointer shrink-0"
          >
            <Copy className="w-3 h-3" />
          </button>
        </div>

        <div className="flex items-center justify-between gap-2 text-[11px] mb-0.5 min-w-0">
          <span className="font-semibold truncate min-w-0 text-[#008069]">
            {m.senderName}
          </span>
          {(isAcrioBubble || isTemplateBubble || isBusinessAppEcho) && (
            <div className="flex items-center gap-1 shrink-0">
              {isAcrioBubble && (
                <span className="px-1.5 py-0.5 rounded bg-white/80 text-[#008069] text-[11px] font-medium leading-none">
                  Auto
                </span>
              )}
              {isBusinessAppEcho && (
                <span className="px-1.5 py-0.5 rounded bg-white/80 text-[#54656f] text-[11px] font-medium leading-none">
                  Business App
                </span>
              )}
              {isTemplateBubble && (
                <span className="px-1.5 py-0.5 rounded bg-white/80 text-[#54656f] text-[11px] font-medium leading-none">
                  Template
                </span>
              )}
            </div>
          )}
        </div>

        {quotedReply && (
          <QuotedReplyCard
            quoted={quotedReply}
            variant={isOutbound ? "bubble_out" : "bubble_in"}
            onJump={() => onJumpToQuotedMessage(quotedReply)}
          />
        )}

        {!isOutbound &&
          Boolean(m.metadata?.adReferral && typeof m.metadata.adReferral === "object") &&
          (() => {
            const ad = (m.metadata?.adReferral || {}) as {
              platformLabel?: string;
              sourceType?: string;
              sourceId?: string;
              sourceUrl?: string;
              headline?: string;
              body?: string;
              welcomeMessage?: string;
              mediaType?: string;
              imageUrl?: string;
              videoUrl?: string;
              thumbnailUrl?: string;
              localThumbnailUrl?: string;
              referredProduct?: {
                catalogId?: string;
                productRetailerId?: string;
              };
            };
            const primaryThumb = ad.localThumbnailUrl || "";
            const remoteThumb = ad.thumbnailUrl || ad.imageUrl || "";
            const thumb =
              primaryThumb && failedAdThumbUrl !== primaryThumb
                ? primaryThumb
                : remoteThumb;
            const thumbBroken = !thumb || failedAdThumbUrl === thumb;
            const safeAdUrl =
              ad.sourceUrl && /^https?:\/\//i.test(ad.sourceUrl) ? ad.sourceUrl : "";
            const safeVideoUrl =
              ad.videoUrl && /^https?:\/\//i.test(ad.videoUrl) ? ad.videoUrl : "";
            const isVideoAd =
              String(ad.mediaType || "").toLowerCase() === "video" || Boolean(safeVideoUrl);
            const fallbackBody =
              ad.welcomeMessage ||
              (ad.referredProduct?.productRetailerId
                ? `Customer clicked WhatsApp catalog item (${ad.referredProduct.productRetailerId}).`
                : !ad.headline && !ad.body
                ? "Customer clicked this ad to start the chat."
                : "");
            return (
              <div className="mb-1.5 rounded-lg border border-black/10 bg-[#f7f8fa] px-2.5 py-2 flex items-start gap-2.5 text-left">
                {!thumbBroken ? (
                  <img
                    src={thumb}
                    alt={ad.headline || "Ad preview"}
                    referrerPolicy="no-referrer"
                    loading="lazy"
                    decoding="async"
                    className="w-12 h-12 rounded-md object-cover border border-black/10 shrink-0 bg-neutral-100"
                    onError={() => {
                      setFailedAdThumbUrl(thumb);
                    }}
                  />
                ) : (
                  <div className="w-12 h-12 rounded-md border border-black/10 shrink-0 bg-emerald-50 text-[#008069] flex items-center justify-center">
                    {isVideoAd ? (
                      <Film className="w-5 h-5" />
                    ) : (
                      <Megaphone className="w-5 h-5" />
                    )}
                  </div>
                )}
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold text-[#008069]">
                    {isVideoAd ? (
                      <Film className="w-3 h-3 shrink-0" />
                    ) : (
                      <Megaphone className="w-3 h-3 shrink-0" />
                    )}
                    <span>{ad.platformLabel || "Meta Ad"}</span>
                    {isVideoAd && (
                      <span className="rounded bg-emerald-100 px-1 py-0.2 text-[9.5px] font-semibold text-[#008069]">
                        Video
                      </span>
                    )}
                    {ad.sourceId && (
                      <span className="font-mono text-[10px] text-[#54656f]">
                        • ID {ad.sourceId}
                      </span>
                    )}
                  </div>
                  {ad.headline && (
                    <div className="text-[12px] font-semibold text-[#111b21] line-clamp-1">
                      {ad.headline}
                    </div>
                  )}
                  {(ad.body || fallbackBody) && (
                    <div className="text-[11.5px] text-[#54656f] line-clamp-2 leading-snug">
                      {ad.body || fallbackBody}
                    </div>
                  )}
                  {ad.referredProduct?.productRetailerId && (
                    <div className="text-[10.5px] font-mono text-[#54656f]">
                      Product ID: {ad.referredProduct.productRetailerId}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-3 pt-0.5">
                    {safeAdUrl && (
                      <a
                        href={safeAdUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#008069] hover:underline"
                      >
                        <span>View Ad</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                    {safeVideoUrl && (
                      <a
                        href={safeVideoUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#008069] hover:underline"
                      >
                        <span>Watch Ad Video</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                </div>
              </div>
            );
          })()}

        {msgMedia && (
          <MessageMediaRenderer
            media={msgMedia}
            onOpenPreview={onOpenMediaPreview}
          />
        )}

        {msgMedia?.mediaType === "AUDIO" && (
          <VoiceNoteInsightCard
            messageId={m.id}
            senderName={m.senderName}
            sentAtLabel={formatTimeIst(m.createdAt)}
            voiceTranscript={m.metadata?.voiceTranscript as VoiceTranscriptMetadata | undefined}
            isTranscribingVoice={isTranscribingVoice}
            onTranscribeVoiceNote={onTranscribeVoiceNote}
            onCopyToast={onCopyToast}
          />
        )}

        {msgMedia &&
          (msgMedia.mediaType === "IMAGE" || msgMedia.mediaType === "DOCUMENT") &&
          (() => {
            const specs = m.metadata?.extractedSpecs as
              | {
                  productType?: string;
                  material?: string;
                  thickness?: string;
                  dimensions?: string;
                  quantity?: string;
                  finishOrColor?: string;
                  deliveryCity?: string;
                  customNotes?: string;
                  missingDetails?: string[];
                }
              | undefined;
            if (specs?.productType || specs?.dimensions || specs?.material) {
              const fields: Array<[string, string | undefined]> = [
                ["Product", specs.productType],
                ["Material", specs.material],
                ["Thickness", specs.thickness],
                ["Size", specs.dimensions],
                ["Qty", specs.quantity],
                ["Finish", specs.finishOrColor],
                ["City", specs.deliveryCity],
              ];
              return (
                <div className="my-1.5 rounded-lg bg-emerald-50/85 border border-emerald-200 px-2.5 py-2 text-[11.5px] space-y-1">
                  <div className="flex items-center justify-between gap-2 font-semibold text-[#008069]">
                    <span className="inline-flex items-center gap-1">
                      <ClipboardList className="w-3.5 h-3.5" />
                      <span>Extracted Quote Specs</span>
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-0.5 text-[#111b21]">
                    {fields
                      .filter(([, val]) => Boolean(val && val.trim()))
                      .map(([label, val]) => (
                        <div key={label}>
                          <span className="font-semibold text-[#54656f]">{label}:</span>{" "}
                          <span>{val}</span>
                        </div>
                      ))}
                    {specs.customNotes && (
                      <div className="text-[11px] text-[#3b4a54] pt-0.5">
                        {specs.customNotes}
                      </div>
                    )}
                    {specs.missingDetails && specs.missingDetails.length > 0 && (
                      <div className="text-[11px] text-amber-800 pt-0.5">
                        Ask customer: {specs.missingDetails.join(", ")}
                      </div>
                    )}
                  </div>
                </div>
              );
            }
            if (!isOutbound && onExtractMediaSpecs) {
              return (
                <div className="mb-1.5">
                  <button
                    type="button"
                    disabled={isExtractingSpecs}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      onExtractMediaSpecs(m.id);
                    }}
                    className="cc-press inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/90 hover:bg-white border border-black/10 text-[11px] font-semibold text-[#008069] cursor-pointer disabled:opacity-50"
                  >
                    {isExtractingSpecs ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <ClipboardList className="w-3 h-3" />
                    )}
                    <span>
                      {isExtractingSpecs ? "Extracting specs..." : "Extract Specs"}
                    </span>
                  </button>
                </div>
              );
            }
            return null;
          })()}

        {locationPin ? (
          <div className="mb-1 rounded-md border border-[#008069]/30 bg-[#e8f5f0]/50 p-2.5 space-y-1.5">
            <div className="flex items-start gap-2">
              <span className="w-7 h-7 rounded-full bg-[#008069] text-white flex items-center justify-center shrink-0 mt-0.5">
                <MapPin className="w-3.5 h-3.5" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-xs font-bold text-[#111b21] truncate">
                  {locationPin.name}
                </div>
                {locationPin.address && (
                  <div className="text-[11.5px] text-[#54656f] leading-snug mt-0.5">
                    {locationPin.address}
                  </div>
                )}
              </div>
            </div>
            <div className="flex items-center gap-1.5 pt-1">
              <a
                href={locationPin.mapsUrl}
                target="_blank"
                rel="noreferrer"
                className="flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-md bg-white hover:bg-emerald-50 border border-[#00a884]/40 text-[#008069] text-xs font-semibold shadow-2xs transition"
              >
                <MapPin className="w-3.5 h-3.5" />
                <span>Open in Google Maps</span>
                <ExternalLink className="w-3 h-3" />
              </a>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(locationPin.mapsUrl);
                  onCopyToast("Copied Google Maps link.");
                }}
                title={`Copy ${locationPin.mapsUrl}`}
                aria-label="Copy Google Maps link"
                className="p-1.5 rounded-md bg-white hover:bg-neutral-50 border border-black/10 text-[#54656f] hover:text-[#111b21] cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        ) : !isOutbound &&
          (Boolean(m.metadata?.unsupportedAttachment) ||
            /^\[(?:Unsupported Attachment|Message|Empty WhatsApp Message)\]$/i.test(
              String(m.body || "").trim()
            )) ? (
          <div className="my-0.5 rounded-md border border-amber-200 bg-amber-50/75 px-2.5 py-2 text-[12.5px] text-amber-950 space-y-0.5">
            <div className="font-semibold text-[12px]">
              {String(m.body || "").trim() === "[Message]"
                ? "WhatsApp item had no readable text"
                : String(m.body || "").replace(/^\[|\]$/g, "")}
            </div>
            <div className="text-[11.5px] text-amber-900/90 leading-snug">
              {m.metadata?.unsupportedReason
                ? String(m.metadata.unsupportedReason)
                : String(m.body || "").trim() === "[Message]"
                ? "Customer sent a reaction, poll, view-once item, or special WhatsApp element that could not be shown as text."
                : "WhatsApp did not deliver this attachment format (for example view-once media, a poll, or an edited message). Ask the customer to resend as a regular photo, PDF, or text message."}
            </div>
          </div>
        ) : msgMedia && isStandaloneMediaPlaceholder(m.body, msgMedia.mediaType) ? null : isTemplateBubble ? (
          <div className="mt-0.5 rounded-lg border border-black/10 bg-white/80 px-3 py-2 text-[#111b21] space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-[11px] text-[#54656f]">
              <span className="font-medium text-[#111b21] truncate">
                {String(
                  tplPreview?.name ||
                    m.templateName ||
                    (m.billingCategory === "UTILITY"
                      ? "Utility Template"
                      : m.billingCategory === "AUTHENTICATION"
                        ? "Auth Template"
                        : "WhatsApp Template")
                ).replace(/_/g, " ")}
              </span>
              {(tplPreview?.category || m.billingCategory) && (
                <span className="shrink-0 rounded bg-neutral-100 px-1.5 py-0.5 text-[10px] font-medium text-neutral-700 border border-neutral-200">
                  {(tplPreview?.category || m.billingCategory) === "UTILITY"
                    ? "Utility"
                    : (tplPreview?.category || m.billingCategory) === "AUTHENTICATION"
                      ? "Auth"
                      : "Marketing"}
                </span>
              )}
            </div>
            {!msgMedia && tplPreview?.headerMediaUrl && (
              <div className="overflow-hidden rounded-md border border-black/10 bg-neutral-50">
                {String(tplPreview.headerType || "").toUpperCase() === "IMAGE" ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={tplPreview.headerMediaUrl}
                    alt={String(tplPreview.name || "Template media")}
                    className="max-h-44 w-full object-cover"
                    loading="lazy"
                    decoding="async"
                  />
                ) : (
                  <a
                    href={tplPreview.headerMediaUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center justify-between gap-2 px-2.5 py-2 text-[12px] font-medium text-[#008069] hover:underline"
                  >
                    <span className="truncate">Open attached template file</span>
                    <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                  </a>
                )}
              </div>
            )}
            {tplPreview?.headerText && (
              <p className="text-[13px] font-semibold leading-snug text-[#111b21]">
                {tplPreview.headerText}
              </p>
            )}
            <WhatsAppFormattedText
              text={displayTemplateBody}
              className="text-[14px] leading-[20px] font-normal tracking-normal"
              onPhoneClick={onOpenNewChatWithPhone}
            />
            {tplPreview?.footerText && (
              <p className="text-[11px] leading-snug text-[#54656f]">
                {tplPreview.footerText}
              </p>
            )}
            {!ctaButton && Array.isArray(tplPreview?.buttons) && tplPreview.buttons.length > 0 && (
              <div className="pt-1.5 mt-1 border-t border-black/10 space-y-1">
                {tplPreview.buttons.map((btn, idx) => {
                  const btnText = String(btn.text || "Open");
                  const btnType = String(btn.type || "").toUpperCase();
                  if (btnType === "URL" && btn.url && /^https?:\/\//i.test(btn.url)) {
                    return (
                      <a
                        key={`${btnText}-${idx}`}
                        href={btn.url}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center justify-center gap-1.5 w-full rounded-md border border-[#008069]/25 bg-white px-2.5 py-1.5 text-[12px] font-medium text-[#008069] hover:bg-[#f0f9f6] transition-colors"
                      >
                        <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{btnText}</span>
                      </a>
                    );
                  }
                  if (btnType === "PHONE_NUMBER" && btn.phoneNumber) {
                    return (
                      <a
                        key={`${btnText}-${idx}`}
                        href={`tel:${btn.phoneNumber}`}
                        className="flex items-center justify-center gap-1.5 w-full rounded-md border border-[#008069]/25 bg-white px-2.5 py-1.5 text-[12px] font-medium text-[#008069] hover:bg-[#f0f9f6] transition-colors"
                      >
                        <span className="truncate">{btnText} ({btn.phoneNumber})</span>
                      </a>
                    );
                  }
                  return (
                    <div
                      key={`${btnText}-${idx}`}
                      className="flex items-center justify-center w-full rounded-md border border-neutral-200 bg-neutral-50 px-2.5 py-1.5 text-[12px] font-medium text-neutral-700"
                    >
                      <span className="truncate">{btnText}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ) : parsedReaction ? (
          <div className="inline-flex items-center gap-1.5 text-[13px] text-[#3b4a54]">
            {parsedReaction.emoji && (
              <span className="text-[16px] leading-none">{parsedReaction.emoji}</span>
            )}
            <span>
              {parsedReaction.isRemoval
                ? "Removed a reaction"
                : `Reacted ${parsedReaction.emoji} to ${
                    quotedReply ? "your message" : "an earlier message"
                  }`}
            </span>
          </div>
        ) : (
          <WhatsAppFormattedText
            text={isOutbound ? sanitizeLeakedAiJsonText(m.body) : m.body}
            className="text-[14px] leading-[20px] font-normal tracking-normal"
            onPhoneClick={onOpenNewChatWithPhone}
          />
        )}

        {isTranslating && !hasTranslation && (
          <div className="mt-2 pt-1.5 border-t border-black/10 flex items-center gap-2 text-[12px] font-medium text-[#008069]">
            <AiThinkingOrb
              state="connecting"
              size={20}
              theme="light"
              label="Translating to English"
            />
            <ThinkingLine
              steps={[
                "Translating to English...",
                "Saving translation for your team...",
              ]}
              size="xs"
            />
          </div>
        )}

        {hasTranslation && savedTranslation && (
          <div className="mt-2 pt-1.5 border-t border-black/10 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#008069]">
                <Languages className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {isOutbound
                    ? `English meaning (sent in ${savedTranslation.sourceLanguage})`
                    : `English translation (from ${savedTranslation.sourceLanguage})`}
                </span>
              </span>
              <button
                type="button"
                onClick={(ev) => {
                  ev.stopPropagation();
                  setHideTranslation((v) => !v);
                }}
                className="text-[11px] font-medium text-[#54656f] hover:text-[#111b21] cursor-pointer"
              >
                {hideTranslation ? "Show" : "Hide"}
              </button>
            </div>
            {!hideTranslation && (
              <div className="rounded-lg bg-black/[0.035] px-2.5 py-1.5 text-[13px] leading-relaxed text-[#1f2c33]">
                <WhatsAppFormattedText
                  text={savedTranslation.englishText}
                  className="text-[13px] leading-relaxed"
                  onPhoneClick={onOpenNewChatWithPhone}
                />
              </div>
            )}
          </div>
        )}

        {ctaButton && (
          <div className="mt-2 pt-2 border-t border-black/10 space-y-1.5">
            {(ctaButton.orderId || ctaButton.providerName) && (
              <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11px] text-[#54656f]">
                {ctaButton.orderId && (
                  <span className="font-mono font-semibold text-[#111b21]">
                    Order #{ctaButton.orderId}
                  </span>
                )}
                {ctaButton.providerName && (
                  <span className="px-1.5 py-0.5 rounded bg-white/80 text-[#008069] font-medium">
                    {ctaButton.providerName}
                    {ctaButton.awbNumber ? ` • AWB ${ctaButton.awbNumber}` : ""}
                  </span>
                )}
              </div>
            )}
            <div className="flex items-center gap-1.5">
              <a
                href={ctaButton.url}
                target="_blank"
                rel="noreferrer"
                className="flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-md bg-white/95 hover:bg-white border border-[#00a884]/35 text-[#008069] text-xs font-semibold shadow-2xs transition"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>{ctaButton.label}</span>
              </a>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(ctaButton.url);
                  onCopyToast(`Copied ${ctaButton.url}`);
                }}
                title={`Copy ${ctaButton.url}`}
                aria-label="Copy tracking link"
                className="p-1.5 rounded-md bg-white/90 hover:bg-white border border-black/10 text-[#54656f] hover:text-[#111b21] cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="text-[11px] font-mono text-[#54656f] truncate">
              {ctaButton.url}
            </div>
          </div>
        )}

        <div className="flex items-center justify-end gap-1.5 mt-1 text-[12px] leading-[16px] font-normal tracking-[0.01em] tabular-nums text-[#667781]">
          <span>{formatTimeIst(m.createdAt)}</span>
          {isOutbound && (
            <WhatsAppMessageTicks
              status={m.deliveryStatus}
              showLabel
              size={14}
            />
          )}
        </div>
        {mobileActionsOpen && (
          <div className="sm:hidden flex flex-wrap items-center gap-1 mt-1.5 pt-1.5 border-t border-black/10">
            <button
              type="button"
              onClick={(ev) => {
                ev.stopPropagation();
                setMobileActionsOpen(false);
                onStartReplyToMessage(m);
              }}
              className="cc-press inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white border border-black/10 text-[11px] font-medium text-[#111b21]"
            >
              <CornerUpLeft className="w-3 h-3" />
              <span>Reply</span>
            </button>
            <button
              type="button"
              onClick={(ev) => {
                ev.stopPropagation();
                setMobileActionsOpen(false);
                onStartNoteReplyToMessage(m);
              }}
              className="cc-press inline-flex items-center gap-1 px-2 py-1 rounded-md bg-amber-50 border border-amber-200 text-[11px] font-medium text-amber-900"
            >
              <StickyNote className="w-3 h-3" />
              <span>Note</span>
            </button>
            {canTranslateManual && (
              <button
                type="button"
                onClick={(ev) => {
                  ev.stopPropagation();
                  setMobileActionsOpen(false);
                  onTranslateMessage?.(m.id);
                }}
                className="cc-press inline-flex items-center gap-1 px-2 py-1 rounded-md bg-emerald-50 border border-emerald-200 text-[11px] font-medium text-[#008069]"
              >
                <Languages className="w-3 h-3" />
                <span>Translate</span>
              </button>
            )}
            {isAcrioBubble && onCorrectAcrioMessage && (
              <button
                type="button"
                onClick={(ev) => {
                  ev.stopPropagation();
                  setMobileActionsOpen(false);
                  onCorrectAcrioMessage(m);
                }}
                className="cc-press inline-flex items-center gap-1 px-2 py-1 rounded-md bg-emerald-50 border border-emerald-200 text-[11px] font-medium text-[#008069]"
              >
                <GraduationCap className="w-3 h-3" />
                <span>Correct AI</span>
              </button>
            )}
            <button
              type="button"
              onClick={(ev) => {
                ev.stopPropagation();
                setMobileActionsOpen(false);
                void navigator.clipboard?.writeText(stripWhatsAppFormatting(m.body));
                onCopyToast("Message text copied.");
              }}
              className="cc-press inline-flex items-center gap-1 px-2 py-1 rounded-md bg-white border border-black/10 text-[11px] font-medium text-[#54656f]"
            >
              <Copy className="w-3 h-3" />
              <span>Copy</span>
            </button>
          </div>
        )}
        {isOutbound &&
          m.deliveryStatus === "FAILED" &&
          (() => {
            const rawErrMsg = m.metadata?.errorMessage
              ? String(m.metadata.errorMessage)
              : "Message could not be delivered.";
            const explained = explainMetaWhatsAppError(
              m.metadata?.errorCode as string | number | undefined,
              rawErrMsg,
              m.metadata?.errorDetails ? String(m.metadata.errorDetails) : null
            );
            const isWindowClosedErr =
              String(explained.code || "") === "131047" ||
              /24-hour|window/i.test(`${rawErrMsg} ${explained.summary}`);
            const isMarketingCapErr = String(explained.code || "") === "131049";
            const useUtilityTemplateBtn = isWindowClosedErr || isMarketingCapErr;
            const canResendAsDoc =
              Boolean(msgMedia) &&
              msgMedia?.mediaType !== "DOCUMENT" &&
              (String(explained.code || "") === "131053" ||
                msgMedia?.mediaType === "AUDIO" ||
                msgMedia?.mediaType === "VIDEO" ||
                msgMedia?.mediaType === "IMAGE");
            const isPlaceholderExternalOutbound = Boolean(
              m.metadata?.externalOutbound && m.metadata?.syncedFromMetaStatus
            );

            return (
              <div className="mt-1.5 rounded-md bg-red-50/90 border border-red-200 px-2.5 py-2 text-[11px] text-red-900 leading-snug break-words text-left space-y-1.5">
                <div>
                  <div className="font-semibold">
                    {explained.summary}
                    {explained.code ? (
                      <span className="ml-1 font-normal text-red-700">
                        (Code {explained.code})
                      </span>
                    ) : null}
                  </div>
                  {explained.suggestion && (
                    <div className="text-[11px] text-red-800 mt-0.5">
                      Next step: {explained.suggestion}
                    </div>
                  )}
                  {isPlaceholderExternalOutbound && (
                    <div className="text-[11px] text-red-800 mt-0.5">
                      Sent outside this portal. Original message text was not saved here, so please send a fresh reply if needed.
                    </div>
                  )}
                </div>
                {((isMarketingCapErr && onOpenTemplateDialog) ||
                  (!isPlaceholderExternalOutbound &&
                    (onRetryFailedMessage || (isWindowClosedErr && onOpenTemplateDialog)))) && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    {useUtilityTemplateBtn && onOpenTemplateDialog ? (
                      <button
                        type="button"
                        onClick={onOpenTemplateDialog}
                        className="px-2 py-1 rounded bg-[#008069] hover:bg-[#006b57] text-white text-[11px] font-semibold cursor-pointer"
                      >
                        {isMarketingCapErr ? "Send Utility Template" : "Send Template Instead"}
                      </button>
                    ) : (
                      onRetryFailedMessage &&
                      !m.id.startsWith("optimistic_") && (
                        <button
                          type="button"
                          onClick={() => onRetryFailedMessage(m.id)}
                          className="inline-flex items-center gap-1 px-2 py-1 rounded bg-rose-700 hover:bg-rose-800 text-white text-[11px] font-semibold cursor-pointer"
                        >
                          <RefreshCw className="w-3 h-3" />
                          <span>Retry Send</span>
                        </button>
                      )
                    )}
                    {canResendAsDoc &&
                      onRetryFailedMessage &&
                      !useUtilityTemplateBtn &&
                      !m.id.startsWith("optimistic_") && (
                      <button
                        type="button"
                        onClick={() =>
                          onRetryFailedMessage(m.id, { asDocument: true })
                        }
                        className="px-2 py-1 rounded bg-white hover:bg-rose-50 border border-rose-300 text-rose-800 text-[11px] font-semibold cursor-pointer"
                      >
                        Resend as Document
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })()}
        {reactions &&
          reactions.length > 0 &&
          (() => {
            const totalReactions = reactions.reduce((sum, r) => sum + r.count, 0);
            const tooltipText = reactions
              .map((r) => `${r.senders.join(", ")} reacted ${r.emoji}`)
              .join(" | ");
            return (
              <div
                title={tooltipText}
                aria-label={tooltipText}
                className={`absolute -bottom-3 ${
                  isOutbound ? "right-2.5" : "left-2.5"
                } z-10 inline-flex items-center gap-1 rounded-full bg-white border border-black/10 px-2 py-0.5 shadow-sm text-[13px] leading-none text-[#111b21] select-none`}
              >
                {reactions.map((r) => (
                  <span key={r.emoji} className="inline-flex items-center">
                    {r.emoji}
                  </span>
                ))}
                {totalReactions > 1 && (
                  <span className="text-[11px] font-medium text-[#54656f] tabular-nums pl-0.5">
                    {totalReactions}
                  </span>
                )}
              </div>
            );
          })()}
      </div>
      {isOutbound && (
        <StaffAvatar
          name={m.senderName}
          photoUrl={replyAvatarPhotoUrl}
          isAcrio={isAcrioSender}
          size="sm"
          className="mb-0.5"
        />
      )}
    </div>
  );
});
