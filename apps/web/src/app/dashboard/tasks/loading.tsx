import React from "react";
import { Skeleton } from "@astryxdesign/core/Skeleton";

export default function TasksLoading() {
  return (
    <div className="w-full min-h-full bg-neutral-50 p-4 sm:p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-2">
          <Skeleton width={220} height={28} />
          <Skeleton width={320} height={16} />
        </div>
        <Skeleton width={120} height={36} />
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[0, 1, 2, 3].map((idx) => (
          <Skeleton key={idx} index={idx} height={84} />
        ))}
      </div>

      <div className="rounded-xl bg-white border border-neutral-200 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Skeleton width={260} height={32} />
          <Skeleton width={220} height={32} />
        </div>
        {[0, 1, 2, 3, 4].map((idx) => (
          <Skeleton key={idx} index={idx} height={72} />
        ))}
      </div>
    </div>
  );
}
