"use client";

import React, { useRef } from "react";
import {
  FileText,
  Film,
  Image as ImageIcon,
  Loader2,
  Paperclip,
} from "lucide-react";

export function CustomUploadTab({
  uploading,
  onFileSelected,
  onFilesSelected,
}: {
  uploading: boolean;
  onFileSelected?: (file: File) => void;
  onFilesSelected?: (files: File[]) => void;
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  function dispatchFiles(fileList: FileList | null | undefined) {
    const picked = fileList ? Array.from(fileList).filter(Boolean) : [];
    if (picked.length === 0) return;
    if (onFilesSelected) {
      onFilesSelected(picked);
    } else if (onFileSelected) {
      onFileSelected(picked[0]);
    }
  }

  return (
    <div
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        dispatchFiles(e.dataTransfer?.files);
      }}
      className="border-2 border-dashed border-[#00a884]/45 hover:border-[#00a884] rounded-xl p-4 sm:p-6 text-center bg-[#f8fbf9] transition"
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.csv,.txt,.zip,.cdr,.dxf,.ai"
        className="hidden"
        onChange={(e) => {
          dispatchFiles(e.target.files);
          e.target.value = "";
        }}
      />
      <div className="flex justify-center gap-2 mb-2 text-[#008069]">
        <ImageIcon className="w-6 h-6" />
        <Film className="w-6 h-6" />
        <FileText className="w-6 h-6" />
      </div>
      <div className="text-xs font-semibold text-[#111b21]">
        Drag and drop one or multiple Images, Videos, PDFs, or CAD files here
      </div>
      <p className="text-[11px] text-[#667781] mt-1">
        Supports selecting multiple images at once (JPG, PNG, WEBP, MP4, PDF, DOCX, XLSX, CSV, DXF, CDR, ZIP up to 64 MB)
      </p>
      <button
        type="button"
        disabled={uploading}
        onClick={() => fileInputRef.current?.click()}
        className="mt-3 inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#00a884] hover:bg-[#008f6f] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
      >
        {uploading ? (
          <>
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            <span>Uploading...</span>
          </>
        ) : (
          <>
            <Paperclip className="w-3.5 h-3.5" />
            <span>Choose Files / Images from Device</span>
          </>
        )}
      </button>
    </div>
  );
}
