import React from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { ClassicConceptsMark, ClassicEdgeMark, WhatsAppLogoIcon } from "@cc/ui/brand";

export default function NotFoundPage() {
  return (
    <div className="min-h-dvh w-full bg-[#f0f2f5] text-[#111b21] flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white border border-[#d1d7db] rounded-2xl p-6 sm:p-8 text-center shadow-sm space-y-4 cc-modal-in">
        <div className="mx-auto inline-flex items-center gap-2.5 px-3.5 py-2 rounded-2xl bg-[#e8f5f0]">
          <ClassicConceptsMark size={26} />
          <span className="h-5 w-px bg-[#008069]/20" />
          <ClassicEdgeMark size={24} />
        </div>
        <div className="space-y-1.5">
          <p className="text-xs font-semibold text-[#008069]">
            404 · Page Not Found
          </p>
          <h1 className="font-display text-xl font-semibold text-[#111b21]">
            We could not find that page
          </h1>
          <p className="text-xs sm:text-sm text-[#54656f] leading-relaxed">
            This link may be outdated or moved. Open Customer Chats or return to your home workspace.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
          <Link
            href="/dashboard/inbox"
            className="cc-btn cc-btn-primary"
          >
            <WhatsAppLogoIcon className="w-4 h-4" />
            <span>Open Customer Chats</span>
          </Link>
          <Link
            href="/dashboard"
            className="cc-btn cc-btn-secondary"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Go to Overview</span>
          </Link>
        </div>
      </div>
    </div>
  );
}
