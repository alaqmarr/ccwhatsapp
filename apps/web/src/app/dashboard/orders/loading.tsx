import React from "react";
import { SkeletonBlock, StatCardsSkeleton, TableRowsSkeleton } from "@cc/ui";

export default function OrdersLoading() {
  return (
    <div className="w-full px-4 sm:px-6 py-5 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-2">
          <SkeletonBlock className="h-6 w-44 rounded-full" />
          <SkeletonBlock className="h-7 w-56" />
          <SkeletonBlock className="h-4 w-80" />
        </div>
        <div className="flex items-center gap-2">
          <SkeletonBlock className="h-9 w-36 rounded-full" />
          <SkeletonBlock className="h-9 w-28 rounded-full" />
          <SkeletonBlock className="h-9 w-24 rounded-full" />
        </div>
      </div>
      <StatCardsSkeleton count={4} />
      <div className="rounded-2xl border border-neutral-200/80 bg-white p-4">
        <TableRowsSkeleton rows={7} cols={8} />
      </div>
    </div>
  );
}
