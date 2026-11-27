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
    <div className="min-h-screen w-full bg-[#f0f2f5] flex items-center justify-center p-6">
      <div className="w-full max-w-md bg-white rounded-2xl border border-neutral-200 shadow-sm p-8 text-center">
        <div className="w-12 h-12 rounded-full bg-[#e7fce3] text-[#008069] flex items-center justify-center mx-auto mb-4">
          <CheckCircle2 className="w-6 h-6" />
        </div>
        <h1 className="text-lg font-semibold text-neutral-900">
          Signing you into Classic Concepts App
        </h1>
        <p className="text-xs text-neutral-500 mt-1.5">
          Signed in as <span className="font-medium text-neutral-800">{userName}</span> ({userEmail}).
          Returning you to the app now.
        </p>

        <a
          href={targetUrl}
          className="mt-6 w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#00a884] hover:bg-[#008f70] text-white font-medium py-2.5 px-4 text-sm transition-colors"
        >
          <ExternalLink className="w-4 h-4" />
          Open Classic Concepts App
        </a>

        <div className="mt-4">
          <Link
            href="/dashboard/inbox"
            className="text-xs text-neutral-500 hover:text-neutral-800"
          >
            Stay on web desk instead
          </Link>
        </div>
      </div>
    </div>
  );
}
