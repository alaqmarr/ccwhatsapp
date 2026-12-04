"use client";

import React from "react";
import { RevealUpload } from "@cc/ui";

export function CustomUploadTab({
  uploading,
  onFileSelected,
  onFilesSelected,
}: {
  uploading: boolean;
  onFileSelected?: (file: File) => void;
  onFilesSelected?: (files: File[]) => void;
}) {
  return (
    <RevealUpload
      accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.csv,.txt,.zip,.cdr,.dxf,.ai"
      multiple={true}
      uploading={uploading}
      title="Drag and drop Images, Videos, PDFs, or CAD files here"
      subtitle="Or click anywhere here to pick single or multiple files from your device"
      formats={["Images", "Video", "PDF", "Office Docs", "CAD / ZIP", "Max 64 MB"]}
      onFilesSelected={(picked) => {
        if (picked.length === 0) return;
        if (onFilesSelected) {
          onFilesSelected(picked);
        } else if (onFileSelected) {
          onFileSelected(picked[0]);
        }
      }}
    />
  );
}
