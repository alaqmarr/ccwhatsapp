import React from "react";
import { SkeletonBlock, StatCardsSkeleton, TableRowsSkeleton } from "@cc/ui";

export default function TrackingLoading() {
  return (
    <div className="w-full px-4 sm:px-6 py-5 space-y-5 bg-neutral-50 min-h-dvh">
      <div className="space-y-2">
        <SkeletonBlock className="h-6 w-48 rounded-full" />
        <SkeletonBlock className="h-7 w-52" />
        <SkeletonBlock className="h-4 w-96" />
      </div>
      <StatCardsSkeleton count={4} />
      <div className="rounded-2xl border border-neutral-200/85 bg-white p-5">
        <TableRowsSkeleton rows={6} cols={8} />
      </div>
    </div>
  );
}
