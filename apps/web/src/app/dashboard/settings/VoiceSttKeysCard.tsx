"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Mic,
  Save,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { ConfirmDialog } from "@cc/ui";
import { subscribeRealtimeEvent } from "@/lib/realtime-client";

export type VoiceSttProviderMode =
  | "RANDOM"
  | "GROQ_FIRST"
  | "OPENAI_FIRST"
  | "GROQ_ONLY"
  | "OPENAI_ONLY";

export interface VoiceSttConfigState {
  providerMode: VoiceSttProviderMode;
  openaiConnected: boolean;
  openaiSource: "settings" | "env" | "none";
  openaiMasked: string;
  groqConnected: boolean;
  groqSource: "settings" | "env" | "none";
  groqMasked: string;
  openaiModel: string;
  groqModel: string;
  updatedAt: string | null;
  updatedByName: string | null;
}

const PROVIDER_MODE_OPTIONS: ReadonlyArray<{
  value: VoiceSttProviderMode;
  label: string;
}> = [
  {
    value: "RANDOM",
    label: "Random when both keys are added (Recommended)",
  },
  {
    value: "GROQ_FIRST",
    label: "Groq first, OpenAI backup",
  },
  {
    value: "OPENAI_FIRST",
    label: "OpenAI first, Groq backup",
  },
  {
    value: "GROQ_ONLY",
    label: "Groq only",
  },
  {
    value: "OPENAI_ONLY",
    label: "OpenAI only",
  },
];

export function VoiceSttKeysCard({
  onToast,
}: {
  onToast: (msg: string) => void;
}) {
  const [status, setStatus] = useState<VoiceSttConfigState | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const [providerMode, setProviderMode] =
    useState<VoiceSttProviderMode>("RANDOM");
  const [groqKeyInput, setGroqKeyInput] = useState("");
  const [openaiKeyInput, setOpenaiKeyInput] = useState("");
  const [showGroqKey, setShowGroqKey] = useState(false);
  const [showOpenAiKey, setShowOpenAiKey] = useState(false);
  const [clearTarget, setClearTarget] = useState<"groq" | "openai" | null>(
    null
  );

  const applyServerStatus = useCallback((next: VoiceSttConfigState) => {
    setStatus(next);
    setProviderMode(next.providerMode || "RANDOM");
  }, []);

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const res = await fetch("/api/settings", { cache: "no-store" });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          voiceStt?: VoiceSttConfigState;
        };
        if (active && res.ok && data.ok && data.voiceStt) {
          applyServerStatus(data.voiceStt);
        }
      } catch {
        // Non-blocking initial load; user can retry on save
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();

    const unsub = subscribeRealtimeEvent("settings:updated", (ev) => {
      try {
        const parsed = JSON.parse(ev.data || "{}") as {
          payload?: { voiceStt?: VoiceSttConfigState };
          voiceStt?: VoiceSttConfigState;
        };
        const incoming = parsed?.payload?.voiceStt || parsed?.voiceStt;
        if (incoming) {
          applyServerStatus(incoming);
        }
      } catch {
        // Ignore malformed event payload
      }
    });

    return () => {
      active = false;
      unsub();
    };
  }, [applyServerStatus]);

  async function handleSaveVoiceSettings(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;

    const cleanGroq = groqKeyInput.trim();
    const cleanOpenAi = openaiKeyInput.trim();
    const modeChanged = status ? providerMode !== status.providerMode : false;

    if (!cleanGroq && !cleanOpenAi && !modeChanged) {
      onToast("Nothing changed in voice settings.");
      return;
    }

    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          voiceStt: {
            providerMode,
            ...(cleanGroq ? { groqApiKey: cleanGroq } : {}),
            ...(cleanOpenAi ? { openaiApiKey: cleanOpenAi } : {}),
          },
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        voiceStt?: VoiceSttConfigState;
      };
      if (!res.ok || !data.ok) {
        setError(data.error || "Could not save voice keys.");
        return;
      }
      if (data.voiceStt) {
        applyServerStatus(data.voiceStt);
      }
      setGroqKeyInput("");
      setOpenaiKeyInput("");
      onToast("Voice transcription settings saved.");
    } catch {
      setError("Network error while saving voice settings.");
    } finally {
      setSaving(false);
    }
  }

  async function handleClearSavedKey(target: "groq" | "openai") {
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          voiceStt:
            target === "groq" ? { clearGroqKey: true } : { clearOpenAiKey: true },
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        voiceStt?: VoiceSttConfigState;
      };
      if (!res.ok || !data.ok) {
        setError(data.error || "Could not remove saved key.");
        return;
      }
      if (data.voiceStt) {
        applyServerStatus(data.voiceStt);
      }
      onToast(
        target === "groq"
          ? "Saved Groq key removed."
          : "Saved OpenAI key removed."
      );
    } catch {
      setError("Network error while removing key.");
    } finally {
      setSaving(false);
      setClearTarget(null);
    }
  }

  const hasChanges = Boolean(
    groqKeyInput.trim() ||
      openaiKeyInput.trim() ||
      (status && providerMode !== status.providerMode)
  );

  return (
    <section className="rounded-lg border border-neutral-200 bg-white p-5 sm:p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-neutral-200 pb-4">
        <div className="space-y-1 max-w-2xl">
          <h2 className="text-base font-semibold text-neutral-900 flex items-center gap-2">
            <Mic className="w-4 h-4 text-[#008069]" />
            <span>Voice Note Speech-to-Text Keys (Groq &amp; OpenAI)</span>
          </h2>
          <p className="text-xs text-neutral-600 leading-relaxed">
            Converts customer and staff audio notes into readable text using lightweight speech models.{" "}
            <strong>ACRIO stays the master assistant</strong> for all summaries, translations, and customer replies with prompt caching active to keep usage low.
          </p>
        </div>

        <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-[#008069]">
          <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
          <span>ACRIO Master + Cached</span>
        </span>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg bg-rose-50 border border-rose-200 px-3.5 py-2.5 text-xs text-rose-800 flex items-center gap-2"
        >
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <form onSubmit={handleSaveVoiceSettings} className="space-y-5">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Groq Key Panel */}
          <div className="rounded-lg border border-neutral-200 bg-neutral-50/70 p-4 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <label
                  htmlFor="voice-groq-key-input"
                  className="text-sm font-semibold text-neutral-900 block"
                >
                  Groq API Key
                </label>
                <p className="text-xs text-neutral-500 mt-0.5">
                  Low-cost model: <code className="font-mono text-neutral-700">{status?.groqModel || "whisper-large-v3-turbo"}</code>
                </p>
              </div>
              {loading ? (
                <span className="text-xs text-neutral-500">Checking...</span>
              ) : status?.groqConnected ? (
                <span className="inline-flex items-center gap-1 rounded bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-xs font-medium text-[#008069]">
                  <CheckCircle2 className="w-3 h-3" />
                  <span>Connected</span>
                </span>
              ) : (
                <span className="inline-flex items-center rounded bg-neutral-100 border border-neutral-200 px-2 py-0.5 text-xs font-medium text-neutral-600">
                  Not set
                </span>
              )}
            </div>

            {status?.groqConnected && (
              <div className="flex items-center justify-between gap-2 rounded border border-neutral-200 bg-white px-3 py-2 text-xs">
                <span className="font-mono text-neutral-700 truncate">
                  Saved: {status.groqMasked} ({status.groqSource === "env" ? "server file" : "settings"})
                </span>
                {status.groqSource === "settings" && (
                  <button
                    type="button"
                    onClick={() => setClearTarget("groq")}
                    disabled={saving}
                    aria-label="Remove saved Groq API key"
                    className="min-h-11 sm:min-h-8 px-2 sm:px-1 inline-flex items-center gap-1 text-xs font-medium text-rose-700 hover:text-rose-800 cursor-pointer shrink-0 disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Remove</span>
                  </button>
                )}
              </div>
            )}

            <div className="relative">
              <input
                id="voice-groq-key-input"
                type={showGroqKey ? "text" : "password"}
                value={groqKeyInput}
                onChange={(e) => setGroqKeyInput(e.target.value)}
                autoComplete="off"
                placeholder={
                  status?.groqConnected
                    ? "Paste a new gsk_... key to replace"
                    : "Paste Groq key starting with gsk_..."
                }
                className="w-full rounded-lg border border-neutral-300 bg-white pl-3 pr-12 sm:pr-10 py-2 text-xs font-mono text-neutral-900 placeholder:font-sans placeholder:text-neutral-500 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
              />
              <button
                type="button"
                onClick={() => setShowGroqKey((v) => !v)}
                aria-label={showGroqKey ? "Hide Groq API key" : "Show Groq API key"}
                className="absolute right-0.5 sm:right-1.5 top-1/2 -translate-y-1/2 min-h-11 min-w-11 sm:min-h-8 sm:min-w-8 rounded inline-flex items-center justify-center text-neutral-500 hover:text-neutral-900 cursor-pointer"
              >
                {showGroqKey ? (
                  <EyeOff className="w-3.5 h-3.5" />
                ) : (
                  <Eye className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </div>

          {/* OpenAI Key Panel */}
          <div className="rounded-lg border border-neutral-200 bg-neutral-50/70 p-4 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <label
                  htmlFor="voice-openai-key-input"
                  className="text-sm font-semibold text-neutral-900 block"
                >
                  OpenAI API Key
                </label>
                <p className="text-xs text-neutral-500 mt-0.5">
                  Low-cost model: <code className="font-mono text-neutral-700">{status?.openaiModel || "gpt-4o-mini-transcribe"}</code>
                </p>
              </div>
              {loading ? (
                <span className="text-xs text-neutral-500">Checking...</span>
              ) : status?.openaiConnected ? (
                <span className="inline-flex items-center gap-1 rounded bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-xs font-medium text-[#008069]">
                  <CheckCircle2 className="w-3 h-3" />
                  <span>Connected</span>
                </span>
              ) : (
                <span className="inline-flex items-center rounded bg-neutral-100 border border-neutral-200 px-2 py-0.5 text-xs font-medium text-neutral-600">
                  Not set
                </span>
              )}
            </div>

            {status?.openaiConnected && (
              <div className="flex items-center justify-between gap-2 rounded border border-neutral-200 bg-white px-3 py-2 text-xs">
                <span className="font-mono text-neutral-700 truncate">
                  Saved: {status.openaiMasked} ({status.openaiSource === "env" ? "server file" : "settings"})
                </span>
                {status.openaiSource === "settings" && (
                  <button
                    type="button"
                    onClick={() => setClearTarget("openai")}
                    disabled={saving}
                    aria-label="Remove saved OpenAI API key"
                    className="min-h-11 sm:min-h-8 px-2 sm:px-1 inline-flex items-center gap-1 text-xs font-medium text-rose-700 hover:text-rose-800 cursor-pointer shrink-0 disabled:opacity-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Remove</span>
                  </button>
                )}
              </div>
            )}

            <div className="relative">
              <input
                id="voice-openai-key-input"
                type={showOpenAiKey ? "text" : "password"}
                value={openaiKeyInput}
                onChange={(e) => setOpenaiKeyInput(e.target.value)}
                autoComplete="off"
                placeholder={
                  status?.openaiConnected
                    ? "Paste a new sk-... key to replace"
                    : "Paste OpenAI key starting with sk-..."
                }
                className="w-full rounded-lg border border-neutral-300 bg-white pl-3 pr-12 sm:pr-10 py-2 text-xs font-mono text-neutral-900 placeholder:font-sans placeholder:text-neutral-500 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
              />
              <button
                type="button"
                onClick={() => setShowOpenAiKey((v) => !v)}
                aria-label={showOpenAiKey ? "Hide OpenAI API key" : "Show OpenAI API key"}
                className="absolute right-0.5 sm:right-1.5 top-1/2 -translate-y-1/2 min-h-11 min-w-11 sm:min-h-8 sm:min-w-8 rounded inline-flex items-center justify-center text-neutral-500 hover:text-neutral-900 cursor-pointer"
              >
                {showOpenAiKey ? (
                  <EyeOff className="w-3.5 h-3.5" />
                ) : (
                  <Eye className="w-3.5 h-3.5" />
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Provider Selection + Save */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-t border-neutral-100 pt-4">
          <div className="space-y-1 flex-1 max-w-md">
            <label
              htmlFor="voice-provider-mode"
              className="block text-xs font-semibold text-neutral-700"
            >
              Voice Provider Selection
            </label>
            <select
              id="voice-provider-mode"
              value={providerMode}
              onChange={(e) =>
                setProviderMode(e.target.value as VoiceSttProviderMode)
              }
              className="w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs text-neutral-900 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
            >
              {PROVIDER_MODE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-neutral-500">
              If one provider fails or hits a rate limit, backup failover runs automatically when both keys are saved. Short plain-English notes skip extra AI calls to save tokens.
            </p>
          </div>

          <button
            type="submit"
            disabled={saving || !hasChanges}
            className="cc-press cc-btn cc-btn-primary min-h-11 sm:min-h-9 px-4 py-2 cursor-pointer disabled:opacity-60 shrink-0"
          >
            <Save className="w-3.5 h-3.5" />
            <span>{saving ? "Saving..." : "Save Voice Settings"}</span>
          </button>
        </div>
      </form>

      <ConfirmDialog
        open={clearTarget !== null}
        title={
          clearTarget === "groq"
            ? "Remove saved Groq API key?"
            : "Remove saved OpenAI API key?"
        }
        description="Voice notes will stop using this key immediately unless a fallback key is set on the server."
        confirmLabel="Remove Key"
        destructive
        busy={saving}
        onConfirm={() => {
          if (clearTarget) void handleClearSavedKey(clearTarget);
        }}
        onCancel={() => setClearTarget(null)}
      />
    </section>
  );
}
