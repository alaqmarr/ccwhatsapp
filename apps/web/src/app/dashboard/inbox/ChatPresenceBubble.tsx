"use client";

import React, { useState } from "react";
import type { StaffOption, TeamMemberPhotoEntry } from "@/lib/inbox-server-data";
import type { HeaderPresenceViewer } from "./InboxChatHeader";
import { getInitials, resolveStaffPhotoForSender } from "./inbox-helpers";

export interface PresenceBubbleCopy {
  isTyping: boolean;
  headlineNames: string;
  headlineVerb: string;
  subline: string;
  tooltip: string;
  primaryInitials: string;
  primaryName: string;
}

export function formatPresenceBubbleCopy(
  viewers: HeaderPresenceViewer[]
): PresenceBubbleCopy {
  const typingUsers = viewers.filter((v) => v.state === "TYPING");
  const isTyping = typingUsers.length > 0;
  const activeGroup = isTyping ? typingUsers : viewers;
  const firstNames = activeGroup.map(
    (v) => v.userName.trim().split(/\s+/)[0] || v.userName.trim() || "Teammate"
  );

  let headlineNames = firstNames[0] || "Teammate";
  if (firstNames.length === 2) {
    headlineNames = `${firstNames[0]} & ${firstNames[1]}`;
  } else if (firstNames.length > 2) {
    const restCount = firstNames.length - 2;
    headlineNames = `${firstNames[0]}, ${firstNames[1]} & ${restCount} ${
      restCount === 1 ? "other" : "others"
    }`;
  }

  const plural = firstNames.length > 1;
  const headlineVerb = isTyping
    ? plural
      ? "are typing"
      : "is typing"
    : plural
    ? "are viewing"
    : "is viewing";

  const subline = isTyping
    ? "Writing a reply right now"
    : viewers.length === 1
    ? "Reading along live"
    : `${viewers.length} teammates here right now`;

  const tooltip = viewers
    .map((v) => `${v.userName} (${v.state === "TYPING" ? "typing" : "viewing"})`)
    .join(", ");

  const primary = typingUsers[0] || viewers[0];
  const primaryInitials = getInitials(primary?.userName || "T");

  return {
    isTyping,
    headlineNames,
    headlineVerb,
    subline,
    tooltip,
    primaryInitials,
    primaryName: primary?.userName || "Teammate",
  };
}

function AnimatedPeekingSticker({
  isTyping,
  primaryInitials,
  primaryPhotoUrl,
  primaryName,
}: {
  isTyping: boolean;
  primaryInitials: string;
  primaryPhotoUrl?: string | null;
  primaryName: string;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const showPhoto = Boolean(primaryPhotoUrl && failedUrl !== primaryPhotoUrl);
  return (
    <div
      aria-hidden="true"
      className={`relative w-11 h-11 rounded-xl border flex items-end justify-center overflow-visible shrink-0 select-none ${
        isTyping
          ? "bg-amber-50 border-amber-200/90"
          : "bg-[#e8f5f0] border-[#008069]/20"
      }`}
    >
      <svg
        viewBox="0 0 48 48"
        className={`w-10 h-10 ${isTyping ? "cc-typing-bob" : "cc-peek-bob"}`}
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
      >
        {/* Soft shadow / ledge rim */}
        <rect
          x="6"
          y="39"
          width="36"
          height="4"
          rx="2"
          fill={isTyping ? "#f59e0b" : "#008069"}
          opacity="0.18"
        />

        {isTyping ? (
          <>
            {/* Little typing bubble above character */}
            <rect
              x="22"
              y="3"
              width="21"
              height="12"
              rx="6"
              fill="#ffffff"
              stroke="#d97706"
              strokeWidth="1.4"
            />
            <circle cx="28.5" cy="9" r="1.6" fill="#d97706" className="cc-typing-dot-1" />
            <circle cx="32.5" cy="9" r="1.6" fill="#d97706" className="cc-typing-dot-2" />
            <circle cx="36.5" cy="9" r="1.6" fill="#d97706" className="cc-typing-dot-3" />
            {/* Friendly round character body */}
            <path
              d="M11 39C11 30.7 15.8 25 22.5 25C29.2 25 34 30.7 34 39"
              fill="#fef3c7"
              stroke="#b45309"
              strokeWidth="1.6"
            />
            {/* Character head */}
            <circle
              cx="22.5"
              cy="20"
              r="9.2"
              fill="#fffbeb"
              stroke="#b45309"
              strokeWidth="1.6"
            />
            {/* Rosy cheeks */}
            <circle cx="17.2" cy="21.5" r="1.4" fill="#fca5a5" opacity="0.7" />
            <circle cx="27.8" cy="21.5" r="1.4" fill="#fca5a5" opacity="0.7" />
            {/* Focused eyes & smile */}
            <g className="cc-eyes-blink">
              <circle cx="19.5" cy="19.2" r="1.45" fill="#1f2937" />
              <circle cx="25.5" cy="19.2" r="1.45" fill="#1f2937" />
            </g>
            <path
              d="M20 22.6C21 23.7 24 23.7 25 22.6"
              stroke="#92400e"
              strokeWidth="1.4"
              strokeLinecap="round"
            />
            {/* Little typing paws */}
            <circle cx="16.5" cy="36" r="2.6" fill="#fde68a" stroke="#b45309" strokeWidth="1.3" />
            <circle cx="28.5" cy="36" r="2.6" fill="#fde68a" stroke="#b45309" strokeWidth="1.3" />
          </>
        ) : (
          <>
            {/* Playful reading sparkle */}
            <path
              d="M37 8L38 11L41 12L38 13L37 16L36 13L33 12L36 11L37 8Z"
              fill="#00a884"
              opacity="0.85"
            />
            {/* Peeking body behind rim */}
            <path
              d="M12 40C12 31.5 17 26.5 24 26.5C31 26.5 36 31.5 36 40"
              fill="#d1fae5"
              stroke="#008069"
              strokeWidth="1.6"
            />
            {/* Curious round head peeking over rim */}
            <circle
              cx="24"
              cy="20.5"
              r="9.8"
              fill="#ffffff"
              stroke="#008069"
              strokeWidth="1.6"
            />
            {/* Soft rosy cheeks */}
            <circle cx="18.2" cy="22.4" r="1.4" fill="#fda4af" opacity="0.65" />
            <circle cx="29.8" cy="22.4" r="1.4" fill="#fda4af" opacity="0.65" />
            {/* Scanning + blinking curious eyes */}
            <g className="cc-eyes-scan">
              <g className="cc-eyes-blink">
                <circle cx="20.8" cy="19.6" r="2.2" fill="#ecfdf5" stroke="#008069" strokeWidth="1.1" />
                <circle cx="27.2" cy="19.6" r="2.2" fill="#ecfdf5" stroke="#008069" strokeWidth="1.1" />
                <circle cx="20.8" cy="19.6" r="1.2" fill="#111827" />
                <circle cx="27.2" cy="19.6" r="1.2" fill="#111827" />
                <circle cx="21.2" cy="19.1" r="0.45" fill="#ffffff" />
                <circle cx="27.6" cy="19.1" r="0.45" fill="#ffffff" />
              </g>
            </g>
            {/* Friendly small smile */}
            <path
              d="M21.8 23.6C22.9 24.5 25.1 24.5 26.2 23.6"
              stroke="#006b57"
              strokeWidth="1.35"
              strokeLinecap="round"
            />
            {/* Peeking fingers gripping the ledge */}
            <ellipse cx="15.5" cy="39" rx="2.7" ry="2" fill="#ffffff" stroke="#008069" strokeWidth="1.4" />
            <ellipse cx="32.5" cy="39" rx="2.7" ry="2" fill="#ffffff" stroke="#008069" strokeWidth="1.4" />
          </>
        )}
      </svg>

      {/* Portrait or initials badge in bottom-right corner */}
      {showPhoto && primaryPhotoUrl ? (
        <span className="absolute -bottom-1 -right-1 w-5 h-5 rounded-full overflow-hidden ring-2 ring-white shadow-2xs bg-neutral-100">
          <img
            src={primaryPhotoUrl}
            alt={primaryName}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setFailedUrl(primaryPhotoUrl)}
            className="w-full h-full object-cover object-top"
          />
        </span>
      ) : (
        <span
          className={`absolute -bottom-1 -right-1 w-4.5 h-4.5 rounded-full text-[9px] font-bold flex items-center justify-center ring-2 ring-white shadow-2xs ${
            isTyping
              ? "bg-amber-600 text-white"
              : "bg-[#008069] text-white"
          }`}
        >
          {primaryInitials}
        </span>
      )}
    </div>
  );
}

export const ChatPresenceBubble = React.memo(function ChatPresenceBubble({
  viewers,
  staffList,
  teamPhotos,
}: {
  viewers: HeaderPresenceViewer[];
  staffList?: StaffOption[];
  teamPhotos?: TeamMemberPhotoEntry[];
}) {
  if (!viewers || viewers.length === 0) return null;

  const copy = formatPresenceBubbleCopy(viewers);
  const primaryPhotoUrl = resolveStaffPhotoForSender(
    copy.primaryName,
    staffList,
    teamPhotos
  );

  return (
    <div className="flex justify-start my-1" data-testid="chat-presence-bubble">
      <div
        data-tooltip={copy.tooltip}
        className={`cc-presence-pop-in cc-bubble-surface inline-flex items-center gap-3 rounded-2xl rounded-tl-xs px-3 py-2 border max-w-[90%] sm:max-w-[75%] ${
          copy.isTyping
            ? "bg-amber-50/95 border-amber-200 text-[#111b21]"
            : "bg-white/95 border-[#d1d7db]/90 text-[#111b21]"
        }`}
      >
        <AnimatedPeekingSticker
          isTyping={copy.isTyping}
          primaryInitials={copy.primaryInitials}
          primaryPhotoUrl={primaryPhotoUrl}
          primaryName={copy.primaryName}
        />

        <div className="min-w-0 pr-1">
          <div className="flex items-center gap-2 text-[13.5px] leading-snug text-[#111b21] flex-wrap">
            <span>
              <strong className="font-semibold">{copy.headlineNames}</strong>{" "}
              <span className="text-[#3b4a54]">{copy.headlineVerb}</span>
            </span>

            {copy.isTyping ? (
              <span className="inline-flex items-center gap-0.5 pt-0.5" aria-hidden="true">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-600 cc-typing-dot-1" />
                <span className="w-1.5 h-1.5 rounded-full bg-amber-600 cc-typing-dot-2" />
                <span className="w-1.5 h-1.5 rounded-full bg-amber-600 cc-typing-dot-3" />
              </span>
            ) : (
              <span className="relative inline-flex w-2 h-2 shrink-0" aria-hidden="true">
                <span className="absolute inset-0 rounded-full bg-[#00a884] cc-live-ring" />
                <span className="relative inline-flex w-2 h-2 rounded-full bg-[#008069]" />
              </span>
            )}
          </div>
          <p className="text-[11.5px] leading-tight text-[#54656f] mt-0.5">
            {copy.subline}
          </p>
        </div>
      </div>
    </div>
  );
});
