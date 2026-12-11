"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, KeyRound, Mail, ShieldCheck, UserCircle2 } from "lucide-react";

interface Profile {
  name: string;
  email: string;
  whatsappNumber: string;
  department: string;
  role: string;
}

type Step = "IDLE" | "ENTER_EMAIL" | "ENTER_CODES" | "DONE";

const inputCls =
  "w-full rounded-lg border border-neutral-300 bg-white px-3 py-2 text-sm text-neutral-900 placeholder:text-neutral-500 focus:outline-none focus:border-[#008069] focus-visible:ring-2 focus-visible:ring-[#008069]/30";

function formatProfileRole(role: string): string {
  switch (role) {
    case "SUPERADMIN":
      return "Super Admin";
    case "ADMIN":
      return "Admin";
    case "MANAGER":
      return "Manager";
    case "STAFF":
      return "Staff";
    case "DEV":
      return "Developer";
    default:
      return role;
  }
}

function maskEmail(e: string): string {
  const [name, domain] = e.split("@");
  if (!domain) return e;
  return `${name.slice(0, 2)}${"*".repeat(Math.max(1, name.length - 2))}@${domain}`;
}

const OtpExpiryCountdown = React.memo(function OtpExpiryCountdown({
  expiresAt,
  onExpire,
}: {
  expiresAt: number;
  onExpire: () => void;
}) {
  const [secondsLeft, setSecondsLeft] = useState(() =>
    expiresAt ? Math.max(0, Math.floor((expiresAt - Date.now()) / 1000)) : 0
  );
  const onExpireRef = useRef(onExpire);
  onExpireRef.current = onExpire;

  useEffect(() => {
    if (!expiresAt) return;
    let expiredNotified = false;
    const computeRemaining = () =>
      Math.max(0, Math.floor((expiresAt - Date.now()) / 1000));
    const initial = computeRemaining();
    setSecondsLeft(initial);
    if (initial <= 0) {
      expiredNotified = true;
      onExpireRef.current();
      return;
    }
    const timer = window.setInterval(() => {
      const rem = computeRemaining();
      setSecondsLeft(rem);
      if (rem <= 0) {
        window.clearInterval(timer);
        if (!expiredNotified) {
          expiredNotified = true;
          onExpireRef.current();
        }
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [expiresAt]);

  const mm = String(Math.floor(secondsLeft / 60)).padStart(2, "0");
  const ss = String(secondsLeft % 60).padStart(2, "0");
  return (
    <strong className="tabular-nums">
      {mm}:{ss}
    </strong>
  );
});

export function ProfileClient({ initial }: { initial: Profile }) {
  const router = useRouter();
  const [profile, setProfile] = useState<Profile>(initial);
  const [form, setForm] = useState({
    name: initial.name,
    whatsappNumber: initial.whatsappNumber,
    department: initial.department,
  });
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const [step, setStep] = useState<Step>("IDLE");
  const [newEmail, setNewEmail] = useState("");
  const [requestId, setRequestId] = useState("");
  const [sentTo, setSentTo] = useState<{ oldEmail: string; newEmail: string } | null>(null);
  const [oldOtp, setOldOtp] = useState("");
  const [newOtp, setNewOtp] = useState("");
  const [expiresAt, setExpiresAt] = useState<number>(0);
  const [otpExpired, setOtpExpired] = useState(false);
  const [busy, setBusy] = useState(false);
  const [emailErr, setEmailErr] = useState("");
  const [emailInfo, setEmailInfo] = useState("");

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [pwSaving, setPwSaving] = useState(false);
  const [pwMsg, setPwMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const handleOtpExpire = useCallback(() => {
    setOtpExpired(true);
  }, []);

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSaveMsg(null);
    try {
      const res = await fetch("/api/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) throw new Error(data?.error || "Could not save.");
      setProfile((p) => ({
        ...p,
        name: form.name.trim(),
        whatsappNumber: form.whatsappNumber.trim(),
        department: form.department.trim(),
      }));
      setSaveMsg({ ok: true, text: "Profile saved." });
      router.refresh();
    } catch (err) {
      setSaveMsg({ ok: false, text: (err as Error).message });
    } finally {
      setSaving(false);
    }
  }

  async function sendCodes(e?: React.FormEvent) {
    e?.preventDefault();
    setBusy(true);
    setEmailErr("");
    setEmailInfo("");
    try {
      const res = await fetch("/api/profile/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "request", newEmail }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) throw new Error(data?.error || "Could not send codes.");
      setRequestId(data.requestId);
      setSentTo({ oldEmail: data.oldEmail, newEmail: data.newEmail });
      setExpiresAt(new Date(data.expiresAt).getTime());
      setOtpExpired(false);
      setOldOtp("");
      setNewOtp("");
      setStep("ENTER_CODES");
      if (!data.delivered) {
        setEmailInfo(
          data.devPreviewOldCode
            ? `Email is not set up on this server. Test codes: current email ${data.devPreviewOldCode}, new email ${data.devPreviewNewCode}.`
            : "We could not deliver one of the emails. Check the addresses and use Resend codes, or ask an administrator to check email settings."
        );
      }
    } catch (err) {
      setEmailErr((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function verifyCodes(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setEmailErr("");
    try {
      const res = await fetch("/api/profile/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "verify", requestId, oldOtp, newOtp }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) throw new Error(data?.error || "Verification failed.");
      setProfile((p) => ({ ...p, email: data.email }));
      setStep("DONE");
      router.refresh();
    } catch (err) {
      setEmailErr((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function savePassword(e: React.FormEvent) {
    e.preventDefault();
    setPwMsg(null);
    if (newPassword.length < 8) {
      setPwMsg({ ok: false, text: "New password must be at least 8 characters long." });
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwMsg({ ok: false, text: "New passwords do not match." });
      return;
    }
    setPwSaving(true);
    try {
      const res = await fetch("/api/profile/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || "Could not update password.");
      }
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPwMsg({ ok: true, text: "Password updated successfully." });
    } catch (err) {
      setPwMsg({ ok: false, text: (err as Error).message });
    } finally {
      setPwSaving(false);
    }
  }

  return (
    <div className="w-full px-4 sm:px-6 py-5 space-y-5">
      <div className="border-b border-neutral-200 pb-4">
        <h1 className="font-display text-xl md:text-2xl font-bold text-neutral-900 flex items-center gap-2">
          <UserCircle2 className="w-6 h-6 text-[#008069]" /> My profile
        </h1>
        <p className="text-xs text-neutral-600 mt-0.5">Update your details and change the email you sign in with.</p>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5 items-start">
      {/* Details */}
      <form onSubmit={saveProfile} className="rounded-xl bg-white border border-neutral-200 shadow-2xs p-4 md:p-5 space-y-4">
        <h2 className="text-sm font-semibold text-neutral-900">Your details</h2>
        <div className="grid md:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label htmlFor="profile-full-name" className="block text-xs font-medium text-neutral-700">
              Full name
            </label>
            <input
              id="profile-full-name"
              autoComplete="name"
              className={inputCls}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="profile-whatsapp-number" className="block text-xs font-medium text-neutral-700">
              WhatsApp number
            </label>
            <input
              id="profile-whatsapp-number"
              type="tel"
              autoComplete="tel"
              className={inputCls}
              value={form.whatsappNumber}
              onChange={(e) => setForm({ ...form, whatsappNumber: e.target.value })}
              placeholder="+91 98480 22102"
            />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="profile-department" className="block text-xs font-medium text-neutral-700">
              Department
            </label>
            <input
              id="profile-department"
              className={inputCls}
              value={form.department}
              onChange={(e) => setForm({ ...form, department: e.target.value })}
            />
          </div>
          <div className="space-y-1.5 text-xs font-medium text-neutral-700">
            <span>Role</span>
            <div className="px-3 py-2 rounded-lg bg-neutral-50 border border-neutral-200 text-sm text-neutral-700">
              {formatProfileRole(profile.role)}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="submit"
            disabled={saving}
            className="cc-btn cc-btn-primary min-h-11 sm:min-h-9 cursor-pointer disabled:opacity-50"
          >
            {saving ? "Saving..." : "Save changes"}
          </button>
          {saveMsg && (
            <span
              role={saveMsg.ok ? "status" : "alert"}
              aria-live="polite"
              className={`text-xs font-medium ${saveMsg.ok ? "text-emerald-700" : "text-rose-700"}`}
            >
              {saveMsg.text}
            </span>
          )}
        </div>
      </form>

      {/* Email change */}
      <section className="rounded-xl bg-white border border-neutral-200 shadow-2xs p-4 md:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-neutral-900 flex items-center gap-2">
            <Mail className="w-4 h-4 text-[#008069]" /> Login email
          </h2>
          <span className="text-sm font-mono text-neutral-700">{profile.email}</span>
        </div>

        {step === "IDLE" && (
          <div className="space-y-2">
            <p className="text-xs text-neutral-600">
              To change your email we send a 6-digit code to your <strong>current</strong> email and another to the{" "}
              <strong>new</strong> email. You need both codes, so nobody can change it without access to both inboxes.
            </p>
            <button
              type="button"
              onClick={() => {
                setStep("ENTER_EMAIL");
                setEmailErr("");
              }}
              className="cc-btn cc-btn-secondary min-h-11 sm:min-h-9 cursor-pointer"
            >
              Change email
            </button>
          </div>
        )}

        {step === "ENTER_EMAIL" && (
          <form onSubmit={sendCodes} className="space-y-3">
            <div className="space-y-1">
              <label htmlFor="profile-new-email" className="text-xs font-medium text-neutral-700 block">
                New email address
              </label>
              <input
                id="profile-new-email"
                type="email"
                required
                autoFocus
                autoComplete="email"
                className={inputCls}
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                placeholder="you@classicconcepts.in"
              />
            </div>
            <div className="flex items-center gap-2">
              <button
                type="submit"
                disabled={busy || !newEmail.trim()}
                className="cc-btn cc-btn-primary min-h-11 sm:min-h-9 disabled:opacity-50 cursor-pointer"
              >
                {busy ? "Sending..." : "Send codes to both emails"}
              </button>
              <button
                type="button"
                onClick={() => setStep("IDLE")}
                className="cc-btn cc-btn-secondary min-h-11 sm:min-h-9 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {step === "ENTER_CODES" && sentTo && (
          <form onSubmit={verifyCodes} className="space-y-3">
            <div className="rounded-lg bg-sky-50 border border-sky-200 px-3 py-2 text-xs text-sky-900 flex gap-2">
              <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                We sent a code to <strong>{maskEmail(sentTo.oldEmail)}</strong> (current) and another to{" "}
                <strong>{sentTo.newEmail}</strong> (new). They expire in{" "}
                <OtpExpiryCountdown expiresAt={expiresAt} onExpire={handleOtpExpire} />
                .
              </span>
            </div>
            <div className="grid md:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label htmlFor="profile-old-otp" className="block text-xs font-medium text-neutral-700">
                  Code from your current email
                </label>
                <input
                  id="profile-old-otp"
                  className={`${inputCls} tracking-[0.3em] text-center font-mono`}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={oldOtp}
                  onChange={(e) => setOldOtp(e.target.value.replace(/\D/g, ""))}
                  placeholder="000000"
                />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="profile-new-otp" className="block text-xs font-medium text-neutral-700">
                  Code from your new email
                </label>
                <input
                  id="profile-new-otp"
                  className={`${inputCls} tracking-[0.3em] text-center font-mono`}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={newOtp}
                  onChange={(e) => setNewOtp(e.target.value.replace(/\D/g, ""))}
                  placeholder="000000"
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                disabled={busy || oldOtp.length !== 6 || newOtp.length !== 6 || otpExpired}
                className="cc-btn cc-btn-primary min-h-11 sm:min-h-9 disabled:opacity-50 cursor-pointer"
              >
                {busy ? "Checking..." : "Verify and change email"}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void sendCodes()}
                className="cc-btn cc-btn-secondary min-h-11 sm:min-h-9 cursor-pointer disabled:opacity-50"
              >
                Resend codes
              </button>
              <button
                type="button"
                onClick={() => {
                  setStep("IDLE");
                  setEmailErr("");
                  setEmailInfo("");
                }}
                className="cc-btn cc-btn-secondary min-h-11 sm:min-h-9 cursor-pointer"
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        {step === "DONE" && (
          <div
            role="status"
            aria-live="polite"
            className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-3 text-sm text-emerald-900 flex gap-2"
          >
            <CheckCircle2 className="w-5 h-5 shrink-0" />
            <span>
              Done. Your login email is now <strong>{profile.email}</strong>. Use it the next time you sign in. Other devices
              were signed out, and both emails got a notice.
            </span>
          </div>
        )}

        {emailInfo && (
          <p role="status" aria-live="polite" className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
            {emailInfo}
          </p>
        )}
        {emailErr && (
          <p role="alert" className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
            {emailErr}
          </p>
        )}
      </section>

      <form onSubmit={savePassword} className="rounded-xl bg-white border border-neutral-200 shadow-2xs p-4 md:p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-neutral-900 flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-[#008069]" /> Change password
            </h2>
            <p className="text-xs text-neutral-600">Use at least 8 characters with your current password to confirm.</p>
          </div>
        </div>
        <div className="space-y-3">
          <div className="space-y-1">
            <label htmlFor="profile-current-password" className="block text-xs font-medium text-neutral-700">
              Current password
            </label>
            <input
              id="profile-current-password"
              type="password"
              autoComplete="current-password"
              required
              className={inputCls}
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
            />
          </div>
          <div className="grid sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label htmlFor="profile-new-password" className="block text-xs font-medium text-neutral-700">
                New password
              </label>
              <input
                id="profile-new-password"
                type="password"
                autoComplete="new-password"
                required
                minLength={8}
                className={inputCls}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="profile-confirm-password" className="block text-xs font-medium text-neutral-700">
                Confirm new password
              </label>
              <input
                id="profile-confirm-password"
                type="password"
                autoComplete="new-password"
                required
                minLength={8}
                className={inputCls}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
              />
            </div>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="submit"
            disabled={pwSaving}
            className="cc-btn bg-neutral-900 hover:bg-neutral-800 text-white min-h-11 sm:min-h-9 disabled:opacity-50 cursor-pointer"
          >
            {pwSaving ? "Updating..." : "Update password"}
          </button>
          {pwMsg && (
            <span
              role={pwMsg.ok ? "status" : "alert"}
              aria-live="polite"
              className={`text-xs ${pwMsg.ok ? "text-emerald-700" : "text-rose-700"}`}
            >
              {pwMsg.text}
            </span>
          )}
        </div>
      </form>
      </div>
    </div>
  );
}
