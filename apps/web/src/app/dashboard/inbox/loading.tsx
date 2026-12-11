import React from "react";
import {
  CLASSIC_CONCEPTS_CHAT_WALLPAPER_STYLE,
  ChatMessagesSkeleton,
  ChatThreadListSkeleton,
  RightDrawerSkeleton,
  SkeletonBlock,
} from "@cc/ui";

export default function InboxLoading() {
  return (
    <div className="h-[calc(100dvh-48px)] lg:h-full w-full flex overflow-hidden bg-[#f0f2f5]">
      <div className="w-full lg:w-[340px] xl:w-[375px] shrink-0 border-r border-[#d1d7db] bg-white flex flex-col">
        <div className="h-[60px] px-4 bg-[#f0f2f5] border-b border-[#d1d7db] flex items-center justify-between gap-3">
          <SkeletonBlock className="h-4 w-32 rounded-full" />
          <SkeletonBlock className="h-7 w-16 rounded-full" delayMs={60} />
        </div>
        <ChatThreadListSkeleton count={7} />
      </div>
      <div className="hidden lg:flex flex-1 min-w-0 flex-col bg-[#efeae2]">
        <div className="h-[60px] px-4 cc-chrome-glass border-b border-[#d1d7db] flex items-center justify-between gap-2.5 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <SkeletonBlock className="w-10 h-10 rounded-full shrink-0" />
            <div className="space-y-1.5">
              <SkeletonBlock className="h-3.5 w-36 rounded-full" />
              <SkeletonBlock className="h-2.5 w-44 rounded-full" delayMs={60} />
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <SkeletonBlock className="h-7 w-20 rounded-md" />
            <SkeletonBlock className="h-7 w-7 rounded-full" delayMs={60} />
          </div>
        </div>
        <div
          style={CLASSIC_CONCEPTS_CHAT_WALLPAPER_STYLE}
          className="flex-1 min-h-0 overflow-hidden"
        >
          <ChatMessagesSkeleton />
        </div>
        <div
          aria-hidden="true"
          className="px-4 py-2.5 bg-[#f0f2f5] border-t border-[#d1d7db] flex items-center gap-2.5 shrink-0"
        >
          <SkeletonBlock className="w-8 h-8 rounded-full shrink-0" />
          <div className="flex-1 h-[42px] rounded-xl bg-white/90 border border-[#d1d7db]/80 px-3.5 flex items-center">
            <SkeletonBlock className="h-2.5 w-40 rounded-full" />
          </div>
          <SkeletonBlock className="w-9 h-9 rounded-full shrink-0" delayMs={60} />
        </div>
      </div>
      <div className="hidden xl:block w-[330px] shrink-0 border-l border-[#d1d7db] bg-white p-4">
        <RightDrawerSkeleton />
      </div>
    </div>
  );
}
