"use client";

import React, { useEffect, useState } from "react";
import { X } from "lucide-react";
import {
  ElementErrorState,
  RightDrawerSkeleton,
  WhatsAppLogoIcon,
} from "@cc/ui";
import {
  ORG_TYPES,
  STAGE_OPTIONS,
  formatDateShort,
  formatEnumLabel,
  formatRoleLabel,
  type Contact360Detail,
  type ContactGroupItem,
} from "@/app/dashboard/contacts/types";

function parseTags(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function ContactDetailDrawer({
  drawerContactId,
  drawerDetail,
  setDrawerDetail,
  drawerLoading,
  drawerError,
  savingDrawer,
  groups,
  staffList,
  onClose,
  onRetry,
  onOpenChat,
  onSave,
}: {
  drawerContactId: string;
  drawerDetail: Contact360Detail | null;
  setDrawerDetail: React.Dispatch<React.SetStateAction<Contact360Detail | null>>;
  drawerLoading: boolean;
  drawerError: string;
  savingDrawer: boolean;
  groups: ContactGroupItem[];
  staffList: Array<{ id: string; name: string; role: string }>;
  onClose: () => void;
  onRetry: () => void;
  onOpenChat: (c: {
    phone: string;
    name: string;
    conversationId?: string | null;
  }) => void;
  onSave: (e: React.FormEvent, tagsOverride?: string[]) => Promise<void>;
}) {
  const [tagsDraft, setTagsDraft] = useState<string>("");

  useEffect(() => {
    setTagsDraft(drawerDetail ? drawerDetail.tags.join(", ") : "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawerDetail?.id]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !savingDrawer) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose, savingDrawer]);

  async function handleDrawerSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!drawerDetail) return;
    const parsedTags = parseTags(tagsDraft);
    setDrawerDetail({ ...drawerDetail, tags: parsedTags });
    await onSave(e, parsedTags);
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="contact-drawer-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !savingDrawer) {
          onClose();
        }
      }}
      className="fixed inset-0 z-50 bg-neutral-900/40 backdrop-blur-[2px] cc-backdrop-in flex justify-end"
    >
      <div className="w-full max-w-xl bg-white h-dvh overflow-y-auto shadow-2xl border-l border-neutral-200/80 flex flex-col cc-modal-in">
        <div className="px-4 sm:px-5 py-3.5 sm:py-4 border-b border-neutral-200 flex items-center justify-between gap-2 sticky top-0 bg-white z-10">
          <div className="min-w-0">
            <h2
              id="contact-drawer-title"
              className="font-display text-base sm:text-lg font-bold text-neutral-900 truncate"
            >
              {drawerDetail ? drawerDetail.name : "Customer Profile"}
            </h2>
            {drawerDetail && (
              <p className="font-mono text-xs text-neutral-600">
                {drawerDetail.phone}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {drawerDetail && (
              <button
                type="button"
                onClick={() =>
                  onOpenChat({
                    phone: drawerDetail.phone,
                    name: drawerDetail.name,
                    conversationId: drawerDetail.conversation?.id,
                  })
                }
                className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-0 cursor-pointer"
              >
                <WhatsAppLogoIcon size={13} />
                <span>Open Chat</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg hover:bg-neutral-100 text-neutral-600 cursor-pointer"
              aria-label="Close contact drawer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-4 sm:p-5 space-y-5 sm:space-y-6 flex-1 min-w-0">
          {drawerLoading ? (
            <RightDrawerSkeleton />
          ) : drawerError ? (
            <ElementErrorState
              title="Could not load customer profile"
              message={drawerError}
              onRetry={onRetry}
            />
          ) : drawerDetail ? (
            <>
              <div className="border border-neutral-200 rounded-xl bg-white grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-neutral-200">
                <div className="p-3">
                  <div className="text-xs font-medium text-neutral-600">
                    Total Orders
                  </div>
                  <div className="metric-value text-xl font-semibold text-neutral-900 mt-1">
                    {drawerDetail.totalOrdersCount}
                  </div>
                </div>
                <div className="p-3">
                  <div className="text-xs font-medium text-neutral-600">
                    Order Value
                  </div>
                  <div className="metric-value text-xl font-semibold text-neutral-900 mt-1">
                    ₹{drawerDetail.lifetimeValueInr.toLocaleString("en-IN")}
                  </div>
                </div>
                <div className="p-3">
                  <div className="text-xs font-medium text-neutral-600">
                    Chat Status
                  </div>
                  <div className="text-xs font-semibold text-neutral-900 mt-1.5 truncate">
                    {drawerDetail.conversation
                      ? `${formatEnumLabel(drawerDetail.conversation.status)} (${drawerDetail.conversation.assignedTo})`
                      : "No thread yet"}
                  </div>
                </div>
              </div>

              <form onSubmit={handleDrawerSubmit} className="space-y-4">
                <div className="text-xs font-semibold text-neutral-600">
                  Contact Details
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <label
                      htmlFor="contact-drawer-name"
                      className="block text-xs font-semibold text-neutral-700 mb-1"
                    >
                      Full Name
                    </label>
                    <input
                      id="contact-drawer-name"
                      type="text"
                      required
                      value={drawerDetail.name}
                      onChange={(e) =>
                        setDrawerDetail({
                          ...drawerDetail,
                          name: e.target.value,
                        })
                      }
                      className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 rounded-lg border border-neutral-300 text-sm text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="contact-drawer-email"
                      className="block text-xs font-semibold text-neutral-700 mb-1"
                    >
                      Email
                    </label>
                    <input
                      id="contact-drawer-email"
                      type="email"
                      value={drawerDetail.email}
                      onChange={(e) =>
                        setDrawerDetail({
                          ...drawerDetail,
                          email: e.target.value,
                        })
                      }
                      className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 rounded-lg border border-neutral-300 text-sm text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="contact-drawer-company"
                      className="block text-xs font-semibold text-neutral-700 mb-1"
                    >
                      Company / Organization
                    </label>
                    <input
                      id="contact-drawer-company"
                      type="text"
                      value={drawerDetail.companyName}
                      onChange={(e) =>
                        setDrawerDetail({
                          ...drawerDetail,
                          companyName: e.target.value,
                        })
                      }
                      className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 rounded-lg border border-neutral-300 text-sm text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="contact-drawer-designation"
                      className="block text-xs font-semibold text-neutral-700 mb-1"
                    >
                      Designation
                    </label>
                    <input
                      id="contact-drawer-designation"
                      type="text"
                      value={drawerDetail.designation}
                      onChange={(e) =>
                        setDrawerDetail({
                          ...drawerDetail,
                          designation: e.target.value,
                        })
                      }
                      className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 rounded-lg border border-neutral-300 text-sm text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="contact-drawer-org-type"
                      className="block text-xs font-semibold text-neutral-700 mb-1"
                    >
                      Organization Type
                    </label>
                    <select
                      id="contact-drawer-org-type"
                      value={drawerDetail.organizationType}
                      onChange={(e) =>
                        setDrawerDetail({
                          ...drawerDetail,
                          organizationType: e.target.value,
                        })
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
                      htmlFor="contact-drawer-stage"
                      className="block text-xs font-semibold text-neutral-700 mb-1"
                    >
                      Stage
                    </label>
                    <select
                      id="contact-drawer-stage"
                      value={drawerDetail.stage}
                      onChange={(e) =>
                        setDrawerDetail({
                          ...drawerDetail,
                          stage: e.target.value,
                        })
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
                      htmlFor="contact-drawer-city"
                      className="block text-xs font-semibold text-neutral-700 mb-1"
                    >
                      City
                    </label>
                    <input
                      id="contact-drawer-city"
                      type="text"
                      value={drawerDetail.city}
                      onChange={(e) =>
                        setDrawerDetail({
                          ...drawerDetail,
                          city: e.target.value,
                        })
                      }
                      className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 rounded-lg border border-neutral-300 text-sm text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="contact-drawer-state"
                      className="block text-xs font-semibold text-neutral-700 mb-1"
                    >
                      State
                    </label>
                    <input
                      id="contact-drawer-state"
                      type="text"
                      value={drawerDetail.state}
                      onChange={(e) =>
                        setDrawerDetail({
                          ...drawerDetail,
                          state: e.target.value,
                        })
                      }
                      className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 rounded-lg border border-neutral-300 text-sm text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label
                      htmlFor="contact-drawer-gst"
                      className="block text-xs font-semibold text-neutral-700 mb-1"
                    >
                      GST Number
                    </label>
                    <input
                      id="contact-drawer-gst"
                      type="text"
                      value={drawerDetail.gstNumber}
                      onChange={(e) =>
                        setDrawerDetail({
                          ...drawerDetail,
                          gstNumber: e.target.value.toUpperCase(),
                        })
                      }
                      className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 rounded-lg border border-neutral-300 font-mono text-sm text-neutral-900 uppercase focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
                    />
                  </div>

                  <div className="sm:col-span-2">
                    <label
                      htmlFor="contact-drawer-preferred-staff"
                      className="block text-xs font-semibold text-neutral-700 mb-1"
                    >
                      Preferred Staff Member (Auto-assign to same staff)
                    </label>
                    <select
                      id="contact-drawer-preferred-staff"
                      value={drawerDetail.preferredStaffId || ""}
                      onChange={(e) => {
                        const sid = e.target.value;
                        const st = staffList.find((s) => s.id === sid);
                        setDrawerDetail({
                          ...drawerDetail,
                          preferredStaffId: sid || null,
                          preferredStaffName: st?.name || "",
                        });
                      }}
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
                </div>

                <div>
                  <label
                    htmlFor="contact-drawer-tags"
                    className="block text-xs font-semibold text-neutral-700 mb-1"
                  >
                    Tags (comma separated)
                  </label>
                  <input
                    id="contact-drawer-tags"
                    type="text"
                    value={tagsDraft}
                    onChange={(e) => setTagsDraft(e.target.value)}
                    onBlur={() => {
                      if (drawerDetail) {
                        setDrawerDetail({
                          ...drawerDetail,
                          tags: parseTags(tagsDraft),
                        });
                      }
                    }}
                    placeholder="e.g. Podiums, Bulk Enquiry, Hyderabad"
                    className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 rounded-lg border border-neutral-300 text-sm text-neutral-900 placeholder:text-neutral-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
                  />
                </div>

                {groups.length > 0 && (
                  <div>
                    <div className="block text-xs font-semibold text-neutral-700 mb-1.5">
                      Contact Groups
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {groups.map((g) => {
                        const active = drawerDetail.groups.includes(g.id);
                        return (
                          <button
                            key={g.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() =>
                              setDrawerDetail({
                                ...drawerDetail,
                                groups: active
                                  ? drawerDetail.groups.filter((x) => x !== g.id)
                                  : [...drawerDetail.groups, g.id],
                              })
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
                    htmlFor="contact-drawer-notes"
                    className="block text-xs font-semibold text-neutral-700 mb-1"
                  >
                    Notes
                  </label>
                  <textarea
                    id="contact-drawer-notes"
                    rows={3}
                    value={drawerDetail.notes}
                    onChange={(e) =>
                      setDrawerDetail({
                        ...drawerDetail,
                        notes: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 rounded-lg border border-neutral-300 text-sm text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
                  />
                </div>

                <label
                  htmlFor="contact-drawer-opt-in"
                  className="flex items-center gap-2 min-h-[44px] sm:min-h-0 text-xs font-semibold text-neutral-700 cursor-pointer"
                >
                  <input
                    id="contact-drawer-opt-in"
                    type="checkbox"
                    checked={drawerDetail.optInMarketing}
                    onChange={(e) =>
                      setDrawerDetail({
                        ...drawerDetail,
                        optInMarketing: e.target.checked,
                      })
                    }
                    className="rounded accent-[#008069]"
                  />
                  <span>Subscribed to WhatsApp broadcast templates</span>
                </label>

                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingDrawer}
                    className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-0 cursor-pointer disabled:opacity-60"
                  >
                    <span>{savingDrawer ? "Saving..." : "Save Changes"}</span>
                  </button>
                </div>
              </form>

              <div className="pt-4 border-t border-neutral-200 space-y-2.5">
                <div className="text-xs font-semibold text-neutral-600">
                  Orders ({drawerDetail.orders.length})
                </div>
                {drawerDetail.orders.length === 0 ? (
                  <p className="text-xs text-neutral-600">
                    No orders recorded for this contact yet.
                  </p>
                ) : (
                  <div className="divide-y divide-neutral-200 border-y border-neutral-200">
                    {drawerDetail.orders.map((o) => (
                      <div
                        key={o.id}
                        className="py-3 flex items-center justify-between gap-3 text-xs"
                      >
                        <div>
                          <div className="font-mono font-semibold text-neutral-900">
                            {o.orderNumber}
                          </div>
                          <div className="text-neutral-700 mt-0.5">
                            {o.itemsSummary} (Qty: {o.quantity})
                          </div>
                          <div className="text-[11px] text-neutral-500 mt-0.5">
                            {formatDateShort(o.orderedAt)} • {formatEnumLabel(o.fulfillmentStatus)}
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="font-display text-sm font-bold text-neutral-900 tabular-nums">
                            ₹{o.totalAmountInr.toLocaleString("en-IN")}
                          </div>
                          <div className="text-xs font-semibold text-emerald-700">
                            {formatEnumLabel(o.paymentStatus)}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {drawerDetail.websiteEnquiries.length > 0 && (
                <div className="pt-4 border-t border-neutral-200 space-y-2.5">
                  <div className="text-xs font-semibold text-neutral-600">
                    Website Enquiries ({drawerDetail.websiteEnquiries.length})
                  </div>
                  <div className="divide-y divide-neutral-200 border-y border-neutral-200">
                    {drawerDetail.websiteEnquiries.map((eq) => (
                      <div
                        key={eq.id}
                        className="py-3 text-xs space-y-1"
                      >
                        <div className="flex items-center justify-between font-semibold text-neutral-900">
                          <span>
                            {eq.source.includes(".")
                              ? eq.source
                              : formatEnumLabel(eq.source)}
                          </span>
                          <span className="text-neutral-600 font-medium">
                            {formatDateShort(eq.createdAt)}
                          </span>
                        </div>
                        <p className="text-neutral-700 leading-relaxed">
                          {eq.message}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="text-xs text-neutral-600">
              Select a contact ({drawerContactId}) to view details.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
