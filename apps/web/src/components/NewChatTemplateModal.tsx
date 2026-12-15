"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowRight, X } from "lucide-react";
import { WhatsAppLogoIcon } from "@cc/ui";
import type {
  ApprovedTemplateOption,
  ConversationSummary,
} from "@/lib/inbox-server-data";
import {
  FreeTextMessageSection,
  NewChatModeSelector,
  type NewChatModalMode,
} from "@/components/new-chat/NewChatModeFields";
import {
  fillTemplateText,
  TemplateSelectorSection,
  varIndices,
} from "@/components/new-chat/TemplateSelectorSection";
import {
  isFirstContactGreetingTemplate,
  selectClientInitiationTemplates,
  smartFillTemplateForCustomer,
  sortTemplatesForPicker,
} from "@/lib/template-variables";

export type { NewChatModalMode } from "@/components/new-chat/NewChatModeFields";

function phoneMatchKey(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

function formatThreadStatus(raw?: string | null): string {
  const s = String(raw || "").trim().toUpperCase();
  if (s === "OPEN") return "Open";
  if (s === "ASSIGNED") return "Assigned";
  if (s === "RESOLVED") return "Resolved";
  if (!s) return "";
  return s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, " ");
}

export function NewChatTemplateModal({
  open,
  onClose,
  templates,
  threads,
  initialPhone,
  initialName,
  initialMode,
  onOpenExistingChat,
  onCompleted,
}: {
  open: boolean;
  onClose: () => void;
  templates: ApprovedTemplateOption[];
  threads: ConversationSummary[];
  initialPhone: string;
  initialName: string;
  initialMode: NewChatModalMode;
  onOpenExistingChat: (conversationId: string) => void;
  onCompleted: (conversationId: string, toastMessage: string) => Promise<void>;
}) {
  const [mode, setMode] = useState<NewChatModalMode>(initialMode);
  const [phone, setPhone] = useState(initialPhone);
  const [name, setName] = useState(initialName);
  const [orgType, setOrgType] = useState("Business");
  const [text, setText] = useState(
    "Hi, we need clear acrylic podiums for our auditorium."
  );
  const [buttonPayload, setButtonPayload] = useState("");
  const [tplSearch, setTplSearch] = useState("");
  const orderedTemplates = useMemo(
    () => sortTemplatesForPicker(templates),
    [templates]
  );
  const starterTemplates = useMemo(
    () => selectClientInitiationTemplates(orderedTemplates, 2),
    [orderedTemplates]
  );
  const defaultReadyTplId =
    starterTemplates[0]?.id || orderedTemplates[0]?.id || "";
  const [selectedTplId, setSelectedTplId] = useState<string>(defaultReadyTplId);
  const [headerVals, setHeaderVals] = useState<Record<number, string>>({});
  const [bodyVals, setBodyVals] = useState<Record<number, string>>({});
  const [headerMediaUrl, setHeaderMediaUrl] = useState("");
  const [buttonUrlSuffix, setButtonUrlSuffix] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const lastInitTplKeyRef = useRef<string>("");

  useEffect(() => {
    if (!open) {
      lastInitTplKeyRef.current = "";
      setTplSearch("");
      setOrgType("B2B");
      setText("");
      return;
    }
    setMode(initialMode);
    setPhone(initialPhone);
    setName(initialName);
    setTplSearch("");
    setOrgType("B2B");
    setText("");
    setError("");
    setButtonPayload("");
    setHeaderMediaUrl("");
    setButtonUrlSuffix("");
    if (defaultReadyTplId) {
      setSelectedTplId(defaultReadyTplId);
    }
  }, [open, initialMode, initialPhone, initialName, defaultReadyTplId]);

  const threadsByPhoneKey = useMemo(() => {
    const map = new Map<string, (typeof threads)[number]>();
    for (const t of threads) {
      const k = phoneMatchKey(t.customerPhone);
      if (k && !map.has(k)) map.set(k, t);
    }
    return map;
  }, [threads]);

  const existingMatch = useMemo(() => {
    const targetKey = phoneMatchKey(phone);
    if (targetKey.length < 8) return null;
    return threadsByPhoneKey.get(targetKey) || null;
  }, [phone, threadsByPhoneKey]);

  const isExistingCustomer = Boolean(existingMatch);

  const availableStarterTemplates = useMemo(
    () =>
      selectClientInitiationTemplates(orderedTemplates, 2, {
        excludeGreetingTemplates: isExistingCustomer,
      }),
    [orderedTemplates, isExistingCustomer]
  );

  const filteredTemplates = useMemo(() => {
    const q = tplSearch.trim().toLowerCase();
    const base = isExistingCustomer
      ? orderedTemplates.filter((t) => !isFirstContactGreetingTemplate(t))
      : orderedTemplates;
    if (!q) return base;
    return base.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.bodyText.toLowerCase().includes(q) ||
        t.category.toLowerCase().includes(q)
    );
  }, [orderedTemplates, isExistingCustomer, tplSearch]);

  const activeTpl = useMemo(() => {
    const picked = orderedTemplates.find((t) => t.id === selectedTplId);
    if (picked && !(isExistingCustomer && isFirstContactGreetingTemplate(picked))) {
      return picked;
    }
    return availableStarterTemplates[0] || filteredTemplates[0] || null;
  }, [
    orderedTemplates,
    availableStarterTemplates,
    filteredTemplates,
    selectedTplId,
    isExistingCustomer,
  ]);

  const headerVars = useMemo(
    () => varIndices(activeTpl?.headerText),
    [activeTpl]
  );
  const bodyVars = useMemo(() => varIndices(activeTpl?.bodyText), [activeTpl]);
  const mediaHeaderType = (activeTpl?.headerType || "").toUpperCase();
  const needsHeaderMediaUrl =
    mediaHeaderType === "IMAGE" ||
    mediaHeaderType === "VIDEO" ||
    mediaHeaderType === "DOCUMENT";
  const hasDynamicUrlButton = Boolean(
    activeTpl?.buttons?.some(
      (b) =>
        b.type === "URL" &&
        /\{\{1\}\}/.test(String((b as { url?: string }).url || ""))
    ) || /\{\{1\}\}/.test(String(activeTpl?.ctaUrl || ""))
  );

  // Smartly fill template variables from customer name/phone (or "Hey there" when name is unavailable)
  useEffect(() => {
    if (!open || !activeTpl) return;
    const isFreshTplOrOpen = lastInitTplKeyRef.current !== activeTpl.id;
    lastInitTplKeyRef.current = activeTpl.id;
    const savedMedia =
      activeTpl.headerMediaUrl && /^https?:\/\//i.test(activeTpl.headerMediaUrl)
        ? activeTpl.headerMediaUrl
        : "";
    if (isFreshTplOrOpen) {
      setHeaderMediaUrl(savedMedia);
      setButtonUrlSuffix("");
    }
    const filled = smartFillTemplateForCustomer(activeTpl, {
      name,
      phone,
      companyName: existingMatch?.customerName || null,
      city: null,
      latestOrderNumber: null,
    });
    setHeaderVals((prev) => {
      const next: Record<number, string> = {};
      for (const idx of varIndices(activeTpl.headerText)) {
        const cur = isFreshTplOrOpen ? "" : prev[idx];
        next[idx] =
          !cur || cur === "Hey there"
            ? filled.headerValues[idx] || ""
            : cur;
      }
      return next;
    });
    setBodyVals((prev) => {
      const next: Record<number, string> = {};
      for (const idx of varIndices(activeTpl.bodyText)) {
        const cur = isFreshTplOrOpen ? "" : prev[idx];
        next[idx] =
          !cur || cur === "Hey there"
            ? filled.bodyValues[idx] || ""
            : cur;
      }
      return next;
    });
  }, [open, activeTpl, name, phone, existingMatch?.customerName]);

  const renderedPreview = useMemo(() => {
    if (!activeTpl) return "";
    const parts: string[] = [];
    if (activeTpl.headerText && activeTpl.headerType === "TEXT") {
      parts.push(`*${fillTemplateText(activeTpl.headerText, headerVals)}*`);
    }
    parts.push(fillTemplateText(activeTpl.bodyText, bodyVals));
    if (activeTpl.footerText) parts.push(`_${activeTpl.footerText}_`);
    return parts.join("\n\n");
  }, [activeTpl, headerVals, bodyVals]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !submitting) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, submitting, onClose]);

  if (!open) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (!phone.trim()) {
      setError("Enter a valid WhatsApp phone number.");
      return;
    }

    if (mode === "TEMPLATE") {
      if (!activeTpl) {
        setError("Select an approved Meta template to start the chat.");
        return;
      }
      for (const idx of headerVars) {
        const val = headerVals[idx] || "";
        if (!val.trim()) {
          setError(`Please fill header variable {{${idx}}}.`);
          return;
        }
        if (/[\n\r\t]/.test(val) || / {4,}/.test(val)) {
          setError(`Header {{${idx}}} cannot contain line breaks, tabs, or 4+ spaces.`);
          return;
        }
      }
      for (const idx of bodyVars) {
        const val = bodyVals[idx] || "";
        if (!val.trim()) {
          setError(`Please fill body variable {{${idx}}}.`);
          return;
        }
        if (/[\n\r\t]/.test(val) || / {4,}/.test(val)) {
          setError(`Body {{${idx}}} cannot contain line breaks, tabs, or 4+ spaces.`);
          return;
        }
      }

      const trimmedMediaUrl = headerMediaUrl.trim();
      if (needsHeaderMediaUrl && (!/^https?:\/\//i.test(trimmedMediaUrl) || /localhost|127\.0\.0\.1/i.test(trimmedMediaUrl))) {
        setError(`Please provide a public HTTPS link for the template ${mediaHeaderType.toLowerCase()} header.`);
        return;
      }
      const trimmedUrlSuffix = buttonUrlSuffix.trim();
      if (hasDynamicUrlButton && !trimmedUrlSuffix) {
        setError("Please fill the dynamic button link suffix.");
        return;
      }

      const components: Record<string, unknown>[] = [];
      if (needsHeaderMediaUrl && trimmedMediaUrl) {
        const mk = mediaHeaderType.toLowerCase();
        components.push({
          type: "header",
          parameters: [{ type: mk, [mk]: { link: trimmedMediaUrl } }],
        });
      } else if (headerVars.length > 0) {
        components.push({
          type: "header",
          parameters: headerVars.map((idx) => ({
            type: "text",
            text: (headerVals[idx] || "").trim(),
          })),
        });
      }
      if (bodyVars.length > 0) {
        components.push({
          type: "body",
          parameters: bodyVars.map((idx) => ({
            type: "text",
            text: (bodyVals[idx] || "").trim(),
          })),
        });
      }
      if (hasDynamicUrlButton && trimmedUrlSuffix) {
        components.push({
          type: "button",
          sub_type: "url",
          index: "0",
          parameters: [{ type: "text", text: trimmedUrlSuffix }],
        });
      }

      setSubmitting(true);
      try {
        const res = await fetch("/api/conversations", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            customerPhone: phone.trim(),
            customerName: name.trim() || existingMatch?.customerName || phone.trim(),
            organizationType: orgType,
            direction: "OUTBOUND",
            messageType: "TEMPLATE",
            templateName: activeTpl.name,
            billingCategory: activeTpl.category,
            languageCode: activeTpl.language,
            ...(needsHeaderMediaUrl && trimmedMediaUrl ? { headerMediaUrl: trimmedMediaUrl } : {}),
            ...(hasDynamicUrlButton && trimmedUrlSuffix ? { buttonUrlSuffix: trimmedUrlSuffix } : {}),
            ...(components.length > 0 ? { templateComponents: components } : {}),
            messageText: renderedPreview,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok || !data.conversationId) {
          setError(data.error || "Could not start chat with this template.");
          return;
        }
        await onCompleted(
          String(data.conversationId),
          `Started chat and sent template "${activeTpl.name}".`
        );
        onClose();
      } catch {
        setError("Network error while sending template.");
      } finally {
        setSubmitting(false);
      }
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          customerPhone: phone.trim(),
          customerName: name.trim() || existingMatch?.customerName || phone.trim(),
          organizationType: orgType,
          messageText: text.trim(),
          direction: mode === "INBOUND" ? "INBOUND" : "OUTBOUND",
          buttonPayload:
            mode === "INBOUND" && buttonPayload.trim()
              ? buttonPayload.trim()
              : undefined,
          buttonText:
            mode === "INBOUND" && buttonPayload.trim() ? text.trim() : undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok || !data.conversationId) {
        setError(data.error || "Could not start conversation.");
        return;
      }
      await onCompleted(
        String(data.conversationId),
        mode === "INBOUND"
          ? "Customer message received and processed."
          : "New WhatsApp chat started."
      );
      onClose();
    } catch {
      setError("Network error while starting conversation.");
    } finally {
      setSubmitting(false);
    }
  }

  const modalTree = (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Open new WhatsApp chat"
      onClick={() => {
        if (!submitting) onClose();
      }}
      className="fixed inset-0 z-[900] bg-neutral-900/45 backdrop-blur-[2px] cc-backdrop-in flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-hidden"
    >
      <form
        onSubmit={handleSubmit}
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-lg max-h-[92dvh] bg-white rounded-t-2xl sm:rounded-2xl border border-[#d1d7db] shadow-2xl flex flex-col overflow-hidden cc-modal-in pb-safe"
      >
        <div className="px-4 sm:px-5 py-3.5 border-b border-neutral-200 flex items-center justify-between gap-2 bg-[#f0f2f5] shrink-0">
          <h3 className="font-display text-sm font-semibold text-[#111b21] flex items-center gap-2 min-w-0">
            <span className="w-6 h-6 rounded-full bg-[#008069] text-white inline-flex items-center justify-center shrink-0">
              <WhatsAppLogoIcon size={13} />
            </span>
            <span className="truncate">Open New WhatsApp Chat</span>
          </h3>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="text-[#54656f] hover:text-[#111b21] cursor-pointer shrink-0 min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 sm:p-1.5 rounded-md hover:bg-neutral-200/60 inline-flex items-center justify-center"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto scroll-contain p-4 sm:p-5 space-y-4">
          <NewChatModeSelector mode={mode} onChange={setMode} />

          {error && (
            <div className="px-3 py-2 rounded-md bg-red-50 border border-red-200 text-xs text-red-700">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="cc-newchat-phone"
                className="block text-xs font-medium text-neutral-700 mb-1"
              >
                WhatsApp Number
              </label>
              <input
                id="cc-newchat-phone"
                type="text"
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+91 98480 55112"
                className="w-full rounded-md border border-neutral-300 px-3 py-1.5 text-xs font-mono"
              />
            </div>
            <div>
              <label
                htmlFor="cc-newchat-name"
                className="block text-xs font-medium text-neutral-700 mb-1"
              >
                Customer Name
              </label>
              <input
                id="cc-newchat-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={existingMatch?.customerName || "Optional customer name"}
                className="w-full rounded-md border border-neutral-300 px-3 py-1.5 text-xs"
              />
            </div>
          </div>

          {existingMatch && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/80 px-3 py-2.5 flex items-center justify-between gap-3">
              <div className="min-w-0 text-xs">
                <div className="font-semibold text-emerald-950 truncate">
                  Existing chat found: {existingMatch.customerName}
                </div>
                <div className="text-[11px] text-emerald-800 truncate">
                  Handled by {existingMatch.assignedStaffName || "ACRIO"} •{" "}
                  {formatThreadStatus(existingMatch.status)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenExistingChat(existingMatch.id);
                }}
                className="shrink-0 cc-btn cc-btn-sm bg-[#008069] hover:bg-[#006b57] text-white cursor-pointer"
              >
                <span>Open Chat</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            </div>
          )}

          {mode === "TEMPLATE" ? (
            <>
              <TemplateSelectorSection
              templates={filteredTemplates}
              starterTemplates={availableStarterTemplates}
              filteredTemplates={filteredTemplates}
              isExistingCustomer={isExistingCustomer}
              activeTpl={activeTpl}
              tplSearch={tplSearch}
              onTplSearchChange={setTplSearch}
              onSelectTemplate={setSelectedTplId}
              headerVars={headerVars}
              bodyVars={bodyVars}
              headerVals={headerVals}
              bodyVals={bodyVals}
              onHeaderValChange={(idx, val) =>
                setHeaderVals((p) => ({ ...p, [idx]: val }))
              }
              onBodyValChange={(idx, val) =>
                setBodyVals((p) => ({ ...p, [idx]: val }))
              }
              renderedPreview={renderedPreview}
            />
            {needsHeaderMediaUrl && (
              <div>
                <label
                  htmlFor="cc-newchat-header-media"
                  className="block text-xs font-medium text-neutral-700 mb-1"
                >
                  Header {mediaHeaderType.toLowerCase()} HTTPS link
                </label>
                <input
                  id="cc-newchat-header-media"
                  type="url"
                  value={headerMediaUrl}
                  onChange={(e) => setHeaderMediaUrl(e.target.value)}
                  placeholder="https://..."
                  className="w-full rounded-md border border-neutral-300 px-3 py-1.5 text-xs"
                />
              </div>
            )}
            {hasDynamicUrlButton && (
              <div>
                <label
                  htmlFor="cc-newchat-btn-suffix"
                  className="block text-xs font-medium text-neutral-700 mb-1"
                >
                  Button dynamic URL value
                </label>
                <input
                  id="cc-newchat-btn-suffix"
                  type="text"
                  value={buttonUrlSuffix}
                  onChange={(e) => setButtonUrlSuffix(e.target.value)}
                  placeholder="Enter link suffix or order number"
                  className="w-full rounded-md border border-neutral-300 px-3 py-1.5 text-xs"
                />
              </div>
            )}
          </>
          ) : (
            <FreeTextMessageSection
              mode={mode}
              orgType={orgType}
              text={text}
              buttonPayload={buttonPayload}
              onOrgTypeChange={setOrgType}
              onTextChange={setText}
              onButtonPayloadChange={setButtonPayload}
            />
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-neutral-200 bg-neutral-50 flex flex-wrap justify-end gap-2 shrink-0">
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            className="cc-btn cc-btn-secondary cursor-pointer disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={submitting || (mode === "TEMPLATE" && !activeTpl)}
            className="cc-btn cc-btn-primary cursor-pointer disabled:opacity-50"
          >
            <WhatsAppLogoIcon size={13} />
            <span>
              {submitting
                ? "Sending..."
                : mode === "TEMPLATE"
                ? "Send Template & Open Chat"
                : "Send"}
            </span>
          </button>
        </div>
      </form>
    </div>
  );

  if (typeof document === "undefined") return modalTree;
  return createPortal(modalTree, document.body);
}
