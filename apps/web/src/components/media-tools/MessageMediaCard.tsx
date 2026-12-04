"use client";

import React, { useRef, useState } from "react";
import {
  Check,
  Copy,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  Film,
  Music,
  X,
} from "lucide-react";
import { copyImageUrlToClipboard } from "@/app/dashboard/inbox/inbox-media-upload";
import {
  formatFileSize,
  getFileExtensionBadge,
  type NormalizedMessageMedia,
  type StagedComposerAttachment,
} from "@/components/media-tools/types";

export function MessageMediaRenderer({
  media,
  onOpenPreview,
}: {
  media: NormalizedMessageMedia;
  onOpenPreview: (media: NormalizedMessageMedia) => void;
}) {
  const [copiedImg, setCopiedImg] = useState(false);
  const [audioRate, setAudioRate] = useState<1 | 1.5 | 2>(1);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  if (media.mediaType === "IMAGE") {
    return (
      <div className="my-1.5 w-full">
        <div className="relative group/img rounded-lg overflow-hidden border border-black/10 bg-white w-full max-w-[260px] sm:max-w-[280px]">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onOpenPreview(media);
            }}
            className="block w-full text-left cursor-pointer"
            title="Click to view full size"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={media.url}
              alt={media.productName || media.fileName || "Attached image"}
              loading="lazy"
              className="w-full max-h-60 object-contain bg-white"
            />
          </button>
          <div className="absolute top-1.5 right-1.5 flex items-center gap-1 opacity-100 sm:opacity-0 sm:group-hover/img:opacity-100 transition-opacity duration-150">
            <button
              type="button"
              onClick={async (e) => {
                e.stopPropagation();
                const ok = await copyImageUrlToClipboard(media.url);
                if (ok) {
                  setCopiedImg(true);
                  setTimeout(() => setCopiedImg(false), 1600);
                }
              }}
              title="Copy image (Ctrl+C)"
              className="cc-press p-1.5 rounded-md bg-black/65 hover:bg-black/80 text-white cursor-pointer"
            >
              {copiedImg ? (
                <Check className="w-3.5 h-3.5 text-[#25d366]" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenPreview(media);
              }}
              title="Preview full screen"
              className="cc-press p-1.5 rounded-md bg-black/65 hover:bg-black/80 text-white cursor-pointer"
            >
              <Eye className="w-3.5 h-3.5" />
            </button>
            <a
              href={media.downloadUrl}
              download={media.fileName}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => e.stopPropagation()}
              title="Download image"
              className="cc-press p-1.5 rounded-md bg-black/65 hover:bg-black/80 text-white"
            >
              <Download className="w-3.5 h-3.5" />
            </a>
          </div>
          {media.variantName && (
            <div className="px-2.5 py-1 bg-neutral-50 border-t border-black/8 text-[11px] font-semibold text-[#111b21] flex items-center justify-between gap-2">
              <span>Variant: {media.variantName}</span>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (media.mediaType === "VIDEO") {
    return (
      <div className="my-1.5 w-full">
        <div className="rounded-lg overflow-hidden border border-black/10 bg-black w-full max-w-[260px] sm:max-w-[300px]">
          <video
            src={media.url}
            controls
            preload="metadata"
            className="w-full max-h-60 bg-black"
          />
          <div className="px-2.5 py-1.5 bg-neutral-900 text-white text-[11px] flex items-center justify-between gap-2">
            <span className="truncate font-medium">
              {media.productName || media.fileName || "Video"}
            </span>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenPreview(media);
                }}
                className="px-1.5 py-0.5 rounded bg-white/15 hover:bg-white/25 text-white cursor-pointer"
              >
                Expand
              </button>
              <a
                href={media.downloadUrl}
                download={media.fileName}
                target="_blank"
                rel="noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="p-1 rounded bg-white/15 hover:bg-white/25 text-white"
                title="Download video"
              >
                <Download className="w-3 h-3" />
              </a>
            </div>
          </div>
        </div>
      </div>
    );
  }

  if (media.mediaType === "AUDIO") {
    const cycleSpeed = (e: React.MouseEvent) => {
      e.stopPropagation();
      const next: 1 | 1.5 | 2 = audioRate === 1 ? 1.5 : audioRate === 1.5 ? 2 : 1;
      setAudioRate(next);
      if (audioRef.current) {
        audioRef.current.playbackRate = next;
      }
    };
    return (
      <div className="my-1.5 rounded-lg bg-white/90 border border-black/10 p-2 w-full max-w-[260px] sm:max-w-[300px] space-y-1.5">
        <div className="flex items-center justify-between gap-2 text-[11px] text-[#54656f]">
          <span className="inline-flex items-center gap-1 font-semibold text-[#111b21] truncate">
            <Music className="w-3.5 h-3.5 text-[#00a884] shrink-0" />
            <span className="truncate">{media.fileName || "Audio message"}</span>
          </span>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={cycleSpeed}
              title="Toggle voice note speed (1x, 1.5x, 2x)"
              className="cc-press px-1.5 py-0.5 rounded bg-[#f0f2f5] hover:bg-[#e2e6ea] text-[10px] font-mono font-bold text-[#111b21] cursor-pointer"
            >
              {audioRate}x
            </button>
            <a
              href={media.downloadUrl}
              download={media.fileName}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="p-1 rounded hover:bg-neutral-100 text-[#008069]"
              title="Download audio"
            >
              <Download className="w-3.5 h-3.5" />
            </a>
          </div>
        </div>
        <audio
          ref={audioRef}
          src={media.url}
          controls
          preload="metadata"
          onPlay={() => {
            if (audioRef.current) audioRef.current.playbackRate = audioRate;
          }}
          className="w-full h-8"
        />
      </div>
    );
  }

  const badge = getFileExtensionBadge(media.fileName, media.mimeType);
  const isPdf = badge === "PDF" || media.mimeType.includes("pdf");
  const sizeLabel = formatFileSize(media.sizeBytes);

  return (
    <div className="my-1.5 rounded-xl bg-white/95 border border-black/10 p-3 w-full min-w-[240px] max-w-[340px] shadow-2xs">
      <div className="flex items-start gap-3 min-w-0">
        <div
          className={`w-10 h-10 rounded-lg flex flex-col items-center justify-center shrink-0 font-bold text-[10px] ${
            isPdf
              ? "bg-red-50 text-red-700 border border-red-200"
              : "bg-emerald-50 text-[#008069] border border-emerald-200"
          }`}
        >
          {badge === "XLS" || badge === "CSV" ? (
            <FileSpreadsheet className="w-4 h-4 mb-0.5" />
          ) : (
            <FileText className="w-4 h-4 mb-0.5" />
          )}
          <span>{badge}</span>
        </div>
        <div className="min-w-0 flex-1">
          <div
            className="text-[13px] font-semibold text-[#111b21] leading-snug break-words line-clamp-2"
            title={media.fileName}
          >
            {media.fileName}
          </div>
          <div className="text-[11px] text-[#667781] mt-0.5">
            {badge} Document{sizeLabel ? ` • ${sizeLabel}` : ""}
          </div>
          <div className="flex items-center gap-2 mt-2.5">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenPreview(media);
              }}
              className="cc-press h-7 inline-flex items-center gap-1.5 px-2.5 rounded-lg bg-[#f0f2f5] hover:bg-[#e2e6ea] text-[#111b21] text-[11.5px] font-semibold cursor-pointer"
            >
              <Eye className="w-3.5 h-3.5 text-[#008069]" />
              <span>Preview</span>
            </button>
            <a
              href={media.downloadUrl}
              download={media.fileName}
              target="_blank"
              rel="noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="cc-press h-7 inline-flex items-center gap-1.5 px-2.5 rounded-lg bg-[#008069] hover:bg-[#006b57] text-white text-[11.5px] font-semibold"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download</span>
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}

export function StagedAttachmentBar({
  attachment,
  attachments,
  onClear,
  onRemoveAt,
}: {
  attachment: StagedComposerAttachment;
  attachments?: StagedComposerAttachment[];
  onClear: () => void;
  onRemoveAt?: (index: number) => void;
}) {
  const list =
    attachments && attachments.length > 0 ? attachments : [attachment];

  if (list.length > 1) {
    return (
      <div className="rounded-xl bg-white px-3 py-2 border border-[#008069]/60 shadow-2xs space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="px-2 py-0.5 rounded bg-[#e8f5f0] text-[#008069] text-[11px] font-semibold">
            Ready to send • {list.length} selected items
          </span>
          <button
            type="button"
            onClick={onClear}
            className="text-[11px] font-semibold text-rose-600 hover:underline cursor-pointer"
          >
            Clear all ({list.length})
          </button>
        </div>
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          {list.map((att, idx) => (
            <div
              key={`${att.url}_${idx}`}
              className="relative shrink-0 w-24 rounded-lg border border-neutral-200 bg-neutral-50 p-1.5"
            >
              {att.mediaType === "IMAGE" ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={att.url}
                  alt={att.fileName}
                  className="w-full h-14 rounded object-cover border border-neutral-200 bg-white"
                />
              ) : att.mediaType === "VIDEO" ? (
                <div className="w-full h-14 rounded bg-neutral-900 text-white flex items-center justify-center">
                  <Film className="w-5 h-5 text-emerald-400" />
                </div>
              ) : (
                <div className="w-full h-14 rounded bg-red-50 text-red-700 border border-red-200 flex items-center justify-center text-[10px] font-bold">
                  FILE
                </div>
              )}
              <div
                className="text-[10px] font-medium text-[#111b21] truncate mt-1"
                title={att.productName || att.fileName}
              >
                {att.productName || att.fileName}
              </div>
              {onRemoveAt && (
                <button
                  type="button"
                  onClick={() => onRemoveAt(idx)}
                  title="Remove item"
                  className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-white border border-neutral-300 text-neutral-700 hover:bg-rose-50 hover:text-rose-700 flex items-center justify-center shadow-xs cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  }

  const sizeText = formatFileSize(attachment.sizeBytes);
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg bg-white px-3 py-2 border border-[#00a884] shadow-2xs">
      <div className="flex items-center gap-2.5 min-w-0">
        {attachment.mediaType === "IMAGE" ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={attachment.url}
            alt={attachment.fileName}
            className="w-11 h-11 rounded object-cover border border-neutral-200 bg-white shrink-0"
          />
        ) : attachment.mediaType === "VIDEO" ? (
          <div className="w-11 h-11 rounded bg-neutral-900 text-white flex items-center justify-center shrink-0">
            <Film className="w-5 h-5 text-emerald-400" />
          </div>
        ) : (
          <div className="w-11 h-11 rounded bg-red-50 text-red-700 border border-red-200 flex flex-col items-center justify-center shrink-0 text-[10px] font-bold">
            <FileText className="w-4 h-4" />
            <span>PDF/DOC</span>
          </div>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="px-1.5 py-0.5 rounded bg-[#e8f5f0] text-[#008069] text-[11px] font-semibold">
              Ready to send • {attachment.mediaType}
            </span>
            {attachment.variantName && (
              <span className="px-1.5 py-0.5 rounded bg-neutral-100 text-neutral-800 text-[10px] font-semibold truncate max-w-full">
                Variant: {attachment.variantName}
              </span>
            )}
          </div>
          <div className="text-xs font-semibold text-[#111b21] break-all [overflow-wrap:anywhere] mt-0.5">
            {attachment.productName || attachment.fileName}
          </div>
          <div className="text-[11px] text-[#667781] break-all [overflow-wrap:anywhere]">
            {attachment.fileName}
            {sizeText ? ` • ${sizeText}` : ""} - Add an optional caption below and press Send
          </div>
        </div>
      </div>
      <button
        type="button"
        onClick={onClear}
        className="p-1.5 rounded-md text-[#667781] hover:text-[#111b21] hover:bg-neutral-100 cursor-pointer shrink-0"
        title="Remove attachment"
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}
