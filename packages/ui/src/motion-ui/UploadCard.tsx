"use client";

import React from "react";

export interface UploadCardProps {
  fileName: string;
  subtitle?: string;
  sizeLabel?: string | null;
  mediaType?: "IMAGE" | "VIDEO" | "AUDIO" | "DOCUMENT" | "FILE";
  previewUrl?: string | null;
  status?: "uploading" | "ready" | "error";
  progress?: number;
  errorText?: string | null;
  badgeLabel?: string;
  compact?: boolean;
  onRemove?: () => void;
  removeLabel?: string;
  className?: string;
}

export const UploadCard = React.memo(function UploadCard({
  fileName,
  subtitle,
  sizeLabel,
  mediaType = "FILE",
  previewUrl,
  status = "ready",
  progress,
  errorText,
  badgeLabel,
  compact = false,
  onRemove,
  removeLabel = "Remove file",
  className = "",
}: UploadCardProps) {
  const isUploading = status === "uploading";
  const isError = status === "error";
  const thumbSize = compact ? "w-9 h-9" : "w-11 h-11";

  const clampedProgress =
    typeof progress === "number" && Number.isFinite(progress)
      ? Math.max(0, Math.min(100, progress))
      : null;

  return (
    <div
      className={`cc-msg-in rounded-xl bg-white border shadow-2xs transition-colors ${
        compact ? "px-2.5 py-2" : "px-3 py-2.5"
      } ${
        isError
          ? "border-rose-300 bg-rose-50/45"
          : isUploading
          ? "border-[#00a884]/60"
          : "border-[#008069]/35"
      } ${className}`}
    >
      <div className="flex items-center justify-between gap-2.5 min-w-0">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          {mediaType === "IMAGE" && previewUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={previewUrl}
              alt={fileName}
              loading="lazy"
              decoding="async"
              className={`${thumbSize} rounded-lg object-cover border border-neutral-200 bg-neutral-50 shrink-0`}
            />
          ) : mediaType === "VIDEO" ? (
            <div
              className={`${thumbSize} rounded-lg bg-neutral-900 text-emerald-400 flex items-center justify-center shrink-0`}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.85}
                className="w-4 h-4"
                aria-hidden="true"
              >
                <rect x="3" y="5" width="18" height="14" rx="2" />
                <path strokeLinejoin="round" d="m10 9 5 3-5 3V9Z" />
              </svg>
            </div>
          ) : mediaType === "AUDIO" ? (
            <div
              className={`${thumbSize} rounded-lg bg-emerald-50 border border-emerald-200 text-[#008069] flex items-center justify-center shrink-0`}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.85}
                className="w-4 h-4"
                aria-hidden="true"
              >
                <path strokeLinecap="round" d="M9 18V5l10-2v13" />
                <circle cx="6" cy="18" r="3" />
                <circle cx="16" cy="16" r="3" />
              </svg>
            </div>
          ) : (
            <div
              className={`${thumbSize} rounded-lg bg-[#e8f5f0] border border-[#008069]/25 text-[#008069] flex items-center justify-center shrink-0`}
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.85}
                className="w-4 h-4"
                aria-hidden="true"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"
                />
                <path strokeLinecap="round" strokeLinejoin="round" d="M14 2v6h6" />
              </svg>
            </div>
          )}

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              {isUploading ? (
                <span className="inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded-md bg-[#e8f5f0] text-[#008069] text-[11px] font-semibold">
                  <span className="cc-live-dot" aria-hidden="true" />
                  <span>Uploading</span>
                </span>
              ) : isError ? (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-rose-100 text-rose-800 text-[11px] font-semibold">
                  Upload failed
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-[#e8f5f0] text-[#008069] text-[11px] font-semibold">
                  <svg
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2.1}
                    className="w-3 h-3"
                    aria-hidden="true"
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" d="m3.5 8.5 3 3 6-6.5" />
                  </svg>
                  <span>{badgeLabel || "Ready"}</span>
                </span>
              )}
              {sizeLabel && (
                <span className="text-[11px] font-medium text-[#54656f] tabular-nums">
                  {sizeLabel}
                </span>
              )}
            </div>

            <div
              className="text-xs font-semibold text-[#111b21] truncate mt-0.5"
              title={fileName}
            >
              {fileName}
            </div>

            {isError && errorText ? (
              <div className="text-[11px] text-rose-700 truncate">{errorText}</div>
            ) : subtitle ? (
              <div className="text-[11px] text-[#54656f] truncate">{subtitle}</div>
            ) : null}
          </div>
        </div>

        {onRemove && (
          <button
            type="button"
            onClick={onRemove}
            title={removeLabel}
            aria-label={removeLabel}
            className="inline-flex items-center justify-center min-w-11 min-h-11 sm:min-w-7 sm:min-h-7 p-2 sm:p-1.5 rounded-lg text-[#667781] hover:text-[#111b21] hover:bg-neutral-100 cursor-pointer shrink-0 transition-colors"
          >
            <svg
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              className="w-3.5 h-3.5"
              aria-hidden="true"
            >
              <path strokeLinecap="round" d="M4 4l8 8m0-8-8 8" />
            </svg>
          </button>
        )}
      </div>

      {isUploading && (
        <div className="mt-2">
          {clampedProgress !== null ? (
            <div className="cc-progress-rail">
              <div
                className="cc-progress-fill"
                style={{ transform: `scaleX(${clampedProgress / 100})` }}
              />
            </div>
          ) : (
            <div className="cc-progress-indeterminate rounded-full" />
          )}
        </div>
      )}
    </div>
  );
});
