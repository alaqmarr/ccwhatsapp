"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  Check,
  Copy,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  Film,
} from "lucide-react";
import { UploadCard, VoiceNotePlayer } from "@cc/ui";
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
  const [imgFailed, setImgFailed] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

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
            {imgFailed ? (
              <div className="px-3 py-5 text-center bg-neutral-50 text-xs text-[#54656f]">
                {media.productName || media.fileName || "Image preview unavailable"}
              </div>
            ) : (
              /* eslint-disable-next-line @next/next/no-img-element */
              <img
                src={media.url}
                alt={media.productName || media.fileName || "Attached image"}
                loading="lazy"
                decoding="async"
                className="w-full max-h-60 object-contain bg-white"
                onError={() => setImgFailed(true)}
              />
            )}
          </button>
          <div className="absolute top-1.5 right-1.5 flex items-center gap-1 opacity-100 sm:opacity-0 sm:group-hover/img:opacity-100 transition-opacity duration-150">
            <button
              type="button"
              onClick={async (e) => {
                e.stopPropagation();
                const ok = await copyImageUrlToClipboard(media.url);
                if (ok) {
                  setCopiedImg(true);
                  if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
                  copyTimerRef.current = setTimeout(() => setCopiedImg(false), 1600);
                }
              }}
              title="Copy image (Ctrl+C)"
              aria-label="Copy image"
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
              aria-label="Preview full screen"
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
              aria-label="Download image"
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
            preload="none"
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
                aria-label="Download video"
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
    return (
      <div className="my-1.5 w-full max-w-[280px] sm:max-w-[320px]">
        <VoiceNotePlayer
          url={media.url}
          downloadUrl={media.downloadUrl}
          fileName={media.fileName || "Voice note"}
        />
      </div>
    );
  }

  const badge = getFileExtensionBadge(media.fileName, media.mimeType);
  const isPdf = badge === "PDF" || media.mimeType.includes("pdf");
  const sizeLabel = formatFileSize(media.sizeBytes);

  return (
    <div className="my-1.5 rounded-xl bg-white/95 border border-black/10 p-3 w-full min-w-0 sm:min-w-[240px] max-w-[340px] shadow-2xs">
      <div className="flex items-start gap-3 min-w-0">
        <div
          className={`w-10 h-10 rounded-lg flex flex-col items-center justify-center shrink-0 font-bold text-[11px] ${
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

function mapAttachmentMediaType(
  mediaType: StagedComposerAttachment["mediaType"]
): "IMAGE" | "VIDEO" | "AUDIO" | "DOCUMENT" | "FILE" {
  if (
    mediaType === "IMAGE" ||
    mediaType === "VIDEO" ||
    mediaType === "AUDIO" ||
    mediaType === "DOCUMENT"
  ) {
    return mediaType;
  }
  return "FILE";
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
      <div className="rounded-xl bg-white px-3 py-2 border border-[#008069]/45 shadow-2xs space-y-2 cc-msg-in">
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
        <div className="flex items-stretch gap-2 overflow-x-auto pb-1">
          {list.map((att, idx) => (
            <UploadCard
              key={`${att.url}_${idx}`}
              compact
              className="w-56 shrink-0"
              fileName={att.productName || att.fileName}
              subtitle={att.productName ? att.fileName : undefined}
              sizeLabel={formatFileSize(att.sizeBytes) || null}
              mediaType={mapAttachmentMediaType(att.mediaType)}
              previewUrl={att.mediaType === "IMAGE" ? att.url : null}
              status="ready"
              badgeLabel={att.mediaType}
              onRemove={onRemoveAt ? () => onRemoveAt(idx) : undefined}
              removeLabel="Remove item"
            />
          ))}
        </div>
      </div>
    );
  }

  const sizeText = formatFileSize(attachment.sizeBytes);
  const subtitleParts = [
    attachment.productName ? attachment.fileName : "",
    attachment.variantName ? `Variant: ${attachment.variantName}` : "",
    "Add an optional caption below and press Send",
  ].filter(Boolean);

  if (attachment.mediaType === "AUDIO") {
    return (
      <div className="rounded-xl bg-white px-3 py-2.5 border border-[#008069]/45 shadow-2xs space-y-2 cc-msg-in">
        <div className="flex items-center justify-between gap-2">
          <span className="px-2 py-0.5 rounded bg-[#e8f5f0] text-[#008069] text-[11px] font-semibold">
            Ready to send • Voice preview{sizeText ? ` (${sizeText})` : ""}
          </span>
          <button
            type="button"
            onClick={onClear}
            className="text-[11px] font-semibold text-rose-600 hover:underline cursor-pointer"
          >
            Remove
          </button>
        </div>
        <VoiceNotePlayer
          url={attachment.url}
          downloadUrl={attachment.url}
          fileName={attachment.fileName || "Voice note preview"}
        />
      </div>
    );
  }

  return (
    <UploadCard
      fileName={attachment.productName || attachment.fileName}
      subtitle={subtitleParts.join(" • ")}
      sizeLabel={sizeText || null}
      mediaType={mapAttachmentMediaType(attachment.mediaType)}
      previewUrl={attachment.mediaType === "IMAGE" ? attachment.url : null}
      status="ready"
      badgeLabel={`Ready to send • ${attachment.mediaType}`}
      onRemove={onClear}
      removeLabel="Remove attachment"
    />
  );
}
