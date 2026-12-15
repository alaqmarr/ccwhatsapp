"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Bot,
  Check,
  CheckCircle2,
  Clock,
  ExternalLink,
  Globe,
  Loader2,
  Mail,
  Package,
  Phone,
  Send,
  Wand2,
  X,
} from "lucide-react";
import {
  ClassicConceptsMark,
  ClassicEdgeMark,
  WhatsAppLogoIcon,
  formatDateTimeIst,
} from "@cc/ui";
import {
  buildDirectWaMeLink,
  type EcosystemEnquiry,
} from "./enquiries-types";

function formatReplyChannel(channel: string): string {
  switch (channel.toUpperCase()) {
    case "EMAIL":
      return "Email";
    case "WHATSAPP":
      return "WhatsApp";
    case "BOTH":
      return "Email & WhatsApp";
    default:
      return channel;
  }
}

function EnquiryDetailPaneInner({
  selectedEnquiry,
  mobileVisible = false,
  onMobileBack,
  claiming = false,
  sendingChannel,
  banner,
  onSetBanner,
  onToggleClaim,
  onSendReply,
}: {
  selectedEnquiry: EcosystemEnquiry | null;
  mobileVisible?: boolean;
  onMobileBack?: () => void;
  claiming?: boolean;
  sendingChannel: "EMAIL" | "WHATSAPP" | "BOTH" | null;
  banner: { type: "success" | "error"; text: string } | null;
  onSetBanner: (b: { type: "success" | "error"; text: string } | null) => void;
  onToggleClaim?: (enq: EcosystemEnquiry, unclaim: boolean) => void;
  onSendReply: (
    channel: "EMAIL" | "WHATSAPP" | "BOTH",
    replyMessage: string
  ) => Promise<boolean>;
}) {
  const [replyText, setReplyText] = useState("");
  const [pendingAiDraft, setPendingAiDraft] = useState<string | null>(null);
  const [customTone, setCustomTone] = useState("");
  const [aiDrafting, setAiDrafting] = useState(false);
  const draftAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    draftAbortRef.current?.abort();
    setPendingAiDraft(null);
    setCustomTone("");
    setAiDrafting(false);
    if (selectedEnquiry?.aiSuggestedReply && !selectedEnquiry.lastReplyText) {
      setReplyText(selectedEnquiry.aiSuggestedReply);
    } else {
      setReplyText("");
    }
  }, [
    selectedEnquiry?.id,
    selectedEnquiry?.aiSuggestedReply,
    selectedEnquiry?.lastReplyText,
  ]);

  useEffect(() => {
    return () => {
      draftAbortRef.current?.abort();
    };
  }, []);

  const handleDraftWithAcrio = useCallback(
    async (toneInstruction?: string) => {
      if (!selectedEnquiry) return;
      draftAbortRef.current?.abort();
      const controller = new AbortController();
      draftAbortRef.current = controller;
      setAiDrafting(true);
      onSetBanner(null);
      try {
        const effectiveTone =
          toneInstruction ||
          customTone.trim() ||
          "Helpful, warm reply in clear everyday English";
        const res = await fetch("/api/enquiries", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            action: "draft_ai_reply",
            id: selectedEnquiry.id,
            brand: selectedEnquiry.brand,
            customerName: selectedEnquiry.customerName,
            customerPhone: selectedEnquiry.customerPhone,
            productName: selectedEnquiry.productName,
            message: selectedEnquiry.message,
            customTone: effectiveTone,
            enquiry: selectedEnquiry,
            toneInstruction: effectiveTone,
          }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          throw new Error(data.error || "Could not create ACRIO draft");
        }
        setPendingAiDraft(String(data.draft || data.draftEmailReply || ""));
      } catch (err) {
        if ((err as Error)?.name === "AbortError") return;
        onSetBanner({
          type: "error",
          text: (err as Error)?.message || "ACRIO drafting failed",
        });
      } finally {
        if (draftAbortRef.current === controller) {
          setAiDrafting(false);
        }
      }
    },
    [customTone, onSetBanner, selectedEnquiry]
  );

  const handleSendChannel = useCallback(
    async (channel: "EMAIL" | "WHATSAPP" | "BOTH") => {
      const ok = await onSendReply(channel, replyText);
      if (ok) {
        setReplyText("");
        setPendingAiDraft(null);
      }
    },
    [onSendReply, replyText]
  );

  return (
    <div
      className={`${
        mobileVisible ? "block" : "hidden lg:block"
      } lg:col-span-7 bg-white rounded-2xl border border-neutral-200 cc-bubble-surface overflow-hidden`}
    >
      {onMobileBack && (
        <div className="lg:hidden px-4 py-3 border-b border-neutral-200 bg-neutral-50 flex items-center">
          <button
            type="button"
            onClick={onMobileBack}
            className="cc-btn cc-btn-secondary min-h-[44px] text-xs font-semibold cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Back to Enquiries</span>
          </button>
        </div>
      )}

      {!selectedEnquiry ? (
        <div className="p-12 text-center text-neutral-500 space-y-2">
          <Mail className="w-10 h-10 mx-auto text-neutral-500" />
          <div className="text-sm font-semibold text-neutral-700">
            Select an enquiry from the left to view details and send a reply
          </div>
        </div>
      ) : (
        <div className="p-5 sm:p-6 divide-y divide-neutral-200">
          <div className="flex flex-wrap items-start justify-between gap-4 pb-4">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold ${
                    selectedEnquiry.brand === "CLASSIC_EDGE_53"
                      ? "bg-neutral-900 text-white"
                      : "bg-sky-50 text-sky-800 border border-sky-200"
                  }`}
                >
                  {selectedEnquiry.brand === "CLASSIC_EDGE_53" ? (
                    <ClassicEdgeMark size={14} />
                  ) : (
                    <ClassicConceptsMark size={14} />
                  )}
                  <span>{selectedEnquiry.brandLabel}</span>
                </span>
                <span
                  className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold ${
                    selectedEnquiry.status === "Replied"
                      ? "bg-emerald-100 text-emerald-800"
                      : "bg-amber-100 text-amber-800"
                  }`}
                >
                  {selectedEnquiry.status === "Replied" ? (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  ) : (
                    <Clock className="w-3.5 h-3.5" />
                  )}
                  <span>{selectedEnquiry.status}</span>
                </span>
                {selectedEnquiry.claimedByName && (
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-sky-100 text-sky-800 text-xs font-bold">
                    <span>Handling: {selectedEnquiry.claimedByName}</span>
                  </span>
                )}
              </div>
              <h2 className="text-xl font-extrabold text-neutral-900 pt-1">
                {selectedEnquiry.customerName}
              </h2>
              <p className="text-xs text-neutral-600">
                Received on {formatDateTimeIst(selectedEnquiry.createdAt)} • Source:{" "}
                <span className="font-medium text-neutral-800">{selectedEnquiry.source}</span>
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {onToggleClaim && selectedEnquiry.status !== "Replied" && (
                <>
                  {selectedEnquiry.claimedByName ? (
                    <button
                      type="button"
                      disabled={claiming}
                      onClick={() => onToggleClaim(selectedEnquiry, true)}
                      className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-0 cursor-pointer disabled:opacity-50"
                    >
                      <span>{claiming ? "Updating..." : "Release Claim"}</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={claiming}
                      onClick={() => onToggleClaim(selectedEnquiry, false)}
                      className="cc-btn cc-btn-sm bg-sky-600 hover:bg-sky-700 text-white min-h-[44px] sm:min-h-0 cursor-pointer disabled:opacity-50"
                    >
                      <span>{claiming ? "Claiming..." : "Claim Enquiry"}</span>
                    </button>
                  )}
                </>
              )}
              {selectedEnquiry.conversationId && (
                <Link
                  href={`/dashboard/inbox?chat=${encodeURIComponent(
                    selectedEnquiry.conversationId
                  )}`}
                  className="cc-btn cc-btn-sm bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 min-h-[44px] sm:min-h-0"
                >
                  <WhatsAppLogoIcon className="w-3.5 h-3.5" />
                  <span>Open in Customer Chats</span>
                </Link>
              )}
              {selectedEnquiry.customerPhone && (
                <a
                  href={buildDirectWaMeLink(selectedEnquiry, replyText)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-0"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Direct WhatsApp Link</span>
                </a>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 py-4 text-xs">
            <div className="min-w-0">
              <div className="text-xs font-medium text-neutral-600">
                Email Address
              </div>
              <div className="font-semibold text-neutral-900 mt-0.5 truncate">
                {selectedEnquiry.customerEmail ? (
                  <a
                    href={`mailto:${selectedEnquiry.customerEmail}`}
                    className="text-blue-700 hover:underline inline-flex items-center gap-1 max-w-full"
                  >
                    <Mail className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{selectedEnquiry.customerEmail}</span>
                  </a>
                ) : (
                  <span className="text-neutral-600 font-normal">Not provided</span>
                )}
              </div>
            </div>

            <div className="min-w-0">
              <div className="text-xs font-medium text-neutral-600">
                Phone / WhatsApp
              </div>
              <div className="font-semibold text-neutral-900 mt-0.5">
                {selectedEnquiry.customerPhone ? (
                  <a
                    href={`tel:${selectedEnquiry.customerPhone}`}
                    className="text-neutral-900 hover:text-[#008069] inline-flex items-center gap-1 max-w-full"
                  >
                    <Phone className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                    <span className="truncate">{selectedEnquiry.customerPhone}</span>
                  </a>
                ) : (
                  <span className="text-neutral-600 font-normal">Not provided</span>
                )}
              </div>
            </div>

            <div className="min-w-0">
              <div className="text-xs font-medium text-neutral-600">
                Website / Item
              </div>
              <div className="font-semibold text-neutral-900 mt-0.5 truncate inline-flex max-w-full items-center gap-1">
                {selectedEnquiry.productName ? (
                  <>
                    <Package className="w-3.5 h-3.5 text-[#008069] shrink-0" />
                    <span className="truncate">{selectedEnquiry.productName}</span>
                  </>
                ) : (
                  <>
                    <Globe className="w-3.5 h-3.5 text-neutral-600 shrink-0" />
                    <span>General Website Enquiry</span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="py-4 space-y-1.5">
            <div className="text-xs font-semibold text-neutral-700">
              Customer Enquiry Message
            </div>
            <div className="text-sm text-neutral-800 whitespace-pre-wrap [overflow-wrap:anywhere] leading-relaxed">
              {selectedEnquiry.message}
            </div>
          </div>

          {selectedEnquiry.lastReplyText && (
            <div className="py-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-emerald-900 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                  Last Reply Sent{" "}
                  {selectedEnquiry.lastReplyChannel
                    ? `via ${formatReplyChannel(selectedEnquiry.lastReplyChannel)}`
                    : ""}{" "}
                  {selectedEnquiry.repliedByName
                    ? `by ${selectedEnquiry.repliedByName}`
                    : ""}
                </span>
                {selectedEnquiry.repliedAt && (
                  <span className="text-[11px] text-neutral-600">
                    {formatDateTimeIst(selectedEnquiry.repliedAt)}
                  </span>
                )}
              </div>
              <div className="text-xs text-neutral-800 whitespace-pre-wrap [overflow-wrap:anywhere] leading-relaxed pl-3 border-l-2 border-[#008069]">
                {selectedEnquiry.lastReplyText}
              </div>
            </div>
          )}

          <div className="py-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="w-7 h-7 rounded-lg bg-[#008069] text-white flex items-center justify-center shrink-0">
                  <Bot className="w-4 h-4" />
                </span>
                <div>
                  <div className="text-xs font-bold text-neutral-900">
                    ACRIO Smart Reply Drafter
                  </div>
                  <div className="text-[11px] text-neutral-600">
                    Generates a plain-English reply with verified{" "}
                    {selectedEnquiry.brand === "CLASSIC_EDGE_53"
                      ? "Classic Edge 53 machine"
                      : "Classic Concepts product"}{" "}
                    links &amp; prices
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={aiDrafting}
                  onClick={() =>
                    handleDraftWithAcrio(
                      "Friendly helpful quote reply recommending matching products/machines, pricing if known, and asking quantity plus delivery city."
                    )
                  }
                  className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-0 transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {aiDrafting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Bot className="w-3.5 h-3.5" />
                  )}
                  <span>Draft Quote &amp; Options</span>
                </button>
                <button
                  type="button"
                  disabled={aiDrafting}
                  onClick={() =>
                    handleDraftWithAcrio(
                      "Short, crisp WhatsApp & email follow-up (under 70 words) with clear next steps."
                    )
                  }
                  className="cc-btn cc-btn-sm bg-white hover:bg-[#e8f5f0] text-[#008069] border border-emerald-200 min-h-[44px] sm:min-h-0 transition-colors disabled:opacity-50 cursor-pointer"
                >
                  <Wand2 className="w-3.5 h-3.5" />
                  <span>Short Crisp Note</span>
                </button>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-2">
              <input
                id="enquiry-custom-tone"
                type="text"
                aria-label="Custom instruction for reply draft"
                value={customTone}
                onChange={(e) => setCustomTone(e.target.value)}
                placeholder="Optional custom instruction (e.g. 'Offer 10% bulk discount for 5+ units, dispatch in 4 days')..."
                className="flex-1 min-h-[44px] sm:min-h-[36px] px-3 py-1.5 bg-white border border-neutral-300 rounded-lg text-xs text-neutral-900 placeholder:text-neutral-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
              />
              {customTone.trim() && (
                <button
                  type="button"
                  disabled={aiDrafting}
                  onClick={() => handleDraftWithAcrio(customTone)}
                  className="cc-btn cc-btn-sm bg-neutral-900 hover:bg-neutral-800 text-white min-h-[44px] sm:min-h-0 justify-center disabled:opacity-50 cursor-pointer"
                >
                  <span>Draft Custom</span>
                </button>
              )}
            </div>
          </div>

          {pendingAiDraft !== null && (
            <div className="py-4 space-y-2.5">
              <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-neutral-900 flex items-center gap-1.5">
                    <Bot className="w-3.5 h-3.5 text-[#008069]" />
                    Review Draft (Confirm to place in Reply Box)
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setPendingAiDraft(null)}
                      className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-0 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Discard</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setReplyText(pendingAiDraft);
                        setPendingAiDraft(null);
                      }}
                      className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-0 cursor-pointer"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>Confirm &amp; Use Draft</span>
                    </button>
                  </div>
                </div>
                <textarea
                  id="enquiry-ai-draft-review"
                  aria-label="Review drafted reply"
                  rows={4}
                  value={pendingAiDraft}
                  onChange={(e) => setPendingAiDraft(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-amber-200 rounded-xl text-xs text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
                />
              </div>
            </div>
          )}

          {banner && (
            <div className="py-3">
              <div
                className={`p-3.5 rounded-xl text-xs font-semibold border ${
                  banner.type === "success"
                    ? "bg-emerald-50 text-emerald-900 border-emerald-200"
                    : "bg-red-50 text-red-800 border-red-200"
                }`}
              >
                {banner.text}
              </div>
            </div>
          )}

          <div className="pt-4 space-y-3">
            <div>
              <label
                htmlFor="enquiry-reply-message"
                className="block text-xs font-bold text-neutral-800"
              >
                Your Reply Message
              </label>
              <p className="text-[11px] text-neutral-600 mt-0.5">
                Saves automatically to{" "}
                {selectedEnquiry.brand === "CLASSIC_EDGE_53"
                  ? "Classic Edge 53"
                  : "Classic Concepts"}{" "}
                and WhatsApp Chats.
              </p>
            </div>
            <textarea
              id="enquiry-reply-message"
              rows={6}
              value={replyText}
              onChange={(e) => setReplyText(e.target.value)}
              placeholder={`Hello ${selectedEnquiry.customerName},\n\nThank you for reaching out to ${
                selectedEnquiry.brand === "CLASSIC_EDGE_53"
                  ? "Classic Edge 53"
                  : "Classic Concepts"
              }...`}
              className="w-full px-4 py-3 rounded-xl border border-neutral-300 bg-neutral-50/60 text-sm text-neutral-900 placeholder:text-neutral-500 focus:bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
            />

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              {selectedEnquiry.customerEmail && (
                <button
                  type="button"
                  disabled={sendingChannel !== null}
                  onClick={() => handleSendChannel("EMAIL")}
                  className="cc-btn bg-blue-600 hover:bg-blue-700 text-white text-xs min-h-[44px] transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {sendingChannel === "EMAIL" ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Mail className="w-4 h-4" />
                  )}
                  <span>Send Email Reply</span>
                </button>
              )}

              {selectedEnquiry.customerPhone && (
                <button
                  type="button"
                  disabled={sendingChannel !== null}
                  onClick={() => handleSendChannel("WHATSAPP")}
                  className="cc-btn cc-btn-primary text-xs min-h-[44px] transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {sendingChannel === "WHATSAPP" ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Send className="w-4 h-4" />
                  )}
                  <span>Send WhatsApp Reply</span>
                </button>
              )}

              {selectedEnquiry.customerEmail && selectedEnquiry.customerPhone && (
                <button
                  type="button"
                  disabled={sendingChannel !== null}
                  onClick={() => handleSendChannel("BOTH")}
                  className="cc-btn bg-neutral-900 hover:bg-neutral-800 text-white text-xs min-h-[44px] transition-colors disabled:opacity-50 cursor-pointer"
                >
                  {sendingChannel === "BOTH" ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <CheckCircle2 className="w-4 h-4" />
                  )}
                  <span>Send Both (Email + WhatsApp)</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const EnquiryDetailPane = React.memo(EnquiryDetailPaneInner);
export default EnquiryDetailPane;
