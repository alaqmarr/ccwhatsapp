import React from "react";
import { SkeletonBlock, StatCardsSkeleton } from "@cc/ui";

export default function SettingsLoading() {
  return (
    <div className="w-full px-4 sm:px-6 py-5 space-y-5 bg-neutral-50 min-h-dvh">
      <div className="space-y-2">
        <SkeletonBlock className="h-6 w-44 rounded-full" />
        <SkeletonBlock className="h-7 w-40" />
        <SkeletonBlock className="h-4 w-80" />
      </div>
      <StatCardsSkeleton count={4} />
      <div className="rounded-2xl border border-neutral-200/85 bg-white p-6 space-y-4">
        <SkeletonBlock className="h-5 w-60" />
        <SkeletonBlock className="h-11 w-full rounded-xl" />
        <SkeletonBlock className="h-11 w-full rounded-xl" />
      </div>
    </div>
  );
}
