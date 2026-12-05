"use client";

import React, { useState } from "react";
import { AiThinkingOrb } from "@cc/ui";
import { getInitials } from "./inbox-helpers";

export const StaffAvatar = React.memo(function StaffAvatar({
  name,
  photoUrl,
  size = "sm",
  isAcrio = false,
  className = "",
}: {
  name: string;
  photoUrl?: string | null;
  size?: "xs" | "sm" | "md";
  isAcrio?: boolean;
  className?: string;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const showPhoto = Boolean(photoUrl && failedUrl !== photoUrl);

  const sizeClass =
    size === "xs"
      ? "w-5 h-5 text-[9px]"
      : size === "md"
      ? "w-8 h-8 text-[11px]"
      : "w-7 h-7 sm:w-8 sm:h-8 text-[10.5px]";

  if (isAcrio) {
    return (
      <span
        data-tooltip="ACRIO Auto-Handler"
        className={`${sizeClass} rounded-full bg-white border border-[#008069]/30 ring-2 ring-white shadow-2xs inline-flex items-center justify-center shrink-0 select-none ${className}`}
      >
        <AiThinkingOrb
          state="breathing"
          size={20}
          theme="light"
          paused
          label="ACRIO Assistant"
        />
      </span>
    );
  }

  const label = String(name || "Staff").trim() || "Staff";

  if (showPhoto && photoUrl) {
    return (
      <span
        data-tooltip={label}
        className={`${sizeClass} rounded-full overflow-hidden ring-2 ring-white shadow-2xs bg-neutral-100 inline-flex items-center justify-center shrink-0 select-none ${className}`}
      >
        <img
          src={photoUrl}
          alt={label}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailedUrl(photoUrl)}
          className="w-full h-full object-cover object-top"
        />
      </span>
    );
  }

  return (
    <span
      data-tooltip={label}
      className={`${sizeClass} rounded-full bg-[#e8f5f0] border border-[#008069]/25 text-[#006b57] ring-2 ring-white shadow-2xs font-semibold inline-flex items-center justify-center shrink-0 select-none ${className}`}
    >
      {getInitials(label)}
    </span>
  );
});
