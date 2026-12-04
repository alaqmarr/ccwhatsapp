"use client";

import React, { useEffect } from "react";
import Link from "next/link";
import { CheckCircle2, ExternalLink } from "lucide-react";

export function AppLoginRedirectClient({
  targetUrl,
  userName,
  userEmail,
}: {
  targetUrl: string;
  userName: string;
  userEmail: string;
}) {
  useEffect(() => {
    const timer = setTimeout(() => {
      window.location.href = targetUrl;
    }, 150);
    return () => clearTimeout(timer);
  }, [targetUrl]);

  return (
    <div className="min-h-dvh w-full bg-[#f0f2f5] flex items-center justify-center p-6">
      <div className="w-full max-w-md bg-white rounded-2xl border border-[#d1d7db] shadow-sm p-8 text-center">
        <div className="w-12 h-12 rounded-full bg-[#e8f5f0] text-[#008069] flex items-center justify-center mx-auto mb-4">
          <CheckCircle2 className="w-6 h-6" />
        </div>
        <h1 className="font-display text-lg font-semibold text-[#111b21]">
          Signing you into Classic Concepts App
        </h1>
        <p className="text-xs text-[#54656f] mt-1.5">
          Signed in as <span className="font-medium text-[#111b21]">{userName}</span> ({userEmail}).
          Returning you to the app now.
        </p>

        <a
          href={targetUrl}
          className="cc-btn cc-btn-primary mt-6 w-full justify-center py-2.5 text-sm"
        >
          <ExternalLink className="w-4 h-4" />
          <span>Open Classic Concepts App</span>
        </a>

        <div className="mt-4">
          <Link
            href="/dashboard/inbox"
            className="text-xs text-[#54656f] hover:text-[#111b21] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069] rounded px-1 py-0.5"
          >
            Stay on web desk instead
          </Link>
        </div>
      </div>
    </div>
  );
}
