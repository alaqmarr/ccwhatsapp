"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, Link2, Plus, Trash2 } from "lucide-react";
import { ConfirmDialog, formatDateTimeIst } from "@cc/ui";
import type { SavedUtmCampaignRecord, UtmBrand } from "@cc/database";

const CHANNEL_PRESETS = [
  {
    label: "WhatsApp Broadcast",
    source: "whatsapp",
    medium: "broadcast",
  },
  {
    label: "WhatsApp Staff Chat",
    source: "whatsapp",
    medium: "shortlink",
  },
  {
    label: "Instagram Ad",
    source: "instagram",
    medium: "paid_social",
  },
  {
    label: "Google Search Ad",
    source: "google",
    medium: "cpc",
  },
  {
    label: "YouTube Video",
    source: "youtube",
    medium: "video",
  },
  {
    label: "Trade Show QR",
    source: "exhibition",
    medium: "qr",
  },
];

export function UtmLinkBuilderPanel({
  savedCampaigns,
  canDelete,
  onCreated,
}: {
  savedCampaigns: SavedUtmCampaignRecord[];
  canDelete: boolean;
  onCreated: () => void;
}) {
  const [brand, setBrand] = useState<"CLASSIC_CONCEPTS" | "CLASSIC_EDGE_53">(
    "CLASSIC_CONCEPTS"
  );
  const [name, setName] = useState("");
  const [destinationUrl, setDestinationUrl] = useState(
    "https://classicconcepts.in/shop/p/acrylic-podium-ccp054"
  );
  const [utmSource, setUtmSource] = useState("whatsapp");
  const [utmMedium, setUtmMedium] = useState("shortlink");
  const [utmCampaign, setUtmCampaign] = useState("auto_classicconcepts");
  const [utmContent, setUtmContent] = useState("");
  const [utmTerm, setUtmTerm] = useState("");
  const [utmId, setUtmId] = useState("");
  const [customCode, setCustomCode] = useState("");
  const [createShortLink, setCreateShortLink] = useState(true);
  const [notes, setNotes] = useState("");

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [successMsg, setSuccessMsg] = useState("");
  const [copiedId, setCopiedId] = useState("");
  const [pendingDeleteCampaign, setPendingDeleteCampaign] =
    useState<SavedUtmCampaignRecord | null>(null);
  const [deletingCampaign, setDeletingCampaign] = useState(false);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const previewUrl = useMemo(() => {
    try {
      const u = new URL(destinationUrl.trim());
      if (utmSource.trim()) u.searchParams.set("utm_source", utmSource.trim().toLowerCase());
      if (utmMedium.trim()) u.searchParams.set("utm_medium", utmMedium.trim().toLowerCase());
      if (utmCampaign.trim()) u.searchParams.set("utm_campaign", utmCampaign.trim().toLowerCase());
      if (utmContent.trim()) u.searchParams.set("utm_content", utmContent.trim().toLowerCase());
      if (utmTerm.trim()) u.searchParams.set("utm_term", utmTerm.trim().toLowerCase());
      if (utmId.trim()) u.searchParams.set("utm_id", utmId.trim());
      return u.toString();
    } catch {
      return destinationUrl;
    }
  }, [
    destinationUrl,
    utmSource,
    utmMedium,
    utmCampaign,
    utmContent,
    utmTerm,
    utmId,
  ]);

  const DEFAULT_CC_URL = "https://classicconcepts.in/shop/p/acrylic-podium-ccp054";
  const DEFAULT_CE53_URL = "https://classicedge53.com/machines";

  const handleBrandSwitch = (nextBrand: "CLASSIC_CONCEPTS" | "CLASSIC_EDGE_53") => {
    setBrand(nextBrand);
    if (nextBrand === "CLASSIC_EDGE_53") {
      if (destinationUrl.trim() === DEFAULT_CC_URL || destinationUrl.trim() === "") {
        setDestinationUrl(DEFAULT_CE53_URL);
      }
      if (utmCampaign === "auto_classicconcepts") {
        setUtmCampaign("ce53_machines");
      }
    } else {
      if (destinationUrl.trim() === DEFAULT_CE53_URL || destinationUrl.trim() === "") {
        setDestinationUrl(DEFAULT_CC_URL);
      }
      if (utmCampaign === "ce53_machines") {
        setUtmCampaign("auto_classicconcepts");
      }
    }
  };

  const handleCopy = async (text: string, id: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedId(""), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError("");
    setSuccessMsg("");

    try {
      const res = await fetch("/api/utm-analytics/campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          brand: brand as UtmBrand,
          destinationUrl,
          utmSource,
          utmMedium,
          utmCampaign,
          utmContent,
          utmTerm,
          utmId,
          notes,
          createShortLink,
          customCode: customCode.trim() || undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) {
        setError(json.error || "Could not create UTM campaign link.");
        return;
      }
      setSuccessMsg(
        json.campaign?.shortUrl
          ? `Created tracked short link: ${json.campaign.shortUrl}`
          : "Saved UTM campaign link."
      );
      setName("");
      setCustomCode("");
      setNotes("");
      onCreated();
    } catch {
      setError("Network error while saving UTM link.");
    } finally {
      setSubmitting(false);
    }
  };

  const confirmDeleteCampaign = async () => {
    if (!pendingDeleteCampaign || deletingCampaign) return;
    setDeletingCampaign(true);
    setError("");
    try {
      const res = await fetch(
        `/api/utm-analytics/campaigns?id=${encodeURIComponent(pendingDeleteCampaign.id)}`,
        { method: "DELETE" }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) {
        setError(json.error || "Could not delete saved UTM campaign link.");
        return;
      }
      setPendingDeleteCampaign(null);
      setSuccessMsg("Saved UTM campaign link deleted.");
      onCreated();
    } catch {
      setError("Network error while deleting UTM campaign link.");
    } finally {
      setDeletingCampaign(false);
    }
  };

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
      <section className="xl:col-span-5 bg-white rounded-xl border border-neutral-200 p-5 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-neutral-900">
            Create Tracked UTM Link &amp; ccapl.cc Shortlink
          </h2>
          <p className="text-xs text-neutral-500">
            Standardizes campaign tags for Classic Concepts or Classic Edge 53 and optionally generates a 6-character short link.
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {CHANNEL_PRESETS.map((preset) => (
            <button
              key={preset.label}
              type="button"
              onClick={() => {
                setUtmSource(preset.source);
                setUtmMedium(preset.medium);
              }}
              className="min-h-11 sm:min-h-8 px-2.5 py-1 rounded-lg border border-neutral-200 bg-neutral-50 hover:bg-neutral-100 text-xs font-medium text-neutral-700 cursor-pointer transition-colors"
            >
              {preset.label}
            </button>
          ))}
        </div>

        <form onSubmit={handleCreate} className="space-y-3 text-xs">
          <div>
            <span className="block font-medium text-neutral-700 mb-1">Brand</span>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => handleBrandSwitch("CLASSIC_CONCEPTS")}
                className={`min-h-11 sm:min-h-9 py-2 px-3 rounded-lg border font-medium cursor-pointer transition-colors ${
                  brand === "CLASSIC_CONCEPTS"
                    ? "bg-emerald-50 border-[#008069] text-[#008069]"
                    : "bg-white border-neutral-200 text-neutral-700"
                }`}
              >
                Classic Concepts
              </button>
              <button
                type="button"
                onClick={() => handleBrandSwitch("CLASSIC_EDGE_53")}
                className={`min-h-11 sm:min-h-9 py-2 px-3 rounded-lg border font-medium cursor-pointer transition-colors ${
                  brand === "CLASSIC_EDGE_53"
                    ? "bg-sky-50 border-sky-600 text-sky-700"
                    : "bg-white border-neutral-200 text-neutral-700"
                }`}
              >
                Classic Edge 53
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="utm-name" className="block font-medium text-neutral-700 mb-1">
              Campaign Title
            </label>
            <input
              id="utm-name"
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. CCP054 Church WhatsApp Campaign"
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs text-neutral-900 bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus:border-[#008069]"
            />
          </div>

          <div>
            <label htmlFor="utm-dest-url" className="block font-medium text-neutral-700 mb-1">
              Website Destination URL
            </label>
            <input
              id="utm-dest-url"
              type="url"
              required
              value={destinationUrl}
              onChange={(e) => setDestinationUrl(e.target.value)}
              placeholder="https://classicconcepts.in/shop/p/acrylic-podium-ccp054"
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs text-neutral-900 bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus:border-[#008069]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="utm-source" className="block font-medium text-neutral-700 mb-1">
                Traffic Source (utm_source)
              </label>
              <input
                id="utm-source"
                type="text"
                required
                value={utmSource}
                onChange={(e) => setUtmSource(e.target.value)}
                placeholder="whatsapp, google, instagram"
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs text-neutral-900 bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus:border-[#008069]"
              />
            </div>
            <div>
              <label htmlFor="utm-medium" className="block font-medium text-neutral-700 mb-1">
                Traffic Medium (utm_medium)
              </label>
              <input
                id="utm-medium"
                type="text"
                required
                value={utmMedium}
                onChange={(e) => setUtmMedium(e.target.value)}
                placeholder="shortlink, cpc, paid_social"
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs text-neutral-900 bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus:border-[#008069]"
              />
            </div>
            <div>
              <label htmlFor="utm-campaign" className="block font-medium text-neutral-700 mb-1">
                Campaign Name (utm_campaign)
              </label>
              <input
                id="utm-campaign"
                type="text"
                required
                value={utmCampaign}
                onChange={(e) => setUtmCampaign(e.target.value)}
                placeholder="auto_classicconcepts"
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs text-neutral-900 bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus:border-[#008069]"
              />
            </div>
            <div>
              <label htmlFor="utm-content" className="block font-medium text-neutral-700 mb-1">
                Ad / Link Label (utm_content, optional)
              </label>
              <input
                id="utm-content"
                type="text"
                value={utmContent}
                onChange={(e) => setUtmContent(e.target.value)}
                placeholder="hero_button, reel_v2"
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs text-neutral-900 bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus:border-[#008069]"
              />
            </div>
            <div>
              <label htmlFor="utm-term" className="block font-medium text-neutral-700 mb-1">
                Search Keyword (utm_term, optional)
              </label>
              <input
                id="utm-term"
                type="text"
                value={utmTerm}
                onChange={(e) => setUtmTerm(e.target.value)}
                placeholder="acrylic podium"
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs text-neutral-900 bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus:border-[#008069]"
              />
            </div>
            <div>
              <label htmlFor="utm-id" className="block font-medium text-neutral-700 mb-1">
                Campaign ID (utm_id, optional)
              </label>
              <input
                id="utm-id"
                type="text"
                value={utmId}
                onChange={(e) => setUtmId(e.target.value)}
                placeholder="cmp_dec_2026"
                className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs text-neutral-900 bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/30 focus:border-[#008069]"
              />
            </div>
          </div>

          <div className="rounded-lg border border-neutral-200 bg-neutral-50 p-3 space-y-2">
            <label htmlFor="utm-create-shortlink" className="flex items-center gap-2 font-medium text-neutral-800 cursor-pointer">
              <input
                id="utm-create-shortlink"
                type="checkbox"
                checked={createShortLink}
                onChange={(e) => setCreateShortLink(e.target.checked)}
                className="rounded border-neutral-300 text-[#008069]"
              />
              <span>Also generate instant ccapl.cc short link</span>
            </label>
            {createShortLink && (
              <input
                type="text"
                maxLength={6}
                aria-label="Optional 6-character short code"
                value={customCode}
                onChange={(e) => setCustomCode(e.target.value)}
                placeholder="Optional 6-char code (leave blank to auto-generate)"
                className="w-full rounded-lg border border-neutral-300 px-3 py-1.5 text-xs text-neutral-900 bg-white"
              />
            )}
          </div>

          <div className="rounded-lg border border-neutral-200 bg-neutral-50 p-3 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-medium text-neutral-700">Live UTM URL Preview</span>
              <button
                type="button"
                onClick={() => handleCopy(previewUrl, "preview")}
                className="min-h-11 sm:min-h-7 inline-flex items-center gap-1 text-[#008069] hover:underline cursor-pointer"
              >
                {copiedId === "preview" ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                <span>{copiedId === "preview" ? "Copied" : "Copy URL"}</span>
              </button>
            </div>
            <p className="font-mono text-[11px] text-neutral-800 break-all">
              {previewUrl}
            </p>
          </div>

          {error && (
            <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-700">
              {error}
            </div>
          )}
          {successMsg && (
            <div role="status" aria-live="polite" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-emerald-700">
              {successMsg}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="cc-btn cc-btn-primary w-full min-h-11 sm:min-h-9 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>{submitting ? "Creating Link..." : "Save & Generate Tracked Link"}</span>
          </button>
        </form>
      </section>

      <section className="xl:col-span-7 bg-white rounded-xl border border-neutral-200 overflow-hidden">
        <div className="px-5 py-4 border-b border-neutral-200 flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-neutral-900">
              Saved UTM Campaign Links
            </h2>
            <p className="text-xs text-neutral-500">
              Team library of standardized tracking URLs and ccapl.cc shortlinks.
            </p>
          </div>
          <span className="text-xs text-neutral-500 tabular-nums">
            {savedCampaigns.length} saved
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-neutral-50 border-b border-neutral-200 text-neutral-600 font-medium">
                <th className="py-2.5 px-4">Campaign</th>
                <th className="py-2.5 px-4">Brand</th>
                <th className="py-2.5 px-4">Shortlink / Full URL</th>
                <th className="py-2.5 px-4">Created (IST)</th>
                <th className="py-2.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {savedCampaigns.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 px-4 text-center text-neutral-500">
                    No saved UTM campaign links yet. Use the builder on the left to create one.
                  </td>
                </tr>
              ) : (
                savedCampaigns.map((cmp) => (
                  <tr key={cmp.id} className="hover:bg-neutral-50 transition-colors">
                    <td className="py-2.5 px-4">
                      <div className="font-medium text-neutral-900">{cmp.name}</div>
                      <div className="text-[11px] text-neutral-500">
                        {cmp.utmSource} / {cmp.utmMedium} / {cmp.utmCampaign}
                      </div>
                    </td>
                    <td className="py-2.5 px-4 whitespace-nowrap">
                      {cmp.brand === "CLASSIC_EDGE_53" ? (
                        <span className="px-2 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200 font-medium">
                          CE53
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 font-medium">
                          CC
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-4 max-w-[280px]">
                      {cmp.shortUrl && (
                        <div className="inline-flex items-center gap-1.5 font-mono font-semibold text-[#008069]">
                          <Link2 className="w-3.5 h-3.5 shrink-0" />
                          <span>{cmp.shortUrl}</span>
                        </div>
                      )}
                      <div className="text-[11px] text-neutral-500 truncate">
                        {cmp.finalUtmUrl}
                      </div>
                    </td>
                    <td className="py-2.5 px-4 whitespace-nowrap text-neutral-600">
                      <div>{formatDateTimeIst(cmp.createdAt)}</div>
                      <div className="text-[11px] text-neutral-500">
                        by {cmp.createdByName}
                      </div>
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            handleCopy(cmp.shortUrl || cmp.finalUtmUrl, cmp.id)
                          }
                          aria-label={`Copy link for ${cmp.name}`}
                          title="Copy link"
                          className="min-h-11 min-w-11 sm:min-h-8 sm:min-w-8 inline-flex items-center justify-center p-1.5 rounded-lg border border-neutral-200 hover:bg-neutral-100 text-neutral-700 cursor-pointer"
                        >
                          {copiedId === cmp.id ? (
                            <Check className="w-3.5 h-3.5 text-emerald-700" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                        {canDelete && (
                          <button
                            type="button"
                            onClick={() => setPendingDeleteCampaign(cmp)}
                            aria-label={`Delete saved campaign ${cmp.name}`}
                            title="Delete saved campaign"
                            className="min-h-11 min-w-11 sm:min-h-8 sm:min-w-8 inline-flex items-center justify-center p-1.5 rounded-lg border border-neutral-200 hover:bg-rose-50 text-neutral-500 hover:text-rose-700 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <ConfirmDialog
        open={Boolean(pendingDeleteCampaign)}
        title={`Delete UTM link "${pendingDeleteCampaign?.name ?? ""}"?`}
        description="This deletes the saved UTM campaign link record from the builder library. Historical analytics events will remain intact."
        confirmLabel="Delete Link"
        destructive
        holdToConfirm
        busy={deletingCampaign}
        onConfirm={() => void confirmDeleteCampaign()}
        onCancel={() => setPendingDeleteCampaign(null)}
      />
    </div>
  );
}
