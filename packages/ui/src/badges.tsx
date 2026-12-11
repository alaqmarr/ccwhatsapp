import React from "react";
import type { AccountStatus, UserRole } from "@cc/rbac";
import { normalizeWhatsAppDeliveryStatus } from "./helpers";

const ROLE_BADGE_STYLES: Record<UserRole, string> = {
  DEV: "bg-neutral-900 text-white border-neutral-900",
  SUPERADMIN: "bg-amber-50 text-amber-900 border-amber-200/90",
  MANAGER: "bg-teal-50 text-teal-900 border-teal-200/90",
  ADMIN: "bg-sky-50 text-sky-800 border-sky-200/90",
  STAFF: "bg-[#e8f5f0] text-[#008069] border-emerald-200/90",
  CLIENT: "bg-neutral-100 text-neutral-700 border-neutral-300",
};

const ROLE_BADGE_LABELS: Record<UserRole, string> = {
  DEV: "Dev · Superadmin",
  SUPERADMIN: "Superadmin",
  MANAGER: "Manager",
  ADMIN: "Admin",
  STAFF: "Staff",
  CLIENT: "Client",
};

const ACCOUNT_STATUS_STYLES: Record<AccountStatus, string> = {
  ACTIVE: "bg-[#e8f5f0] text-[#008069] border-emerald-200/90",
  PENDING_APPROVAL: "bg-amber-50 text-amber-800 border-amber-200/90",
  UNVERIFIED_EMAIL: "bg-neutral-100 text-neutral-700 border-neutral-300",
  REJECTED: "bg-red-50 text-red-700 border-red-200/90",
  SUSPENDED: "bg-red-50 text-red-800 border-red-200/90",
};

const ACCOUNT_STATUS_LABELS: Record<AccountStatus, string> = {
  ACTIVE: "Active",
  PENDING_APPROVAL: "Pending Approval",
  UNVERIFIED_EMAIL: "Unverified",
  REJECTED: "Declined",
  SUSPENDED: "Paused",
};

export const RoleBadge = React.memo(function RoleBadge({ role }: { role: UserRole }) {
  return (
    <span
      className={`cc-pill cc-pill-sm text-[11px] font-semibold border ${
        ROLE_BADGE_STYLES[role] || ROLE_BADGE_STYLES.STAFF
      }`}
    >
      <span>{ROLE_BADGE_LABELS[role] || role}</span>
    </span>
  );
});

export const AccountStatusBadge = React.memo(function AccountStatusBadge({
  status,
}: {
  status: AccountStatus;
}) {
  return (
    <span
      className={`cc-pill cc-pill-sm text-[11px] font-semibold border ${ACCOUNT_STATUS_STYLES[status]}`}
    >
      <span>{ACCOUNT_STATUS_LABELS[status]}</span>
    </span>
  );
});

export const MetricStatCard = React.memo(function MetricStatCard({
  label,
  value,
  subtext,
}: {
  label: string;
  value: string;
  subtext?: string;
  accent?: "blue" | "emerald" | "purple" | "amber";
}) {
  return (
    <div className="bg-white rounded-xl border border-[#d1d7db]/80 p-4 shadow-2xs">
      <p className="text-xs font-medium text-[#54656f]">
        {label}
      </p>
      <p className="metric-value text-2xl sm:text-[26px] font-semibold tracking-tight text-[#111b21] mt-1.5">
        {value}
      </p>
      {subtext && (
        <p className="text-xs leading-relaxed text-[#54656f] mt-1.5">{subtext}</p>
      )}
    </div>
  );
});

// ============================================================================
// ELEMENT-WISE LOADING FALLBACKS & ERROR RETRY STATES
// ============================================================================

export const SkeletonBlock = React.memo(function SkeletonBlock({
  className = "",
  delayMs = 0,
  tone = "neutral",
}: {
  className?: string;
  delayMs?: number;
  tone?: "neutral" | "green";
}) {
  return (
    <div
      aria-hidden="true"
      style={delayMs > 0 ? { animationDelay: `${delayMs}ms` } : undefined}
      className={`${tone === "green" ? "cc-skeleton-green" : "cc-skeleton"} rounded-md ${className}`}
    />
  );
});

export function StatCardsSkeleton({
  count = 4,
  columnsClass = "grid-cols-1 sm:grid-cols-2 lg:grid-cols-4",
}: {
  count?: number;
  columnsClass?: string;
}) {
  const titleWidths = ["w-24", "w-28", "w-20", "w-32"];
  const subWidths = ["w-36", "w-32", "w-40", "w-28"];
  return (
    <div className={`grid ${columnsClass} gap-4`} aria-busy="true">
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className="bg-white rounded-xl border border-neutral-200/80 p-4 space-y-2.5 shadow-2xs"
        >
          <SkeletonBlock className={`h-3 rounded-full ${titleWidths[idx % titleWidths.length]}`} delayMs={idx * 45} />
          <SkeletonBlock className="h-7 w-20 rounded-md" delayMs={idx * 45 + 30} />
          <SkeletonBlock className={`h-2.5 rounded-full ${subWidths[idx % subWidths.length]}`} delayMs={idx * 45 + 60} />
        </div>
      ))}
    </div>
  );
}

export function CardListSkeleton({
  items,
  rows,
  compact = false,
}: {
  items?: number;
  rows?: number;
  compact?: boolean;
}) {
  const count = items ?? rows ?? 3;
  const headingWidths = ["w-40", "w-48", "w-36", "w-44"];
  return (
    <div className="space-y-2.5" aria-busy="true">
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className={`rounded-xl border border-neutral-200/80 bg-white shadow-2xs ${
            compact ? "p-3 space-y-2" : "p-4 space-y-2.5"
          }`}
        >
          <div className="flex items-center justify-between gap-3">
            <SkeletonBlock className={`h-3.5 rounded-full ${headingWidths[idx % headingWidths.length]}`} delayMs={idx * 50} />
            <SkeletonBlock className="h-5 w-16 rounded-full" delayMs={idx * 50 + 25} />
          </div>
          <SkeletonBlock className="h-3 w-3/4 rounded-full" delayMs={idx * 50 + 40} />
          {!compact && <SkeletonBlock className="h-2.5 w-1/2 rounded-full" delayMs={idx * 50 + 70} />}
        </div>
      ))}
    </div>
  );
}

export function TableRowsSkeleton({
  rows = 5,
  columns,
  cols,
}: {
  rows?: number;
  columns?: number;
  cols?: number;
}) {
  const colCount = columns ?? cols ?? 5;
  const firstColWidths = ["w-36", "w-44", "w-28", "w-40"];
  const midColWidths = ["w-24", "w-20", "w-28", "w-16"];
  return (
    <div className="w-full overflow-hidden divide-y divide-neutral-200/80" aria-busy="true">
      {Array.from({ length: rows }).map((_, rIdx) => (
        <div
          key={rIdx}
          className="py-3.5 flex items-center justify-between gap-4"
        >
          {Array.from({ length: colCount }).map((__, cIdx) => (
            <SkeletonBlock
              key={cIdx}
              delayMs={rIdx * 40 + cIdx * 20}
              className={`h-3 rounded-full ${
                cIdx === 0
                  ? firstColWidths[rIdx % firstColWidths.length]
                  : cIdx === colCount - 1
                  ? "w-16"
                  : midColWidths[(rIdx + cIdx) % midColWidths.length]
              }`}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

export function ChatThreadListSkeleton({
  rows,
  count,
}: {
  rows?: number;
  count?: number;
}) {
  const total = rows ?? count ?? 6;
  const nameWidths = ["w-28", "w-36", "w-24", "w-32"];
  const previewWidths = ["w-44", "w-36", "w-48", "w-32"];
  return (
    <div className="divide-y divide-[#f0f2f5]" aria-busy="true">
      {Array.from({ length: total }).map((_, idx) => {
        const delayMs = idx * 45;
        return (
          <div key={idx} className="px-3 py-3 flex items-start gap-3 bg-white">
            <SkeletonBlock className="w-11 h-11 rounded-full shrink-0" delayMs={delayMs} />
            <div className="flex-1 min-w-0 space-y-2 pt-0.5">
              <div className="flex items-center justify-between gap-2">
                <SkeletonBlock
                  className={`h-3.5 ${nameWidths[idx % nameWidths.length]}`}
                  delayMs={delayMs + 20}
                />
                <SkeletonBlock className="h-2.5 w-10" delayMs={delayMs + 35} />
              </div>
              <SkeletonBlock
                className={`h-3 ${previewWidths[idx % previewWidths.length]}`}
                delayMs={delayMs + 50}
              />
              <div className="flex items-center gap-1.5">
                <SkeletonBlock className="h-4 w-16 rounded-full" delayMs={delayMs + 65} />
                <SkeletonBlock className="h-4 w-20 rounded-full" delayMs={delayMs + 80} />
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

const CHAT_BUBBLE_SKELETON_PRESETS: Array<{
  outbound: boolean;
  widthClass: string;
  lines: string[];
}> = [
  {
    outbound: false,
    widthClass: "w-[220px] max-w-[68%]",
    lines: ["w-[86%]"],
  },
  {
    outbound: true,
    widthClass: "w-[300px] max-w-[74%]",
    lines: ["w-[92%]", "w-[64%]"],
  },
  {
    outbound: false,
    widthClass: "w-[265px] max-w-[70%]",
    lines: ["w-[88%]", "w-[52%]"],
  },
  {
    outbound: true,
    widthClass: "w-[330px] max-w-[76%]",
    lines: ["w-[94%]", "w-[84%]", "w-[46%]"],
  },
  {
    outbound: false,
    widthClass: "w-[185px] max-w-[60%]",
    lines: ["w-[78%]"],
  },
];

export function ChatMessagesSkeleton({ bubbles = 5 }: { bubbles?: number }) {
  const count = Math.max(1, Math.min(bubbles, CHAT_BUBBLE_SKELETON_PRESETS.length));
  const items = CHAT_BUBBLE_SKELETON_PRESETS.slice(0, count);
  return (
    <div
      className="w-full h-full flex flex-col justify-end px-4 sm:px-7 lg:px-10 py-5 gap-2.5 select-none"
      aria-busy="true"
    >
      <div className="flex justify-center pb-1.5">
        <div className="h-6 w-20 rounded-full bg-white/85 border border-black/[0.05] shadow-[0_1px_1px_rgba(11,20,26,0.06)] flex items-center justify-center">
          <SkeletonBlock className="h-2 w-10 rounded-full" />
        </div>
      </div>
      {items.map((preset, idx) => {
        const delayMs = idx * 75;
        const tone = preset.outbound ? "green" : "neutral";
        return (
          <div
            key={idx}
            className={`flex ${preset.outbound ? "justify-end" : "justify-start"}`}
          >
            <div
              className={`${preset.widthClass} px-3.5 py-2.5 shadow-[0_1px_1px_rgba(11,20,26,0.06)] space-y-2 ${
                preset.outbound
                  ? "bg-[#d9fdd3]/92 border border-[#008069]/[0.08] rounded-2xl rounded-tr-xs"
                  : "bg-white/95 border border-black/[0.05] rounded-2xl rounded-tl-xs"
              }`}
            >
              <div className="space-y-1.5">
                {preset.lines.map((lineWidth, lIdx) => (
                  <SkeletonBlock
                    key={lIdx}
                    tone={tone}
                    delayMs={delayMs + lIdx * 35}
                    className={`h-2.5 rounded-full ${lineWidth}`}
                  />
                ))}
              </div>
              <div className="flex justify-end pt-0.5">
                <SkeletonBlock
                  tone={tone}
                  delayMs={delayMs + preset.lines.length * 35}
                  className={`h-2 rounded-full ${preset.outbound ? "w-11" : "w-9"}`}
                />
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function RightDrawerSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true">
      <div className="p-3 rounded-lg bg-[#f8f9fa] border border-[#e9edef] space-y-2">
        <SkeletonBlock className="h-2.5 w-24 rounded-full" />
        <SkeletonBlock className="h-3.5 w-32 rounded-full" delayMs={35} />
        <SkeletonBlock className="h-2.5 w-40 rounded-full" delayMs={70} />
      </div>
      <div className="space-y-2">
        <SkeletonBlock className="h-2.5 w-28 rounded-full" delayMs={90} />
        <SkeletonBlock className="h-8 w-full rounded-lg" delayMs={120} />
      </div>
      <div className="grid grid-cols-2 gap-2.5">
        <div className="space-y-2">
          <SkeletonBlock className="h-2.5 w-20 rounded-full" delayMs={140} />
          <SkeletonBlock className="h-8 w-full rounded-lg" delayMs={160} />
        </div>
        <div className="space-y-2">
          <SkeletonBlock className="h-2.5 w-16 rounded-full" delayMs={180} />
          <SkeletonBlock className="h-8 w-full rounded-lg" delayMs={200} />
        </div>
      </div>
      <div className="space-y-2">
        <SkeletonBlock className="h-2.5 w-36 rounded-full" delayMs={220} />
        <SkeletonBlock className="h-16 w-full rounded-lg" delayMs={240} />
      </div>
    </div>
  );
}

export const ElementErrorState = React.memo(function ElementErrorState({
  title = "Could not load this section",
  message = "Please check your connection and try again.",
  onRetry,
  retrying = false,
  compact = false,
}: {
  title?: string;
  message?: string;
  onRetry?: () => void;
  retrying?: boolean;
  compact?: boolean;
}) {
  const displayMessage =
    /Minified React error|Server Components render|react\.dev\/errors/i.test(
      message || ""
    )
      ? "A temporary problem stopped this page from loading. Please click Try Again or refresh the page."
      : message;
  return (
    <div
      role="alert"
      className={`rounded-lg bg-red-50/80 border border-red-200 text-red-950 ${
        compact ? "p-3" : "p-4"
      } flex flex-wrap items-center justify-between gap-3`}
    >
      <div className="space-y-0.5 min-w-0">
        <p className="text-xs font-semibold text-red-900">{title}</p>
        <p className="text-xs text-red-800">{displayMessage}</p>
      </div>
      {onRetry && (
        <button
          type="button"
          disabled={retrying}
          onClick={onRetry}
          className="cc-btn cc-btn-sm bg-white hover:bg-red-100/70 border border-red-300 text-red-900 cursor-pointer disabled:opacity-60 shrink-0"
        >
          {retrying ? "Retrying..." : "Try Again"}
        </button>
      )}
    </div>
  );
});

// ============================================================================
// WHATSAPP DELIVERY & READ TICKS (Single, Double Grey, Double Blue + Status Label)
// ============================================================================

export const WhatsAppMessageTicks = React.memo(function WhatsAppMessageTicks({
  status,
  showLabel = true,
  size = 15,
}: {
  status?: string | null;
  showLabel?: boolean;
  size?: number;
}) {
  const stage = normalizeWhatsAppDeliveryStatus(status);

  if (stage === "SENDING") {
    const spinnerPx = Math.max(11, size - 2);
    return (
      <span
        title="Sending message..."
        aria-label="Sending"
        className="inline-flex items-center gap-1 text-[#667781] shrink-0"
      >
        <svg
          width={spinnerPx}
          height={spinnerPx}
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
          className="animate-spin text-[#00a884]"
        >
          <circle
            cx="8"
            cy="8"
            r="6"
            stroke="currentColor"
            strokeOpacity="0.24"
            strokeWidth="1.9"
          />
          <path
            d="M14 8a6 6 0 0 0-6-6"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
          />
        </svg>
        {showLabel && (
          <span className="leading-none font-medium text-[#54656f]">
            Sending
          </span>
        )}
      </span>
    );
  }

  if (stage === "FAILED") {
    return (
      <span
        title="Message failed to deliver"
        aria-label="Failed"
        className="inline-flex items-center gap-1 text-red-600 font-semibold shrink-0"
      >
        <svg
          width={Math.max(12, size - 2)}
          height={Math.max(12, size - 2)}
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
        >
          <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.6" />
          <path
            d="M8 4.8V8.6"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
          />
          <circle cx="8" cy="11.2" r="0.9" fill="currentColor" />
        </svg>
        {showLabel && <span className="leading-none">Failed</span>}
      </span>
    );
  }

  if (stage === "SENT") {
    return (
      <span
        title="Sent (1 tick)"
        aria-label="Sent"
        className="inline-flex items-center gap-1 text-[#667781] shrink-0"
      >
        <svg
          width={size}
          height={Math.round(size * 0.78)}
          viewBox="0 0 16 12"
          fill="none"
          aria-hidden="true"
        >
          <path
            d="M13.6 2.1L5.8 9.9L2.4 6.5"
            stroke="currentColor"
            strokeWidth="1.85"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        {showLabel && <span className="leading-none">Sent</span>}
      </span>
    );
  }

  const isRead = stage === "READ";
  const label = isRead ? "Read" : "Delivered";

  return (
    <span
      title={isRead ? "Read by customer" : "Delivered to customer"}
      aria-label={label}
      className={`inline-flex items-center gap-1 shrink-0 ${
        isRead ? "text-[#0088cc] font-medium" : "text-[#54656f]"
      }`}
    >
      <svg
        width={Math.round(size * 1.24)}
        height={Math.round(size * 0.78)}
        viewBox="0 0 20 12"
        fill="none"
        aria-hidden="true"
        className={isRead ? "text-[#0095f6]" : "text-[#54656f]"}
      >
        <path
          d="M13.2 2.1L5.4 9.9L2.0 6.5"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M18.0 2.1L10.2 9.9L8.4 8.1"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      {showLabel && <span className="leading-none">{label}</span>}
    </span>
  );
});
