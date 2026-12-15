import type React from "react";
import {
  BarChart3,
  BookOpen,
  Bot,
  CheckSquare,
  ClipboardList,
  Contact2,
  Cpu,
  Database,
  FileCode,
  FileText,
  HardDrive,
  IndianRupee,
  LayoutDashboard,
  Mail,
  Megaphone,
  PhoneCall,
  PhoneIncoming,
  RotateCcw,
  Settings,
  ShieldAlert,
  TrendingUp,
  Truck,
  UserCheck,
  Users,
  Workflow,
  Wrench,
} from "lucide-react";
import type { AuthenticatedUser } from "@cc/auth";
import {
  canViewCostBreakdown,
  hasPermission,
  isDevRole,
  isSuperAdminCapable,
} from "@cc/rbac";
import { WhatsAppLogoIcon } from "@cc/ui";

export interface NavItem {
  href: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  visible: boolean;
  badge?: string;
}

export interface NavSection {
  id: string;
  heading: string;
  items: NavItem[];
}

export interface LiveSidebarBadges {
  unreadChats?: number;
  dueTasks?: number;
  pendingCalls?: number;
  newEnquiries?: number;
  newJustdialLeads?: number;
  failedMessages?: number;
}

export function buildPinnedInboxNavItem(
  user: AuthenticatedUser,
  unreadChatsCount = 0
): NavItem {
  const isInternalStaff = user.status === "ACTIVE" && user.role !== "CLIENT";
  return {
    href: "/dashboard/inbox",
    label: "Chats",
    icon: WhatsAppLogoIcon,
    visible: isInternalStaff,
    badge: unreadChatsCount > 0 ? String(unreadChatsCount) : undefined,
  };
}

export function buildNavSections(
  user: AuthenticatedUser,
  pendingApprovalsCount: number,
  liveBadges: LiveSidebarBadges = {}
): NavSection[] {
  const isActiveAccount = user.status === "ACTIVE";
  const canSuperAdmin = isSuperAdminCapable(user.role) && isActiveAccount;
  const isDev = isDevRole(user.role) && isActiveAccount;
  const canViewPricing = isActiveAccount && canViewCostBreakdown(user.role);
  const canManageFlows =
    isActiveAccount &&
    ["DEV", "SUPERADMIN", "MANAGER", "ADMIN"].includes(user.role);
  const isInternalStaff = isActiveAccount && user.role !== "CLIENT";

  return [
    {
      id: "workspace",
      heading: "Daily Work",
      items: [
        {
          href: "/dashboard",
          label: "Overview",
          icon: LayoutDashboard,
          visible: isInternalStaff,
        },
        {
          href: "/dashboard/call-queue",
          label: "Call Queue",
          icon: PhoneCall,
          visible: isInternalStaff,
          badge:
            (liveBadges.pendingCalls ?? 0) > 0
              ? String(liveBadges.pendingCalls)
              : undefined,
        },
        {
          href: "/dashboard/failed-messages",
          label: "Failed Messages",
          icon: RotateCcw,
          visible: isInternalStaff,
          badge:
            (liveBadges.failedMessages ?? 0) > 0
              ? String(liveBadges.failedMessages)
              : undefined,
        },
        {
          href: "/dashboard/tasks",
          label: "Tasks",
          icon: CheckSquare,
          visible: isInternalStaff,
          badge:
            (liveBadges.dueTasks ?? 0) > 0
              ? String(liveBadges.dueTasks)
              : undefined,
        },
        {
          href: "/dashboard/enquiries",
          label: "Web Enquiries",
          icon: Mail,
          visible: isInternalStaff,
          badge:
            (liveBadges.newEnquiries ?? 0) > 0
              ? String(liveBadges.newEnquiries)
              : undefined,
        },
        {
          href: "/dashboard/justdial",
          label: "Justdial Leads",
          icon: PhoneIncoming,
          visible: isInternalStaff,
          badge:
            (liveBadges.newJustdialLeads ?? 0) > 0
              ? String(liveBadges.newJustdialLeads)
              : undefined,
        },
        {
          href: "/dashboard/contacts",
          label: "Contacts",
          icon: Contact2,
          visible: isInternalStaff,
        },
        {
          href: "/dashboard/orders",
          label: "Orders",
          icon: ClipboardList,
          visible: isInternalStaff,
        },
        {
          href: "/dashboard/tracking",
          label: "Order Tracking",
          icon: Truck,
          visible: isInternalStaff,
        },
        {
          href: "/dashboard/analytics",
          label: "Reports",
          icon: BarChart3,
          visible: isActiveAccount,
        },
        {
          href: "/dashboard/utm-analytics",
          label: "UTM Analytics",
          icon: TrendingUp,
          visible: isActiveAccount,
        },
        {
          href: "/onboarding",
          label: "Help Guide",
          icon: BookOpen,
          visible: true,
        },
      ],
    },
    {
      id: "campaigns",
      heading: "Tools & Broadcasts",
      items: [
        {
          href: "/dashboard/marketing",
          label: "Broadcasts",
          icon: Megaphone,
          visible: isInternalStaff,
        },
        {
          href: "/dashboard/teams",
          label: "Teams",
          icon: Users,
          visible: isInternalStaff,
        },
        {
          href: "/dashboard/templates",
          label: "Templates",
          icon: FileText,
          visible: canManageFlows,
        },
        {
          href: "/dashboard/automations",
          label: "Auto-Replies",
          icon: Workflow,
          visible: canManageFlows,
        },
        {
          href: "/dashboard/ai-training",
          label: "AI Training",
          icon: Bot,
          visible: isInternalStaff,
        },
      ],
    },
    {
      id: "admin",
      heading: canViewPricing ? "Admin & Costs" : "Admin",
      items: [
        {
          href: "/dashboard/approvals",
          label: "Team Approvals",
          icon: UserCheck,
          visible: canSuperAdmin,
          badge:
            pendingApprovalsCount > 0
              ? String(pendingApprovalsCount)
              : undefined,
        },
        {
          href: "/dashboard/pricing",
          label: "Cost Breakdown",
          icon: IndianRupee,
          visible: canViewPricing,
        },
        {
          href: "/dashboard/dev",
          label: "Dev Profit & Ops",
          icon: HardDrive,
          visible: isDev,
        },
        {
          href: "/dashboard/backups",
          label: "Database Backups",
          icon: Database,
          visible: isDev,
        },
        {
          href: "/dashboard/claude-usage",
          label: "Claude Usage",
          icon: Cpu,
          visible: isDev,
        },
        {
          href: "/dashboard/issues-identifier",
          label: "Issues Check",
          icon: ShieldAlert,
          visible: isDev,
        },
        {
          href: "/dashboard/ai-logs",
          label: "AI Logs",
          icon: FileCode,
          visible: isDev,
        },
        {
          href: "/dashboard/settings",
          label: "Settings",
          icon: Settings,
          visible: hasPermission(user.role, "settings:organization", user.status),
        },
        {
          href: "/setup",
          label: "WhatsApp Setup",
          icon: Wrench,
          visible: isDev,
        },
      ],
    },
  ];
}
