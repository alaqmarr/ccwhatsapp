"use client";

import React from "react";
import { Loader2 } from "lucide-react";
import {
  FACEBOOK_CHECKLIST_ITEMS,
  type SetupMode,
  type SetupStateResponse,
  type SetupStepsCompleted,
} from "./types";

export const FacebookChecklistStep = React.memo(function FacebookChecklistStep({
  hasDevAccount,
  saving,
  mode,
  onModeChange,
  steps,
  onToggleStep,
  businessPortfolioId,
  onBusinessPortfolioIdChange,
  wabaId,
  onWabaIdChange,
  phoneNumberId,
  onPhoneNumberIdChange,
  businessDisplayPhone,
  onBusinessDisplayPhoneChange,
  metaAppId,
  onMetaAppIdChange,
  webhookVerifyToken,
  onWebhookVerifyTokenChange,
  systemUserAccessToken,
  onSystemUserAccessTokenChange,
  anthropicApiKey,
  onAnthropicApiKeyChange,
  anthropicAdminApiKey,
  onAnthropicAdminApiKeyChange,
  aiKeys,
}: {
  hasDevAccount: boolean;
  saving: boolean;
  mode: SetupMode;
  onModeChange: (mode: SetupMode) => void;
  steps: SetupStepsCompleted;
  onToggleStep: (key: keyof SetupStepsCompleted, checked: boolean) => void;
  businessPortfolioId: string;
  onBusinessPortfolioIdChange: (v: string) => void;
  wabaId: string;
  onWabaIdChange: (v: string) => void;
  phoneNumberId: string;
  onPhoneNumberIdChange: (v: string) => void;
  businessDisplayPhone: string;
  onBusinessDisplayPhoneChange: (v: string) => void;
  metaAppId: string;
  onMetaAppIdChange: (v: string) => void;
  webhookVerifyToken: string;
  onWebhookVerifyTokenChange: (v: string) => void;
  systemUserAccessToken: string;
  onSystemUserAccessTokenChange: (v: string) => void;
  anthropicApiKey: string;
  onAnthropicApiKeyChange: (v: string) => void;
  anthropicAdminApiKey: string;
  onAnthropicAdminApiKeyChange: (v: string) => void;
  aiKeys?: SetupStateResponse["aiKeys"];
}) {
  return (
    <section className="xl:col-span-7 p-5 rounded-xl bg-white border border-[#d1d7db]/80 space-y-5 shadow-2xs">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-200 pb-4">
        <div>
          <h2 className="font-display text-sm font-semibold text-[#111b21]">
            2. Facebook WhatsApp Connection Steps
          </h2>
          <p className="text-xs text-[#54656f] mt-0.5">
            Keep Test Mode on while testing locally, and switch to Live Mode once
            your Facebook token is ready.
          </p>
        </div>
        <div className="inline-flex rounded-lg bg-neutral-100 p-1 border border-neutral-200">
          <button
            type="button"
            aria-pressed={mode === "SANDBOX_SIMULATOR"}
            onClick={() => onModeChange("SANDBOX_SIMULATOR")}
            className={`min-h-11 sm:min-h-8 px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer transition-colors ${
              mode === "SANDBOX_SIMULATOR"
                ? "bg-white text-[#111b21] shadow-2xs"
                : "text-[#54656f] hover:text-[#111b21]"
            }`}
          >
            Test Mode
          </button>
          <button
            type="button"
            aria-pressed={mode === "LIVE_META_CLOUD"}
            onClick={() => onModeChange("LIVE_META_CLOUD")}
            className={`min-h-11 sm:min-h-8 px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer transition-colors ${
              mode === "LIVE_META_CLOUD"
                ? "bg-[#008069] text-white"
                : "text-[#54656f] hover:text-[#111b21]"
            }`}
          >
            Live Facebook API
          </button>
        </div>
      </div>

      <div className="space-y-2">
        <div className="text-xs font-medium text-[#111b21]">
          Facebook Setup Checklist
        </div>
        {FACEBOOK_CHECKLIST_ITEMS.map((item) => (
          <label
            key={item.key}
            className="flex items-start gap-3 p-3 rounded-lg bg-neutral-50 border border-neutral-200 hover:border-neutral-300 cursor-pointer"
          >
            <input
              type="checkbox"
              checked={steps[item.key]}
              onChange={(e) => onToggleStep(item.key, e.target.checked)}
              className="mt-0.5 w-4 h-4 accent-[#008069]"
            />
            <div>
              <div className="text-xs font-medium text-neutral-900">
                {item.title}
              </div>
              <div className="text-xs text-neutral-600">{item.desc}</div>
            </div>
          </label>
        ))}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
        <div>
          <label
            htmlFor="fb-business-portfolio-id"
            className="block text-xs font-medium text-neutral-700 mb-1"
          >
            Business Portfolio ID
          </label>
          <input
            id="fb-business-portfolio-id"
            type="text"
            value={businessPortfolioId}
            onChange={(e) => onBusinessPortfolioIdChange(e.target.value)}
            placeholder="30341529622102835"
            className="w-full px-3 py-2 rounded-md border border-neutral-300 text-sm placeholder:text-neutral-500 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
          />
        </div>
        <div>
          <label
            htmlFor="fb-waba-id"
            className="block text-xs font-medium text-neutral-700 mb-1"
          >
            Messaging Account ID (WABA)
          </label>
          <input
            id="fb-waba-id"
            type="text"
            value={wabaId}
            onChange={(e) => onWabaIdChange(e.target.value)}
            placeholder="2195463394700930"
            className="w-full px-3 py-2 rounded-md border border-neutral-300 text-sm placeholder:text-neutral-500 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
          />
        </div>
        <div>
          <label
            htmlFor="fb-phone-number-id"
            className="block text-xs font-medium text-neutral-700 mb-1"
          >
            Phone Number ID
          </label>
          <input
            id="fb-phone-number-id"
            type="text"
            value={phoneNumberId}
            onChange={(e) => onPhoneNumberIdChange(e.target.value)}
            placeholder="1456145487577989"
            className="w-full px-3 py-2 rounded-md border border-neutral-300 text-sm placeholder:text-neutral-500 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
          />
        </div>
        <div>
          <label
            htmlFor="fb-display-phone"
            className="block text-xs font-medium text-neutral-700 mb-1"
          >
            Business WhatsApp Number
          </label>
          <input
            id="fb-display-phone"
            type="tel"
            value={businessDisplayPhone}
            onChange={(e) => onBusinessDisplayPhoneChange(e.target.value)}
            className="w-full px-3 py-2 rounded-md border border-neutral-300 text-sm focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
          />
        </div>
        <div>
          <label
            htmlFor="fb-app-id"
            className="block text-xs font-medium text-neutral-700 mb-1"
          >
            Facebook App ID
          </label>
          <input
            id="fb-app-id"
            type="text"
            value={metaAppId}
            onChange={(e) => onMetaAppIdChange(e.target.value)}
            placeholder="Optional when using System Access Token"
            className="w-full px-3 py-2 rounded-md border border-neutral-300 text-sm placeholder:text-neutral-500 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
          />
        </div>
        <div>
          <label
            htmlFor="fb-webhook-verify-token"
            className="block text-xs font-medium text-neutral-700 mb-1"
          >
            Webhook Verify Token
          </label>
          <input
            id="fb-webhook-verify-token"
            type="text"
            value={webhookVerifyToken}
            onChange={(e) => onWebhookVerifyTokenChange(e.target.value)}
            className="w-full px-3 py-2 rounded-md border border-neutral-300 text-sm focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
          />
        </div>
        <div className="sm:col-span-2">
          <label
            htmlFor="fb-system-token"
            className="block text-xs font-medium text-neutral-700 mb-1"
          >
            Permanent System Access Token (Never Expires)
          </label>
          <input
            id="fb-system-token"
            type="password"
            value={systemUserAccessToken}
            onChange={(e) => onSystemUserAccessTokenChange(e.target.value)}
            placeholder="Paste permanent Facebook system access token"
            className="w-full px-3 py-2 rounded-md border border-neutral-300 text-sm placeholder:text-neutral-500 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
          />
        </div>
        <div className="sm:col-span-2 pt-2 border-t border-neutral-100 grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label
              htmlFor="fb-client-acrio-key"
              className="block text-xs font-medium text-neutral-700 mb-1"
            >
              Client ACRIO Key (claude-haiku-5-5){" "}
              {aiKeys?.clientConnected
                ? `(Active via ${aiKeys.clientSource}: ${aiKeys.clientMasked})`
                : ""}
            </label>
            <input
              id="fb-client-acrio-key"
              type="password"
              value={anthropicApiKey}
              onChange={(e) => onAnthropicApiKeyChange(e.target.value)}
              placeholder="ANTHROPIC_CLIENT_API_KEY (loaded from .env)"
              className="w-full px-3 py-2 rounded-md border border-neutral-300 text-sm placeholder:text-neutral-500 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
            />
          </div>
          <div>
            <label
              htmlFor="fb-admin-acrio-key"
              className="block text-xs font-medium text-neutral-700 mb-1"
            >
              Admin ACRIO Key (claude-haiku-5-5){" "}
              {aiKeys?.adminConnected
                ? `(Active via ${aiKeys.adminSource}: ${aiKeys.adminMasked})`
                : ""}
            </label>
            <input
              id="fb-admin-acrio-key"
              type="password"
              value={anthropicAdminApiKey}
              onChange={(e) => onAnthropicAdminApiKeyChange(e.target.value)}
              placeholder="ANTHROPIC_ADMIN_API_KEY (loaded from .env)"
              className="w-full px-3 py-2 rounded-md border border-neutral-300 text-sm placeholder:text-neutral-500 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
            />
          </div>
        </div>
      </div>

      <div className="pt-2 flex justify-end">
        <button
          type="submit"
          disabled={saving}
          className="cc-btn cc-btn-primary min-h-11 sm:min-h-9 cursor-pointer disabled:opacity-50"
        >
          {saving && <Loader2 className="w-4 h-4 animate-spin" />}
          <span>
            {!hasDevAccount ? "Create Dev Account & Continue" : "Save Settings"}
          </span>
        </button>
      </div>
    </section>
  );
});
