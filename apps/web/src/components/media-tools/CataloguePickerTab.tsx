"use client";

import React, { useState } from "react";
import { Check, Loader2, Search } from "lucide-react";
import { PdfLibraryTab } from "@/components/media-tools/PdfLibraryTab";
import type {
  CatalogMediaProduct,
  CatalogMediaResource,
  StagedComposerAttachment,
} from "@/components/media-tools/types";

export function CataloguePickerTab({
  searchQuery,
  onSearchChange,
  catalogLoading,
  products,
  resources,
  onStageAndClose,
  onStageManyAndClose,
}: {
  searchQuery: string;
  onSearchChange: (q: string) => void;
  catalogLoading: boolean;
  products: CatalogMediaProduct[];
  resources: CatalogMediaResource[];
  onStageAndClose: (att: StagedComposerAttachment) => void;
  onStageManyAndClose?: (atts: StagedComposerAttachment[]) => void;
}) {
  const [multiSelectMode, setMultiSelectMode] = useState(false);
  const [selectedMap, setSelectedMap] = useState<
    Record<string, StagedComposerAttachment>
  >({});

  const selectedItems = Object.values(selectedMap);

  function toggleItem(key: string, att: StagedComposerAttachment) {
    setSelectedMap((prev) => {
      if (prev[key]) {
        const next = { ...prev };
        delete next[key];
        return next;
      }
      return { ...prev, [key]: att };
    });
  }

  function handlePickOrToggle(key: string, att: StagedComposerAttachment) {
    if (multiSelectMode) {
      toggleItem(key, att);
    } else {
      onStageAndClose(att);
    }
  }
  return (
    <div className="space-y-2.5">
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="w-3.5 h-3.5 text-[#667781] absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            aria-label="Search catalog media or PDF brochures"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search product (e.g. CCP054, CCP111, Chair), variant colour, or PDF catalogue..."
            className="w-full rounded-lg border border-[#d1d7db] pl-8 pr-3 py-1.5 text-xs text-[#111b21] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/35 focus-visible:border-[#008069]"
          />
        </div>
        {onStageManyAndClose && (
          <button
            type="button"
            onClick={() => {
              setMultiSelectMode((v) => !v);
              if (multiSelectMode) setSelectedMap({});
            }}
            className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border cursor-pointer shrink-0 transition-colors ${
              multiSelectMode
                ? "bg-[#e8f5f0] text-[#008069] border-[#008069]"
                : "bg-white text-[#54656f] border-[#d1d7db] hover:bg-neutral-50"
            }`}
          >
            {multiSelectMode ? "Done Picking" : "Select Multiple"}
          </button>
        )}
      </div>

      <div className="space-y-3 pr-1">
        {catalogLoading && (
          <div className="py-6 text-center text-xs text-[#667781] flex items-center justify-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin text-[#008069]" />
            <span>Loading catalog media & PDF brochures...</span>
          </div>
        )}

        {!catalogLoading && (
          <PdfLibraryTab
            resources={resources}
            onSelectPdf={onStageAndClose}
          />
        )}

        {!catalogLoading && resources.length === 0 && products.length === 0 && (
          <div className="py-8 text-center rounded-lg border border-dashed border-[#d1d7db] bg-neutral-50/70 px-4">
            <p className="text-xs font-medium text-[#111b21]">
              {searchQuery.trim()
                ? `No catalog media matches "${searchQuery.trim()}".`
                : "No catalog photos or brochures available right now."}
            </p>
            {searchQuery.trim() && (
              <button
                type="button"
                onClick={() => onSearchChange("")}
                className="mt-2 text-xs font-semibold text-[#008069] hover:underline cursor-pointer"
              >
                Clear search
              </button>
            )}
          </div>
        )}

        {!catalogLoading && products.length > 0 && (
          <div className="space-y-2">
            <div className="text-xs font-semibold text-[#54656f]">
              Product & Variant Photos ({products.length})
            </div>
            {products.map((prod) => {
              const priceLabel =
                typeof prod.basePrice === "number" && prod.basePrice > 0
                  ? `₹${prod.basePrice.toLocaleString("en-IN")}`
                  : "";
              return (
                <div
                  key={prod.id}
                  className="rounded-lg border border-neutral-200 p-2.5 bg-neutral-50 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="text-xs font-bold text-[#111b21]">
                        {prod.name}
                      </span>
                      {priceLabel && (
                        <span className="ml-1.5 text-xs font-semibold text-[#008069]">
                          ({priceLabel})
                        </span>
                      )}
                      <span className="ml-2 text-[11px] text-[#667781]">
                        {prod.categoryName}
                      </span>
                    </div>
                    {prod.mainImage && (() => {
                      const key = `main:${prod.id}:${prod.mainImage}`;
                      const checked = Boolean(selectedMap[key]);
                      return (
                        <button
                          type="button"
                          onClick={() =>
                            handlePickOrToggle(key, {
                              mediaType: "IMAGE",
                              url: prod.mainImage!,
                              fileName: `${prod.slug}.jpg`,
                              mimeType: "image/jpeg",
                              productName: prod.name,
                              suggestedCaption: `*${prod.name}*${priceLabel ? ` (${priceLabel})` : ""}\n${prod.shortUrl}`,
                            })
                          }
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-semibold cursor-pointer shrink-0 ${
                            checked
                              ? "bg-[#006b57] text-white ring-2 ring-[#008069]/35"
                              : "bg-[#008069] hover:bg-[#006b57] text-white"
                          }`}
                        >
                          {multiSelectMode && checked && <Check className="w-3 h-3" />}
                          <span>
                            {multiSelectMode
                              ? checked
                                ? "Selected"
                                : "Select Main"
                              : "Attach Main Photo"}
                          </span>
                        </button>
                      );
                    })()}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {prod.variants.map((v) => {
                      const vPrice =
                        typeof v.price === "number" && v.price > 0
                          ? `₹${v.price.toLocaleString("en-IN")}`
                          : priceLabel;
                      const vKey = `var:${prod.id}:${v.id}`;
                      const vChecked = Boolean(selectedMap[vKey]);
                      return (
                        <button
                          key={v.id}
                          type="button"
                          onClick={() => {
                            if (!v.imageUrl) return;
                            handlePickOrToggle(vKey, {
                              mediaType: "IMAGE",
                              url: v.imageUrl,
                              fileName: `${prod.slug}-${v.name
                                .toLowerCase()
                                .replace(/\s+/g, "-")}.jpg`,
                              mimeType: "image/jpeg",
                              productName: prod.name,
                              variantName: v.name,
                              suggestedCaption: `*${prod.name}* - *${v.name}* variant${vPrice ? ` (${vPrice})` : ""}\n${prod.shortUrl}`,
                            });
                          }}
                          className={`inline-flex items-center gap-1.5 p-1 pr-2.5 rounded-md border text-left cursor-pointer transition ${
                            vChecked
                              ? "bg-[#e7fce3] border-[#00a884]"
                              : "bg-white border-[#d1d7db] hover:border-[#00a884]"
                          }`}
                          title={`Attach ${v.name} variant photo`}
                        >
                          {v.imageUrl && (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={v.imageUrl}
                              alt={v.name}
                              loading="lazy"
                              decoding="async"
                              className="w-8 h-8 rounded object-cover border border-neutral-200 bg-white shrink-0"
                            />
                          )}
                          <div>
                            <div className="text-[11px] font-semibold text-[#111b21]">
                              {v.name}
                            </div>
                            {vPrice && (
                              <div className="text-[11px] text-[#008069]">
                                {vPrice}
                              </div>
                            )}
                          </div>
                        </button>
                      );
                    })}

                    {prod.images.slice(1, 5).map((imgUrl, idx) => {
                      const pKey = `extra:${prod.id}:${imgUrl}`;
                      const pChecked = Boolean(selectedMap[pKey]);
                      return (
                        <button
                          key={imgUrl}
                          type="button"
                          onClick={() =>
                            handlePickOrToggle(pKey, {
                              mediaType: "IMAGE",
                              url: imgUrl,
                              fileName: `${prod.slug}-photo-${idx + 2}.jpg`,
                              mimeType: "image/jpeg",
                              productName: prod.name,
                              suggestedCaption: `*${prod.name}* (Photo ${idx + 2})\n${prod.shortUrl}`,
                            })
                          }
                          className={`inline-flex items-center gap-1.5 p-1 pr-2 rounded-md border text-[11px] cursor-pointer ${
                            pChecked
                              ? "bg-[#e7fce3] border-[#00a884] text-[#008069] font-semibold"
                              : "bg-white border-[#d1d7db] hover:border-[#00a884] text-[#54656f]"
                          }`}
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img
                            src={imgUrl}
                            alt={`Photo ${idx + 2}`}
                            loading="lazy"
                            decoding="async"
                            className="w-8 h-8 rounded object-cover border border-neutral-200 bg-white"
                          />
                          <span>Photo {idx + 2}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {multiSelectMode && selectedItems.length > 0 && onStageManyAndClose && (
        <div className="pt-2 border-t border-[#e9edef] flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[#008069]">
            {selectedItems.length} item{selectedItems.length === 1 ? "" : "s"} selected
          </span>
            <button
              type="button"
              onClick={() => {
                onStageManyAndClose(selectedItems);
                setSelectedMap({});
                setMultiSelectMode(false);
              }}
              className="cc-btn cc-btn-sm cc-btn-primary cursor-pointer"
            >
              Attach Selected ({selectedItems.length})
            </button>
        </div>
      )}
    </div>
  );
}
