"use client";

import React from "react";
import { Check, Copy, Download, KeyRound, RefreshCw, ShieldCheck } from "lucide-react";

export function OrdersApiGuidePanel({
  apiIntegration,
  copiedKey,
  rotatingKey,
  onCopy,
  onRotateKey,
}: {
  apiIntegration: {
    baseUrl: string;
    apiKey: string;
    keySource: string;
    updatedAt: string;
    canViewFullKey: boolean;
    canRotateApiKey: boolean;
  };
  copiedKey: string;
  rotatingKey: boolean;
  onCopy: (id: string, value: string) => void;
  onRotateKey: () => void;
}) {
  const endpoints = [
    {
      label: "Insert Order",
      url: `${apiIntegration.baseUrl}/orders/insert`,
      desc: "Creates a new order matching your billing software schema.",
    },
    {
      label: "Update Order",
      url: `${apiIntegration.baseUrl}/orders/update/{id}`,
      desc: "Updates status, dispatch date, amounts, courierName, or awbNo by numeric id or orderno.",
    },
    {
      label: "Insert Quotation",
      url: `${apiIntegration.baseUrl}/quotations/insert`,
      desc: "Saves quotation link, customer name, and phone number for follow-up.",
    },
  ];

  return (
    <div className="rounded-2xl border border-neutral-200/80 bg-white p-5 space-y-4 cc-bubble-surface">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#008069]" />
            <span>Third-Party Software API Connection (POST Only)</span>
          </h2>
          <p className="text-xs text-slate-600 mt-0.5">
            Share the step-by-step plain-English guide PDF and the API key below with your billing/order software developer.
          </p>
        </div>

        <a
          href="/downloads/Classic-Concepts-Orders-Quotations-API-Guide.pdf"
          target="_blank"
          rel="noreferrer"
          download="Classic-Concepts-Orders-Quotations-API-Guide.pdf"
          className="cc-pill cc-pill-sm bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Download Guide PDF</span>
        </a>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        {endpoints.map((ep) => (
          <div
            key={ep.label}
            className="rounded-xl border border-neutral-200 bg-slate-50/70 p-3 space-y-1.5"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="cc-pill cc-pill-sm bg-[#e7fce3] text-[#008069] text-[10px] font-bold">
                <span>POST</span>
              </span>
              <button
                type="button"
                onClick={() => onCopy(ep.label, ep.url)}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                {copiedKey === ep.label ? (
                  <Check className="w-3 h-3 text-[#008069]" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
                <span>{copiedKey === ep.label ? "Copied" : "Copy URL"}</span>
              </button>
            </div>
            <div className="text-xs font-semibold text-slate-900">{ep.label}</div>
            <div className="font-mono text-[11px] text-[#008069] break-all">
              {ep.url}
            </div>
            <p className="text-[11px] text-slate-600 leading-snug">{ep.desc}</p>
          </div>
        ))}
      </div>

      <div className="rounded-xl border border-neutral-200 bg-neutral-50/70 p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="w-8 h-8 rounded-full bg-white border border-neutral-200 flex items-center justify-center text-[#008069] shrink-0">
            <KeyRound className="w-4 h-4" />
          </span>
          <div className="min-w-0">
            <div className="text-[11px] font-semibold text-slate-700">
              Header Name: <code className="text-slate-900">x-api-key</code>
            </div>
            <div className="font-mono text-xs font-semibold text-slate-900 truncate">
              {apiIntegration.apiKey}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {apiIntegration.canViewFullKey && (
            <button
              type="button"
              onClick={() => onCopy("api_key", apiIntegration.apiKey)}
              className="cc-pill cc-pill-sm border border-neutral-300 bg-white hover:bg-neutral-100 text-xs font-semibold text-slate-700 cursor-pointer"
            >
              {copiedKey === "api_key" ? (
                <Check className="w-3.5 h-3.5 text-[#008069]" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copiedKey === "api_key" ? "Copied Key" : "Copy API Key"}</span>
            </button>
          )}

          {apiIntegration.canRotateApiKey && apiIntegration.keySource !== "env" && (
            <button
              type="button"
              disabled={rotatingKey}
              onClick={onRotateKey}
              className="cc-pill cc-pill-sm border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${rotatingKey ? "animate-spin" : ""}`} />
              <span>Generate New Key</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
