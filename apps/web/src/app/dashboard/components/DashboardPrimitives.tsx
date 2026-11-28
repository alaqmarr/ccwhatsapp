"use client";

import React from "react";
import Link from "next/link";

const kpiTones: Record<string, string> = {
  slate: "bg-slate-100 text-slate-700",
  emerald: "bg-emerald-100 text-emerald-700",
  amber: "bg-amber-100 text-amber-800",
  rose: "bg-rose-100 text-rose-700",
  violet: "bg-violet-100 text-violet-700",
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
      className={`cc-card-surface rounded-xl bg-white px-3.5 py-3 h-full ${
        href ? "cursor-pointer" : ""
      }`}
    >
      <div className="flex items-center justify-between gap-1.5">
        <span className="text-[10.5px] font-semibold uppercase tracking-[0.06em] text-slate-500 truncate">
          {label}
        </span>
        <span className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${kpiTones[tone]}`}>
          {icon}
        </span>
      </div>
      <div className="mt-1.5 metric-value text-xl font-bold text-slate-900 tabular-nums leading-tight">{value}</div>
      {hint && <div className="text-[10.5px] text-slate-500 mt-0.5 truncate">{hint}</div>}
    </div>
  );
  return href ? <Link href={href}>{card}</Link> : card;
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
    <section className="rounded-2xl bg-white cc-bubble-surface overflow-hidden">
      <header className="px-4 py-3 border-b border-neutral-100 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
          {icon}
          {title}
        </h2>
        {right}
      </header>
      {children}
    </section>
  );
}
