"use client";

import React, { useState } from "react";
import { Camera, FileText, Film, Mic, Play } from "lucide-react";
import { stripWhatsAppFormatting } from "@cc/ui";
import type { QuotedMessageRef } from "@/lib/inbox-server-data";
import { isStandaloneMediaPlaceholder } from "./inbox-helpers";

export interface QuotedReplyDisplayInfo {
  mediaKind: "IMAGE" | "VIDEO" | "AUDIO" | "DOCUMENT" | null;
  labelText: string;
  hasCaption: boolean;
}

export function describeQuotedReplyDisplay(
  quoted: QuotedMessageRef
): QuotedReplyDisplayInfo {
  const cleanedBody = stripWhatsAppFormatting(String(quoted.body || "")).trim();
  const explicitKind = quoted.mediaType || null;

  let inferredKind = explicitKind;
  if (!inferredKind) {
    if (/^\[(image|photo|img|picture)\]$/i.test(cleanedBody)) {
      inferredKind = "IMAGE";
    } else if (/^\[video\]$/i.test(cleanedBody)) {
      inferredKind = "VIDEO";
    } else if (/^\[(voice\s*note|audio|voice|ptt)\]$/i.test(cleanedBody)) {
      inferredKind = "AUDIO";
    } else if (/^\[(document|file|pdf)\]$/i.test(cleanedBody)) {
      inferredKind = "DOCUMENT";
    }
  }

  const isPlaceholder =
    !cleanedBody ||
    isStandaloneMediaPlaceholder(cleanedBody, inferredKind || undefined) ||
    /^\[(image|photo|img|picture|video|voice\s*note|audio|voice|ptt|document|file|pdf|sticker|location)\]$/i.test(
      cleanedBody
    );

  if (inferredKind === "IMAGE") {
    return {
      mediaKind: "IMAGE",
      labelText: isPlaceholder ? "Photo" : cleanedBody,
      hasCaption: !isPlaceholder,
    };
  }
  if (inferredKind === "VIDEO") {
    return {
      mediaKind: "VIDEO",
      labelText: isPlaceholder ? "Video" : cleanedBody,
      hasCaption: !isPlaceholder,
    };
  }
  if (inferredKind === "AUDIO") {
    return {
      mediaKind: "AUDIO",
      labelText: isPlaceholder ? "Voice note" : cleanedBody,
      hasCaption: !isPlaceholder,
    };
  }
  if (inferredKind === "DOCUMENT") {
    return {
      mediaKind: "DOCUMENT",
      labelText: isPlaceholder ? quoted.fileName || "Document" : cleanedBody,
      hasCaption: !isPlaceholder,
    };
  }

  return {
    mediaKind: null,
    labelText: cleanedBody,
    hasCaption: Boolean(cleanedBody),
  };
}

export function QuotedReplyMediaThumb({
  quoted,
  mediaKind,
  compact = false,
}: {
  quoted: QuotedMessageRef;
  mediaKind: "IMAGE" | "VIDEO" | "AUDIO" | "DOCUMENT" | null;
  compact?: boolean;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const [vidFailed, setVidFailed] = useState(false);

  if (mediaKind !== "IMAGE" && mediaKind !== "VIDEO" && mediaKind !== "DOCUMENT") {
    return null;
  }

  const sizeCls = compact ? "w-11 h-11" : "w-12 h-12";

  if (mediaKind === "IMAGE") {
    if (quoted.mediaUrl && !imgFailed) {
      return (
        <div
          className={`${sizeCls} rounded-md overflow-hidden shrink-0 bg-neutral-200/70 border border-black/10`}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={quoted.mediaUrl}
            alt={quoted.fileName || "Quoted photo"}
            className="w-full h-full object-cover"
            loading="lazy"
            decoding="async"
            onError={() => setImgFailed(true)}
          />
        </div>
      );
    }
    return (
      <div
        className={`${sizeCls} rounded-md shrink-0 bg-neutral-200/80 border border-black/10 flex items-center justify-center text-[#54656f]`}
      >
        <Camera className="w-4 h-4" />
      </div>
    );
  }

  if (mediaKind === "VIDEO") {
    if (quoted.mediaUrl && !vidFailed) {
      return (
        <div
          className={`relative ${sizeCls} rounded-md overflow-hidden shrink-0 bg-neutral-900 border border-black/10`}
        >
          <video
            src={quoted.mediaUrl}
            preload="none"
            muted
            playsInline
            onError={() => setVidFailed(true)}
            className="w-full h-full object-cover opacity-90"
          />
          <span className="absolute inset-0 flex items-center justify-center bg-black/25">
            <Play className="w-3.5 h-3.5 text-white fill-white" />
          </span>
        </div>
      );
    }
    return (
      <div
        className={`${sizeCls} rounded-md shrink-0 bg-neutral-800 text-white flex items-center justify-center`}
      >
        <Film className="w-4 h-4" />
      </div>
    );
  }

  return (
    <div
      className={`${sizeCls} rounded-md shrink-0 bg-white/90 border border-[#d1d7db] flex items-center justify-center text-[#008069]`}
    >
      <FileText className="w-4 h-4" />
    </div>
  );
}

export function QuotedReplyCard({
  quoted,
  variant,
  onJump,
}: {
  quoted: QuotedMessageRef;
  variant: "bubble_out" | "bubble_in" | "note";
  onJump: () => void;
}) {
  const info = describeQuotedReplyDisplay(quoted);
  const quotedIsAcrio =
    quoted.senderType === "ACRIO" || quoted.senderName === "ACRIO";
  const quotedIsOutbound = quoted.direction === "OUTBOUND";

  const accentBorderCls =
    variant === "note"
      ? "border-amber-600"
      : quotedIsAcrio
      ? "border-sky-600"
      : quotedIsOutbound
      ? "border-[#008069]"
      : "border-[#e31837]";

  const surfaceCls =
    variant === "note"
      ? "bg-amber-100/85 hover:bg-amber-200/70"
      : variant === "bubble_out"
      ? "bg-[#cfe9ba]/75 hover:bg-[#c5e4ae]"
      : "bg-[#f0f2f5] hover:bg-[#e6eaee]";

  const senderCls =
    variant === "note"
      ? "text-amber-950"
      : quotedIsAcrio
      ? "text-sky-800"
      : quotedIsOutbound
      ? "text-[#008069]"
      : "text-[#e31837]";

  const bodyCls =
    variant === "note" ? "text-amber-900/85" : "text-[#54656f]";

  return (
    <button
      type="button"
      onClick={(ev) => {
        ev.stopPropagation();
        onJump();
      }}
      data-tooltip="Jump to original message"
      className={`w-full text-left my-1 rounded-md border-l-[3.5px] transition-colors cursor-pointer flex items-stretch justify-between gap-2.5 overflow-hidden ${accentBorderCls} ${surfaceCls}`}
    >
      <div className="min-w-0 flex-1 px-2.5 py-1.5 flex flex-col justify-center">
        <div className={`text-[11px] font-semibold truncate ${senderCls}`}>
          {quoted.senderName}
        </div>
        <div
          className={`flex items-center gap-1.5 text-[12px] leading-snug mt-0.5 min-w-0 ${bodyCls}`}
        >
          {info.mediaKind === "IMAGE" && (
            <Camera className="w-3.5 h-3.5 shrink-0 opacity-80" />
          )}
          {info.mediaKind === "VIDEO" && (
            <Film className="w-3.5 h-3.5 shrink-0 opacity-80" />
          )}
          {info.mediaKind === "AUDIO" && (
            <Mic className="w-3.5 h-3.5 shrink-0 text-[#008069]" />
          )}
          {info.mediaKind === "DOCUMENT" && (
            <FileText className="w-3.5 h-3.5 shrink-0 text-[#008069]" />
          )}
          <span className="line-clamp-2 break-words">{info.labelText}</span>
        </div>
      </div>

      {info.mediaKind && info.mediaKind !== "AUDIO" && (
        <div className="p-1 pl-0 flex items-center shrink-0">
          <QuotedReplyMediaThumb quoted={quoted} mediaKind={info.mediaKind} />
        </div>
      )}
    </button>
  );
}
