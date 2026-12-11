"use client";

import React, { useState } from "react";
import { Trash2, Upload } from "lucide-react";
import { ConfirmDialog, RevealUpload, formatDateTimeIst } from "@cc/ui";
import {
  formatDocCategoryLabel,
  normalizeDocSlugInput,
  slugifyDocTitle,
  type CompanyDoc,
  type WebsiteDoc,
} from "./ai-training-types";

export default function AiTrainingDocsTab({
  canManageDocs = true,
  companyDocs,
  websiteDocs,
  docTitle,
  setDocTitle,
  docSlug,
  setDocSlug,
  slugManuallyEdited,
  setSlugManuallyEdited,
  docCategory,
  setDocCategory,
  docNumber,
  setDocNumber,
  docKeywords,
  setDocKeywords,
  docUploading,
  setDocUploading,
  notify,
  onReload,
}: {
  canManageDocs?: boolean;
  companyDocs: CompanyDoc[];
  websiteDocs: WebsiteDoc[];
  docTitle: string;
  setDocTitle: (v: string) => void;
  docSlug: string;
  setDocSlug: (v: string) => void;
  slugManuallyEdited: boolean;
  setSlugManuallyEdited: (v: boolean) => void;
  docCategory: "COMPLIANCE" | "CATALOGUE" | "BANKING" | "COMPANY_PROFILE";
  setDocCategory: (v: "COMPLIANCE" | "CATALOGUE" | "BANKING" | "COMPANY_PROFILE") => void;
  docNumber: string;
  setDocNumber: (v: string) => void;
  docKeywords: string;
  setDocKeywords: (v: string) => void;
  docUploading: boolean;
  setDocUploading: (v: boolean) => void;
  notify: (msg: string) => void;
  onReload: () => Promise<void>;
}) {
  const [pendingDeleteDoc, setPendingDeleteDoc] = useState<CompanyDoc | null>(null);
  const [deletingDoc, setDeletingDoc] = useState<boolean>(false);

  async function confirmDeleteDoc() {
    if (!pendingDeleteDoc || deletingDoc) return;
    setDeletingDoc(true);
    try {
      const res = await fetch(
        `/api/company-documents?id=${encodeURIComponent(pendingDeleteDoc.id)}`,
        { method: "DELETE" }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        notify(data.error || "Could not remove company document.");
        return;
      }
      notify(`Removed ${pendingDeleteDoc.title}.`);
      setPendingDeleteDoc(null);
      await onReload();
    } catch {
      notify("Network error while removing company document.");
    } finally {
      setDeletingDoc(false);
    }
  }
  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
      <div className="lg:col-span-1 rounded-xl border border-neutral-200 bg-white p-5 space-y-4 shadow-2xs h-fit">
        <h2 className="text-sm font-semibold text-neutral-900 flex items-center gap-1.5">
          <Upload className="w-4 h-4 text-[#008069]" />
          <span>Upload Verified Company Document</span>
        </h2>
        <p className="text-[11px] text-neutral-600">
          Upload official PDFs or images (GST Certificate, ISO, MSME, Brochure, Bank Details). When staff ask @ACRIO in notes to share one with a client, ACRIO prepares it for confirmation and sends it directly on WhatsApp.
        </p>
        <div className="flex flex-wrap gap-1.5">
          {[
            { label: "GST Certificate", slug: "gst-certificate", cat: "COMPLIANCE" as const, kw: "gst, gstin, tax certificate, gst certificate" },
            { label: "ISO Certificate", slug: "iso-certificate", cat: "COMPLIANCE" as const, kw: "iso, quality certificate" },
            { label: "MSME / Udyam", slug: "msme-certificate", cat: "COMPLIANCE" as const, kw: "msme, udyam, ssi certificate" },
            { label: "Cancelled Cheque", slug: "cancelled-cheque", cat: "BANKING" as const, kw: "bank, cheque, neft, rtgs, account" },
            { label: "Company Brochure", slug: "company-brochure", cat: "COMPANY_PROFILE" as const, kw: "brochure, profile, catalogue" },
          ].map((p) => (
            <button
              key={p.slug}
              type="button"
              onClick={() => {
                setDocTitle(p.label);
                setDocSlug(p.slug);
                setSlugManuallyEdited(false);
                setDocCategory(p.cat);
                setDocKeywords(p.kw);
              }}
              className="min-h-11 sm:min-h-8 px-2.5 py-1 rounded bg-neutral-100 hover:bg-neutral-200 text-[11px] font-medium text-neutral-800 cursor-pointer"
            >
              {p.label}
            </button>
          ))}
        </div>
        <div className="space-y-3">
          <div>
            <label htmlFor="doc-title" className="block text-[11px] font-medium text-neutral-700 mb-1">
              Document Title
            </label>
            <input
              id="doc-title"
              type="text"
              value={docTitle}
              onChange={(e) => {
                const nextTitle = e.target.value;
                setDocTitle(nextTitle);
                if (!slugManuallyEdited) {
                  const derived = slugifyDocTitle(nextTitle);
                  setDocSlug(derived || (nextTitle.trim() ? "company-document" : ""));
                }
              }}
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs"
              placeholder="e.g. GST Certificate"
            />
          </div>
          <div>
            <label htmlFor="doc-slug" className="block text-[11px] font-medium text-neutral-700 mb-1">
              Document Key (auto-generated)
            </label>
            <input
              id="doc-slug"
              type="text"
              value={docSlug}
              onChange={(e) => {
                setSlugManuallyEdited(true);
                setDocSlug(normalizeDocSlugInput(e.target.value));
              }}
              onBlur={() => {
                const cleaned = slugifyDocTitle(docSlug);
                if (cleaned) {
                  setDocSlug(cleaned);
                } else {
                  setSlugManuallyEdited(false);
                  const fallback = slugifyDocTitle(docTitle);
                  setDocSlug(fallback || (docTitle.trim() ? "company-document" : ""));
                }
              }}
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs font-mono text-neutral-800"
              placeholder="e.g. gst-certificate"
            />
          </div>
          <div>
            <label htmlFor="doc-number" className="block text-[11px] font-medium text-neutral-700 mb-1">
              Document / Reference Number (Optional, e.g. GSTIN)
            </label>
            <input
              id="doc-number"
              type="text"
              value={docNumber}
              onChange={(e) => setDocNumber(e.target.value)}
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs"
              placeholder="e.g. 36AABCC1234D1Z5"
            />
          </div>
          <div>
            <label htmlFor="doc-category" className="block text-[11px] font-medium text-neutral-700 mb-1">
              Category
            </label>
            <select
              id="doc-category"
              value={docCategory}
              onChange={(e) =>
                setDocCategory(
                  e.target.value as "COMPLIANCE" | "CATALOGUE" | "BANKING" | "COMPANY_PROFILE"
                )
              }
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs bg-white"
            >
              <option value="COMPLIANCE">Compliance (GST / ISO / MSME / PAN)</option>
              <option value="CATALOGUE">Catalogue / Price Sheet</option>
              <option value="BANKING">Banking / Cancelled Cheque</option>
              <option value="COMPANY_PROFILE">Company Profile / Brochure</option>
            </select>
          </div>
          <div>
            <label htmlFor="doc-keywords" className="block text-[11px] font-medium text-neutral-700 mb-1">
              Match Keywords
            </label>
            <input
              id="doc-keywords"
              type="text"
              value={docKeywords}
              onChange={(e) => setDocKeywords(e.target.value)}
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs"
              placeholder="gst, gstin, tax certificate"
            />
          </div>
          <RevealUpload
            compact
            accept=".pdf,image/*"
            multiple={false}
            disabled={docUploading || !docTitle.trim()}
            uploading={docUploading}
            title={
              docTitle.trim()
                ? "Drop PDF or image here, or click to upload & save"
                : "Enter a document title above first"
            }
            subtitle="Official PDF or image (GST, ISO, MSME, Cancelled Cheque, Brochure)"
            formats={["PDF", "JPG / PNG"]}
            onFilesSelected={async (files) => {
              const file = files[0];
              if (!file || !docTitle.trim()) return;
              setDocUploading(true);
              try {
                const fd = new FormData();
                fd.append("file", file);
                const upRes = await fetch("/api/media/upload", {
                  method: "POST",
                  body: fd,
                });
                const upData = await upRes.json().catch(() => ({}));
                if (!upRes.ok || !upData.ok || !upData.attachment) {
                  notify(upData.error || "Upload failed.");
                  return;
                }
                const att = upData.attachment;
                const effectiveSlug =
                  slugifyDocTitle(docSlug) ||
                  slugifyDocTitle(docTitle) ||
                  "company-document";
                const saveRes = await fetch("/api/company-documents", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    slug: effectiveSlug,
                    title: docTitle.trim(),
                    category: docCategory,
                    docNumber: docNumber.trim(),
                    keywords: docKeywords.trim(),
                    mediaId: att.mediaId,
                    waMediaId: att.waMediaId,
                    mediaUrl: att.url,
                    mediaType: att.mediaType,
                    fileName: att.fileName,
                    mimeType: att.mimeType,
                  }),
                });
                const saveData = await saveRes.json().catch(() => ({}));
                if (saveRes.ok && saveData.ok) {
                  notify(
                    `${docTitle.trim()} saved! ACRIO can now share it on confirmation.`
                  );
                  setDocNumber("");
                  await onReload();
                } else {
                  notify(saveData.error || "Could not save document.");
                }
              } catch {
                notify("Network error while uploading document.");
              } finally {
                setDocUploading(false);
              }
            }}
          />
        </div>
      </div>

      <div className="lg:col-span-2 rounded-xl border border-neutral-200 bg-white p-5 space-y-3 shadow-2xs">
        <h2 className="text-sm font-semibold text-neutral-900">
          Saved Company Documents ({companyDocs.length})
        </h2>
        {companyDocs.length === 0 ? (
          <div className="rounded-lg border border-dashed border-neutral-300 p-8 text-center text-xs text-neutral-500">
            No company documents uploaded yet. Upload your GST Certificate on the left so @ACRIO can share it directly when requested in internal notes.
          </div>
        ) : (
          <div className="space-y-2.5">
            {companyDocs.map((d) => (
              <div
                key={d.id}
                className="rounded-lg border border-neutral-200 p-3.5 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-neutral-900">{d.title}</span>
                    <span className="px-1.5 py-0.5 rounded bg-neutral-100 text-neutral-700 text-[11px] font-medium">
                      {formatDocCategoryLabel(d.category)}
                    </span>
                    {d.docNumber && (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 text-[11px] font-mono font-semibold">
                        {d.docNumber}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-neutral-600 truncate">
                    File: {d.fileName} ({d.mediaType}){" "}
                    {d.keywords ? `| Keywords: ${d.keywords}` : ""}
                  </p>
                  <p className="text-[11px] text-neutral-500">
                    Uploaded by {d.uploadedBy || "Team"} • {formatDateTimeIst(d.updatedAt)}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <a
                    href={d.mediaUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="min-h-11 sm:min-h-8 inline-flex items-center px-2.5 py-1 rounded border border-neutral-300 bg-white hover:bg-neutral-50 text-[11px] font-medium text-neutral-800"
                  >
                    View
                  </a>
                  {canManageDocs && (
                    <button
                      type="button"
                      onClick={() => setPendingDeleteDoc(d)}
                      aria-label={`Delete ${d.title}`}
                      className="min-h-11 min-w-11 sm:min-h-8 sm:min-w-8 inline-flex items-center justify-center p-1.5 rounded border border-rose-200 text-rose-700 hover:bg-rose-50 cursor-pointer"
                      title="Delete document"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="pt-4 border-t border-neutral-200 space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-neutral-900">
              Live Documents Fetched from classicconcepts.in & classicedge53.com ({websiteDocs.length})
            </h3>
            <span className="text-[11px] text-neutral-500">Auto-synced live</span>
          </div>
          {websiteDocs.length === 0 ? (
            <p className="text-[11px] text-neutral-500">
              No external website certificates or brochures loaded right now.
            </p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {websiteDocs.map((wd) => (
                <div
                  key={wd.id}
                  className="rounded-lg border border-neutral-200 bg-neutral-50/70 p-2.5 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11.5px] font-semibold text-neutral-900 truncate">
                        {wd.title}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-sky-100 text-sky-900 text-[11px] font-medium shrink-0">
                        {wd.sourceLabel}
                      </span>
                    </div>
                    <p className="text-[11px] text-neutral-600 truncate">
                      {wd.fileName} ({wd.mediaType})
                    </p>
                  </div>
                  <a
                    href={wd.mediaUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="min-h-11 sm:min-h-8 inline-flex items-center px-2.5 py-1 rounded border border-neutral-300 bg-white hover:bg-neutral-50 text-[11px] font-medium text-neutral-800 shrink-0"
                  >
                    View
                  </a>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={Boolean(pendingDeleteDoc)}
        title={`Remove "${pendingDeleteDoc?.title ?? ""}"?`}
        description="This removes the uploaded company document from ACRIO knowledge and cannot be undone."
        confirmLabel="Remove Document"
        destructive
        holdToConfirm
        busy={deletingDoc}
        onConfirm={() => void confirmDeleteDoc()}
        onCancel={() => setPendingDeleteDoc(null)}
      />
    </div>
  );
}
