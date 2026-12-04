import React from "react";
import { CardListSkeleton, StatCardsSkeleton, TableRowsSkeleton } from "@cc/ui";

export default function UtmAnalyticsLoading() {
  return (
    <div className="p-4 sm:p-6 w-full space-y-6">
      <div className="bg-white rounded-xl border border-neutral-200 p-5 space-y-3">
        <div className="h-6 w-64 bg-neutral-200 rounded animate-pulse" />
        <div className="h-4 w-96 max-w-full bg-neutral-100 rounded animate-pulse" />
      </div>
      <StatCardsSkeleton count={6} />
      <CardListSkeleton rows={4} />
      <TableRowsSkeleton rows={6} cols={6} />
    </div>
  );
}
