"use client";

import React, { useCallback, useState } from "react";
import { useUrlParamState } from "@/lib/url-state";
import dynamic from "next/dynamic";
import {
  BookOpen,
  ChevronDown,
  Contact2,
  Download,
  RefreshCw,
  SlidersHorizontal,
  Upload,
  UserPlus,
} from "lucide-react";
import { ElementErrorState } from "@cc/ui";
import type { ContactsPayload } from "./types";
import { useContactsWorkspace } from "./hooks/useContactsWorkspace";
import { ContactsKpiRow } from "./components/ContactsKpiRow";
import { ContactFiltersBar } from "./components/ContactFiltersBar";
import { VirtualizedContactList } from "./components/VirtualizedContactList";
import { ContactGroupsSidebar } from "./components/GroupsModal";

const AddContactModal = dynamic(
  () =>
    import("./components/AddContactModal").then((m) => m.AddContactModal),
  { ssr: false }
);

const CsvImportModal = dynamic(
  () => import("./components/CsvImportModal").then((m) => m.CsvImportModal),
  { ssr: false }
);

const GroupsModal = dynamic(
  () => import("./components/GroupsModal").then((m) => m.GroupsModal),
  { ssr: false }
);

const ContactDetailDrawer = dynamic(
  () =>
    import("./components/ContactDetailDrawer").then(
      (m) => m.ContactDetailDrawer
    ),
  { ssr: false }
);

export function ContactsClient({
  initialData,
}: {
  initialData?: ContactsPayload;
}) {
  const ws = useContactsWorkspace(initialData);

  const [showAddModal, setShowAddModal] = useState<boolean>(false);
  const [showImportModal, setShowImportModal] = useState<boolean>(false);
  const [showBroadcastListModal, setShowBroadcastListModal] =
    useState<boolean>(false);
  const [showMobileFilters, setShowMobileFilters] = useState<boolean>(false);

  const activeContactsModal: string | null = showAddModal
    ? "add"
    : showImportModal
    ? "import"
    : showBroadcastListModal
    ? "groups"
    : showMobileFilters
    ? "filters"
    : null;

  const restoreContactsModal = useCallback((next: string | null) => {
    setShowAddModal(next === "add");
    setShowImportModal(next === "import");
    setShowBroadcastListModal(next === "groups");
    setShowMobileFilters(next === "filters");
  }, []);

  useUrlParamState("modal", activeContactsModal, restoreContactsModal, {
    mode: "push",
    closeMode: "replace",
    skipInitialSync: true,
  });

  const activeSidebarFiltersCount = [
    ws.optInFilter !== "ALL",
    ws.groupFilter !== "ALL",
    ws.tagFilter !== "ALL",
    ws.stageFilter === "BUYERS_ALL",
  ].filter(Boolean).length;

  return (
    <div className="w-full px-3.5 sm:px-6 py-4 sm:py-5 space-y-4 sm:space-y-5 bg-neutral-50 text-neutral-900">
      {ws.toast && (
        <div
          role="status"
          aria-live="polite"
          className="cc-toast-in fixed bottom-5 left-1/2 -translate-x-1/2 z-[60] max-w-md px-4 py-2.5 rounded-xl bg-neutral-900 text-white text-xs font-medium shadow-xl text-center [overflow-wrap:anywhere]"
        >
          {ws.toast}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-neutral-200 pb-4">
        <div>
          <h1 className="font-display text-2xl font-semibold tracking-tight text-neutral-900 flex items-center gap-2.5">
            <Contact2 className="w-6 h-6 text-[#008069] shrink-0" />
            <span>Contacts</span>
          </h1>
          <p className="text-[13.5px] leading-relaxed text-neutral-600 mt-1">
            All your WhatsApp customers, orders, and website enquiries in one place.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <a
            href="/downloads/Classic-Concepts-Staff-Import-Export-Guide.pdf"
            target="_blank"
            rel="noreferrer"
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-0"
          >
            <BookOpen className="w-3.5 h-3.5 text-[#008069]" />
            <span>Import/Export Guide (PDF)</span>
          </a>

          <button
            type="button"
            onClick={() => void ws.handleSyncSources()}
            disabled={ws.syncingSources}
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-0 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 text-[#008069] ${
                ws.syncingSources ? "animate-spin" : ""
              }`}
            />
            <span>
              {ws.syncingSources ? "Syncing..." : "Sync Chats & Website"}
            </span>
          </button>

          <button
            type="button"
            onClick={ws.handleExportCsv}
            disabled={!ws.data || ws.data.contacts.length === 0}
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-0 cursor-pointer disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            <span>
              {ws.selectedIds.length > 0
                ? `Export (${ws.selectedIds.length})`
                : "Export CSV"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setShowImportModal(true)}
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-[44px] sm:min-h-0 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5 text-[#008069]" />
            <span>Import CSV / Paste</span>
          </button>

          <button
            type="button"
            onClick={() => setShowAddModal(true)}
            className="cc-btn cc-btn-sm cc-btn-primary min-h-[44px] sm:min-h-0 cursor-pointer"
          >
            <UserPlus className="w-3.5 h-3.5" />
            <span>Add Contact</span>
          </button>
        </div>
      </div>

      {ws.error && (
        <ElementErrorState
          title="Could not load Contacts"
          message={ws.error}
          onRetry={() => void ws.loadContacts(false)}
          retrying={ws.loading || ws.refreshing}
        />
      )}

      <ContactsKpiRow loading={ws.loading} data={ws.data} />

      <div className="lg:hidden flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setShowMobileFilters((v) => !v)}
          aria-expanded={showMobileFilters}
          aria-controls="contacts-groups-sidebar"
          className="cc-btn cc-btn-secondary min-h-[44px] w-full justify-between px-3.5 text-sm font-medium cursor-pointer"
        >
          <span className="inline-flex items-center gap-2">
            <SlidersHorizontal className="w-4 h-4 text-[#008069]" />
            <span>Quick Views, Groups &amp; Tags</span>
            {activeSidebarFiltersCount > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-[#008069] text-white text-xs font-semibold tabular-nums">
                {activeSidebarFiltersCount}
              </span>
            )}
          </span>
          <ChevronDown
            className={`w-4 h-4 text-neutral-500 transition-transform ${
              showMobileFilters ? "rotate-180" : ""
            }`}
          />
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <ContactGroupsSidebar
          id="contacts-groups-sidebar"
          mobileOpen={showMobileFilters}
          data={ws.data}
          optInFilter={ws.optInFilter}
          setOptInFilter={ws.setOptInFilter}
          stageFilter={ws.stageFilter}
          setStageFilter={ws.setStageFilter}
          groupFilter={ws.groupFilter}
          setGroupFilter={ws.setGroupFilter}
          tagFilter={ws.tagFilter}
          setTagFilter={ws.setTagFilter}
          onCreateGroup={ws.handleCreateGroup}
          onDeleteGroup={ws.handleDeleteGroup}
        />

        <div className="lg:col-span-9 bg-white rounded-xl border border-neutral-200/90 shadow-2xs overflow-hidden">
          <ContactFiltersBar
            searchQuery={ws.searchQuery}
            setSearchQuery={ws.setSearchQuery}
            stageFilter={ws.stageFilter}
            setStageFilter={ws.setStageFilter}
            orgFilter={ws.orgFilter}
            setOrgFilter={ws.setOrgFilter}
            sourceFilter={ws.sourceFilter}
            setSourceFilter={ws.setSourceFilter}
            sortBy={ws.sortBy}
            setSortBy={ws.setSortBy}
            selectedIds={ws.selectedIds}
            setSelectedIds={ws.setSelectedIds}
            data={ws.data}
            onRunBulkAction={ws.runBulkAction}
            onOpenBroadcastListModal={() => setShowBroadcastListModal(true)}
          />

          <VirtualizedContactList
            loading={ws.loading}
            contacts={ws.data?.contacts ?? null}
            selectedIds={ws.selectedIds}
            allSelected={ws.allSelected}
            groupMap={ws.groupMap}
            openingChatPhone={ws.openingChatPhone}
            onToggleSelectAll={ws.toggleSelectAll}
            onToggleRow={ws.toggleRow}
            onOpenContact360={(id) => void ws.loadContact360(id)}
            onOpenChat={(c) => void ws.handleOpenChat(c)}
            onQuickToggleOptIn={(c) => void ws.handleQuickToggleOptIn(c)}
            onResetFilters={ws.resetFilters}
            onOpenAddModal={() => setShowAddModal(true)}
          />
        </div>
      </div>

      {showAddModal && (
        <AddContactModal
          groups={ws.data?.groups ?? []}
          staffList={ws.data?.staffList ?? []}
          onClose={() => setShowAddModal(false)}
          onCreateContact={ws.handleCreateContact}
        />
      )}

      {showImportModal && (
        <CsvImportModal
          groups={ws.data?.groups ?? []}
          staffList={ws.data?.staffList ?? []}
          onClose={() => setShowImportModal(false)}
          onBulkImport={ws.handleBulkImport}
        />
      )}

      {showBroadcastListModal && ws.data && (
        <GroupsModal
          selectedCount={ws.selectedIds.length}
          marketingLists={ws.data.marketingLists}
          onClose={() => setShowBroadcastListModal(false)}
          onPushToBroadcastList={ws.handlePushToBroadcastList}
        />
      )}

      {ws.drawerContactId && (
        <ContactDetailDrawer
          drawerContactId={ws.drawerContactId}
          drawerDetail={ws.drawerDetail}
          setDrawerDetail={ws.setDrawerDetail}
          drawerLoading={ws.drawerLoading}
          drawerError={ws.drawerError}
          savingDrawer={ws.savingDrawer}
          groups={ws.data?.groups ?? []}
          staffList={ws.data?.staffList ?? []}
          onClose={() => {
            ws.setDrawerContactId(null);
            ws.setDrawerDetail(null);
          }}
          onRetry={() => void ws.loadContact360(ws.drawerContactId!)}
          onOpenChat={(c) => void ws.handleOpenChat(c)}
          onSave={ws.handleSaveDrawer}
        />
      )}
    </div>
  );
}
