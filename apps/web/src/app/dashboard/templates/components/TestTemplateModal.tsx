"use client";

import React, { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { ElementErrorState, WhatsAppLogoIcon } from "@cc/ui";
import type { TemplateRecord } from "@/app/dashboard/templates/types";

export const TestTemplateModal = React.memo(function TestTemplateModal({
  testModalTpl,
  sendingTest,
  testSendError,
  onClose,
  onSubmit,
}: {
  testModalTpl: TemplateRecord;
  sendingTest: boolean;
  testSendError: string;
  onClose: () => void;
  onSubmit: (phone: string, e?: React.FormEvent) => Promise<void>;
}) {
  const [testPhone, setTestPhone] = useState("+91 98480 11223");
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);
  const sendingTestRef = useRef(sendingTest);
  onCloseRef.current = onClose;
  sendingTestRef.current = sendingTest;

  useEffect(() => {
    const previouslyFocused =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    closeBtnRef.current?.focus();
    return () => {
      if (previouslyFocused && previouslyFocused.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !sendingTestRef.current) {
        e.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="test-template-modal-title"
      className="fixed inset-0 z-50 bg-neutral-900/45 backdrop-blur-[2px] cc-backdrop-in flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={() => {
        if (!sendingTest) onClose();
      }}
    >
      <form
        onSubmit={(e) => void onSubmit(testPhone, e)}
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-md max-h-[92dvh] overflow-y-auto bg-white rounded-t-2xl sm:rounded-2xl border border-neutral-200/80 p-4 sm:p-5 space-y-4 shadow-2xl text-xs cc-modal-in"
      >
        <div className="flex items-center justify-between">
          <h3
            id="test-template-modal-title"
            className="text-sm font-semibold text-neutral-900 flex items-center gap-2"
          >
            <span className="w-6 h-6 rounded-full bg-[#008069] text-white inline-flex items-center justify-center">
              <WhatsAppLogoIcon size={13} />
            </span>
            <span>Send Test Template Message</span>
          </h3>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onClose}
            aria-label="Close test template modal"
            className="min-h-11 min-w-11 sm:min-h-8 sm:min-w-8 inline-flex items-center justify-center rounded text-neutral-500 hover:text-neutral-700 hover:bg-neutral-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-neutral-600">
          Sends <strong>{testModalTpl.name}</strong> filled with its sample values to check formatting on your phone.
        </p>

        {testSendError && (
          <ElementErrorState
            title="Test message failed"
            message={testSendError}
            onRetry={() => void onSubmit(testPhone)}
            retrying={sendingTest}
            compact
          />
        )}

        <div>
          <label
            htmlFor="test-template-phone"
            className="block font-medium text-neutral-700 mb-1"
          >
            Recipient WhatsApp Number
          </label>
          <input
            id="test-template-phone"
            type="tel"
            required
            value={testPhone}
            onChange={(e) => setTestPhone(e.target.value)}
            placeholder="+91 98480 11223"
            className="w-full rounded-md border border-neutral-300 px-3 py-2 font-mono"
          />
        </div>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8 cursor-pointer"
          >
            <span>Cancel</span>
          </button>
          <button
            type="submit"
            disabled={sendingTest}
            className="cc-btn cc-btn-sm cc-btn-primary min-h-11 sm:min-h-8 cursor-pointer disabled:opacity-50"
          >
            <WhatsAppLogoIcon size={13} />
            <span>{sendingTest ? "Sending..." : "Send Test Now"}</span>
          </button>
        </div>
      </form>
    </div>
  );
});
