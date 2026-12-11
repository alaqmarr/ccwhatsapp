"use client";

import React, { useEffect, useRef, useState } from "react";
import { FolderOpen, Upload, X } from "lucide-react";
import { CataloguePickerTab } from "@/components/media-tools/CataloguePickerTab";
import { CustomUploadTab } from "@/components/media-tools/CustomUploadTab";
import { PreSendFileConfirmModal } from "@/components/media-tools/MediaPreviewModal";
import {
  describeAttachmentType,
  inferKindFromMeta,
  type CatalogMediaProduct,
  type CatalogMediaResource,
  type PreSendFileConfirmationTarget,
  type StagedComposerAttachment,
} from "@/components/media-tools/types";

export function AttachmentPickerPopover({
  open,
  recipientName = "Customer",
  recipientPhone = "",
  onClose,
  onStageAttachment,
  onStageAttachments,
  onSendUploadedAttachment,
  onSendUploadedAttachments,
  onShowToast,
}: {
  open: boolean;
  recipientName?: string;
  recipientPhone?: string;
  onClose: () => void;
  onStageAttachment: (att: StagedComposerAttachment) => void;
  onStageAttachments?: (atts: StagedComposerAttachment[]) => void;
  onSendUploadedAttachment?: (att: StagedComposerAttachment) => Promise<void> | void;
  onSendUploadedAttachments?: (atts: StagedComposerAttachment[]) => Promise<void> | void;
  onShowToast: (msg: string) => void;
}) {
  const [tab, setTab] = useState<"UPLOAD" | "CATALOG">("UPLOAD");
  const [uploading, setUploading] = useState(false);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [products, setProducts] = useState<CatalogMediaProduct[]>([]);
  const [resources, setResources] = useState<CatalogMediaResource[]>([]);
  const [pendingConfirm, setPendingConfirm] =
    useState<PreSendFileConfirmationTarget | null>(null);
  const activeBlobUrlsRef = useRef<string[]>([]);

  useEffect(() => {
    return () => {
      for (const u of activeBlobUrlsRef.current) {
        if (u && u.startsWith("blob:")) {
          URL.revokeObjectURL(u);
        }
      }
      activeBlobUrlsRef.current = [];
    };
  }, []);

  useEffect(() => {
    if (!open || tab !== "CATALOG") return;
    const controller = new AbortController();
    setCatalogLoading(true);
    const delay = searchQuery.trim() ? 200 : 0;
    const timer = window.setTimeout(() => {
      fetch(`/api/media/library?q=${encodeURIComponent(searchQuery.trim())}`, {
        signal: controller.signal,
      })
        .then((r) => r.json())
        .then((data) => {
          if (controller.signal.aborted) return;
          if (data?.ok) {
            setProducts(Array.isArray(data.products) ? data.products : []);
            setResources(Array.isArray(data.resources) ? data.resources : []);
          }
        })
        .catch(() => {})
        .finally(() => {
          if (!controller.signal.aborted) setCatalogLoading(false);
        });
    }, delay);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, tab, searchQuery]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !pendingConfirm) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, pendingConfirm, onClose]);

  if (!open) return null;

  function openPreUploadConfirmation(pickedFiles: File[]) {
    if (!pickedFiles || pickedFiles.length === 0) return;
    const first = pickedFiles[0];
    const mediaType = inferKindFromMeta("", first.type || "", "", first.name);
    const previewUrls = pickedFiles.map((f) => {
      const k = inferKindFromMeta("", f.type || "", "", f.name);
      return k === "IMAGE" && typeof URL !== "undefined"
        ? URL.createObjectURL(f)
        : null;
    });
    for (const u of previewUrls) {
      if (u && u.startsWith("blob:")) activeBlobUrlsRef.current.push(u);
    }
    const totalBytes = pickedFiles.reduce((sum, f) => sum + (f.size || 0), 0);
    setPendingConfirm({
      mode: "UPLOAD",
      file: first,
      files: pickedFiles,
      fileName:
        pickedFiles.length > 1
          ? `${pickedFiles.length} files (${first.name} + ${pickedFiles.length - 1} more)`
          : first.name,
      fileTypeLabel:
        pickedFiles.length > 1
          ? "Multiple Images / Files"
          : describeAttachmentType(first.name, first.type || "", mediaType),
      mimeType:
        pickedFiles.length > 1
          ? `${pickedFiles.length} selected items`
          : first.type || "application/octet-stream",
      sizeBytes: totalBytes,
      mediaType,
      previewUrl: previewUrls[0] || null,
      previewUrls,
      recipientName,
      recipientPhone,
    });
  }

  function closePendingConfirm() {
    if (pendingConfirm?.previewUrl && pendingConfirm.previewUrl.startsWith("blob:")) {
      URL.revokeObjectURL(pendingConfirm.previewUrl);
    }
    for (const u of pendingConfirm?.previewUrls || []) {
      if (u && u.startsWith("blob:")) URL.revokeObjectURL(u);
    }
    activeBlobUrlsRef.current = [];
    setPendingConfirm(null);
  }

  async function executeConfirmedUpload(sendImmediately: boolean) {
    const filesToUpload =
      pendingConfirm?.files && pendingConfirm.files.length > 0
        ? pendingConfirm.files
        : pendingConfirm?.file
        ? [pendingConfirm.file]
        : [];
    if (filesToUpload.length === 0) return;
    setUploading(true);
    try {
      const uploadedList: StagedComposerAttachment[] = [];
      for (const file of filesToUpload) {
        const form = new FormData();
        form.append("file", file);
        const res = await fetch("/api/media/upload", {
          method: "POST",
          body: form,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data?.ok || !data?.attachment) {
          onShowToast(data?.error || `Failed to upload ${file.name}.`);
          if (uploadedList.length === 0) {
            closePendingConfirm();
            return;
          }
          continue;
        }
        uploadedList.push({
          mediaId: data.attachment.mediaId,
          waMediaId: data.attachment.waMediaId,
          mediaType: data.attachment.mediaType,
          url: data.attachment.url,
          fileName: data.attachment.fileName,
          mimeType: data.attachment.mimeType,
          sizeBytes: data.attachment.sizeBytes,
        });
      }
      if (uploadedList.length === 0) return;
      closePendingConfirm();
      if (sendImmediately) {
        if (onSendUploadedAttachments) {
          await onSendUploadedAttachments(uploadedList);
        } else if (onSendUploadedAttachment) {
          for (const item of uploadedList) {
            await onSendUploadedAttachment(item);
          }
        }
        onClose();
      } else {
        if (onStageAttachments) {
          onStageAttachments(uploadedList);
        } else {
          onStageAttachment(uploadedList[0]);
        }
        onShowToast(
          uploadedList.length > 1
            ? `Attached ${uploadedList.length} files`
            : `Attached ${uploadedList[0].fileName}`
        );
        onClose();
      }
    } catch {
      onShowToast("Network error while uploading files.");
    } finally {
      setUploading(false);
    }
  }

  return (
    <>
      <div aria-hidden="true" className="fixed inset-0 z-20" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Attach files or catalog media"
        className="absolute bottom-full left-2 right-2 sm:left-4 sm:right-4 mb-1.5 z-30 rounded-xl bg-white border border-[#d1d7db] shadow-2xl p-3 sm:p-3.5 space-y-3 max-w-3xl max-w-[calc(100vw-1rem)] max-h-[75dvh] flex flex-col overflow-hidden scroll-contain cc-popover-in"
      >
      <PreSendFileConfirmModal
        target={pendingConfirm}
        busy={uploading}
        onCancel={closePendingConfirm}
        onConfirmUploadAttach={() => void executeConfirmedUpload(false)}
        onConfirmUploadAndSend={
          onSendUploadedAttachments || onSendUploadedAttachment
            ? () => void executeConfirmedUpload(true)
            : undefined
        }
      />
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#f0f2f5] pb-2 shrink-0">
        <div
          role="tablist"
          aria-label="Attachment source"
          className="flex flex-wrap items-center gap-1.5 min-w-0"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === "UPLOAD"}
            onClick={() => setTab("UPLOAD")}
            className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
              tab === "UPLOAD"
                ? "bg-[#008069] text-white"
                : "bg-[#f0f2f5] text-[#54656f] hover:text-[#111b21]"
            }`}
          >
            <Upload className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden sm:inline">
              Upload File (Image, Video, PDF, CAD, Doc)
            </span>
            <span className="sm:hidden">Upload File</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "CATALOG"}
            onClick={() => setTab("CATALOG")}
            className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer transition-colors ${
              tab === "CATALOG"
                ? "bg-[#008069] text-white"
                : "bg-[#f0f2f5] text-[#54656f] hover:text-[#111b21]"
            }`}
          >
            <FolderOpen className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden sm:inline">
              Catalog Photos, Variants & PDF Brochures
            </span>
            <span className="sm:hidden">Catalog Media</span>
          </button>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 p-1.5 rounded-md hover:bg-neutral-100 text-[#667781] inline-flex items-center justify-center cursor-pointer shrink-0"
          aria-label="Close attachment picker"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto scroll-contain">
        {tab === "UPLOAD" ? (
          <CustomUploadTab
            uploading={uploading}
            onFilesSelected={(files) => openPreUploadConfirmation(files)}
          />
        ) : (
          <CataloguePickerTab
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            catalogLoading={catalogLoading}
            products={products}
            resources={resources}
            onStageAndClose={(att) => {
              onStageAttachment(att);
              onClose();
            }}
            onStageManyAndClose={(atts) => {
              if (onStageAttachments) {
                onStageAttachments(atts);
              } else if (atts[0]) {
                onStageAttachment(atts[0]);
              }
              onClose();
            }}
          />
        )}
      </div>
    </div>
    </>
  );
}
