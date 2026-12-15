"use client";

import React, { useState } from "react";
import { Eye, EyeOff, Loader2, Lock, Mail } from "lucide-react";
import { AuthPortalShell } from "@/components/auth/AuthPortalShell";

export function LoginClient({ nextPath = "" }: { nextPath?: string }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error || "Sign in failed. Please check your credentials.");
        return;
      }
      if (
        data.user?.status === "UNVERIFIED_EMAIL" ||
        data.user?.status === "PENDING_EMAIL_OTP"
      ) {
        window.location.assign("/register");
      } else if (data.user?.status !== "ACTIVE") {
        window.location.assign("/onboarding");
      } else if (nextPath && nextPath.startsWith("/") && !nextPath.startsWith("//")) {
        window.location.assign(nextPath);
      } else {
        window.location.assign(
          data.user?.role === "CLIENT" ? "/dashboard/pricing" : "/dashboard"
        );
      }
    } catch {
      setError("Could not reach the server. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthPortalShell
      mode="login"
      overviewTitle="Handle client enquiries, quotes, and orders from one place"
      overviewSubtitle="Sign in to view live WhatsApp conversations, assigned leads, shared customer media, and order tracking across Classic Concepts and Classic Edge 53."
    >
      <div className="space-y-1">
        <h2 className="font-display text-xl font-semibold tracking-tight text-[#111b21]">
          Welcome back
        </h2>
        <p className="text-xs leading-relaxed text-[#54656f]">
          Enter your work email and password to open your desk.
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs font-medium text-red-700"
        >
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label
            htmlFor="login-email"
            className="block text-xs font-semibold text-neutral-700 mb-1.5"
          >
            Work Email Address
          </label>
          <div className="relative">
            <Mail className="w-4 h-4 text-neutral-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              id="login-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@classicconcepts.in"
              className="w-full pl-9 pr-3.5 py-2.5 rounded-lg border border-neutral-300 bg-white text-sm text-[#111b21] focus:outline-none focus:border-[#008069] focus:ring-2 focus:ring-[#008069]/30"
            />
          </div>
        </div>

        <div>
          <label
            htmlFor="login-password"
            className="block text-xs font-semibold text-neutral-700 mb-1.5"
          >
            Password
          </label>
          <div className="relative">
            <Lock className="w-4 h-4 text-neutral-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              id="login-password"
              type={showPassword ? "text" : "password"}
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter your password"
              className="w-full pl-9 pr-11 py-2.5 rounded-lg border border-neutral-300 bg-white text-sm text-[#111b21] focus:outline-none focus:border-[#008069] focus:ring-2 focus:ring-[#008069]/30"
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              aria-label={showPassword ? "Hide password" : "Show password"}
              className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded text-neutral-500 hover:text-neutral-700 absolute right-0 top-1/2 -translate-y-1/2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
            >
              {showPassword ? (
                <EyeOff className="w-4 h-4" />
              ) : (
                <Eye className="w-4 h-4" />
              )}
            </button>
          </div>
        </div>

        <button
          type="submit"
          disabled={loading}
          className="w-full py-2.5 rounded-lg bg-[#008069] hover:bg-[#006b57] text-white text-sm font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 shadow-2xs transition-colors"
        >
          {loading && <Loader2 className="w-4 h-4 animate-spin" />}
          <span>{loading ? "Signing in..." : "Sign In to Staff Desk"}</span>
        </button>
      </form>

      <div className="rounded-lg bg-neutral-50 border border-neutral-200 px-3.5 py-2.5 text-xs text-neutral-600 space-y-1">
        <div className="font-semibold text-neutral-800">Waiting for manager approval?</div>
        <p className="text-[11.5px] leading-relaxed text-neutral-600">
          You can still sign in here anytime to view your approval status and setup guide.
        </p>
      </div>
    </AuthPortalShell>
  );
}
