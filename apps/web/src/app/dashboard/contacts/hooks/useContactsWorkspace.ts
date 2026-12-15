"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  DASHBOARD_STALE_TIME_MS,
  dashboardKeys,
  fetchContactsData,
} from "@/lib/dashboard-queries";
import {
  getClientSearchParams,
  syncUrlParams,
  usePopstateSync,
} from "@/lib/url-state";
import type {
  AddContactFormState,
  Contact360Detail,
  ContactItem,
  ContactsPayload,
} from "@/app/dashboard/contacts/types";

export function useContactsWorkspace(initialData?: ContactsPayload) {
  const router = useRouter();
  const queryClient = useQueryClient();

  const [syncingSources, setSyncingSources] = useState<boolean>(false);
  const [toast, setToast] = useState<string>("");

  const [searchQuery, setSearchQuery] = useState<string>("");
  const [debouncedSearch, setDebouncedSearch] = useState<string>("");
  const [stageFilter, setStageFilter] = useState<string>("ALL");
  const [optInFilter, setOptInFilter] = useState<string>("ALL");
  const [orgFilter, setOrgFilter] = useState<string>("ALL");
  const [sourceFilter, setSourceFilter] = useState<string>("ALL");
  const [groupFilter, setGroupFilter] = useState<string>("ALL");
  const [tagFilter, setTagFilter] = useState<string>("ALL");
  const [sortBy, setSortBy] = useState<string>("recent");

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchQuery.trim());
    }, 160);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const queryString = useMemo(() => {
    const params = new URLSearchParams();
    if (debouncedSearch) params.set("q", debouncedSearch);
    if (stageFilter !== "ALL") params.set("stage", stageFilter);
    if (optInFilter !== "ALL") params.set("optIn", optInFilter);
    if (orgFilter !== "ALL") params.set("orgType", orgFilter);
    if (sourceFilter !== "ALL") params.set("source", sourceFilter);
    if (groupFilter !== "ALL") params.set("groupId", groupFilter);
    if (tagFilter !== "ALL") params.set("tag", tagFilter);
    if (sortBy !== "recent") params.set("sort", sortBy);
    return params.toString();
  }, [
    debouncedSearch,
    stageFilter,
    optInFilter,
    orgFilter,
    sourceFilter,
    groupFilter,
    tagFilter,
    sortBy,
  ]);

  const contactsQuery = useQuery<ContactsPayload, Error>({
    queryKey: dashboardKeys.contacts(queryString),
    queryFn: () => fetchContactsData(queryString),
    initialData: queryString === "" ? initialData : undefined,
    placeholderData: keepPreviousData,
    staleTime: DASHBOARD_STALE_TIME_MS,
  });
  const refetchContacts = contactsQuery.refetch;
  const data = contactsQuery.data ?? null;
  const loading = contactsQuery.isPending && !contactsQuery.data;
  const refreshing = contactsQuery.isFetching;
  const error = contactsQuery.error?.message ?? "";

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [openingChatPhone, setOpeningChatPhone] = useState<string>("");

  const [drawerContactId, setDrawerContactId] = useState<string | null>(null);
  const [drawerDetail, setDrawerDetail] = useState<Contact360Detail | null>(null);
  const [drawerLoading, setDrawerLoading] = useState<boolean>(false);
  const [drawerError, setDrawerError] = useState<string>("");
  const [savingDrawer, setSavingDrawer] = useState<boolean>(false);

  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [contactsUrlHydrated, setContactsUrlHydrated] = useState(false);
  const contactsFromPopstateRef = useRef(false);
  const pendingContactIdRef = useRef<string | null>(null);

  const showNotice = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = setTimeout(() => {
      setToast("");
      toastTimerRef.current = null;
    }, 3500);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const loadContacts = useCallback(
    async (_silent = false) => {
      await queryClient.invalidateQueries({
        queryKey: dashboardKeys.contactsRoot,
      });
      await refetchContacts();
    },
    [queryClient, refetchContacts]
  );

  const applyOptimisticContactsPatch = useCallback(
    (updater: (prev: ContactsPayload) => ContactsPayload) => {
      const snapshots = queryClient.getQueriesData<ContactsPayload>({
        queryKey: dashboardKeys.contactsRoot,
      });
      queryClient.setQueriesData<ContactsPayload>(
        { queryKey: dashboardKeys.contactsRoot },
        (prev) => (prev ? updater(prev) : prev)
      );
      return () => {
        for (const [key, value] of snapshots) {
          queryClient.setQueryData(key, value);
        }
      };
    },
    [queryClient]
  );

  const resetFilters = useCallback(() => {
    setSearchQuery("");
    setStageFilter("ALL");
    setOptInFilter("ALL");
    setOrgFilter("ALL");
    setSourceFilter("ALL");
    setGroupFilter("ALL");
    setTagFilter("ALL");
  }, []);

  const drawerAbortRef = useRef<AbortController | null>(null);

  const loadContact360 = useCallback(async (id: string) => {
    drawerAbortRef.current?.abort();
    const controller = new AbortController();
    drawerAbortRef.current = controller;

    setDrawerContactId(id);
    setDrawerLoading(true);
    setDrawerError("");
    try {
      const res = await fetch(
        `/api/contacts?contactId=${encodeURIComponent(id)}`,
        { cache: "no-store", signal: controller.signal }
      );
      const json = await res.json().catch(() => ({}));
      if (controller.signal.aborted) return;
      if (!res.ok || !json.ok || !json.detail) {
        setDrawerError(json.error || "Could not load contact details.");
        return;
      }
      setDrawerDetail(json.detail);
    } catch (err) {
      if ((err as { name?: string })?.name === "AbortError") return;
      setDrawerError("Network error while loading contact details.");
    } finally {
      if (drawerAbortRef.current === controller) {
        drawerAbortRef.current = null;
        setDrawerLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    return () => {
      drawerAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const sp = getClientSearchParams();
    const qParam = sp.get("q");
    if (qParam && qParam.trim()) {
      setSearchQuery(qParam);
      setDebouncedSearch(qParam.trim());
    }
    const stageParam = sp.get("stage");
    if (stageParam && stageParam.trim()) setStageFilter(stageParam.trim());
    const optInParam = sp.get("optIn");
    if (optInParam && optInParam.trim()) setOptInFilter(optInParam.trim());
    const orgParam = sp.get("orgType");
    if (orgParam && orgParam.trim()) setOrgFilter(orgParam.trim());
    const srcParam = sp.get("source");
    if (srcParam && srcParam.trim()) setSourceFilter(srcParam.trim());
    const grpParam = sp.get("groupId");
    if (grpParam && grpParam.trim()) setGroupFilter(grpParam.trim());
    const tagParam = sp.get("tag");
    if (tagParam && tagParam.trim()) setTagFilter(tagParam.trim());
    const sortParam = sp.get("sort");
    if (sortParam && sortParam.trim()) setSortBy(sortParam.trim());
    const contactId = sp.get("contact")?.trim() || null;
    if (contactId) {
      pendingContactIdRef.current = contactId;
      void loadContact360(contactId);
    }
    setContactsUrlHydrated(true);
  }, [loadContact360]);

  usePopstateSync((params) => {
    contactsFromPopstateRef.current = true;
    const nextQ = params.get("q") || "";
    setSearchQuery(nextQ);
    setDebouncedSearch(nextQ.trim());
    setStageFilter(params.get("stage")?.trim() || "ALL");
    setOptInFilter(params.get("optIn")?.trim() || "ALL");
    setOrgFilter(params.get("orgType")?.trim() || "ALL");
    setSourceFilter(params.get("source")?.trim() || "ALL");
    setGroupFilter(params.get("groupId")?.trim() || "ALL");
    setTagFilter(params.get("tag")?.trim() || "ALL");
    setSortBy(params.get("sort")?.trim() || "recent");
    const nextContactId = params.get("contact")?.trim() || null;
    pendingContactIdRef.current = null;
    if (nextContactId) {
      void loadContact360(nextContactId);
    } else {
      setDrawerContactId(null);
      setDrawerDetail(null);
    }
    setTimeout(() => {
      contactsFromPopstateRef.current = false;
    }, 0);
  });

  useEffect(() => {
    if (!contactsUrlHydrated || contactsFromPopstateRef.current) return;
    syncUrlParams(
      {
        q: debouncedSearch || null,
        stage: stageFilter !== "ALL" ? stageFilter : null,
        optIn: optInFilter !== "ALL" ? optInFilter : null,
        orgType: orgFilter !== "ALL" ? orgFilter : null,
        source: sourceFilter !== "ALL" ? sourceFilter : null,
        groupId: groupFilter !== "ALL" ? groupFilter : null,
        tag: tagFilter !== "ALL" ? tagFilter : null,
        sort: sortBy !== "recent" ? sortBy : null,
      },
      "replace"
    );
  }, [
    contactsUrlHydrated,
    debouncedSearch,
    stageFilter,
    optInFilter,
    orgFilter,
    sourceFilter,
    groupFilter,
    tagFilter,
    sortBy,
  ]);

  useEffect(() => {
    if (!contactsUrlHydrated || contactsFromPopstateRef.current) return;
    if (pendingContactIdRef.current) {
      if (!drawerContactId || drawerContactId === pendingContactIdRef.current) {
        if (drawerContactId === pendingContactIdRef.current) {
          pendingContactIdRef.current = null;
        }
        return;
      }
      pendingContactIdRef.current = null;
    }
    syncUrlParams(
      { contact: drawerContactId || null },
      drawerContactId ? "push" : "replace"
    );
  }, [contactsUrlHydrated, drawerContactId]);

  const handleOpenChat = useCallback(
    async (contact: {
      phone: string;
      name: string;
      conversationId?: string | null;
    }) => {
      if (contact.conversationId) {
        router.push(
          `/dashboard/inbox?chat=${encodeURIComponent(contact.conversationId)}`
        );
        return;
      }
      setOpeningChatPhone(contact.phone);
      try {
        const res = await fetch("/api/contacts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "open_or_create_chat",
            phone: contact.phone,
            name: contact.name,
          }),
        });
        const json = await res.json().catch(() => ({}));
        if (res.ok && json.ok && json.conversationId) {
          router.push(
            `/dashboard/inbox?chat=${encodeURIComponent(json.conversationId)}`
          );
        } else {
          showNotice(json.error || "Could not open WhatsApp chat.");
        }
      } catch {
        showNotice("Network error while opening WhatsApp chat.");
      } finally {
        setOpeningChatPhone("");
      }
    },
    [router, showNotice]
  );

  const handleSyncSources = useCallback(async () => {
    setSyncingSources(true);
    try {
      const res = await fetch("/api/contacts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sync_sources" }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.ok) {
        showNotice(
          `Synced contacts: ${json.importedCount} new added, ${json.updatedCount} updated.`
        );
        await loadContacts(true);
      } else {
        showNotice(json.error || "Could not sync contacts.");
      }
    } catch {
      showNotice("Network error while syncing contacts.");
    } finally {
      setSyncingSources(false);
    }
  }, [loadContacts, showNotice]);

  const handleCreateContact = useCallback(
    async (form: AddContactFormState): Promise<{ ok: boolean; error?: string }> => {
      try {
        const res = await fetch("/api/contacts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "upsert_contact",
            name: form.name,
            phone: form.phone,
            companyName: form.companyName,
            designation: form.designation,
            email: form.email,
            organizationType: form.organizationType,
            city: form.city,
            state: form.state,
            gstNumber: form.gstNumber,
            stage: form.stage,
            tags: form.tagsText
              .split(",")
              .map((t) => t.trim())
              .filter(Boolean),
            groups: form.groups,
            optInMarketing: form.optInMarketing,
            preferredStaffId: form.preferredStaffId || undefined,
            notes: form.notes,
            source: "MANUAL",
          }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.ok) {
          return { ok: false, error: json.error || "Could not save contact." };
        }
        showNotice(
          json.isNew
            ? "New contact added."
            : "Existing contact updated."
        );
        await loadContacts(true);
        return { ok: true };
      } catch {
        return { ok: false, error: "Network error while saving contact." };
      }
    },
    [loadContacts, showNotice]
  );

  const handleSaveDrawer = useCallback(
    async (
      e: React.FormEvent,
      tagsOverride?: string[],
      detailOverride?: Contact360Detail
    ) => {
      e.preventDefault();
      const targetDetail = detailOverride ?? drawerDetail;
      if (!targetDetail) return;
      const finalTags = tagsOverride ?? targetDetail.tags;
      const prevDrawer = drawerDetail;
      const rollback = applyOptimisticContactsPatch((prev) => ({
        ...prev,
        contacts: prev.contacts.map((item) =>
          item.id === targetDetail.id || item.phone === targetDetail.phone
            ? {
                ...item,
                name: targetDetail.name,
                email: targetDetail.email,
                companyName: targetDetail.companyName,
                designation: targetDetail.designation,
                organizationType: targetDetail.organizationType,
                city: targetDetail.city,
                state: targetDetail.state,
                country: targetDetail.country,
                gstNumber: targetDetail.gstNumber,
                stage: targetDetail.stage,
                acrioSegment: targetDetail.acrioSegment,
                tags: finalTags,
                groups: targetDetail.groups,
                optInMarketing: targetDetail.optInMarketing,
                optOutReason: targetDetail.optOutReason,
                preferredStaffId: targetDetail.preferredStaffId || "",
                preferredStaffName: targetDetail.preferredStaffName || "",
                notes: targetDetail.notes,
              }
            : item
        ),
      }));
      setDrawerDetail({ ...targetDetail, tags: finalTags });
      setSavingDrawer(true);
      try {
        const res = await fetch("/api/contacts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "upsert_contact",
            phone: targetDetail.phone,
            name: targetDetail.name,
            email: targetDetail.email,
            companyName: targetDetail.companyName,
            designation: targetDetail.designation,
            organizationType: targetDetail.organizationType,
            city: targetDetail.city,
            state: targetDetail.state,
            country: targetDetail.country,
            gstNumber: targetDetail.gstNumber,
            stage: targetDetail.stage,
            acrioSegment: targetDetail.acrioSegment,
            tags: finalTags,
            groups: targetDetail.groups,
            optInMarketing: targetDetail.optInMarketing,
            optOutReason: targetDetail.optOutReason,
            preferredStaffId: targetDetail.preferredStaffId || "",
            preferredStaffName: targetDetail.preferredStaffName || "",
            notes: targetDetail.notes,
          }),
        });
        const json = await res.json().catch(() => ({}));
        if (res.ok && json.ok) {
          showNotice("Saved contact profile.");
          void loadContacts(true);
        } else {
          rollback();
          setDrawerDetail(prevDrawer);
          showNotice(json.error || "Could not update contact.");
        }
      } catch {
        rollback();
        setDrawerDetail(prevDrawer);
        showNotice("Network error while saving contact.");
      } finally {
        setSavingDrawer(false);
      }
    },
    [applyOptimisticContactsPatch, drawerDetail, loadContacts, showNotice]
  );

  const handleQuickToggleOptIn = useCallback(
    async (c: ContactItem) => {
      const nextVal = !c.optInMarketing;
      const rollback = applyOptimisticContactsPatch((prev) => {
        const delta = nextVal ? 1 : -1;
        return {
          ...prev,
          kpis: {
            ...prev.kpis,
            optedInCount: Math.max(0, prev.kpis.optedInCount + delta),
            optedOutCount: Math.max(0, prev.kpis.optedOutCount - delta),
          },
          contacts: prev.contacts.map((item) =>
            item.id === c.id || item.phone === c.phone
              ? {
                  ...item,
                  optInMarketing: nextVal,
                  optOutReason: nextVal ? "" : "Opted out in Contacts",
                }
              : item
          ),
        };
      });
      setDrawerDetail((prev) =>
        prev && (prev.id === c.id || prev.phone === c.phone)
          ? {
              ...prev,
              optInMarketing: nextVal,
              optOutReason: nextVal ? "" : "Opted out in Contacts",
            }
          : prev
      );
      showNotice(
        nextVal
          ? `${c.name} marked opted-in for broadcasts.`
          : `${c.name} marked opted-out (Do Not Disturb).`
      );
      try {
        const res = await fetch("/api/contacts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "upsert_contact",
            phone: c.phone,
            optInMarketing: nextVal,
            optOutReason: nextVal ? "" : "Opted out in Contacts",
          }),
        });
        const json = await res.json().catch(() => ({}));
        if (res.ok && json.ok) {
          void loadContacts(true);
        } else {
          rollback();
          setDrawerDetail((prev) =>
            prev && (prev.id === c.id || prev.phone === c.phone)
              ? { ...prev, optInMarketing: c.optInMarketing, optOutReason: c.optOutReason }
              : prev
          );
          showNotice(json.error || "Could not update broadcast preference.");
        }
      } catch {
        rollback();
        setDrawerDetail((prev) =>
          prev && (prev.id === c.id || prev.phone === c.phone)
            ? { ...prev, optInMarketing: c.optInMarketing, optOutReason: c.optOutReason }
            : prev
        );
        showNotice("Network error while updating broadcast preference.");
      }
    },
    [applyOptimisticContactsPatch, loadContacts, showNotice]
  );

  const handleBulkImport = useCallback(
    async (input: {
      csvText: string;
      groupId: string;
      defaultTag: string;
      sourceLabel: string;
      defaultPreferredStaffId?: string;
      preferredStaffMode?: "fallback" | "override";
      staffMappings?: Record<string, string>;
    }): Promise<{ ok: boolean; error?: string }> => {
      try {
        const res = await fetch("/api/contacts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "bulk_import",
            ...input,
          }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok || !json.ok) {
          return { ok: false, error: json.error || "Import failed." };
        }
        const multiMsg =
          Number(json.multiNumberRowCount || 0) > 0
            ? `, ${json.multiNumberRowCount} multi-number contacts linked`
            : "";
        const staffMsg =
          Number(json.preferredStaffAssignedCount || 0) > 0
            ? `, ${json.preferredStaffAssignedCount} tagged to preferred staff`
            : "";
        showNotice(
          `Import complete: ${json.importedCount} added, ${json.updatedCount} updated, ${json.skippedCount} skipped${multiMsg}${staffMsg}.`
        );
        await loadContacts(true);
        return { ok: true };
      } catch {
        return { ok: false, error: "Network error while importing contacts." };
      }
    },
    [loadContacts, showNotice]
  );

  const handleExportCsv = useCallback(() => {
    if (!data) return;
    const rowsToExport =
      selectedIds.length > 0
        ? data.contacts.filter((c) => selectedIds.includes(c.id))
        : data.contacts;

    const cleanCell = (v: unknown) =>
      String(v ?? "")
        .replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF\uFFFD]/g, "")
        .replace(/\r?\n/g, " | ")
        .trim();
    const esc = (v: unknown) => {
      const s = cleanCell(v);
      const safe =
        s && (/^[=@\t\r]/.test(s) || (/^[+\-]/.test(s) && !/^\+\d[\d\s()-]{6,}$/.test(s)))
          ? `'${s}`
          : s;
      return `"${safe.replace(/"/g, '""')}"`;
    };
    const extractAltPhones = (notes: string, ownPhone: string) => {
      const found = Array.from(
        notes.matchAll(/(?:Alternate number\(s\)[^:]*:|Linked to primary number)\s*([^\n|]+)/gi)
      )
        .flatMap((m) => m[1].match(/\+?\d[\d]{9,14}/g) || [])
        .filter((p) => p !== ownPhone);
      return Array.from(new Set(found)).join(" | ");
    };
    const lines = [
      [
        "Name",
        "Phone",
        "Alternate Phones",
        "Company",
        "Designation",
        "Organization Type",
        "Email",
        "City",
        "State",
        "GST Number",
        "Stage",
        "Preferred Staff",
        "Broadcast Opt-In",
        "Tags",
        "Orders Count",
        "Lifetime Value INR",
        "Source",
        "Last Contacted",
        "Notes",
      ].join(","),
      ...rowsToExport.map((c) =>
        [
          esc(c.name),
          esc(c.phone),
          esc(extractAltPhones(c.notes || "", c.phone)),
          esc(c.companyName),
          esc(c.designation),
          esc(c.organizationType),
          esc(c.email),
          esc(c.city),
          esc(c.state),
          esc(c.gstNumber),
          esc(c.stage),
          esc(c.preferredStaffName || c.assignedOwnerName || ""),
          esc(c.optInMarketing ? "Yes" : "No"),
          esc(c.tags.join(" | ")),
          c.totalOrdersCount,
          c.lifetimeValueInr.toFixed(2),
          esc(c.source),
          esc(c.lastContactedAt),
          esc(c.notes),
        ].join(",")
      ),
    ];

    const blob = new Blob([`\uFEFF${lines.join("\n")}`], {
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `contacts_export_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }, [data, selectedIds]);

  const runBulkAction = useCallback(
    async (payload: Record<string, unknown>, successMsg: string) => {
      if (selectedIds.length === 0) return;
      const targetIds = [...selectedIds];
      const idSet = new Set(targetIds);
      const sub = String(payload.subAction || "");
      const rollback = applyOptimisticContactsPatch((prev) => {
        if (sub === "delete") {
          return {
            ...prev,
            kpis: {
              ...prev.kpis,
              totalContacts: Math.max(0, prev.kpis.totalContacts - targetIds.length),
            },
            contacts: prev.contacts.filter((c) => !idSet.has(c.id)),
          };
        }
        return {
          ...prev,
          contacts: prev.contacts.map((c) => {
            if (!idSet.has(c.id)) return c;
            if (sub === "set_opt_in") {
              const nextOptIn = Boolean(payload.optIn ?? payload.optInMarketing);
              return {
                ...c,
                optInMarketing: nextOptIn,
                optOutReason: nextOptIn ? "" : c.optOutReason,
              };
            }
            if (sub === "opt_in") return { ...c, optInMarketing: true, optOutReason: "" };
            if (sub === "opt_out") return { ...c, optInMarketing: false };
            if (sub === "set_stage" && typeof payload.stage === "string") {
              return { ...c, stage: payload.stage };
            }
            return c;
          }),
        };
      });
      if (sub === "delete") {
        setSelectedIds([]);
      }
      showNotice(successMsg);
      try {
        const res = await fetch("/api/contacts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "bulk_action",
            contactIds: targetIds,
            ...payload,
          }),
        });
        const json = await res.json().catch(() => ({}));
        if (res.ok && json.ok) {
          void loadContacts(true);
        } else {
          rollback();
          if (sub === "delete") {
            setSelectedIds(targetIds);
          }
          showNotice(json.error || "Could not complete bulk action.");
        }
      } catch {
        rollback();
        if (sub === "delete") {
          setSelectedIds(targetIds);
        }
        showNotice("Network error while running bulk action.");
      }
    },
    [applyOptimisticContactsPatch, selectedIds, loadContacts, showNotice]
  );

  const handlePushToBroadcastList = useCallback(
    async (listId: string, newListName: string): Promise<boolean> => {
      try {
        const res = await fetch("/api/contacts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "bulk_action",
            subAction: "push_to_marketing_list",
            contactIds: selectedIds,
            listId,
            newListName,
          }),
        });
        const json = await res.json().catch(() => ({}));
        if (res.ok && json.ok) {
          showNotice(
            `Added opted-in contacts (${json.membersCount} total in broadcast list).`
          );
          await loadContacts(true);
          return true;
        }
        showNotice(json.error || "Could not add contacts to broadcast list.");
        return false;
      } catch {
        showNotice("Network error while updating broadcast list.");
        return false;
      }
    },
    [selectedIds, loadContacts, showNotice]
  );

  const handleCreateGroup = useCallback(
    async (name: string, description: string): Promise<boolean> => {
      if (!name.trim()) return false;
      try {
        const res = await fetch("/api/contacts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "create_group",
            name,
            description,
          }),
        });
        const json = await res.json().catch(() => ({}));
        if (res.ok && json.ok) {
          showNotice("Contact group created.");
          await loadContacts(true);
          return true;
        }
        showNotice(json.error || "Could not create contact group.");
        return false;
      } catch {
        showNotice("Network error while creating contact group.");
        return false;
      }
    },
    [loadContacts, showNotice]
  );

  const handleDeleteGroup = useCallback(
    async (groupId: string): Promise<boolean> => {
      try {
        const res = await fetch("/api/contacts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "delete_group", groupId }),
        });
        const json = await res.json().catch(() => ({}));
        if (res.ok && json.ok) {
          if (groupFilter === groupId) setGroupFilter("ALL");
          showNotice("Contact group deleted.");
          await loadContacts(true);
          return true;
        }
        showNotice(json.error || "Could not delete contact group.");
        return false;
      } catch {
        showNotice("Network error while deleting contact group.");
        return false;
      }
    },
    [groupFilter, loadContacts, showNotice]
  );

  const allVisibleIds = useMemo(
    () => (data?.contacts || []).map((c) => c.id),
    [data?.contacts]
  );
  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const allSelected = useMemo(
    () =>
      allVisibleIds.length > 0 &&
      allVisibleIds.every((id) => selectedIdSet.has(id)),
    [allVisibleIds, selectedIdSet]
  );

  const toggleSelectAll = useCallback(() => {
    setSelectedIds((prev) => {
      const prevSet = new Set(prev);
      return allVisibleIds.length > 0 && allVisibleIds.every((id) => prevSet.has(id))
        ? []
        : allVisibleIds;
    });
  }, [allVisibleIds]);

  const toggleRow = useCallback((id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  }, []);

  const groupMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const g of data?.groups || []) m.set(g.id, g.name);
    return m;
  }, [data?.groups]);

  return {
    data,
    loading,
    refreshing,
    syncingSources,
    error,
    toast,
    searchQuery,
    setSearchQuery,
    stageFilter,
    setStageFilter,
    optInFilter,
    setOptInFilter,
    orgFilter,
    setOrgFilter,
    sourceFilter,
    setSourceFilter,
    groupFilter,
    setGroupFilter,
    tagFilter,
    setTagFilter,
    sortBy,
    setSortBy,
    selectedIds,
    setSelectedIds,
    allSelected,
    toggleSelectAll,
    toggleRow,
    groupMap,
    openingChatPhone,
    drawerContactId,
    setDrawerContactId,
    drawerDetail,
    setDrawerDetail,
    drawerLoading,
    drawerError,
    savingDrawer,
    loadContacts,
    resetFilters,
    loadContact360,
    handleOpenChat,
    handleSyncSources,
    handleCreateContact,
    handleSaveDrawer,
    handleQuickToggleOptIn,
    handleBulkImport,
    handleExportCsv,
    runBulkAction,
    handlePushToBroadcastList,
    handleCreateGroup,
    handleDeleteGroup,
  };
}
