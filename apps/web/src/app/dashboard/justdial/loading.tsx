import React from "react";
import { CardListSkeleton, SkeletonBlock, StatCardsSkeleton } from "@cc/ui";

export default function JustdialLoading() {
  return (
    <div className="w-full px-3.5 sm:px-6 py-4 sm:py-5 space-y-5 bg-neutral-50 min-h-dvh">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-neutral-200 pb-4">
        <div className="space-y-2">
          <SkeletonBlock className="h-7 w-56" />
          <SkeletonBlock className="h-4 w-80 max-w-full" />
        </div>
        <div className="flex items-center gap-2">
          <SkeletonBlock className="h-9 w-28 rounded-lg" />
        </div>
      </div>
      <StatCardsSkeleton
        count={5}
        columnsClass="grid-cols-2 sm:grid-cols-5"
      />
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-5 bg-white rounded-2xl border border-neutral-200 p-4">
          <CardListSkeleton rows={5} compact />
        </div>
        <div className="lg:col-span-7 bg-white rounded-2xl border border-neutral-200 p-5">
          <CardListSkeleton rows={4} />
        </div>
      </div>
    </div>
  );
}
