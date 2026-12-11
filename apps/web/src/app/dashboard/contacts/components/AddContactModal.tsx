"use client";

import React, { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import {
  INITIAL_ADD_CONTACT_FORM,
  ORG_TYPES,
  STAGE_OPTIONS,
  formatRoleLabel,
  type AddContactFormState,
  type ContactGroupItem,
} from "@/app/dashboard/contacts/types";

export function AddContactModal({
  groups,
  staffList,
  onClose,
  onCreateContact,
}: {
  groups: ContactGroupItem[];
  staffList: Array<{ id: string; name: string; role: string }>;
  onClose: () => void;
  onCreateContact: (
    form: AddContactFormState
  ) => Promise<{ ok: boolean; error?: string }>;
}) {
  const [addForm, setAddForm] = useState<AddContactFormState>(
    INITIAL_ADD_CONTACT_FORM
  );
  const [savingContact, setSavingContact] = useState<boolean>(false);
  const [formError, setFormError] = useState<string>("");
  const escapeStateRef = useRef({ onClose, savingContact });
  escapeStateRef.current = { onClose, savingContact };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !escapeStateRef.current.savingContact) {
        escapeStateRef.current.onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSavingContact(true);
    setFormError("");
    try {
      const result = await onCreateContact(addForm);
      if (!result.ok) {
        setFormError(result.error || "Could not save contact.");
        return;
      }
      onClose();
    } finally {
      setSavingContact(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-contact-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !savingContact) {
          onClose();
        }
      }}
      className="fixed inset-0 z-50 bg-neutral-900/45 backdrop-blur-[2px] cc-backdrop-in flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div className="bg-white rounded-t-2xl sm:rounded-2xl border border-neutral-200/80 w-full sm:max-w-2xl max-h-[92dvh] overflow-y-auto shadow-2xl cc-modal-in">
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-neutral-200 flex items-center justify-between gap-2 sticky top-0 bg-white z-10">
          <div className="min-w-0">
            <h2
              id="add-contact-modal-title"
              className="font-display text-base sm:text-lg font-bold text-neutral-900 truncate"
            >
              Add New WhatsApp Contact
            </h2>
            <p className="text-xs text-neutral-600">
              Saved to Contacts and synced automatically with Chats and Broadcast Queue.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close add contact modal"
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg hover:bg-neutral-100 text-neutral-600 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 sm:p-6 space-y-4">
          {formError && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs font-medium text-red-700">
              {formError}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="add-contact-name"
                className="block text-xs font-semibold text-neutral-700 mb-1"
              >
                Full Name *
              </label>
              <input
                id="add-contact-name"
                type="text"
                required
                value={addForm.name}
                onChange={(e) =>
                  setAddForm({ ...addForm, name: e.target.value })
                }
                placeholder="e.g. Anand Vardhan"
                className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 rounded-lg border border-neutral-300 text-sm text-neutral-900 placeholder:text-neutral-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
              />
            </div>

            <div>
              <label
                htmlFor="add-contact-phone"
                className="block text-xs font-semibold text-neutral-700 mb-1"
              >
                WhatsApp Phone Number *
              </label>
              <input
                id="add-contact-phone"
                type="text"
                required
                value={addForm.phone}
                onChange={(e) =>
                  setAddForm({ ...addForm, phone: e.target.value })
                }
                placeholder="+91 98490 12345"
                className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 rounded-lg border border-neutral-300 font-mono text-sm text-neutral-900 placeholder:text-neutral-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
              />
            </div>

            <div>
              <label
                htmlFor="add-contact-company"
                className="block text-xs font-semibold text-neutral-700 mb-1"
              >
                Company / Institution
              </label>
              <input
                id="add-contact-company"
                type="text"
                value={addForm.companyName}
                onChange={(e) =>
                  setAddForm({ ...addForm, companyName: e.target.value })
                }
                placeholder="e.g. Novotel Convention Centre"
                className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 rounded-lg border border-neutral-300 text-sm text-neutral-900 placeholder:text-neutral-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
              />
            </div>

            <div>
              <label
                htmlFor="add-contact-designation"
                className="block text-xs font-semibold text-neutral-700 mb-1"
              >
                Role / Designation
              </label>
              <input
                id="add-contact-designation"
                type="text"
                value={addForm.designation}
                onChange={(e) =>
                  setAddForm({ ...addForm, designation: e.target.value })
                }
                placeholder="e.g. Procurement Head"
                className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 rounded-lg border border-neutral-300 text-sm text-neutral-900 placeholder:text-neutral-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
              />
            </div>

            <div>
              <label
                htmlFor="add-contact-email"
                className="block text-xs font-semibold text-neutral-700 mb-1"
              >
                Email Address
              </label>
              <input
                id="add-contact-email"
                type="email"
                value={addForm.email}
                onChange={(e) =>
                  setAddForm({ ...addForm, email: e.target.value })
                }
                placeholder="buyer@company.com"
                className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 rounded-lg border border-neutral-300 text-sm text-neutral-900 placeholder:text-neutral-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
              />
            </div>

            <div>
              <label
                htmlFor="add-contact-gst"
                className="block text-xs font-semibold text-neutral-700 mb-1"
              >
                GST Number (Optional)
              </label>
              <input
                id="add-contact-gst"
                type="text"
                value={addForm.gstNumber}
                onChange={(e) =>
                  setAddForm({ ...addForm, gstNumber: e.target.value })
                }
                placeholder="36AAAAA0000A1Z5"
                className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 rounded-lg border border-neutral-300 font-mono text-sm text-neutral-900 placeholder:text-neutral-500 uppercase focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
              />
            </div>

            <div>
              <label
                htmlFor="add-contact-org-type"
                className="block text-xs font-semibold text-neutral-700 mb-1"
              >
                Organization Type
              </label>
              <select
                id="add-contact-org-type"
                value={addForm.organizationType}
                onChange={(e) =>
                  setAddForm({ ...addForm, organizationType: e.target.value })
                }
                className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 rounded-lg border border-neutral-300 text-sm text-neutral-900 bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
              >
                {ORG_TYPES.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="add-contact-stage"
                className="block text-xs font-semibold text-neutral-700 mb-1"
              >
                Lead / Customer Stage
              </label>
              <select
                id="add-contact-stage"
                value={addForm.stage}
                onChange={(e) =>
                  setAddForm({ ...addForm, stage: e.target.value })
                }
                className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 rounded-lg border border-neutral-300 text-sm text-neutral-900 bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
              >
                {STAGE_OPTIONS.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="add-contact-city"
                className="block text-xs font-semibold text-neutral-700 mb-1"
              >
                City
              </label>
              <input
                id="add-contact-city"
                type="text"
                value={addForm.city}
                onChange={(e) =>
                  setAddForm({ ...addForm, city: e.target.value })
                }
                placeholder="Hyderabad"
                className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 rounded-lg border border-neutral-300 text-sm text-neutral-900 placeholder:text-neutral-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
              />
            </div>

            <div>
              <label
                htmlFor="add-contact-state"
                className="block text-xs font-semibold text-neutral-700 mb-1"
              >
                State
              </label>
              <input
                id="add-contact-state"
                type="text"
                value={addForm.state}
                onChange={(e) =>
                  setAddForm({ ...addForm, state: e.target.value })
                }
                placeholder="Telangana"
                className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 rounded-lg border border-neutral-300 text-sm text-neutral-900 placeholder:text-neutral-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="add-contact-tags"
              className="block text-xs font-semibold text-neutral-700 mb-1"
            >
              Tags (comma separated)
            </label>
            <input
              id="add-contact-tags"
              type="text"
              value={addForm.tagsText}
              onChange={(e) =>
                setAddForm({ ...addForm, tagsText: e.target.value })
              }
              placeholder="Podiums, Bulk Enquiry, Hyderabad"
              className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 rounded-lg border border-neutral-300 text-sm text-neutral-900 placeholder:text-neutral-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
            />
          </div>

          {groups.length > 0 && (
            <div>
              <div className="block text-xs font-semibold text-neutral-700 mb-1.5">
                Assign to Contact Groups
              </div>
              <div className="flex flex-wrap gap-2">
                {groups.map((g) => {
                  const active = addForm.groups.includes(g.id);
                  return (
                    <button
                      key={g.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        setAddForm((prev) => ({
                          ...prev,
                          groups: active
                            ? prev.groups.filter((x) => x !== g.id)
                            : [...prev.groups, g.id],
                        }))
                      }
                      className={`cc-btn cc-btn-sm min-h-[44px] sm:min-h-0 border cursor-pointer ${
                        active
                          ? "bg-[#008069] text-white border-[#008069]"
                          : "bg-neutral-50 text-neutral-700 border-neutral-300 hover:bg-neutral-100"
                      }`}
                    >
                      <span>{g.name}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div>
            <label
              htmlFor="add-contact-preferred-staff"
              className="block text-xs font-semibold text-neutral-700 mb-1"
            >
              Preferred Staff Member (Auto-assign to same staff)
            </label>
            <select
              id="add-contact-preferred-staff"
              value={addForm.preferredStaffId}
              onChange={(e) =>
                setAddForm({ ...addForm, preferredStaffId: e.target.value })
              }
              className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 rounded-lg border border-neutral-300 text-sm text-neutral-900 bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
            >
              <option value="">No preference (use normal routing)</option>
              {staffList.map((st) => (
                <option key={st.id} value={st.id}>
                  {st.name} ({formatRoleLabel(st.role)})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="add-contact-notes"
              className="block text-xs font-semibold text-neutral-700 mb-1"
            >
              Internal Notes
            </label>
            <textarea
              id="add-contact-notes"
              rows={2}
              value={addForm.notes}
              onChange={(e) =>
                setAddForm({ ...addForm, notes: e.target.value })
              }
              placeholder="Product preferences, custom sizes, or delivery notes..."
              className="w-full px-3 py-2 rounded-lg border border-neutral-300 text-sm text-neutral-900 placeholder:text-neutral-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
            />
          </div>

          <label
            htmlFor="add-contact-opt-in"
            className="flex items-center gap-2 min-h-[44px] sm:min-h-0 text-xs font-medium text-neutral-700 cursor-pointer"
          >
            <input
              id="add-contact-opt-in"
              type="checkbox"
              checked={addForm.optInMarketing}
              onChange={(e) =>
                setAddForm({ ...addForm, optInMarketing: e.target.checked })
              }
              className="rounded accent-[#008069]"
            />
            <span>
              Opted in to receive WhatsApp broadcast &amp; promotional templates
            </span>
          </label>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-neutral-200">
            <button
              type="button"
              onClick={onClose}
              className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-0 cursor-pointer"
            >
              <span>Cancel</span>
            </button>
            <button
              type="submit"
              disabled={savingContact}
              className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-0 cursor-pointer disabled:opacity-60"
            >
              <span>{savingContact ? "Saving..." : "Save Contact"}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
