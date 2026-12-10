export type QuotedMediaKind = "IMAGE" | "VIDEO" | "AUDIO" | "DOCUMENT";

export interface ExtractedQuotedMedia {
  mediaType: QuotedMediaKind | null;
  mediaUrl: string | null;
  fileName: string | null;
  mimeType: string | null;
}

export function extractQuotedMediaFromMessageRow(row: {
  message_type?: unknown;
  metadata_json?: unknown;
  metadata?: Record<string, unknown> | null;
}): ExtractedQuotedMedia {
  let meta: Record<string, unknown> =
    row.metadata && typeof row.metadata === "object" ? row.metadata : {};
  if (!row.metadata && row.metadata_json) {
    try {
      const parsed = JSON.parse(String(row.metadata_json));
      if (parsed && typeof parsed === "object") {
        meta = parsed as Record<string, unknown>;
      }
    } catch {
      meta = {};
    }
  }

  const nested =
    meta.media && typeof meta.media === "object"
      ? (meta.media as Record<string, unknown>)
      : null;

  const rawMediaId = String(
    meta.mediaId ||
      meta.media_id ||
      nested?.mediaId ||
      nested?.media_id ||
      ""
  ).trim();

  const mediaUrl =
    String(
      meta.mediaUrl ||
        meta.imageUrl ||
        nested?.downloadUrl ||
        nested?.download_url ||
        (rawMediaId ? `/api/media/${encodeURIComponent(rawMediaId)}` : "")
    ).trim() || null;

  const fileName =
    String(
      meta.fileName ||
        meta.filename ||
        nested?.filename ||
        (typeof meta.productName === "string" && meta.productName
          ? `${meta.productName}${meta.variantName ? ` - ${meta.variantName}` : ""}`
          : "") ||
        ""
    ).trim() || null;

  const mimeType =
    String(
      meta.mimeType ||
        meta.mime_type ||
        nested?.mimeType ||
        nested?.mime_type ||
        ""
    ).trim() || null;

  const rawKind = String(meta.mediaType || row.message_type || "")
    .trim()
    .toUpperCase();
  const mimeLower = (mimeType || "").toLowerCase();
  const probe = `${fileName || ""} ${mediaUrl || ""}`.toLowerCase();

  let mediaType: QuotedMediaKind | null = null;
  if (rawKind === "IMAGE" || rawKind === "STICKER") {
    mediaType = "IMAGE";
  } else if (rawKind === "VIDEO") {
    mediaType = "VIDEO";
  } else if (rawKind === "AUDIO" || rawKind === "VOICE") {
    mediaType = "AUDIO";
  } else if (rawKind === "DOCUMENT") {
    mediaType = "DOCUMENT";
  } else if (
    mimeLower.startsWith("image/") ||
    /\.(jpe?g|png|webp|gif|bmp|svg)(\?|$)/i.test(probe)
  ) {
    mediaType = "IMAGE";
  } else if (
    mimeLower.startsWith("video/") ||
    /\.(mp4|mov|webm|m4v|avi|mkv)(\?|$)/i.test(probe)
  ) {
    mediaType = "VIDEO";
  } else if (
    mimeLower.startsWith("audio/") ||
    /\.(mp3|ogg|opus|wav|m4a|aac)(\?|$)/i.test(probe)
  ) {
    mediaType = "AUDIO";
  } else if (mediaUrl) {
    mediaType = "DOCUMENT";
  }

  return { mediaType, mediaUrl, fileName, mimeType };
}
