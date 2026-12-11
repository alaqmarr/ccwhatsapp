"use client";

import React from "react";
import Link from "next/link";

const kpiTones: Record<string, string> = {
  slate: "bg-neutral-100 text-neutral-700",
  emerald: "bg-[#e8f5f0] text-[#008069]",
  amber: "bg-amber-100 text-amber-800",
  rose: "bg-rose-100 text-rose-700",
  violet: "bg-teal-50 text-teal-800",
  sky: "bg-sky-100 text-sky-700",
};

export function Kpi({
  label,
  value,
  hint,
  icon,
  tone = "slate",
  href,
}: {
  label: string;
  value: React.ReactNode;
  hint?: string;
  icon: React.ReactNode;
  tone?: "slate" | "emerald" | "amber" | "rose" | "violet" | "sky";
  href?: string;
}) {
  const card = (
    <div
      className={`min-w-0 rounded-xl bg-white border border-[#d1d7db]/80 px-3 sm:px-3.5 py-2.5 sm:py-3 h-full shadow-2xs ${
        href ? "cc-card-interactive cursor-pointer" : ""
      }`}
    >
      <div className="flex items-center justify-between gap-1.5">
        <span className="text-xs font-medium text-[#54656f] truncate">
          {label}
        </span>
        <span className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${kpiTones[tone]}`}>
          {icon}
        </span>
      </div>
      <div className="mt-1.5 metric-value text-xl font-semibold text-[#111b21] tabular-nums leading-tight">{value}</div>
      {hint && <div className="text-[11px] text-[#54656f] mt-0.5 truncate">{hint}</div>}
    </div>
  );
  return href ? (
    <Link href={href} className="block min-w-0">
      {card}
    </Link>
  ) : (
    card
  );
}

export function Panel({
  title,
  icon,
  right,
  children,
}: {
  title: string;
  icon?: React.ReactNode;
  right?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="min-w-0 w-full max-w-full rounded-2xl bg-white cc-bubble-surface overflow-hidden">
      <header className="px-3.5 sm:px-4 py-2.5 sm:py-3 border-b border-neutral-100 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-neutral-900 flex items-center gap-2 min-w-0">
          {icon}
          <span className="min-w-0 truncate">{title}</span>
        </h2>
        {right}
      </header>
      {children}
    </section>
  );
}
