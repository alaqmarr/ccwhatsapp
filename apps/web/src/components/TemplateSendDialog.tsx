"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, ArrowLeft, Check, CheckCircle2, FileText, Loader2, Search, Send, X } from "lucide-react";
import { WhatsAppFormattedText } from "@cc/ui";
import type { ApprovedTemplateOption } from "@/lib/inbox-server-data";
import {
  fillTemplateText,
  getClientInitiationRank,
  guessTemplateVariableValue,
  isFirstContactGreetingTemplate,
  isInternalStaffAlertTemplate,
  resolveTemplateVariableSpec,
  sortTemplatesForPicker,
  varIndices,
  type TemplateCustomerContext,
} from "@/lib/template-variables";

export type { TemplateCustomerContext };

export interface TemplateSendPayload {
  template: ApprovedTemplateOption;
  bodyValues: string[];
  headerValues: string[];
  headerMediaUrl?: string;
  buttonUrlSuffix?: string;
  renderedText: string;
}

type Step = "PICK" | "FILL" | "REVIEW";

const DEFAULT_COST: Record<string, string> = {
  MARKETING: "about ₹1.25",
  UTILITY: "about ₹0.45",
  AUTHENTICATION: "about ₹0.45",
};

const fillText = fillTemplateText;

function validateValue(v: string, maxLen = 200): string | null {
  const t = v.trim();
  if (!t) return "Required";
  if (/[\n\r\t]/.test(v)) return "No line breaks or tabs allowed";
  if (/ {4,}/.test(v)) return "No more than 3 spaces in a row";
  if (t.length > maxLen) return `Keep it under ${maxLen} characters`;
  return null;
}

export function TemplateSendDialog({
  open,
  onClose,
  templates,
  customer,
  windowOpen,
  isExistingChatOrCustomer = false,
  recommendedTemplateName,
  rates,
  onSend,
}: {
  open: boolean;
  onClose: () => void;
  templates: ApprovedTemplateOption[];
  customer: TemplateCustomerContext;
  windowOpen: boolean;
  isExistingChatOrCustomer?: boolean;
  recommendedTemplateName?: string | null;
  rates?: { marketingRateInr?: number; otherRateInr?: number };
  onSend: (payload: TemplateSendPayload) => Promise<{ ok: boolean; error?: string }>;
}) {
  const costLabelFor = (category: string): string => {
    if (category === "MARKETING" && typeof rates?.marketingRateInr === "number") {
      return `about ₹${rates.marketingRateInr.toFixed(2)}`;
    }
    if (
      (category === "UTILITY" || category === "AUTHENTICATION") &&
      typeof rates?.otherRateInr === "number"
    ) {
      return `about ₹${rates.otherRateInr.toFixed(2)}`;
    }
    return DEFAULT_COST[category] || "about ₹0.30";
  };
  const [step, setStep] = useState<Step>("PICK");
  const [query, setQuery] = useState("");
  const [cat, setCat] = useState<"ALL" | "UTILITY" | "MARKETING" | "AUTHENTICATION">("ALL");
  const [tpl, setTpl] = useState<ApprovedTemplateOption | null>(null);
  const [bodyVals, setBodyVals] = useState<Record<number, string>>({});
  const [headerVals, setHeaderVals] = useState<Record<number, string>>({});
  const [headerMediaUrl, setHeaderMediaUrl] = useState("");
  const [buttonUrlSuffix, setButtonUrlSuffix] = useState("");
  const [autoSrc, setAutoSrc] = useState<Record<string, string>>({});
  const [confirmed, setConfirmed] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");

  // Start fresh every time the dialog opens, and pre-select any stage-recommended template automatically.
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setCat("ALL");
    setError("");
    setConfirmed(false);
    setSending(false);
    const rec = recommendedTemplateName
      ? templates.find(
          (t) =>
            t.name.trim().toLowerCase() ===
            recommendedTemplateName.trim().toLowerCase()
        )
      : undefined;
    if (rec) {
      choose(rec);
    } else {
      setStep("PICK");
      setTpl(null);
      setBodyVals({});
      setHeaderVals({});
      setHeaderMediaUrl("");
      setButtonUrlSuffix("");
      setAutoSrc({});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, customer.phone, recommendedTemplateName]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sortTemplatesForPicker(
      templates.filter((t) => {
        if (cat !== "ALL" && t.category !== cat) return false;
        if (!q) return true;
        return `${t.name} ${t.bodyText} ${t.headerText || ""}`.toLowerCase().includes(q);
      })
    );
  }, [templates, query, cat]);

  const varCountByTemplateId = useMemo(() => {
    const map = new Map<string, number>();
    for (const t of templates) {
      map.set(t.id, varIndices(t.bodyText).length + varIndices(t.headerText).length);
    }
    return map;
  }, [templates]);

  const bodyIdx = useMemo(() => varIndices(tpl?.bodyText), [tpl]);
  const headerIdx = useMemo(() => varIndices(tpl?.headerText), [tpl]);
  const needsHeaderMediaUrl =
    tpl?.headerType === "IMAGE" ||
    tpl?.headerType === "VIDEO" ||
    tpl?.headerType === "DOCUMENT";
  const hasDynamicUrlButton = Boolean(
    tpl?.buttons?.some(
      (b) => b.type === "URL" && /\{\{1\}\}/.test(String(b.url || ""))
    ) || /\{\{1\}\}/.test(String(tpl?.ctaUrl || ""))
  );

  function choose(t: ApprovedTemplateOption) {
    setTpl(t);
    const b: Record<number, string> = {};
    const h: Record<number, string> = {};
    const src: Record<string, string> = {};
    for (const i of varIndices(t.bodyText)) {
      const g = guessTemplateVariableValue(t, "BODY", i, customer);
      b[i] = g.value;
      if (g.value) src[`b${i}`] = g.source;
    }
    for (const i of varIndices(t.headerText)) {
      const g = guessTemplateVariableValue(t, "HEADER", i, customer);
      h[i] = g.value;
      if (g.value) src[`h${i}`] = g.source;
    }
    const existingHdrMedia =
      t.headerMediaUrl && /^https?:\/\//i.test(t.headerMediaUrl)
        ? t.headerMediaUrl
        : "";
    const needsHdrMedia =
      t.headerType === "IMAGE" ||
      t.headerType === "VIDEO" ||
      t.headerType === "DOCUMENT";
    const needsDynamicUrl = Boolean(
      t.buttons?.some(
        (btn) => btn.type === "URL" && /\{\{1\}\}/.test(String(btn.url || ""))
      ) || /\{\{1\}\}/.test(String(t.ctaUrl || ""))
    );
    const prefilledUrlSuffix =
      customer.order?.orderno?.trim() || customer.latestOrderNumber?.trim() || "";
    setBodyVals(b);
    setHeaderVals(h);
    setHeaderMediaUrl(existingHdrMedia);
    setButtonUrlSuffix(needsDynamicUrl ? prefilledUrlSuffix : "");
    setAutoSrc(src);
    setConfirmed(false);
    setError("");
    setStep(
      varIndices(t.bodyText).length + varIndices(t.headerText).length > 0 ||
        (needsHdrMedia && !existingHdrMedia) ||
        (needsDynamicUrl && !prefilledUrlSuffix)
        ? "FILL"
        : "REVIEW"
    );
  }

  const allErrors = useMemo(() => {
    const errs: string[] = [];
    for (const i of bodyIdx) {
      const spec = tpl ? resolveTemplateVariableSpec(tpl, "BODY", i) : undefined;
      const limit = spec?.label === "Custom Message" ? 600 : 200;
      const e = validateValue(bodyVals[i] || "", limit);
      if (e) errs.push(`Body {{${i}}}: ${e}`);
    }
    for (const i of headerIdx) {
      const e = validateValue(headerVals[i] || "");
      if (e) errs.push(`Header {{${i}}}: ${e}`);
    }
    if (needsHeaderMediaUrl) {
      const trimmedUrl = headerMediaUrl.trim();
      if (!/^https?:\/\//i.test(trimmedUrl) || /localhost|127\.0\.0\.1/i.test(trimmedUrl)) {
        errs.push(`Header ${tpl?.headerType?.toLowerCase()} needs a valid public HTTPS link`);
      }
    }
    if (hasDynamicUrlButton) {
      const e = validateValue(buttonUrlSuffix, 200);
      if (e) errs.push(`Button link suffix {{1}}: ${e}`);
    }
    return errs;
  }, [
    bodyIdx,
    headerIdx,
    bodyVals,
    headerVals,
    needsHeaderMediaUrl,
    headerMediaUrl,
    hasDynamicUrlButton,
    buttonUrlSuffix,
    tpl,
  ]);

  const renderedHeader = tpl?.headerText ? fillText(tpl.headerText, headerVals) : "";
  const renderedBody = tpl ? fillText(tpl.bodyText, bodyVals) : "";
  const renderedText = [renderedHeader, renderedBody, tpl?.footerText || ""].filter(Boolean).join("\n\n");

  async function doSend() {
    if (!tpl || allErrors.length > 0 || !confirmed) return;
    setSending(true);
    setError("");
    const trimmedSuffix = buttonUrlSuffix.trim();
    const res = await onSend({
      template: tpl,
      bodyValues: bodyIdx.map((i) => (bodyVals[i] || "").trim()),
      headerValues: headerIdx.map((i) => (headerVals[i] || "").trim()),
      ...(needsHeaderMediaUrl && headerMediaUrl.trim()
        ? { headerMediaUrl: headerMediaUrl.trim() }
        : {}),
      ...(hasDynamicUrlButton && trimmedSuffix ? { buttonUrlSuffix: trimmedSuffix } : {}),
      renderedText,
    });
    setSending(false);
    if (res.ok) onClose();
    else setError(res.error || "The template could not be sent.");
  }

  const escapeStateRef = useRef({ onClose, sending });
  escapeStateRef.current = { onClose, sending };

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !escapeStateRef.current.sending) {
        e.preventDefault();
        escapeStateRef.current.onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  if (!open) return null;

  const Preview = (
    <div className="rounded-xl bg-[#e7ddd4] p-3">
      <div className="max-w-[92%] rounded-lg rounded-tl-none bg-white shadow-2xs px-3 py-2 text-[13px] text-[#111b21] space-y-1.5">
        {renderedHeader && <div className="font-semibold">{renderedHeader}</div>}
        <WhatsAppFormattedText
          text={renderedBody}
          className="text-[13px] leading-relaxed"
        />
        {tpl?.footerText && <div className="text-[11px] text-[#667781]">{tpl.footerText}</div>}
        {(tpl?.buttons?.length || tpl?.ctaUrl) ? (
          <div className="pt-1.5 border-t border-neutral-200 space-y-1">
            {(tpl?.buttons || []).map((b, i) => (
              <div key={i} className="text-center text-[12px] font-medium text-[#027eb5]">
                {b.text}
              </div>
            ))}
            {!tpl?.buttons?.length && tpl?.ctaUrl && (
              <div className="text-center text-[12px] font-medium text-[#027eb5] truncate">{tpl.ctaUrl}</div>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );

  const dialogTree = (
    <div
      className="fixed inset-0 z-[900] flex items-end sm:items-center justify-center bg-neutral-900/50 backdrop-blur-[2px] cc-backdrop-in p-0 sm:p-4 overflow-hidden"
      role="dialog"
      aria-modal="true"
      aria-label="Send WhatsApp template"
      onClick={() => {
        if (!sending) onClose();
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-3xl max-h-[92dvh] flex flex-col rounded-t-2xl sm:rounded-2xl bg-white border border-[#d1d7db] shadow-2xl overflow-hidden cc-modal-in pb-safe"
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-neutral-200 flex items-center justify-between gap-3 shrink-0 bg-[#f0f2f5]/70">
          <div className="flex items-center gap-2 min-w-0">
            {step !== "PICK" && (
              <button
                type="button"
                onClick={() => {
                  setError("");
                  setConfirmed(false);
                  setStep(
                    step === "REVIEW" && (bodyIdx.length || headerIdx.length || needsHeaderMediaUrl || hasDynamicUrlButton)
                      ? "FILL"
                      : "PICK"
                  );
                }}
                className="min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 sm:p-1.5 rounded-lg hover:bg-neutral-200/70 text-[#54656f] inline-flex items-center justify-center cursor-pointer"
                aria-label="Back"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
            )}
            <div className="min-w-0">
              <h2 className="font-display text-sm font-semibold text-[#111b21] flex items-center gap-1.5">
                <FileText className="w-4 h-4 text-[#008069]" />
                {step === "PICK" ? "Choose a template" : step === "FILL" ? "Fill in the values" : "Review and send"}
              </h2>
              <p className="text-[11px] text-[#54656f] truncate">
                To {customer.name} ({customer.phone}){tpl ? ` • ${tpl.name}` : ""}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <div className="hidden sm:flex items-center gap-1 text-[11px] font-semibold">
              {(["PICK", "FILL", "REVIEW"] as Step[]).map((s, i) => (
                <span
                  key={s}
                  className={`inline-flex items-center px-2 py-0.5 rounded-md ${
                    s === step ? "bg-[#008069] text-white" : "bg-neutral-200/80 text-[#54656f]"
                  }`}
                >
                  <span>{i + 1}. {s === "PICK" ? "Choose" : s === "FILL" ? "Values" : "Review"}</span>
                </span>
              ))}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="cc-press min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 sm:p-1.5 rounded-lg hover:bg-neutral-200/70 text-[#54656f] inline-flex items-center justify-center cursor-pointer"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
        <div className="cc-progress-rail h-[3px] rounded-none shrink-0">
          <div
            className="cc-progress-fill rounded-none"
            style={{
              transform: `scaleX(${step === "PICK" ? 0.3333 : step === "FILL" ? 0.6666 : 1})`,
            }}
          />
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto scroll-contain p-4">
          {step === "PICK" && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-0 sm:min-w-[200px]">
                  <Search className="w-4 h-4 absolute left-2.5 top-2.5 text-neutral-500" />
                  <input
                    autoFocus
                    aria-label="Search templates"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search templates"
                    className="w-full rounded-lg border border-neutral-300 pl-8 pr-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/35 focus-visible:border-[#008069]"
                  />
                </div>
                <div className="flex items-center gap-1 text-[11px] font-semibold">
                  {(["ALL", "UTILITY", "MARKETING", "AUTHENTICATION"] as const).map((c) => (
                    <button
                      key={c}
                      type="button"
                      aria-pressed={cat === c}
                      onClick={() => setCat(c)}
                      className={`cc-btn cc-btn-sm rounded-md cursor-pointer ${
                        cat === c ? "bg-neutral-900 text-white" : "bg-neutral-100 text-neutral-600 hover:bg-neutral-200"
                      }`}
                    >
                      <span>{c === "ALL" ? "All" : c === "AUTHENTICATION" ? "Auth" : c[0] + c.slice(1).toLowerCase()}</span>
                    </button>
                  ))}
                </div>
              </div>
              {windowOpen && (
                <p className="text-xs text-sky-900 bg-sky-50 border border-sky-200 rounded-lg px-3 py-2">
                  This chat is inside the 24 hour window, so you can also send a normal free reply. Templates are billed.
                </p>
              )}
              {isExistingChatOrCustomer && (
                <p className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  Intro and Greeting templates are disabled for existing customers or chats. Choose an ongoing or follow-up template below.
                </p>
              )}
              {filtered.length === 0 ? (
                <p className="text-center text-xs text-neutral-500 py-8">No approved templates match.</p>
              ) : (
                <div className="grid sm:grid-cols-2 gap-2.5">
                  {filtered.map((t) => {
                    const n = varCountByTemplateId.get(t.id) ?? 0;
                    const isInternalAlert = isInternalStaffAlertTemplate(t);
                    const initRank = getClientInitiationRank(t.name);
                    const blockedByExisting =
                      isExistingChatOrCustomer && isFirstContactGreetingTemplate(t);
                    return (
                      <button
                        key={t.id}
                        type="button"
                        disabled={blockedByExisting}
                        onClick={() => {
                          if (!blockedByExisting) choose(t);
                        }}
                        className={`text-left rounded-xl border p-3 space-y-1.5 ${
                          blockedByExisting
                            ? "border-neutral-200 bg-neutral-100/80 opacity-60 cursor-not-allowed"
                            : initRank < 99
                            ? "border-[#00a884]/60 bg-emerald-50/30 hover:border-[#00a884] hover:bg-emerald-50/60 cursor-pointer"
                            : "border-neutral-200 hover:border-[#00a884] hover:bg-emerald-50/40 cursor-pointer"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-neutral-900 truncate">{t.name}</span>
                          <div className="flex items-center gap-1 shrink-0">
                            {blockedByExisting && (
                              <span className="px-1.5 py-0.5 rounded text-[11px] font-semibold bg-amber-100 text-amber-800">
                                New Contacts Only
                              </span>
                            )}
                            {!blockedByExisting && initRank < 99 && (
                              <span className="px-1.5 py-0.5 rounded text-[11px] font-semibold bg-emerald-100 text-emerald-800">
                                {initRank === 0 ? "Start Chat #1" : "Start Chat #2"}
                              </span>
                            )}
                            {isInternalAlert && (
                              <span className="px-1.5 py-0.5 rounded text-[11px] font-semibold bg-neutral-100 text-neutral-600">
                                Team Alert
                              </span>
                            )}
                            <span
                              className={`px-1.5 py-0.5 rounded text-[11px] font-semibold ${
                                t.category === "MARKETING" ? "bg-amber-100 text-amber-800" : "bg-sky-100 text-sky-800"
                              }`}
                            >
                              {t.category === "AUTHENTICATION" ? "Auth" : t.category === "MARKETING" ? "Marketing" : "Utility"}
                            </span>
                          </div>
                        </div>
                        <p className="text-xs text-neutral-600 line-clamp-3 whitespace-pre-wrap">{t.bodyText}</p>
                        <p className="text-[11px] text-neutral-500">
                          {n === 0 ? "No values to fill" : `${n} value${n > 1 ? "s" : ""} to fill`} • {costLabelFor(t.category)} per message
                        </p>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {step === "FILL" && tpl && (
            <div className="grid md:grid-cols-2 gap-4">
              <div className="space-y-3">
                <p className="text-xs text-[#54656f] flex items-start gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 text-[#008069] mt-0.5 shrink-0" />
                  <span>
                    We filled in what we know about this customer. Please check every value. Anything marked{" "}
                    <strong className="text-rose-600">Required</strong> needs you.
                  </span>
                </p>
                {needsHeaderMediaUrl && (
                  <label className="block space-y-1">
                    <span className="flex items-center justify-between text-xs font-medium text-neutral-700">
                      <span>Header {tpl.headerType.toLowerCase()} public HTTPS link</span>
                      {!/^https?:\/\//i.test(headerMediaUrl.trim()) && (
                        <span className="text-[11px] text-rose-600 font-semibold">Required</span>
                      )}
                    </span>
                    <input
                      type="url"
                      value={headerMediaUrl}
                      onChange={(e) => setHeaderMediaUrl(e.target.value)}
                      placeholder={`https://... (${tpl.headerType.toLowerCase()} URL for WhatsApp header)`}
                      className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/35 focus-visible:border-[#008069]"
                    />
                  </label>
                )}
                {hasDynamicUrlButton && (
                  <label className="block space-y-1">
                    <span className="flex items-center justify-between text-xs font-medium text-neutral-700">
                      <span>Button link suffix {`{{1}}`}</span>
                      {validateValue(buttonUrlSuffix, 200) ? (
                        <span className="text-[11px] text-rose-600 font-semibold">
                          {validateValue(buttonUrlSuffix, 200)}
                        </span>
                      ) : customer.order?.orderno || customer.latestOrderNumber ? (
                        <span className="text-[11px] text-emerald-700 inline-flex items-center gap-1">
                          <Check className="w-3 h-3" /> From Order #
                        </span>
                      ) : (
                        <span className="text-[11px] text-neutral-500">Typed by you</span>
                      )}
                    </span>
                    <input
                      type="text"
                      value={buttonUrlSuffix}
                      onChange={(e) => setButtonUrlSuffix(e.target.value)}
                      placeholder="Order number or link suffix"
                      className="w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]/35 focus-visible:border-[#008069]"
                    />
                  </label>
                )}
                {[
                  ...headerIdx.map((i) => ({ key: `h${i}`, idx: i, kind: "Header" as const })),
                  ...bodyIdx.map((i) => ({ key: `b${i}`, idx: i, kind: "Body" as const })),
                ].map((f) => {
                  const spec = resolveTemplateVariableSpec(
                    tpl,
                    f.kind === "Header" ? "HEADER" : "BODY",
                    f.idx
                  );
                  const isCustomMsg = f.kind === "Body" && spec?.label === "Custom Message";
                  const value = (f.kind === "Header" ? headerVals[f.idx] : bodyVals[f.idx]) || "";
                  const err = validateValue(value, isCustomMsg ? 600 : 200);
                  const auto = autoSrc[f.key];
                  return (
                    <label key={f.key} className="block space-y-1">
                      <span className="flex items-center justify-between text-xs font-medium text-neutral-700">
                        <span>
                          {f.kind === "Header" ? "Header" : spec?.label || `Value`} {`{{${f.idx}}}`}
                        </span>
                        {auto && value ? (
                          <span className="text-[11px] text-emerald-700 inline-flex items-center gap-1">
                            <Check className="w-3 h-3" /> From {auto}
                          </span>
                        ) : err ? (
                          <span className="text-[11px] text-rose-600 font-semibold">{err}</span>
                        ) : (
                          <span className="text-[11px] text-neutral-500">Typed by you</span>
                        )}
                      </span>
                      {isCustomMsg ? (
                        <textarea
                          rows={2}
                          value={value}
                          onChange={(e) => {
                            const v = e.target.value.replace(/[\r\n\t]+/g, " ");
                            setBodyVals((p) => ({ ...p, [f.idx]: v }));
                            setAutoSrc((p) => {
                              const n = { ...p };
                              delete n[f.key];
                              return n;
                            });
                          }}
                          placeholder={spec?.sampleValue || "Type your reply message for the client"}
                          className={`w-full rounded-lg border px-3 py-2 text-sm resize-none focus-visible:outline-none focus-visible:ring-2 ${
                            err
                              ? "border-rose-300 focus-visible:border-rose-500 focus-visible:ring-rose-500/25"
                              : "border-neutral-300 focus-visible:border-[#008069] focus-visible:ring-[#008069]/35"
                          }`}
                        />
                      ) : (
                        <input
                          value={value}
                          onChange={(e) => {
                            const v = e.target.value;
                            if (f.kind === "Header") setHeaderVals((p) => ({ ...p, [f.idx]: v }));
                            else setBodyVals((p) => ({ ...p, [f.idx]: v }));
                            setAutoSrc((p) => {
                              const n = { ...p };
                              delete n[f.key];
                              return n;
                            });
                          }}
                          placeholder={spec?.sampleValue ? `For example: ${spec.sampleValue}` : "Enter value"}
                          className={`w-full rounded-lg border px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 ${
                            err
                              ? "border-rose-300 focus-visible:border-rose-500 focus-visible:ring-rose-500/25"
                              : "border-neutral-300 focus-visible:border-[#008069] focus-visible:ring-[#008069]/35"
                          }`}
                        />
                      )}
                    </label>
                  );
                })}
              </div>
              <div className="space-y-2">
                <div className="text-xs font-semibold text-[#54656f]">Live preview</div>
                {Preview}
              </div>
            </div>
          )}

          {step === "REVIEW" && tpl && (
            <div className="grid md:grid-cols-2 gap-4">
              <div className="space-y-3">
                <div className="rounded-xl border border-neutral-200 divide-y divide-neutral-100 text-sm">
                  <Row label="Sending to" value={`${customer.name}`} sub={customer.phone} />
                  <Row label="Template" value={tpl.name} sub={`${tpl.category === "AUTHENTICATION" ? "Authentication" : tpl.category[0] + tpl.category.slice(1).toLowerCase()} • ${tpl.language}`} />
                  <Row label="Cost" value={`${costLabelFor(tpl.category)} per message`} sub="Billed once it is sent" />
                  {[...headerIdx.map((i) => ({ k: `Header {{${i}}}`, v: headerVals[i] })), ...bodyIdx.map((i) => ({ k: `Value {{${i}}}`, v: bodyVals[i] }))].map((r) => (
                    <Row key={r.k} label={r.k} value={(r.v || "").trim()} />
                  ))}
                </div>
                {tpl.category === "MARKETING" && (
                  <p className="text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 flex gap-1.5">
                    <AlertTriangle className="w-4 h-4 shrink-0 text-amber-700 mt-0.5" />
                    <span>
                      WhatsApp may block Marketing templates on customers who recently received promotional messages (Code 131049). Prefer a <strong>Utility</strong> template for follow-ups when available.
                    </span>
                  </p>
                )}
                {allErrors.length > 0 && (
                  <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2 flex gap-1.5">
                    <AlertTriangle className="w-4 h-4 shrink-0" /> Some values need fixing: {allErrors.join("; ")}
                  </p>
                )}
                <label className="flex items-start gap-2 text-xs text-neutral-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={(e) => setConfirmed(e.target.checked)}
                    className="mt-0.5 accent-[#008069]"
                  />
                  <span>
                    I checked the customer, the phone number and every value. The message below is exactly what the customer will receive.
                  </span>
                </label>
              </div>
              <div className="space-y-2">
                <div className="text-xs font-semibold text-[#54656f]">What the customer will see</div>
                {Preview}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        {step !== "PICK" && (
          <div className="px-4 py-3 border-t border-neutral-200 flex flex-wrap items-center justify-between gap-2 shrink-0 bg-neutral-50">
            <div className="text-xs text-rose-700 min-h-4">{error}</div>
            <div className="flex items-center gap-2">
              <button type="button" onClick={onClose} className="cc-btn cc-btn-secondary cursor-pointer">
                Cancel
              </button>
              {step === "FILL" ? (
                <button
                  type="button"
                  disabled={allErrors.length > 0}
                  onClick={() => {
                    setConfirmed(false);
                    setStep("REVIEW");
                  }}
                  className="cc-btn bg-neutral-900 hover:bg-neutral-800 text-white disabled:opacity-40 cursor-pointer"
                >
                  Review message
                </button>
              ) : (
                <button
                  type="button"
                  disabled={sending || !confirmed || allErrors.length > 0}
                  onClick={() => void doSend()}
                  className="cc-btn cc-btn-primary disabled:opacity-40 cursor-pointer"
                >
                  {sending ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Sending...</span>
                    </>
                  ) : (
                    <>
                      <Send className="w-3.5 h-3.5" />
                      <span>Send template</span>
                    </>
                  )}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );

  if (typeof document === "undefined") return dialogTree;
  return createPortal(dialogTree, document.body);
}

function Row({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="px-3 py-2 flex items-start justify-between gap-3">
      <span className="text-xs text-neutral-500 shrink-0">{label}</span>
      <span className="text-right min-w-0">
        <span className="block text-sm font-medium text-neutral-900 break-words">{value}</span>
        {sub && <span className="block text-[11px] text-neutral-500">{sub}</span>}
      </span>
    </div>
  );
}
