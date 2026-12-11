"use client";

import React, { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { UserCheck, X } from "lucide-react";
import {
  formatRoleLabel,
  type ContactGroupItem,
} from "@/app/dashboard/contacts/types";
import {
  inspectCsvStaffValues,
  suggestStaffFromFileName,
} from "@/lib/contacts/csv-core";

export function CsvImportModal({
  groups,
  staffList,
  onClose,
  onBulkImport,
}: {
  groups: ContactGroupItem[];
  staffList: Array<{ id: string; name: string; role: string; email?: string }>;
  onClose: () => void;
  onBulkImport: (input: {
    csvText: string;
    groupId: string;
    defaultTag: string;
    sourceLabel: string;
    defaultPreferredStaffId?: string;
    preferredStaffMode?: "fallback" | "override";
    staffMappings?: Record<string, string>;
  }) => Promise<{ ok: boolean; error?: string }>;
}) {
  const [csvText, setCsvText] = useState<string>("");
  const [importGroupId, setImportGroupId] = useState<string>("");
  const [importDefaultTag, setImportDefaultTag] = useState<string>("");
  const [importSourceLabel, setImportSourceLabel] = useState<string>(
    "CSV / Sheet Upload"
  );
  const [preferredStaffId, setPreferredStaffId] = useState<string>("");
  const [staffSelectionManuallyChanged, setStaffSelectionManuallyChanged] =
    useState<boolean>(false);
  const [suggestedFromFile, setSuggestedFromFile] = useState<boolean>(false);
  const [preferredStaffMode, setPreferredStaffMode] = useState<
    "fallback" | "override"
  >("fallback");
  const [staffMappings, setStaffMappings] = useState<Record<string, string>>({});
  const [importing, setImporting] = useState<boolean>(false);
  const [importError, setImportError] = useState<string>("");
  const deferredCsvText = useDeferredValue(csvText);
  const fileReaderRef = useRef<FileReader | null>(null);
  const escapeStateRef = useRef({ onClose, importing });
  escapeStateRef.current = { onClose, importing };

  const staffInspection = useMemo(
    () => inspectCsvStaffValues(deferredCsvText, staffList),
    [deferredCsvText, staffList]
  );

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !escapeStateRef.current.importing) {
        escapeStateRef.current.onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      if (fileReaderRef.current && fileReaderRef.current.readyState === FileReader.LOADING) {
        fileReaderRef.current.abort();
      }
      fileReaderRef.current = null;
    };
  }, []);

  function handleCsvFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportSourceLabel(`CSV File: ${file.name}`);

    if (!staffSelectionManuallyChanged) {
      const guessed = suggestStaffFromFileName(file.name, staffList);
      if (guessed) {
        setPreferredStaffId(guessed.id);
        setSuggestedFromFile(true);
      }
    }

    if (fileReaderRef.current && fileReaderRef.current.readyState === FileReader.LOADING) {
      fileReaderRef.current.abort();
    }
    const reader = new FileReader();
    fileReaderRef.current = reader;
    reader.onload = () => {
      if (fileReaderRef.current === reader) {
        setCsvText(String(reader.result || ""));
        fileReaderRef.current = null;
      }
    };
    reader.onerror = () => {
      if (fileReaderRef.current === reader) fileReaderRef.current = null;
    };
    reader.readAsText(file);
  }

  function handleDownloadSampleCsv() {
    const sample = [
      "Name,Phone,Company,Email,City,State,GST,Organization Type,Stage,Preferred Staff,Tags,Notes",
      '"Rajesh Sharma","+919849011223","Taj Deccan Banquets","rajesh@tajbanquets.in","Hyderabad","Telangana","36AABCT1234F1Z5","Hospitality","QUALIFIED","Priya","Podiums|Banquet","Needs 4 clear acrylic podiums"',
      '"Dr. Meenakshi Rao","9848122334","Osmania Auditorium","registrar@uni.edu.in","Secunderabad","Telangana","","Educational","NEW_LEAD","Rahul","Auditorium|Mementos","Enquired about motorized lectern"',
    ].join("\n");
    const blob = new Blob([sample], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "classic_concepts_contacts_template.csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setImporting(true);
    setImportError("");
    try {
      const cleanedMappings: Record<string, string> = {};
      for (const [k, v] of Object.entries(staffMappings)) {
        if (k.trim() && v.trim()) cleanedMappings[k] = v.trim();
      }
      const result = await onBulkImport({
        csvText,
        groupId: importGroupId,
        defaultTag: importDefaultTag,
        sourceLabel: importSourceLabel,
        defaultPreferredStaffId: preferredStaffId || undefined,
        preferredStaffMode: preferredStaffId ? preferredStaffMode : "fallback",
        staffMappings:
          Object.keys(cleanedMappings).length > 0 ? cleanedMappings : undefined,
      });
      if (!result.ok) {
        setImportError(result.error || "Import failed.");
        return;
      }
      onClose();
    } finally {
      setImporting(false);
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="csv-import-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !importing) {
          onClose();
        }
      }}
      className="fixed inset-0 z-50 bg-neutral-900/45 backdrop-blur-[2px] cc-backdrop-in flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div className="bg-white rounded-t-2xl sm:rounded-2xl border border-neutral-200/80 w-full sm:max-w-2xl max-h-[92dvh] overflow-y-auto shadow-2xl cc-modal-in">
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-neutral-200 flex items-center justify-between gap-2 sticky top-0 bg-white z-10">
          <div className="min-w-0">
            <h2
              id="csv-import-modal-title"
              className="font-display text-base sm:text-lg font-bold text-neutral-900"
            >
              Bulk Import Contacts (CSV or Copy-Paste from Excel)
            </h2>
            <p className="text-xs text-neutral-600">
              Supports standard exports and previous customer sheets (Customer Name, Number, Manage By / Emp Name, Location, Requirment, Lead Source, Call Status, Cust Voice). Choose Preferred Staff below if staff names in the sheet are missing or incomplete.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close bulk import modal"
            className="min-h-[44px] min-w-[44px] inline-flex items-center justify-center rounded-lg hover:bg-neutral-100 text-neutral-600 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 sm:p-6 space-y-4">
          {importError && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs font-medium text-red-700">
              {importError}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-neutral-50 border border-neutral-200">
            <div className="text-xs text-neutral-600">
              Upload a <code>.csv</code> file or download the sample sheet format first.
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <a
                href="/downloads/Classic-Concepts-Staff-Import-Export-Guide.pdf"
                target="_blank"
                rel="noreferrer"
                className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-0 text-[#008069]"
              >
                Staff Guide (PDF)
              </a>
              <button
                type="button"
                onClick={handleDownloadSampleCsv}
                className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-0 cursor-pointer"
              >
                Download Sample CSV
              </button>
              <label className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-0 cursor-pointer focus-within:ring-2 focus-within:ring-[#008069] focus-within:ring-offset-1">
                Choose CSV File
                <input
                  type="file"
                  accept=".csv,.txt,.tsv"
                  onChange={handleCsvFileUpload}
                  className="sr-only"
                />
              </label>
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-neutral-50 border border-neutral-200 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="csv-import-preferred-staff"
                className="flex items-center gap-1.5 text-xs font-semibold text-neutral-800"
              >
                <UserCheck className="w-3.5 h-3.5 text-[#008069]" />
                <span>Preferred Staff for Imported Contacts (Auto-assign to same staff)</span>
              </label>
              {suggestedFromFile && preferredStaffId && (
                <span className="text-[11px] font-medium text-[#008069] bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md">
                  Pre-selected from file name
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <select
                  id="csv-import-preferred-staff"
                  value={preferredStaffId}
                  onChange={(e) => {
                    setPreferredStaffId(e.target.value);
                    setStaffSelectionManuallyChanged(true);
                    setSuggestedFromFile(false);
                  }}
                  aria-label="Preferred Staff for Imported Contacts"
                  className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 rounded-lg border border-neutral-300 text-xs bg-white text-neutral-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
                >
                  <option value="">No default staff (match CSV column only)</option>
                  {staffList.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.name} ({formatRoleLabel(st.role)})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <select
                  value={preferredStaffMode}
                  disabled={!preferredStaffId}
                  onChange={(e) =>
                    setPreferredStaffMode(
                      e.target.value === "override" ? "override" : "fallback"
                    )
                  }
                  aria-label="Preferred Staff Application Mode"
                  className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 rounded-lg border border-neutral-300 text-xs bg-white text-neutral-900 disabled:bg-neutral-100 disabled:text-neutral-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
                >
                  <option value="fallback">
                    Fill blank / unmatched rows (keep matched CSV staff)
                  </option>
                  <option value="override">
                    Assign this staff to ALL rows in this CSV
                  </option>
                </select>
              </div>
            </div>

            {staffInspection.totalDataRows > 0 && (
              <div className="text-[11px] text-neutral-600 flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 border-t border-neutral-200/80">
                <span>
                  Checked <strong>{staffInspection.totalDataRows}</strong> rows
                </span>
                <span>
                  Matched staff in CSV: <strong>{staffInspection.matchedRows}</strong>
                </span>
                <span>
                  Missing / blank staff:{" "}
                  <strong>{staffInspection.blankStaffRows}</strong>
                </span>
                {staffInspection.unmatchedGroups.length > 0 && (
                  <span className="text-amber-700 font-medium">
                    Unrecognized staff names:{" "}
                    {staffInspection.unmatchedGroups.length}
                  </span>
                )}
              </div>
            )}

            {preferredStaffMode === "fallback" &&
              staffInspection.unmatchedGroups.length > 0 && (
                <div className="space-y-2 pt-2 border-t border-neutral-200">
                  <div className="text-[11px] font-semibold text-neutral-700">
                    Map unrecognized staff names from CSV (optional):
                  </div>
                  <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
                    {staffInspection.unmatchedGroups.slice(0, 12).map((item) => (
                      <div
                        key={item.rawName}
                        className="flex flex-wrap items-center justify-between gap-2 bg-white border border-neutral-200 rounded-lg px-2.5 py-1.5"
                      >
                        <span className="text-xs text-neutral-800 truncate max-w-[220px]">
                          <strong>{item.rawName}</strong>{" "}
                          <span className="text-neutral-600">
                            ({item.rowCount}{" "}
                            {item.rowCount === 1 ? "row" : "rows"})
                          </span>
                        </span>
                        <select
                          aria-label={`Map staff member ${item.rawName}`}
                          value={staffMappings[item.rawName] || ""}
                          onChange={(e) =>
                            setStaffMappings((prev) => ({
                              ...prev,
                              [item.rawName]: e.target.value,
                            }))
                          }
                          className="min-h-[44px] sm:min-h-0 px-2 py-1 rounded-md border border-neutral-300 text-xs bg-white text-neutral-800 min-w-[180px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
                        >
                          <option value="">
                            {preferredStaffId
                              ? "Use default staff above"
                              : "Leave unmatched"}
                          </option>
                          {staffList.map((st) => (
                            <option key={st.id} value={st.id}>
                              {st.name} ({formatRoleLabel(st.role)})
                            </option>
                          ))}
                        </select>
                      </div>
                    ))}
                  </div>
                </div>
              )}
          </div>

          <div>
            <label
              htmlFor="csv-import-textarea"
              className="block text-xs font-semibold text-neutral-700 mb-1"
            >
              Paste CSV or Excel Rows (Name, Phone, Company, Email, City, Preferred Staff, Tags...)
            </label>
            <textarea
              id="csv-import-textarea"
              rows={7}
              required
              value={csvText}
              onChange={(e) => setCsvText(e.target.value)}
              placeholder={`Name,Phone,Company,Email,City,Preferred Staff,Tags\nRajesh Sharma,9849011223,Taj Banquets,rajesh@taj.in,Hyderabad,Priya,Podiums`}
              className="w-full px-3 py-2 rounded-lg border border-neutral-300 font-mono text-xs text-neutral-900 placeholder:text-neutral-500 leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="csv-import-group"
                className="block text-xs font-semibold text-neutral-700 mb-1"
              >
                Add Imported Contacts to Group (Optional)
              </label>
              <select
                id="csv-import-group"
                value={importGroupId}
                onChange={(e) => setImportGroupId(e.target.value)}
                className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 rounded-lg border border-neutral-300 text-xs text-neutral-900 bg-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
              >
                <option value="">No specific group</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="csv-import-default-tag"
                className="block text-xs font-semibold text-neutral-700 mb-1"
              >
                Apply Tag to All Imported Rows (Optional)
              </label>
              <input
                id="csv-import-default-tag"
                type="text"
                value={importDefaultTag}
                onChange={(e) => setImportDefaultTag(e.target.value)}
                placeholder="e.g. Expo2026"
                className="w-full min-h-[44px] sm:min-h-0 px-3 py-2 rounded-lg border border-neutral-300 text-xs text-neutral-900 placeholder:text-neutral-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#008069]"
              />
            </div>
          </div>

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
              disabled={importing}
              className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-0 cursor-pointer disabled:opacity-60"
            >
              <span>{importing ? "Importing Contacts..." : "Import Contacts"}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
