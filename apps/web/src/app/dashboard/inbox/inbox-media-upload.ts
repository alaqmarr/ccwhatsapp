import type { StagedComposerAttachment } from "@/components/MediaAttachmentTools";

function buildPastedFileName(mimeType: string): string {
  const extMap: Record<string, string> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
    "image/gif": "gif",
    "application/pdf": "pdf",
    "video/mp4": "mp4",
    "audio/ogg": "ogg",
    "audio/webm": "webm",
  };
  const ext = extMap[mimeType.toLowerCase()] || "png";
  const stamp = new Date()
    .toTimeString()
    .slice(0, 8)
    .replace(/:/g, "");
  return `pasted-${ext === "pdf" ? "file" : "image"}-${stamp}.${ext}`;
}

/**
 * Extracts pasted images or files from a clipboard event (Ctrl+V / Cmd+V).
 * Handles Snipping Tool screenshots, browser "Copy Image", and File Explorer copies.
 */
export function extractFilesFromClipboard(
  clipboardData: DataTransfer | null | undefined
): File[] {
  if (!clipboardData) return [];
  const out: File[] = [];

  if (clipboardData.items && clipboardData.items.length > 0) {
    for (const item of Array.from(clipboardData.items)) {
      if (item.kind !== "file") continue;
      const raw = item.getAsFile();
      if (!raw) continue;
      const hasRealName =
        raw.name && !/^image\.(png|jpe?g|webp|gif)$/i.test(raw.name);
      if (hasRealName) {
        out.push(raw);
      } else {
        const mime = raw.type || item.type || "image/png";
        out.push(new File([raw], buildPastedFileName(mime), { type: mime }));
      }
    }
  }

  if (out.length === 0 && clipboardData.files && clipboardData.files.length > 0) {
    for (const f of Array.from(clipboardData.files)) {
      out.push(f);
    }
  }

  return out;
}

/**
 * Uploads any pasted, dropped, or recorded file via /api/media/upload
 * and returns a ready-to-send StagedComposerAttachment.
 */
export async function uploadChatFileToStage(
  file: File
): Promise<
  | { ok: true; attachment: StagedComposerAttachment }
  | { ok: false; error: string }
> {
  if (file.size > 64 * 1024 * 1024) {
    return { ok: false, error: "File exceeds the 64 MB WhatsApp limit." };
  }
  const form = new FormData();
  form.append("file", file, file.name || buildPastedFileName(file.type || "image/png"));
  const res = await fetch("/api/media/upload", {
    method: "POST",
    body: form,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.ok || !data?.attachment) {
    return { ok: false, error: data?.error || "Could not upload file." };
  }
  return {
    ok: true,
    attachment: {
      mediaId: data.attachment.mediaId,
      waMediaId: data.attachment.waMediaId,
      mediaType: data.attachment.mediaType,
      url: data.attachment.url,
      fileName: data.attachment.fileName,
      mimeType: data.attachment.mimeType,
      sizeBytes: data.attachment.sizeBytes,
    },
  };
}

/**
 * Copies an image URL directly to the system clipboard as PNG
 * so staff can Ctrl+V it into CorelDRAW, Word, Excel, or another chat.
 */
export async function copyImageUrlToClipboard(imageUrl: string): Promise<boolean> {
  if (
    typeof navigator === "undefined" ||
    !navigator.clipboard ||
    typeof ClipboardItem === "undefined"
  ) {
    return false;
  }
  try {
    const res = await fetch(imageUrl);
    if (!res.ok) return false;
    const blob = await res.blob();
    let pngBlob: Blob = blob;
    if (blob.type !== "image/png") {
      const bitmap = await createImageBitmap(blob);
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return false;
      ctx.drawImage(bitmap, 0, 0);
      bitmap.close();
      const converted = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/png")
      );
      if (!converted) return false;
      pngBlob = converted;
    }
    await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
    return true;
  } catch {
    return false;
  }
}
