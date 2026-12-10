import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { NextResponse } from "next/server";
import { getSetupStatus } from "@cc/auth";
import { resolveEnvMetaWhatsAppConfig, resolveMonorepoRoot } from "@cc/database";
import {
  buildNotModifiedResponse,
  computeBufferEtag,
  computeFileStatEtag,
  matchesIfNoneMatch,
} from "./etag";

const MAX_DISK_CACHE_BYTES = 64 * 1024 * 1024;
const PRIVATE_CACHE_CONTROL = "private, max-age=86400, stale-while-revalidate=3600";

type ParsedByteRange =
  | { invalid: true }
  | { invalid: false; start: number; end: number };

function parseByteRange(rangeHeader: string | null, total: number): ParsedByteRange | null {
  if (!rangeHeader) return null;
  if (total <= 0) return { invalid: true };

  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match || (match[1] === "" && match[2] === "")) {
    return { invalid: true };
  }

  let start = 0;
  let end = total - 1;
  if (match[1] === "" && match[2] !== "") {
    const suffixLen = Number(match[2]);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
      return { invalid: true };
    }
    start = Math.max(0, total - suffixLen);
    end = total - 1;
  } else {
    start = Number(match[1]);
    end = match[2] !== "" ? Number(match[2]) : total - 1;
    if (
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      start >= total ||
      end < start
    ) {
      return { invalid: true };
    }
    end = Math.min(total - 1, end);
  }

  return { invalid: false, start, end };
}

function buildBufferMediaResponse(params: {
  req: Request;
  buf: Buffer;
  contentType: string;
  cacheControl: string;
  etag: string;
  disposition: string;
}): Response {
  const { req, buf, contentType, cacheControl, etag, disposition } = params;
  const total = buf.length;
  const baseHeaders: Record<string, string> = {
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    "Cache-Control": cacheControl,
    ETag: etag,
    "Content-Disposition": disposition,
  };

  const parsedRange = parseByteRange(req.headers.get("range"), total);
  if (parsedRange) {
    if (parsedRange.invalid) {
      return new Response(null, {
        status: 416,
        headers: {
          ...baseHeaders,
          "Content-Range": `bytes */${total}`,
        },
      });
    }

    const { start, end } = parsedRange;
    const slice = buf.subarray(start, end + 1);
    return new Response(
      new Uint8Array(slice.buffer as ArrayBuffer, slice.byteOffset, slice.byteLength),
      {
        status: 206,
        headers: {
          ...baseHeaders,
          "Content-Range": `bytes ${start}-${end}/${total}`,
          "Content-Length": String(slice.length),
        },
      }
    );
  }

  return new Response(
    new Uint8Array(buf.buffer as ArrayBuffer, buf.byteOffset, buf.byteLength),
    {
      status: 200,
      headers: {
        ...baseHeaders,
        "Content-Length": String(total),
      },
    }
  );
}

function buildFileStreamMediaResponse(params: {
  req: Request;
  binPath: string;
  total: number;
  contentType: string;
  cacheControl: string;
  etag: string;
  disposition: string;
}): Response {
  const { req, binPath, total, contentType, cacheControl, etag, disposition } = params;
  const baseHeaders: Record<string, string> = {
    "Content-Type": contentType,
    "Accept-Ranges": "bytes",
    "Cache-Control": cacheControl,
    ETag: etag,
    "Content-Disposition": disposition,
  };

  const parsedRange = parseByteRange(req.headers.get("range"), total);
  if (parsedRange) {
    if (parsedRange.invalid) {
      return new Response(null, {
        status: 416,
        headers: {
          ...baseHeaders,
          "Content-Range": `bytes */${total}`,
        },
      });
    }

    const { start, end } = parsedRange;
    const nodeStream = fsSync.createReadStream(/*turbopackIgnore: true*/ binPath, {
      start,
      end,
    });
    req.signal?.addEventListener(
      "abort",
      () => {
        try {
          nodeStream.destroy();
        } catch {
          // Ignore stream cleanup error
        }
      },
      { once: true }
    );
    const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
    return new Response(webStream, {
      status: 206,
      headers: {
        ...baseHeaders,
        "Content-Range": `bytes ${start}-${end}/${total}`,
        "Content-Length": String(end - start + 1),
      },
    });
  }

  if (total <= 0) {
    return new Response(null, {
      status: 200,
      headers: {
        ...baseHeaders,
        "Content-Length": "0",
      },
    });
  }

  const nodeStream = fsSync.createReadStream(/*turbopackIgnore: true*/ binPath);
  req.signal?.addEventListener(
    "abort",
    () => {
      try {
        nodeStream.destroy();
      } catch {
        // Ignore stream cleanup error
      }
    },
    { once: true }
  );
  const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
  return new Response(webStream, {
    status: 200,
    headers: {
      ...baseHeaders,
      "Content-Length": String(total),
    },
  });
}

function resolveExtensionFromContentType(contentType: string): string {
  const ct = contentType.toLowerCase();
  if (ct.includes("ogg") || ct.includes("opus")) return "ogg";
  if (ct.includes("webm")) return "webm";
  if (ct.includes("mpeg") || ct.includes("mp3")) return "mp3";
  if (ct.includes("m4a") || ct.includes("aac") || ct.includes("mp4a")) return "m4a";
  if (ct.includes("wav")) return "wav";
  if (ct.includes("webp")) return "webp";
  if (ct.includes("pdf")) return "pdf";
  if (ct.includes("mp4")) return "mp4";
  if (ct.includes("png")) return "png";
  return "jpg";
}

export function resolveMediaUploadPaths(mediaId: string): {
  uploadsDir: string;
  localMetaPath: string;
} {
  const dataDir = process.env.DATABASE_DATA_DIR?.trim();
  const uploadsDir = dataDir
    ? path.join(/*turbopackIgnore: true*/ path.resolve(/*turbopackIgnore: true*/ dataDir), "uploads")
    : path.join(/*turbopackIgnore: true*/ resolveMonorepoRoot(), "data", "uploads");
  const localMetaPath = path.join(/*turbopackIgnore: true*/ uploadsDir, `${mediaId}.json`);
  return { uploadsDir, localMetaPath };
}

export async function serveLocalUploadedMedia(params: {
  req: Request;
  mediaId: string;
  uploadsDir: string;
  localMetaPath: string;
  forceDownload: boolean;
  requestedFilename: string | null;
}): Promise<Response | null> {
  const { req, mediaId, uploadsDir, localMetaPath, forceDownload, requestedFilename } =
    params;

  try {
    const metaRaw = await fs.readFile(/*turbopackIgnore: true*/ localMetaPath, "utf8");
    const meta = JSON.parse(metaRaw) as {
      fileName?: string;
      storedFileName?: string;
      mimeType?: string;
    };
    if (!meta.storedFileName) return null;

    const binPath = path.join(
      /*turbopackIgnore: true*/ uploadsDir,
      String(meta.storedFileName)
    );
    const stat = await fs.stat(/*turbopackIgnore: true*/ binPath);
    if (!stat.isFile()) return null;

    const etag = computeFileStatEtag(mediaId, stat.size, stat.mtimeMs);
    const hasRangeHeader = Boolean(req.headers.get("range"));
    if (!hasRangeHeader && matchesIfNoneMatch(req, etag)) {
      return buildNotModifiedResponse(etag, "private, max-age=86400");
    }

    const contentType = meta.mimeType || "application/octet-stream";
    const fileName = (requestedFilename || meta.fileName || mediaId).replace(/"/g, "");
    const disposition = forceDownload
      ? `attachment; filename="${fileName}"`
      : `inline; filename="${fileName}"`;

    return buildFileStreamMediaResponse({
      req,
      binPath,
      total: stat.size,
      contentType,
      cacheControl: "private, max-age=86400",
      etag,
      disposition,
    });
  } catch {
    return null;
  }
}

async function persistMediaToDisk(params: {
  uploadsDir: string;
  localMetaPath: string;
  mediaId: string;
  finalFilename: string;
  contentType: string;
  buf: Buffer;
}): Promise<void> {
  const { uploadsDir, localMetaPath, mediaId, finalFilename, contentType, buf } = params;
  try {
    await fs.mkdir(/*turbopackIgnore: true*/ uploadsDir, { recursive: true });
    const storedFileName = `${mediaId}_${finalFilename.replace(/[^a-zA-Z0-9._-]+/g, "_")}`;
    const binPath = path.join(/*turbopackIgnore: true*/ uploadsDir, storedFileName);
    await Promise.all([
      fs.writeFile(/*turbopackIgnore: true*/ binPath, buf),
      fs.writeFile(
        /*turbopackIgnore: true*/ localMetaPath,
        JSON.stringify(
          {
            id: mediaId,
            fileName: finalFilename,
            storedFileName,
            mimeType: contentType,
            sizeBytes: buf.length,
            protectedFromPurge: true,
            createdAt: new Date().toISOString(),
          },
          null,
          2
        ),
        "utf8"
      ),
    ]);
  } catch {
    // Non-blocking disk cache
  }
}

export async function proxyMetaMedia(params: {
  req: Request;
  mediaId: string;
  uploadsDir: string;
  localMetaPath: string;
  forceDownload: boolean;
  requestedFilename: string | null;
}): Promise<Response> {
  const { req, mediaId, uploadsDir, localMetaPath, forceDownload, requestedFilename } =
    params;

  const setup = await getSetupStatus();
  const envCfg = resolveEnvMetaWhatsAppConfig();
  const accessToken = String(
    setup.facebookConfig?.systemUserAccessToken ||
      envCfg.systemUserAccessToken ||
      process.env.WHATSAPP_SYSTEM_ACCESS_TOKEN ||
      process.env.FACEBOOK_SYSTEM_ACCESS_TOKEN ||
      ""
  ).trim();

  if (!accessToken) {
    return NextResponse.json(
      { ok: false, error: "Meta WhatsApp credentials are not configured" },
      { status: 503 }
    );
  }

  try {
    const metaRes = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(mediaId)}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "User-Agent": "ccwhatsapp/1.0",
        },
        signal: AbortSignal.timeout(15000),
      }
    );

    if (!metaRes.ok) {
      const errText = await metaRes.text().catch(() => "");
      return NextResponse.json(
        {
          ok: false,
          error: `Meta Graph API request failed with status ${metaRes.status}`,
          details: errText.slice(0, 300),
        },
        { status: metaRes.status === 404 ? 404 : 502 }
      );
    }

    const metaData = (await metaRes.json()) as {
      url?: string;
      mime_type?: string;
      sha256?: string;
      file_size?: number;
      id?: string;
    };

    if (!metaData.url) {
      return NextResponse.json(
        { ok: false, error: "Media download link was not returned by Meta" },
        { status: 502 }
      );
    }

    const cdnRes = await fetch(metaData.url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      },
      signal: AbortSignal.timeout(30000),
    });

    if (!cdnRes.ok || !cdnRes.body) {
      return NextResponse.json(
        { ok: false, error: "Could not download media binary from Meta CDN" },
        { status: cdnRes.status || 502 }
      );
    }

    const contentType =
      metaData.mime_type ||
      cdnRes.headers.get("content-type") ||
      "application/octet-stream";

    const responseHeaders = new Headers();
    responseHeaders.set("Content-Type", contentType);
    responseHeaders.set("Cache-Control", PRIVATE_CACHE_CONTROL);

    const rawFileSize = Number(
      metaData.file_size || cdnRes.headers.get("content-length") || 0
    );
    if (rawFileSize > 0) {
      responseHeaders.set("Content-Length", String(rawFileSize));
    }

    const ext = resolveExtensionFromContentType(contentType);
    const finalFilename = (requestedFilename || `${mediaId}.${ext}`).replace(/"/g, "");
    const disposition = `${forceDownload ? "attachment" : "inline"}; filename="${finalFilename}"`;
    responseHeaders.set("Content-Disposition", disposition);

    // Avoid buffering very large payloads in RAM; stream directly to caller
    if (rawFileSize > MAX_DISK_CACHE_BYTES) {
      return new Response(cdnRes.body, {
        status: 200,
        headers: responseHeaders,
      });
    }

    const arrayBuf = await cdnRes.arrayBuffer();
    const buf = Buffer.from(arrayBuf);
    const etag = computeBufferEtag(buf);
    const hasRangeHeader = Boolean(req.headers.get("range"));
    if (!hasRangeHeader && matchesIfNoneMatch(req, etag)) {
      void persistMediaToDisk({
        uploadsDir,
        localMetaPath,
        mediaId,
        finalFilename,
        contentType,
        buf,
      });
      return buildNotModifiedResponse(etag, PRIVATE_CACHE_CONTROL);
    }

    void persistMediaToDisk({
      uploadsDir,
      localMetaPath,
      mediaId,
      finalFilename,
      contentType,
      buf,
    });

    return buildBufferMediaResponse({
      req,
      buf,
      contentType,
      cacheControl: PRIVATE_CACHE_CONTROL,
      etag,
      disposition,
    });
  } catch (err: any) {
    return NextResponse.json(
      {
        ok: false,
        error: "Failed to stream media attachment",
        details: err?.message || String(err),
      },
      { status: 500 }
    );
  }
}
