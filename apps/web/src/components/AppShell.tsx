"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  ChevronDown,
  ChevronRight,
  ChevronsLeft,
  Loader2,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import type { AuthenticatedUser } from "@cc/auth";
import {
  AccountStatusBadge,
  ClassicConceptsMark,
  ClassicConceptsWordmark,
  ClassicEdgeMark,
  RoleBadge,
  WhatsAppLogoIcon,
} from "@cc/ui";
import {
  forceRealtimeReconnect,
  subscribeRealtimeConnectionStatus,
  subscribeRealtimeEvent,
  type RealtimeConnectionStatus,
} from "@/lib/realtime-client";
import { NotificationBell } from "@/components/NotificationBell";
import { QuickJumpPalette } from "@/components/shell/QuickJumpPalette";
import { StaffAvailabilityControl } from "@/components/shell/StaffAvailabilityControl";
import {
  buildNavSections,
  buildPinnedInboxNavItem,
  type LiveSidebarBadges,
} from "@/components/shell/navConfig";

interface BridgeHealthSummary {
  cc3003: boolean;
  ce3002: boolean;
  loaded: boolean;
}

let cachedBridgeHealth: { expiresAt: number; value: BridgeHealthSummary } | null = null;

function shouldAutoProbeBridge(pathname: string): boolean {
  return (
    pathname.startsWith("/dashboard/enquiries") ||
    pathname.startsWith("/dashboard/dev")
  );
}

export function AppShell({
  user,
  pendingApprovalsCount = 0,
  children,
}: {
  user: AuthenticatedUser;
  pendingApprovalsCount?: number;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [sidebarHidden, setSidebarHidden] = useState(false);
  const [collapsedSections, setCollapsedSections] = useState<
    Record<string, boolean>
  >({
    campaigns: true,
    admin: true,
  });
  const [navigatingTo, setNavigatingTo] = useState<string | null>(null);
  const [checkingBridge, setCheckingBridge] = useState(false);
  const [quickJumpOpen, setQuickJumpOpen] = useState(false);
  const [realtimeStatus, setRealtimeStatus] =
    useState<RealtimeConnectionStatus>("CONNECTED");
  const [liveBadges, setLiveBadges] = useState<LiveSidebarBadges>({});

  useEffect(() => {
    return subscribeRealtimeConnectionStatus((next) => {
      setRealtimeStatus(next);
    });
  }, []);

  useEffect(() => {
    if (user.status !== "ACTIVE" || user.role === "CLIENT") return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const loadBadges = () => {
      fetch("/api/shell-badges", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (!cancelled && d?.ok) {
            setLiveBadges({
              unreadChats: Number(d.unreadChats || 0),
              dueTasks: Number(d.dueTasks || 0),
              pendingCalls: Number(d.pendingCalls || 0),
              newEnquiries: Number(d.newEnquiries || 0),
              newJustdialLeads: Number(d.newJustdialLeads || 0),
            });
          }
        })
        .catch(() => {});
    };

    const scheduleReload = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(loadBadges, 700);
    };

    loadBadges();
    const events = [
      "message:new",
      "conversation:updated",
      "conversation:assigned",
      "conversation:resolved",
      "task:updated",
      "call_queue:updated",
      "enquiry:updated",
      "justdial:updated",
    ] as const;
    const unsubs = events.map((ev) => subscribeRealtimeEvent(ev, scheduleReload));

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      unsubs.forEach((fn) => fn());
    };
  }, [user.id, user.role, user.status]);

  useEffect(() => {
    try {
      const savedRail = window.localStorage.getItem("cc_sidebar_rail");
      if (savedRail === "1") setSidebarCollapsed(true);
      const savedHidden = window.localStorage.getItem("cc_sidebar_hidden");
      if (savedHidden === "1") setSidebarHidden(true);
      const savedSec = window.localStorage.getItem(
        "cc_sidebar_collapsed_sections"
      );
      if (savedSec) {
        const parsed = JSON.parse(savedSec) as Record<string, boolean>;
        if (parsed && typeof parsed === "object") {
          setCollapsedSections(parsed);
        }
      }
    } catch {
      // ignore storage access errors
    }
  }, []);

  const toggleSidebarRail = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("cc_sidebar_rail", next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const toggleSidebarHidden = () => {
    setSidebarHidden((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("cc_sidebar_hidden", next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  const toggleSection = (sectionId: string) => {
    setCollapsedSections((prev) => {
      const next = { ...prev, [sectionId]: !prev[sectionId] };
      try {
        window.localStorage.setItem(
          "cc_sidebar_collapsed_sections",
          JSON.stringify(next)
        );
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };
  const [bridgeSummary, setBridgeSummary] = useState<BridgeHealthSummary>(() =>
    cachedBridgeHealth && cachedBridgeHealth.expiresAt > Date.now()
      ? cachedBridgeHealth.value
      : { cc3003: false, ce3002: false, loaded: false }
  );

  useEffect(() => {
    setMobileNavOpen(false);
    setNavigatingTo(null);
    setQuickJumpOpen(false);
  }, [pathname]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setQuickJumpOpen((prev) => !prev);
      } else if (e.key === "Escape") {
        setQuickJumpOpen(false);
        setMobileNavOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    if (!navigatingTo) return;
    const safety = setTimeout(() => setNavigatingTo(null), 6000);
    return () => clearTimeout(safety);
  }, [navigatingTo]);

  const checkBridgeHealth = useCallback(async (force = false) => {
    if (!force && cachedBridgeHealth && cachedBridgeHealth.expiresAt > Date.now()) {
      setBridgeSummary(cachedBridgeHealth.value);
      return;
    }
    setCheckingBridge(true);
    try {
      const r = await fetch("/api/internal/website-enquiry", { cache: "no-store" });
      const d = await r.json().catch(() => null);
      if (!d?.ok || !d?.health) return;
      const next: BridgeHealthSummary = {
        cc3003: Boolean(
          d.health.classicConcepts3003?.online ||
            d.health.classicConcepts3003?.dbFallbackAvailable
        ),
        ce3002: Boolean(
          d.health.classicEdge3002?.online ||
            d.health.classicEdge3002?.dbFallbackAvailable
        ),
        loaded: true,
      };
      cachedBridgeHealth = { expiresAt: Date.now() + 30_000, value: next };
      setBridgeSummary(next);
    } catch {
      // Keep standby state cleanly when offline or unreachable.
    } finally {
      setCheckingBridge(false);
    }
  }, []);

  // Only probe local website bridges automatically on Enquiries / Dev pages.
  useEffect(() => {
    if (cachedBridgeHealth && cachedBridgeHealth.expiresAt > Date.now()) {
      setBridgeSummary(cachedBridgeHealth.value);
      return;
    }
    if (!shouldAutoProbeBridge(pathname)) return;
    void checkBridgeHealth(false);
  }, [pathname, checkBridgeHealth]);

  const isActiveAccount = user.status === "ACTIVE";
  const pinnedInbox = useMemo(
    () => buildPinnedInboxNavItem(user, liveBadges.unreadChats || 0),
    [user, liveBadges.unreadChats]
  );
  const navSections = useMemo(
    () => buildNavSections(user, pendingApprovalsCount, liveBadges),
    [user, pendingApprovalsCount, liveBadges]
  );
  const quickJumpItems = useMemo(
    () => [
      ...(pinnedInbox.visible ? [pinnedInbox] : []),
      ...navSections.flatMap((s) => s.items.filter((i) => i.visible)),
    ],
    [pinnedInbox, navSections]
  );

  const isNavActive = (href: string) =>
    href === "/dashboard"
      ? pathname === "/dashboard"
      : pathname === href || (href !== "/onboarding" && pathname.startsWith(href));

  const activeNavLabel =
    (pinnedInbox.visible && isNavActive(pinnedInbox.href)
      ? pinnedInbox.label
      : navSections
          .flatMap((s) => s.items)
          .find((i) => isNavActive(i.href))?.label) || "Workspace";

  async function handleLogout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
    router.refresh();
  }

  const renderSidebarContent = (compactRail: boolean) => {
    const PinnedIcon = pinnedInbox.icon;
    const pinnedActive = isNavActive(pinnedInbox.href);

    return (
      <>
        <div
          className={`${
            compactRail ? "px-2 py-2.5" : "px-3.5 py-2.5"
          } border-b border-neutral-200 space-y-1.5 shrink-0`}
        >
          <div
            className={`flex ${
              compactRail
                ? "flex-col items-center gap-1.5"
                : "items-center justify-between gap-2"
            }`}
          >
            {compactRail ? (
              <div className="mx-auto flex flex-col items-center gap-1">
                <ClassicConceptsMark size={24} />
                <ClassicEdgeMark size={18} />
              </div>
            ) : (
              <div className="flex items-center gap-1.5 min-w-0">
                <ClassicConceptsWordmark height={26} variant="light" />
                <span className="h-4 w-px bg-neutral-200 shrink-0" />
                <ClassicEdgeMark size={18} />
              </div>
            )}
            <div className="flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                onClick={toggleSidebarRail}
                title={
                  compactRail
                    ? "Expand sidebar"
                    : "Shrink to icons"
                }
                aria-label={compactRail ? "Expand sidebar" : "Shrink sidebar"}
                className="hidden lg:inline-flex p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer shrink-0"
              >
                {compactRail ? (
                  <PanelLeftOpen className="w-4 h-4" />
                ) : (
                  <PanelLeftClose className="w-4 h-4" />
                )}
              </button>
              <button
                type="button"
                onClick={toggleSidebarHidden}
                title="Hide left navigation window"
                aria-label="Hide navigation sidebar"
                className="hidden lg:inline-flex p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 cursor-pointer shrink-0"
              >
                <ChevronsLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                className="lg:hidden p-1.5 rounded-lg text-slate-500 hover:bg-slate-100"
                aria-label="Close menu"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>
          {!compactRail && (
            <button
              type="button"
              onClick={() => setQuickJumpOpen(true)}
              className="cc-press w-full px-2.5 py-1.5 rounded-lg bg-[#f0f2f5] hover:bg-[#e9edef] text-left flex items-center justify-between gap-2 text-xs text-[#54656f] cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5 truncate">
                <Search className="w-3.5 h-3.5 text-[#54656f] shrink-0" />
                <span className="truncate">Quick jump...</span>
              </span>
              <kbd className="text-[11px] px-1.5 py-0.5 rounded bg-white border border-neutral-200 text-[#54656f] font-mono shrink-0">
                Ctrl K
              </kbd>
            </button>
          )}
        </div>

        <div
          className={`${
            compactRail ? "px-2 py-2 flex flex-col items-center" : "px-3.5 py-2 space-y-1"
          } border-b border-neutral-200 bg-slate-50/75 shrink-0`}
        >
          {compactRail ? (
            isActiveAccount &&
            user.role !== "CLIENT" && (
              <>
                <NotificationBell userId={user.id} userName={user.name} />
                <StaffAvailabilityControl userId={user.id} compactRail />
              </>
            )
          ) : (
            <>
              <div className="flex items-start justify-between gap-2">
                <Link
                  href="/dashboard/profile"
                  onClick={() => setMobileNavOpen(false)}
                  className="min-w-0 block group"
                  title="Edit my profile and email"
                >
                  <div className="font-display text-[13px] font-bold tracking-tight text-slate-900 truncate group-hover:text-[#008069]">
                    {user.name}
                  </div>
                  <div className="text-[11px] text-slate-500 truncate">
                    {user.email}
                  </div>
                </Link>
                {isActiveAccount && user.role !== "CLIENT" && (
                  <NotificationBell userId={user.id} userName={user.name} />
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <RoleBadge role={user.role} />
                <AccountStatusBadge status={user.status} />
              </div>
              {isActiveAccount && user.role !== "CLIENT" && (
                <StaffAvailabilityControl userId={user.id} compactRail={false} />
              )}
            </>
          )}
        </div>

        {pinnedInbox.visible && (
          <div
            className={`${
              compactRail ? "px-2 pt-2.5 pb-1.5" : "px-2.5 pt-2.5 pb-2"
            } border-b border-neutral-200 bg-white shrink-0`}
          >
            <Link
              href={pinnedInbox.href}
              title={pinnedInbox.label}
              onClick={() => {
                setMobileNavOpen(false);
                if (pathname !== pinnedInbox.href) {
                  setNavigatingTo(pinnedInbox.href);
                }
              }}
              className={`cc-press flex items-center ${
                compactRail ? "justify-center px-2 py-2" : "justify-between px-3 py-2"
              } rounded-[10px] text-[13px] font-semibold transition-colors ${
                pinnedActive
                  ? "bg-[#008069] text-white shadow-[0_2px_8px_-2px_rgba(0,128,105,0.45)]"
                  : "bg-[#e8f5f0] border border-emerald-200/90 text-[#008069] hover:bg-[#d8efe6]"
              }`}
            >
              <span className="flex items-center gap-2 min-w-0">
                {navigatingTo === pinnedInbox.href && !pinnedActive ? (
                  <Loader2 className="w-4 h-4 shrink-0 animate-spin" />
                ) : (
                  <PinnedIcon className="w-4 h-4 shrink-0" />
                )}
                {!compactRail && (
                  <span className="truncate">{pinnedInbox.label}</span>
                )}
              </span>
              {!compactRail && (
                <span
                  className={`text-[11px] px-1.5 py-0.5 rounded font-semibold tabular-nums ${
                    pinnedActive
                      ? "bg-white/20 text-white"
                      : pinnedInbox.badge
                      ? "bg-[#25d366] text-white"
                      : "bg-white text-[#008069]"
                  }`}
                >
                  {pinnedInbox.badge ? pinnedInbox.badge : "Inbox"}
                </span>
              )}
            </Link>
          </div>
        )}

        <nav className="flex-1 min-h-0 overflow-y-auto px-2 py-2 space-y-2">
          {navSections.map((section) => {
            const visibleItems = section.items.filter((item) => item.visible);
            if (visibleItems.length === 0) return null;
            const hasActiveInSection = visibleItems.some((i) =>
              isNavActive(i.href)
            );
            const isCollapsed =
              !compactRail &&
              !hasActiveInSection &&
              Boolean(collapsedSections[section.id]);

            return (
              <div
                key={section.id}
                className={compactRail ? "pt-1 border-t border-neutral-100 first:border-t-0 space-y-1" : "space-y-0.5"}
              >
                {!compactRail && (
                  <button
                    type="button"
                    onClick={() => toggleSection(section.id)}
                    aria-expanded={!isCollapsed}
                    className="w-full flex items-center justify-between px-2.5 py-1 rounded-md text-[11px] font-semibold tracking-[0.01em] text-[#54656f] hover:text-[#111b21] hover:bg-neutral-100 cursor-pointer select-none"
                  >
                    <span>{section.heading}</span>
                    {isCollapsed ? (
                      <ChevronRight className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                  </button>
                )}

                {!isCollapsed &&
                  visibleItems.map((item) => {
                    const Icon = item.icon;
                    const active = isNavActive(item.href);
                    return (
                      <Link
                        key={item.href}
                        href={item.href}
                        title={compactRail ? item.label : undefined}
                        onClick={() => {
                          setMobileNavOpen(false);
                          if (pathname !== item.href) {
                            setNavigatingTo(item.href);
                          }
                        }}
                        className={`cc-press flex items-center ${
                          compactRail
                            ? "justify-center px-2 py-2"
                            : "justify-between gap-2 px-2.5 py-1.5"
                        } rounded-[10px] text-[13px] tracking-[-0.01em] transition-colors ${
                          active
                            ? "bg-[#008069] text-white font-semibold shadow-[0_2px_8px_-2px_rgba(0,128,105,0.4)]"
                            : "text-[#111b21] font-medium hover:bg-neutral-100 hover:text-slate-950"
                        }`}
                      >
                        <span className="flex items-center gap-2 truncate">
                          {navigatingTo === item.href && !active ? (
                            <Loader2 className="w-4 h-4 shrink-0 animate-spin text-[#008069]" />
                          ) : (
                            <Icon className="w-4 h-4 shrink-0" />
                          )}
                          {!compactRail && (
                            <span className="truncate">{item.label}</span>
                          )}
                        </span>
                        {!compactRail && item.badge && (
                          <span
                            className={`px-1.5 py-0.5 rounded-md text-[11px] font-semibold tabular-nums ${
                              active
                                ? "bg-white/20 text-white"
                                : "bg-amber-100 text-amber-900"
                            }`}
                          >
                            {item.badge}
                          </span>
                        )}
                      </Link>
                    );
                  })}
              </div>
            );
          })}
        </nav>

        <div
          className={`${
            compactRail ? "p-2" : "p-2.5"
          } border-t border-neutral-200 shrink-0 bg-white space-y-1.5`}
        >
          {!compactRail && user.role === "DEV" && (
            <div className="px-2.5 py-1.5 rounded-lg bg-neutral-50 border border-neutral-200/80 flex items-center justify-between text-[11px] text-[#54656f]">
              <span className="font-medium">Website sync</span>
              <span className="inline-flex items-center gap-1.5 font-mono">
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    !bridgeSummary.loaded
                      ? "bg-slate-300"
                      : bridgeSummary.cc3003
                      ? "bg-emerald-500"
                      : "bg-amber-400"
                  }`}
                  title={
                    bridgeSummary.loaded
                      ? `Classic Concepts website ${
                          bridgeSummary.cc3003 ? "online" : "offline"
                        }`
                      : "Classic Concepts website standby"
                  }
                />
                <span>CC</span>
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    !bridgeSummary.loaded
                      ? "bg-slate-300"
                      : bridgeSummary.ce3002
                      ? "bg-emerald-500"
                      : "bg-amber-400"
                  }`}
                  title={
                    bridgeSummary.loaded
                      ? `Classic Edge 53 website ${
                          bridgeSummary.ce3002 ? "online" : "offline"
                        }`
                      : "Classic Edge 53 website standby"
                  }
                />
                <span>CE53</span>
                <button
                  type="button"
                  onClick={() => void checkBridgeHealth(true)}
                  disabled={checkingBridge}
                  className="ml-0.5 p-0.5 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 cursor-pointer disabled:opacity-50"
                  title="Check website bridge status"
                  aria-label="Check website bridge status"
                >
                  <RefreshCw
                    className={`w-2.5 h-2.5 ${
                      checkingBridge ? "animate-spin" : ""
                    }`}
                  />
                </button>
              </span>
            </div>
          )}
          <button
            type="button"
            onClick={handleLogout}
            title="Sign out"
            className={`w-full flex items-center justify-center gap-2 ${
              compactRail ? "px-2 py-2" : "px-3 py-2"
            } rounded-lg bg-white hover:bg-slate-50 text-slate-700 hover:text-slate-900 text-xs font-semibold border border-neutral-200 cursor-pointer transition-colors`}
          >
            <LogOut className="w-3.5 h-3.5 shrink-0" />
            {!compactRail && <span>Sign out</span>}
          </button>
        </div>
      </>
    );
  };

  return (
    <div className="h-dvh max-h-dvh overflow-hidden w-full flex flex-col lg:flex-row bg-neutral-50 text-slate-900 relative">
      {navigatingTo && (
        <div
          aria-hidden="true"
          className="fixed top-0 left-0 right-0 z-50 cc-progress-indeterminate pointer-events-none"
        />
      )}
      {/* Compact Sticky Mobile Top Bar (< lg) */}
      <header className="lg:hidden h-12 px-2.5 bg-white border-b border-neutral-200 flex items-center justify-between gap-2 shrink-0 z-30">
        <div className="flex items-center gap-1.5 min-w-0 flex-1">
          <button
            type="button"
            onClick={() => setMobileNavOpen(true)}
            className="p-1.5 rounded-lg text-[#111b21] hover:bg-neutral-100 relative shrink-0"
            aria-label="Open navigation menu"
          >
            <Menu className="w-5 h-5" />
            {pendingApprovalsCount > 0 && (
              <span className="absolute top-1 right-1 w-2 h-2 rounded-full bg-amber-500" />
            )}
          </button>
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            <span className="w-5 h-5 rounded-full bg-[#25d366] text-white inline-flex items-center justify-center shrink-0">
              <WhatsAppLogoIcon size={12} />
            </span>
            <span className="font-display text-sm font-semibold text-[#111b21] truncate">
              {activeNavLabel}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {isActiveAccount && user.role !== "CLIENT" && (
            <NotificationBell userId={user.id} userName={user.name} />
          )}
          {isActiveAccount &&
            user.role !== "CLIENT" &&
            pathname !== "/dashboard/inbox" && (
              <Link
                href="/dashboard/inbox"
                className="px-2.5 py-1 rounded-lg bg-[#008069] hover:bg-[#006b57] text-white text-xs font-semibold whitespace-nowrap"
              >
                Chats
              </Link>
            )}
          <span className="hidden sm:inline-flex">
            <RoleBadge role={user.role} />
          </span>
        </div>
      </header>

      {/* Mobile Slide-Over Navigation Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/45 cc-backdrop-in"
            onClick={() => setMobileNavOpen(false)}
          />
          <aside className="relative w-72 max-w-[86vw] h-full bg-white flex flex-col shadow-2xl z-10 overflow-hidden scroll-contain pb-safe cc-drawer-left">
            {renderSidebarContent(false)}
          </aside>
        </div>
      )}

      {/* Desktop Fixed Left Sidebar (lg+) with sideways collapse & hide toggles */}
      <aside
        className={`hidden lg:flex ${
          sidebarHidden
            ? "lg:w-0 lg:border-r-0 lg:opacity-0 lg:pointer-events-none"
            : sidebarCollapsed
            ? "lg:w-[68px] border-r border-neutral-200 opacity-100"
            : "lg:w-60 border-r border-neutral-200 opacity-100"
        } lg:h-dvh lg:max-h-dvh lg:sticky lg:top-0 bg-white flex-col shrink-0 overflow-hidden transition-opacity duration-150`}
      >
        <div
          className={`${
            sidebarCollapsed ? "w-[68px]" : "w-60"
          } h-full flex flex-col overflow-hidden shrink-0`}
        >
          {renderSidebarContent(sidebarCollapsed)}
        </div>
      </aside>

      {sidebarHidden && (
        <button
          type="button"
          onClick={toggleSidebarHidden}
          title="Slide out navigation sidebar"
          aria-label="Show navigation sidebar"
          className="cc-press hidden lg:flex fixed left-0 top-1/2 -translate-y-1/2 z-40 h-14 w-7 rounded-r-lg bg-white border border-l-0 border-[#d1d7db] shadow-md hover:bg-[#e8f5f0] hover:text-[#008069] text-[#54656f] items-center justify-center cursor-pointer transition-colors duration-150"
        >
          <ChevronRight className="w-4 h-4" />
        </button>
      )}

      <QuickJumpPalette
        open={quickJumpOpen}
        items={quickJumpItems}
        onClose={() => setQuickJumpOpen(false)}
      />

      {/* Independent Scrollable Main Workspace */}
      <main className="flex-1 min-h-0 min-w-0 w-full overflow-y-auto overflow-x-hidden flex flex-col scroll-contain">
        {realtimeStatus !== "CONNECTED" && (
          <div
            role="status"
            className={`px-3 py-1.5 text-xs font-medium flex flex-wrap items-center justify-between gap-2 border-b shrink-0 ${
              realtimeStatus === "OFFLINE"
                ? "bg-rose-50 text-rose-900 border-rose-200"
                : "bg-amber-50 text-amber-900 border-amber-200"
            }`}
          >
            <span>
              {realtimeStatus === "OFFLINE"
                ? "You appear to be offline. New WhatsApp messages will sync once internet returns."
                : "Live connection interrupted. Reconnecting to keep chats in sync..."}
            </span>
            <button
              type="button"
              onClick={() => forceRealtimeReconnect()}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-neutral-300 text-neutral-800 hover:bg-neutral-50 text-[11px] font-semibold cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
              <span>Reconnect</span>
            </button>
          </div>
        )}
        {children}
      </main>
    </div>
  );
}
