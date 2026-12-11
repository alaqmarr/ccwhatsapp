"use client";

import React, { useState } from "react";
import { Plus } from "lucide-react";
import { AccountStatusBadge, formatDateIst } from "@cc/ui";
import type { StaffMemberRecord } from "./dev-types";

const DevAccountsTab = React.memo(function DevAccountsTab({
  devAccounts,
  onAccountCreated,
}: {
  devAccounts: StaffMemberRecord[];
  onAccountCreated: (msg: string) => Promise<void>;
}) {
  const [newDevName, setNewDevName] = useState<string>("");
  const [newDevEmail, setNewDevEmail] = useState<string>("");
  const [newDevPhone, setNewDevPhone] = useState<string>("");
  const [newDevPassword, setNewDevPassword] = useState<string>("");
  const [creatingDev, setCreatingDev] = useState<boolean>(false);
  const [devFormError, setDevFormError] = useState<string>("");

  async function handleCreateDevAccount(e: React.FormEvent) {
    e.preventDefault();
    if (creatingDev) return;
    setDevFormError("");
    setCreatingDev(true);
    try {
      const res = await fetch("/api/staff", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create_dev",
          name: newDevName,
          email: newDevEmail,
          whatsappNumber: newDevPhone,
          password: newDevPassword,
        }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok || !out.ok) {
        setDevFormError(out.error || "Could not create Dev account.");
        return;
      }
      const createdEmail = newDevEmail;
      setNewDevName("");
      setNewDevEmail("");
      setNewDevPhone("");
      setNewDevPassword("");
      await onAccountCreated(
        `Created active DEV account for ${out.created?.name || createdEmail}.`
      );
    } catch {
      setDevFormError("Network error while creating Dev account.");
    } finally {
      setCreatingDev(false);
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      <form
        onSubmit={(e) => void handleCreateDevAccount(e)}
        className="lg:col-span-5 bg-white rounded-lg border border-neutral-200 p-5 space-y-4 text-xs"
      >
        <div>
          <h2 className="text-sm font-semibold text-neutral-900">
            Create Another Dev Account
          </h2>
          <p className="text-neutral-500 mt-0.5 leading-relaxed">
            Only an active DEV can create or manage another DEV. Dev accounts can view every page and step into any chat directly, and are never placed in automatic chat round-robin.
          </p>
        </div>

        {devFormError && (
          <div
            role="alert"
            className="p-3 rounded-md bg-red-50 border border-red-200 text-red-700"
          >
            {devFormError}
          </div>
        )}

        <div>
          <label
            htmlFor="dev-acc-name"
            className="block font-medium text-neutral-700 mb-1"
          >
            Full Name
          </label>
          <input
            id="dev-acc-name"
            type="text"
            required
            value={newDevName}
            onChange={(e) => setNewDevName(e.target.value)}
            placeholder="Developer Name"
            className="w-full rounded-md border border-neutral-300 px-3 py-2 text-neutral-900 placeholder:text-neutral-500 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
          />
        </div>

        <div>
          <label
            htmlFor="dev-acc-email"
            className="block font-medium text-neutral-700 mb-1"
          >
            Email Address
          </label>
          <input
            id="dev-acc-email"
            type="email"
            required
            value={newDevEmail}
            onChange={(e) => setNewDevEmail(e.target.value)}
            placeholder="name@example.com"
            className="w-full rounded-md border border-neutral-300 px-3 py-2 text-neutral-900 placeholder:text-neutral-500 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
          />
        </div>

        <div>
          <label
            htmlFor="dev-acc-phone"
            className="block font-medium text-neutral-700 mb-1"
          >
            WhatsApp Number
          </label>
          <input
            id="dev-acc-phone"
            type="tel"
            required
            value={newDevPhone}
            onChange={(e) => setNewDevPhone(e.target.value)}
            placeholder="+91 98XXXXXXXX"
            className="w-full rounded-md border border-neutral-300 px-3 py-2 font-mono text-neutral-900 placeholder:text-neutral-500 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
          />
        </div>

        <div>
          <label
            htmlFor="dev-acc-password"
            className="block font-medium text-neutral-700 mb-1"
          >
            Password (min 8 characters)
          </label>
          <input
            id="dev-acc-password"
            type="password"
            required
            minLength={8}
            value={newDevPassword}
            onChange={(e) => setNewDevPassword(e.target.value)}
            placeholder="At least 8 characters"
            className="w-full rounded-md border border-neutral-300 px-3 py-2 text-neutral-900 placeholder:text-neutral-500 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30"
          />
        </div>

        <button
          type="submit"
          disabled={creatingDev}
          className="cc-btn w-full min-h-11 sm:min-h-9 py-2.5 bg-neutral-900 hover:bg-neutral-800 text-white font-semibold cursor-pointer disabled:opacity-60"
        >
          <Plus className="w-4 h-4" />
          <span>{creatingDev ? "Creating Dev..." : "Create Dev Account"}</span>
        </button>
      </form>

      <div className="lg:col-span-7 bg-white rounded-lg border border-neutral-200 p-5 space-y-3 text-xs">
        <h2 className="text-sm font-semibold text-neutral-900">
          Existing Dev Accounts ({devAccounts.length})
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[580px]">
            <thead>
              <tr className="border-b border-neutral-200 text-neutral-500">
                <th className="py-2 pr-3 font-medium">Name & Email</th>
                <th className="py-2 px-3 font-medium">WhatsApp</th>
                <th className="py-2 px-3 font-medium">Status</th>
                <th className="py-2 pl-3 text-right font-medium">Created</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-200">
              {devAccounts.map((acc) => (
                <tr key={acc.id}>
                  <td className="py-3 pr-3">
                    <div className="font-semibold text-neutral-900">{acc.name}</div>
                    <div className="text-neutral-500 font-mono">{acc.email}</div>
                  </td>
                  <td className="py-3 px-3 font-mono text-neutral-700">
                    {acc.whatsappNumber}
                  </td>
                  <td className="py-3 px-3">
                    <AccountStatusBadge status={acc.status} />
                  </td>
                  <td className="py-3 pl-3 text-right text-neutral-500">
                    {formatDateIst(acc.createdAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
});

export default DevAccountsTab;
