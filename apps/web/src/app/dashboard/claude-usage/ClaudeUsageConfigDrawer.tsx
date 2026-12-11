"use client";

import React, { useEffect, useState } from "react";
import { KeyRound, Save } from "lucide-react";

export interface ClaudeUsageAttributionConfigDraft {
  sharedOrgAdminApiKey?: string;
  acrioWorkspaceId: string;
  acrioApiKeyId: string;
  acrioWorkspaceSharedWithOthers: boolean;
  acroWorkspaceId: string;
  acroApiKeyId: string;
  acroWorkspaceSharedWithOthers: boolean;
}

export default function ClaudeUsageConfigDrawer({
  initialConfig,
  savingConfig,
  onClose,
  onSave,
}: {
  initialConfig: {
    acrioWorkspaceId: string;
    acrioApiKeyId: string;
    acrioSharedWithOthers: boolean;
    acroWorkspaceId: string;
    acroApiKeyId: string;
    acroSharedWithOthers: boolean;
  };
  savingConfig: boolean;
  onClose: () => void;
  onSave: (draft: ClaudeUsageAttributionConfigDraft) => Promise<boolean>;
}) {
  const [sharedAdminKeyDraft, setSharedAdminKeyDraft] = useState<string>("");
  const [acrioWorkspaceDraft, setAcrioWorkspaceDraft] = useState<string>(
    initialConfig.acrioWorkspaceId
  );
  const [acrioKeyIdDraft, setAcrioKeyIdDraft] = useState<string>(
    initialConfig.acrioApiKeyId
  );
  const [acrioSharedOthersDraft, setAcrioSharedOthersDraft] =
    useState<boolean>(initialConfig.acrioSharedWithOthers);
  const [acroWorkspaceDraft, setAcroWorkspaceDraft] = useState<string>(
    initialConfig.acroWorkspaceId
  );
  const [acroKeyIdDraft, setAcroKeyIdDraft] = useState<string>(
    initialConfig.acroApiKeyId
  );
  const [acroSharedOthersDraft, setAcroSharedOthersDraft] = useState<boolean>(
    initialConfig.acroSharedWithOthers
  );

  useEffect(() => {
    setAcrioWorkspaceDraft(initialConfig.acrioWorkspaceId);
    setAcrioKeyIdDraft(initialConfig.acrioApiKeyId);
    setAcrioSharedOthersDraft(initialConfig.acrioSharedWithOthers);
    setAcroWorkspaceDraft(initialConfig.acroWorkspaceId);
    setAcroKeyIdDraft(initialConfig.acroApiKeyId);
    setAcroSharedOthersDraft(initialConfig.acroSharedWithOthers);
  }, [initialConfig]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const ok = await onSave({
      sharedOrgAdminApiKey: sharedAdminKeyDraft.trim() || undefined,
      acrioWorkspaceId: acrioWorkspaceDraft.trim(),
      acroWorkspaceId: acroWorkspaceDraft.trim(),
      acrioApiKeyId: acrioKeyIdDraft.trim(),
      acroApiKeyId: acroKeyIdDraft.trim(),
      acrioWorkspaceSharedWithOthers: acrioSharedOthersDraft,
      acroWorkspaceSharedWithOthers: acroSharedOthersDraft,
    });
    if (ok) {
      setSharedAdminKeyDraft("");
    }
  }

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="bg-white border border-neutral-200 rounded-xl p-4 sm:p-5 shadow-2xs space-y-4"
    >
      <div className="flex items-center justify-between border-b border-neutral-100 pb-3">
        <div>
          <h2 className="text-sm font-bold text-neutral-900 flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#008069]" />
            <span>Anthropic Admin API &amp; Workspace / API Key Attribution Settings</span>
          </h2>
          <p className="text-[11px] text-neutral-500">
            Stored server-side only in <code>core_auth.db</code> (or set via{" "}
            <code>.env</code>). Used exclusively for{" "}
            <code>/v1/organizations/usage_report/messages</code> and{" "}
            <code>/v1/organizations/cost_report</code>.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8 cursor-pointer"
        >
          Close
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
        <div className="md:col-span-3">
          <label
            htmlFor="claude-admin-key"
            className="block font-bold text-neutral-700 mb-1"
          >
            Anthropic Organization Admin API Key (<code>ANTHROPIC_ORG_ADMIN_API_KEY</code>)
          </label>
          <input
            id="claude-admin-key"
            type="password"
            value={sharedAdminKeyDraft}
            onChange={(e) => setSharedAdminKeyDraft(e.target.value)}
            placeholder="sk-ant-admin01-... (Leave blank to keep existing key)"
            className="w-full px-3 py-2 rounded-lg border border-neutral-300 font-mono text-xs text-neutral-900 placeholder:text-neutral-500 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
          />
        </div>

        <div>
          <label
            htmlFor="acrio-workspace-id"
            className="block font-bold text-neutral-700 mb-1"
          >
            Acrio Workspace ID (<code>ACRIO_ANTHROPIC_WORKSPACE_ID</code>)
          </label>
          <input
            id="acrio-workspace-id"
            type="text"
            value={acrioWorkspaceDraft}
            onChange={(e) => setAcrioWorkspaceDraft(e.target.value)}
            placeholder="wrkspc_01..."
            className="w-full px-3 py-2 rounded-lg border border-neutral-300 font-mono text-xs text-neutral-900 placeholder:text-neutral-500 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
          />
        </div>

        <div>
          <label
            htmlFor="acrio-api-key-id"
            className="block font-bold text-neutral-700 mb-1"
          >
            Acrio API Key ID (<code>ACRIO_ANTHROPIC_API_KEY_ID</code>)
          </label>
          <input
            id="acrio-api-key-id"
            type="text"
            value={acrioKeyIdDraft}
            onChange={(e) => setAcrioKeyIdDraft(e.target.value)}
            placeholder="apikey_01..."
            className="w-full px-3 py-2 rounded-lg border border-neutral-300 font-mono text-xs text-neutral-900 placeholder:text-neutral-500 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
          />
        </div>

        <div className="flex items-center pt-5">
          <label
            htmlFor="acrio-shared-others"
            className="inline-flex items-center gap-2 cursor-pointer"
          >
            <input
              id="acrio-shared-others"
              type="checkbox"
              checked={acrioSharedOthersDraft}
              onChange={(e) => setAcrioSharedOthersDraft(e.target.checked)}
              className="rounded border-neutral-300 accent-[#008069]"
            />
            <span className="text-neutral-700 font-medium">
              Acrio workspace also serves unrelated integrations
            </span>
          </label>
        </div>

        <div>
          <label
            htmlFor="acro-workspace-id"
            className="block font-bold text-neutral-700 mb-1"
          >
            Acro Workspace ID (<code>ACRO_ANTHROPIC_WORKSPACE_ID</code>)
          </label>
          <input
            id="acro-workspace-id"
            type="text"
            value={acroWorkspaceDraft}
            onChange={(e) => setAcroWorkspaceDraft(e.target.value)}
            placeholder="wrkspc_01..."
            className="w-full px-3 py-2 rounded-lg border border-neutral-300 font-mono text-xs text-neutral-900 placeholder:text-neutral-500 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
          />
        </div>

        <div>
          <label
            htmlFor="acro-api-key-id"
            className="block font-bold text-neutral-700 mb-1"
          >
            Acro API Key ID (<code>ACRO_ANTHROPIC_API_KEY_ID</code>)
          </label>
          <input
            id="acro-api-key-id"
            type="text"
            value={acroKeyIdDraft}
            onChange={(e) => setAcroKeyIdDraft(e.target.value)}
            placeholder="apikey_01..."
            className="w-full px-3 py-2 rounded-lg border border-neutral-300 font-mono text-xs text-neutral-900 placeholder:text-neutral-500 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
          />
        </div>

        <div className="flex items-center pt-5">
          <label
            htmlFor="acro-shared-others"
            className="inline-flex items-center gap-2 cursor-pointer"
          >
            <input
              id="acro-shared-others"
              type="checkbox"
              checked={acroSharedOthersDraft}
              onChange={(e) => setAcroSharedOthersDraft(e.target.checked)}
              className="rounded border-neutral-300 accent-[#008069]"
            />
            <span className="text-neutral-700 font-medium">
              Acro workspace also serves unrelated integrations
            </span>
          </label>
        </div>
      </div>

      <div className="flex justify-end">
        <button
          type="submit"
          disabled={savingConfig}
          className="cc-btn cc-btn-primary min-h-11 sm:min-h-9 cursor-pointer disabled:opacity-60"
        >
          <Save className="w-3.5 h-3.5" />
          <span>{savingConfig ? "Saving & Fetching..." : "Save Attribution Config & Refresh"}</span>
        </button>
      </div>
    </form>
  );
}
