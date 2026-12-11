"use client";

import React, { useCallback } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { Plus, RefreshCw } from "lucide-react";
import { CardListSkeleton, ConfirmDialog, ElementErrorState } from "@cc/ui";
import type { TemplatesInitialData } from "./types";
import { useTemplatesWorkspace } from "./hooks/useTemplatesWorkspace";
import { TemplateStatsRow } from "./components/TemplateStatsRow";
import { TemplateLibraryTable } from "./components/TemplateLibraryTable";

const TemplateBuilderPanel = dynamic(
  () =>
    import("./components/TemplateBuilderPanel").then(
      (m) => m.TemplateBuilderPanel
    ),
  {
    ssr: false,
    loading: () => <CardListSkeleton rows={4} />,
  }
);

const TestTemplateModal = dynamic(
  () =>
    import("./components/TestTemplateModal").then((m) => m.TestTemplateModal),
  { ssr: false }
);

export function TemplatesClient({
  initialData,
}: {
  initialData?: TemplatesInitialData;
}) {
  const ws = useTemplatesWorkspace(initialData);
  const {
    loadTemplatesData,
    setActionError,
    setTestModalTpl,
    setTestSendError,
    applyStarterPreset,
    handleSyncFromMeta,
    confirmDeleteTemplate,
    setPendingDeleteTemplate,
  } = ws;

  const handleRetryLoad = useCallback(() => {
    void loadTemplatesData();
  }, [loadTemplatesData]);

  const handleClearActionError = useCallback(() => {
    setActionError("");
  }, [setActionError]);

  const handleOpenTestModal = useCallback(
    (tpl: Parameters<typeof setTestModalTpl>[0]) => {
      setTestModalTpl(tpl);
      setTestSendError("");
    },
    [setTestModalTpl, setTestSendError]
  );

  const handleCloseTestModal = useCallback(() => {
    setTestModalTpl(null);
  }, [setTestModalTpl]);

  const handleConfirmDelete = useCallback(() => {
    void confirmDeleteTemplate();
  }, [confirmDeleteTemplate]);

  const handleCancelDelete = useCallback(() => {
    setPendingDeleteTemplate(null);
  }, [setPendingDeleteTemplate]);

  return (
    <div
      ref={ws.editorTopRef}
      className="w-full px-3.5 sm:px-6 py-4 sm:py-5 space-y-5 sm:space-y-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-neutral-200 pb-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-neutral-900">
            WhatsApp Message Templates Studio
          </h1>
          <p className="text-[13.5px] leading-relaxed text-neutral-500 mt-1">
            Design, preview, test, and submit WhatsApp templates with headers, dynamic variables, interactive buttons, and short links.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/dashboard/marketing"
            className="cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8"
          >
            Go to Broadcast Queue
          </Link>
          {ws.canManage && (
            <>
              <button
                type="button"
                disabled={ws.syncingMeta}
                onClick={() => void handleSyncFromMeta()}
                className="cc-btn cc-btn-sm cc-btn-secondary min-h-11 sm:min-h-8 cursor-pointer disabled:opacity-60"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${
                    ws.syncingMeta ? "animate-spin" : ""
                  }`}
                />
                <span>
                  {ws.syncingMeta ? "Syncing..." : "Sync with Meta"}
                </span>
              </button>
              <button
                type="button"
                onClick={() => applyStarterPreset("HOSPITALITY")}
                className="cc-btn cc-btn-sm cc-btn-primary min-h-11 sm:min-h-8 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Reset New Blank / Preset</span>
              </button>
            </>
          )}
        </div>
      </div>

      {ws.banner && (
        <div
          role="status"
          aria-live="polite"
          className="p-3.5 rounded-md bg-emerald-50 border border-emerald-200 text-xs font-medium text-emerald-900"
        >
          {ws.banner}
        </div>
      )}
      {ws.actionError && (
        <ElementErrorState
          title="Action could not be completed"
          message={ws.actionError}
          onRetry={handleClearActionError}
          compact
        />
      )}

      <TemplateStatsRow
        loading={ws.loading}
        loadError={ws.loadError}
        templates={ws.templates}
        onRetry={handleRetryLoad}
      />

      {!ws.loading && !ws.canManage && !ws.loadError ? (
        <div className="p-4 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-950">
          You have view-only access to templates. Ask a Manager or Administrator if you need a new template created, or use any Approved template directly from Customer Chats.
        </div>
      ) : (
        ws.canManage && (
          <TemplateBuilderPanel
            isDev={ws.isDev}
            editingId={ws.editingId}
            setEditingId={ws.setEditingId}
            name={ws.name}
            setName={ws.setName}
            language={ws.language}
            setLanguage={ws.setLanguage}
            category={ws.category}
            setCategory={ws.setCategory}
            allowCategoryChange={ws.allowCategoryChange}
            setAllowCategoryChange={ws.setAllowCategoryChange}
            codeExpirationMinutes={ws.codeExpirationMinutes}
            setCodeExpirationMinutes={ws.setCodeExpirationMinutes}
            headerType={ws.headerType}
            setHeaderType={ws.setHeaderType}
            headerText={ws.headerText}
            setHeaderText={ws.setHeaderText}
            headerMediaUrl={ws.headerMediaUrl}
            setHeaderMediaUrl={ws.setHeaderMediaUrl}
            headerLocation={ws.headerLocation}
            setHeaderLocation={ws.setHeaderLocation}
            bodyText={ws.bodyText}
            setBodyText={ws.setBodyText}
            footerText={ws.footerText}
            setFooterText={ws.setFooterText}
            buttons={ws.buttons}
            setButtons={ws.setButtons}
            variablesSchema={ws.variablesSchema}
            setVariablesSchema={ws.setVariablesSchema}
            bodyRef={ws.bodyRef}
            aiGoal={ws.aiGoal}
            setAiGoal={ws.setAiGoal}
            aiBrand={ws.aiBrand}
            setAiBrand={ws.setAiBrand}
            draftingAi={ws.draftingAi}
            aiComplianceNotes={ws.aiComplianceNotes}
            savingAction={ws.savingAction}
            liveChecks={ws.liveChecks}
            previewHeaderRendered={ws.previewHeaderRendered}
            previewBodyRendered={ws.previewBodyRendered}
            liveMetaJsonPreview={ws.liveMetaJsonPreview}
            customLinks={ws.customLinks}
            catalogMedia={ws.catalogMedia}
            teams={ws.teams}
            templates={ws.templates}
            onApplyPreset={ws.applyStarterPreset}
            onDraftWithMetaAi={ws.handleDraftWithMetaAi}
            onWrapBodySelection={ws.wrapBodySelection}
            onInsertNextVariable={ws.insertNextVariable}
            onAddButton={ws.addButton}
            onMoveButton={ws.moveButton}
            onSaveButtonFlowsOnly={ws.handleSaveButtonFlowsOnly}
            onSaveOrSubmit={ws.handleSaveOrSubmit}
          />
        )
      )}

      <TemplateLibraryTable
        loading={ws.loading}
        loadError={ws.loadError}
        canManage={ws.canManage}
        filteredTemplates={ws.filteredTemplates}
        searchQuery={ws.searchQuery}
        setSearchQuery={ws.setSearchQuery}
        catFilter={ws.catFilter}
        setCatFilter={ws.setCatFilter}
        statusFilter={ws.statusFilter}
        setStatusFilter={ws.setStatusFilter}
        onRetry={handleRetryLoad}
        onEditTemplate={ws.loadTemplateIntoEditor}
        onOpenTestModal={handleOpenTestModal}
        onRowAction={ws.handleRowAction}
      />

      {ws.testModalTpl && (
        <TestTemplateModal
          testModalTpl={ws.testModalTpl}
          sendingTest={ws.sendingTest}
          testSendError={ws.testSendError}
          onClose={handleCloseTestModal}
          onSubmit={ws.handleSendTestMessage}
        />
      )}

      <ConfirmDialog
        open={Boolean(ws.pendingDeleteTemplate)}
        title={`Delete template "${ws.pendingDeleteTemplate?.name ?? ""}"?`}
        description="This removes the template from your workspace library and cannot be undone."
        confirmLabel="Delete Template"
        destructive
        holdToConfirm
        busy={ws.deletingTemplate}
        onConfirm={handleConfirmDelete}
        onCancel={handleCancelDelete}
      />
    </div>
  );
}
