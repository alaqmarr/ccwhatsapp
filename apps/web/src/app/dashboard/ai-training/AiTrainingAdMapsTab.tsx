"use client";

import React, { useMemo, useState } from "react";
import { Megaphone, Pencil, Plus, Trash2 } from "lucide-react";
import { formatDateTimeShortIst } from "@cc/ui";
import type { CatalogProductOption, CtwaAdMapping } from "./ai-training-types";

const AiTrainingAdMapsTab = React.memo(function AiTrainingAdMapsTab({
  adMappings,
  products,
  canEdit,
  notify,
  onReload,
}: {
  adMappings: CtwaAdMapping[];
  products: CatalogProductOption[];
  canEdit: boolean;
  notify: (msg: string) => void;
  onReload: () => Promise<void>;
}) {
  const [editId, setEditId] = useState<string | null>(null);
  const [adSourceId, setAdSourceId] = useState("");
  const [adHeadline, setAdHeadline] = useState("");
  const [productSlug, setProductSlug] = useState("");
  const [customPitch, setCustomPitch] = useState("");
  const [productFilter, setProductFilter] = useState("");
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState("");

  const filteredProducts = useMemo(() => {
    const q = productFilter.trim().toLowerCase();
    if (!q) return products;
    return products.filter((p) =>
      `${p.name} ${p.sku || ""} ${p.slug} ${p.brandLabel}`.toLowerCase().includes(q)
    );
  }, [productFilter, products]);

  const selectedProduct = useMemo(
    () => products.find((p) => p.slug === productSlug) || null,
    [productSlug, products]
  );

  function resetForm() {
    setEditId(null);
    setAdSourceId("");
    setAdHeadline("");
    setProductSlug("");
    setCustomPitch("");
    setProductFilter("");
  }

  function startEdit(m: CtwaAdMapping) {
    setEditId(m.id);
    setAdSourceId(m.adSourceId);
    setAdHeadline(m.adHeadline);
    setProductSlug(m.productSlug);
    setCustomPitch(m.customPitch);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!canEdit || saving) return;
    if (!adSourceId.trim() || !productSlug.trim()) {
      notify("Enter the Ad ID and select a catalog product first.");
      return;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/ai-training", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "upsert_ad_mapping",
          id: editId || undefined,
          adSourceId: adSourceId.trim(),
          adHeadline: adHeadline.trim(),
          productSlug: productSlug.trim(),
          productSku: selectedProduct?.sku || "",
          productName: selectedProduct?.name || "",
          customPitch: customPitch.trim(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        notify(data?.error || "Could not save ad mapping.");
        return;
      }
      notify(editId ? "Ad mapping updated." : "Ad mapping saved.");
      resetForm();
      await onReload();
    } catch {
      notify("Network error while saving ad mapping.");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: string) {
    if (!canEdit || deletingId) return;
    setDeletingId(id);
    try {
      const res = await fetch("/api/ai-training", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_ad_mapping", id }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        notify(data?.error || "Could not remove ad mapping.");
        return;
      }
      if (editId === id) resetForm();
      notify("Ad mapping removed.");
      await onReload();
    } catch {
      notify("Network error while removing ad mapping.");
    } finally {
      setDeletingId("");
    }
  }

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="xl:col-span-5 bg-white border border-neutral-200 rounded-xl p-4 sm:p-5 space-y-4 shadow-2xs h-fit"
      >
        <div className="flex items-center justify-between gap-2 border-b border-neutral-200 pb-3">
          <div className="flex items-center gap-2">
            <Megaphone className="w-4 h-4 text-[#008069]" />
            <h2 className="text-sm font-bold text-neutral-900">
              {editId ? "Edit Ad-to-Product Link" : "Link Instagram / Meta Ad to Product"}
            </h2>
          </div>
          {editId && (
            <button
              type="button"
              onClick={resetForm}
              className="text-xs font-semibold text-neutral-600 hover:text-neutral-900 cursor-pointer"
            >
              Cancel Edit
            </button>
          )}
        </div>

        <p className="text-xs text-neutral-600 leading-relaxed">
          When a customer taps an ad and sends a short message like &quot;Can I get more info on this?&quot;, ACRIO looks up this table first and replies with the exact product price, size, and link.
        </p>

        <div className="space-y-3 text-xs">
          <div className="space-y-1">
            <label className="font-semibold text-neutral-800 block">
              Meta Ad Source ID
            </label>
            <input
              type="text"
              value={adSourceId}
              onChange={(e) => setAdSourceId(e.target.value)}
              placeholder="e.g. 120214567890123456"
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs text-neutral-900 focus:outline-none focus:border-[#008069]"
              required
            />
          </div>

          <div className="space-y-1">
            <label className="font-semibold text-neutral-800 block">
              Ad Headline (Optional Backup Match)
            </label>
            <input
              type="text"
              value={adHeadline}
              onChange={(e) => setAdHeadline(e.target.value)}
              placeholder="e.g. Double Pillar Acrylic Podium Offer"
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs text-neutral-900 focus:outline-none focus:border-[#008069]"
            />
          </div>

          <div className="space-y-1">
            <label className="font-semibold text-neutral-800 block">
              Filter Catalog Product
            </label>
            <input
              type="text"
              value={productFilter}
              onChange={(e) => setProductFilter(e.target.value)}
              placeholder="Search product name or SKU (e.g. CCP058)..."
              className="w-full rounded-lg border border-neutral-200 bg-neutral-50 px-3 py-1.5 text-xs text-neutral-900 focus:outline-none focus:border-[#008069]"
            />
            <select
              aria-label="Select catalog product for this ad"
              value={productSlug}
              onChange={(e) => setProductSlug(e.target.value)}
              className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs text-neutral-900 focus:outline-none focus:border-[#008069]"
              required
            >
              <option value="">Choose a product...</option>
              {filteredProducts.map((p) => (
                <option key={p.slug} value={p.slug}>
                  {p.name}
                  {p.sku ? ` (${p.sku})` : ""}
                  {p.priceInr ? ` - Rs. ${Math.round(p.priceInr).toLocaleString("en-IN")}` : ""}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label className="font-semibold text-neutral-800 block">
              Custom Opening Pitch (Optional)
            </label>
            <textarea
              rows={3}
              value={customPitch}
              onChange={(e) => setCustomPitch(e.target.value)}
              placeholder="Optional note for ACRIO, e.g. Highlight 10 year warranty and free logo branding on orders above 2 units."
              className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-xs text-neutral-900 focus:outline-none focus:border-[#008069]"
            />
          </div>
        </div>

        <button
          type="submit"
          disabled={!canEdit || saving}
          className="cc-btn cc-btn-primary w-full justify-center min-h-11 sm:min-h-10 cursor-pointer disabled:opacity-50"
        >
          <Plus className="w-4 h-4" />
          <span>{saving ? "Saving..." : editId ? "Update Ad Mapping" : "Save Ad Mapping"}</span>
        </button>
      </form>

      <div className="xl:col-span-7 bg-white border border-neutral-200 rounded-xl p-4 sm:p-5 space-y-3 shadow-2xs">
        <div className="flex items-center justify-between gap-2 border-b border-neutral-200 pb-3">
          <h3 className="text-sm font-bold text-neutral-900">
            Saved Ad-to-Product Links ({adMappings.length})
          </h3>
          <span className="text-[11px] text-neutral-500">
            Shown automatically inside ACRIO replies
          </span>
        </div>

        {adMappings.length === 0 ? (
          <div className="py-10 text-center text-xs text-neutral-500">
            No Instagram or Meta ads are mapped yet. Add your active Ad ID on the left so ACRIO answers ad enquiries with the exact model right away.
          </div>
        ) : (
          <div className="divide-y divide-neutral-200">
            {adMappings.map((m) => (
              <div
                key={m.id}
                className="py-3 flex flex-wrap items-start justify-between gap-3 text-xs"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono font-semibold px-2 py-0.5 rounded bg-neutral-100 text-neutral-800 border border-neutral-200">
                      Ad ID: {m.adSourceId}
                    </span>
                    <span className="font-bold text-[#008069]">
                      {m.productName || m.productSlug}
                    </span>
                    {m.productSku && (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-medium">
                        {m.productSku}
                      </span>
                    )}
                  </div>
                  {m.adHeadline && (
                    <div className="text-neutral-700">Headline: {m.adHeadline}</div>
                  )}
                  {m.customPitch && (
                    <div className="text-neutral-600 bg-neutral-50 border border-neutral-200 rounded-md px-2.5 py-1.5">
                      Pitch: {m.customPitch}
                    </div>
                  )}
                  <div className="text-[11px] text-neutral-500">
                    Added by {m.createdByName}
                    {m.updatedAt ? ` on ${formatDateTimeShortIst(m.updatedAt)}` : ""}
                  </div>
                </div>

                {canEdit && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => startEdit(m)}
                      className="cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8 cursor-pointer"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      <span>Edit</span>
                    </button>
                    <button
                      type="button"
                      disabled={deletingId === m.id}
                      onClick={() => void handleDelete(m.id)}
                      className="cc-btn cc-btn-sm min-h-11 sm:min-h-8 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 cursor-pointer disabled:opacity-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Delete</span>
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
});

export default AiTrainingAdMapsTab;
