"use client";

import React, { useRef, useState } from "react";

export interface RevealUploadProps {
  onFilesSelected: (files: File[]) => void;
  accept?: string;
  multiple?: boolean;
  disabled?: boolean;
  uploading?: boolean;
  uploadingFileName?: string | null;
  title?: string;
  subtitle?: string;
  formats?: string[];
  compact?: boolean;
  className?: string;
}

const DEFAULT_UPLOAD_FORMATS = ["Images", "PDF", "Video", "Docs", "Max 64 MB"];

export function RevealUpload({
  onFilesSelected,
  accept,
  multiple = true,
  disabled = false,
  uploading = false,
  uploadingFileName,
  title = "Drop files here or click to browse",
  subtitle = "Attach photos, PDFs, videos, or documents",
  formats = DEFAULT_UPLOAD_FORMATS,
  compact = false,
  className = "",
}: RevealUploadProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);
  const [isDragging, setIsDragging] = useState(false);

  const isLocked = disabled || uploading;

  function emitFiles(fileList: FileList | null | undefined) {
    if (isLocked) return;
    const picked = fileList ? Array.from(fileList).filter(Boolean) : [];
    if (picked.length === 0) return;
    onFilesSelected(multiple ? picked : [picked[0]]);
  }

  return (
    <div
      role="button"
      tabIndex={isLocked ? -1 : 0}
      aria-disabled={isLocked}
      data-dragging={isDragging ? "true" : "false"}
      onClick={() => {
        if (!isLocked) inputRef.current?.click();
      }}
      onKeyDown={(e) => {
        if (!isLocked && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          inputRef.current?.click();
        }
      }}
      onDragEnter={(e) => {
        if (isLocked) return;
        e.preventDefault();
        dragDepthRef.current += 1;
        setIsDragging(true);
      }}
      onDragOver={(e) => {
        if (isLocked) return;
        e.preventDefault();
      }}
      onDragLeave={(e) => {
        if (isLocked) return;
        e.preventDefault();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setIsDragging(false);
      }}
      onDrop={(e) => {
        if (isLocked) return;
        e.preventDefault();
        dragDepthRef.current = 0;
        setIsDragging(false);
        emitFiles(e.dataTransfer?.files);
      }}
      className={`group cc-reveal-zone relative rounded-xl border-2 border-dashed text-center select-none overflow-hidden ${
        compact ? "p-3.5 sm:p-4" : "p-5 sm:p-6"
      } ${
        isLocked
          ? "border-[#008069]/35 bg-[#f7faf9] cursor-default opacity-80"
          : isDragging
          ? "border-[#008069] bg-[#e8f5f0]/80 cursor-copy"
          : "border-neutral-300 hover:border-[#008069]/70 bg-neutral-50/75 hover:bg-[#f4fbf8] cursor-pointer"
      } ${className}`}
    >
      <input
        ref={inputRef}
        type="file"
        multiple={multiple}
        accept={accept}
        disabled={isLocked}
        className="hidden"
        onChange={(e) => {
          emitFiles(e.target.files);
          e.target.value = "";
        }}
      />

      <div className="flex flex-col items-center gap-2">
        <div
          className={`w-11 h-11 rounded-xl border flex items-center justify-center transition-transform duration-200 ${
            uploading
              ? "bg-white border-[#00a884]/45 text-[#008069]"
              : isDragging
              ? "bg-[#008069] border-[#008069] text-white -translate-y-1 scale-105 shadow-sm"
              : "bg-white border-neutral-200 text-[#008069] group-hover:-translate-y-0.5 group-hover:border-[#008069]/40 shadow-2xs"
          }`}
        >
          {uploading ? (
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              className="w-5 h-5 animate-spin"
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                d="M12 3a9 9 0 0 1 9 9"
              />
            </svg>
          ) : (
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={1.85}
              className="w-5 h-5"
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M12 16V4m0 0-4 4m4-4 4 4"
              />
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"
              />
            </svg>
          )}
        </div>

        <div className="space-y-0.5 max-w-md">
          <div className="text-xs sm:text-[13px] font-semibold text-[#111b21]">
            {uploading
              ? uploadingFileName
                ? `Uploading ${uploadingFileName}...`
                : "Uploading file..."
              : isDragging
              ? "Release to attach file"
              : title}
          </div>
          <p className="text-[11px] text-[#54656f] leading-snug">{subtitle}</p>
        </div>

        {uploading ? (
          <div className="w-full max-w-xs pt-1">
            <div className="cc-progress-indeterminate rounded-full" />
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-center gap-1.5 pt-0.5">
            {formats.map((fmt) => (
              <span
                key={fmt}
                className="px-2 py-0.5 rounded-md bg-white border border-neutral-200/90 text-[11px] font-medium text-[#54656f] group-hover:border-[#008069]/30 transition-colors"
              >
                {fmt}
              </span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
