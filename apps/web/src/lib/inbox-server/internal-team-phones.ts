import {
  getRawLibSqlClient,
  getVerifiedLiveBrandAndTeamInfo,
} from "@cc/database";
import { getOwnerWhatsAppNumbers } from "@cc/workers";

export interface InternalTeamPhoneEntry {
  role: string;
  label: string;
  name: string;
}

export function phoneSuffix10(raw: string | null | undefined): string {
  const digits = String(raw || "").replace(/\D/g, "");
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

export function roleToFriendlyLabel(role: string | null | undefined): string {
  const upper = String(role || "").trim().toUpperCase();
  if (upper === "DEV") return "Dev";
  if (upper === "SUPERADMIN") return "Owner / Admin";
  if (upper === "ADMIN") return "Admin";
  if (upper === "MANAGER") return "Manager";
  return "Staff";
}

/**
 * Loads the set of internal staff, admin, owner, and manager WhatsApp phone numbers
 * so internal conversations can be segregated from customer threads in the inbox.
 */
export async function getInternalTeamPhoneMap(): Promise<
  Map<string, InternalTeamPhoneEntry>
> {
  const map = new Map<string, InternalTeamPhoneEntry>();
  const auth = getRawLibSqlClient("core_auth");

  const usersRes = await auth
    .execute(
      `SELECT name, role, whatsapp_number
       FROM users
       WHERE role != 'CLIENT'
         AND whatsapp_number IS NOT NULL
         AND TRIM(whatsapp_number) != ''`
    )
    .catch(() => ({ rows: [] as Record<string, unknown>[] }));

  for (const row of usersRes.rows) {
    const suffix = phoneSuffix10(String(row.whatsapp_number || ""));
    if (suffix.length < 10) continue;
    const role = String(row.role || "STAFF").trim().toUpperCase();
    const label = roleToFriendlyLabel(role);
    const name = String(row.name || label).trim() || label;
    map.set(suffix, { role, label, name });
  }

  for (const ownerPhone of getOwnerWhatsAppNumbers()) {
    const suffix = phoneSuffix10(ownerPhone);
    if (suffix.length < 10 || map.has(suffix)) continue;
    map.set(suffix, {
      role: "SUPERADMIN",
      label: "Owner / Admin",
      name: "Owner Desk",
    });
  }

  if (!process.env.CC_DB_DIR) {
    const brandInfo = await getVerifiedLiveBrandAndTeamInfo().catch(() => null);
    for (const member of brandInfo?.teamMembers || []) {
      for (const candidate of [member.phone, member.whatsapp]) {
        const suffix = phoneSuffix10(candidate);
        if (suffix.length < 10 || map.has(suffix)) continue;
        map.set(suffix, {
          role: "STAFF",
          label: String(member.position || "Staff").trim() || "Staff",
          name: String(member.name || "Team Member").trim() || "Team Member",
        });
      }
    }
  }

  return map;
}

const INTERNAL_STAFF_TAGS = new Set([
  "internal_staff",
  "owner_desk",
  "staff_chat",
]);

export function classifyConversationAudience(params: {
  customerPhone: string | null | undefined;
  tags: ReadonlyArray<string>;
  smartCategory: string | null | undefined;
  teamMap: Map<string, InternalTeamPhoneEntry>;
}): { isInternalTeamChat: boolean; internalTeamRole: string | null } {
  const suffix = phoneSuffix10(params.customerPhone);
  const matched = suffix.length >= 10 ? params.teamMap.get(suffix) : undefined;
  if (matched) {
    return {
      isInternalTeamChat: true,
      internalTeamRole: matched.label,
    };
  }

  const upperCat = String(params.smartCategory || "").trim().toUpperCase();
  if (
    upperCat === "INTERNAL_STAFF" ||
    params.tags.some((t) => INTERNAL_STAFF_TAGS.has(String(t || "").trim().toLowerCase()))
  ) {
    return {
      isInternalTeamChat: true,
      internalTeamRole: "Staff & Admin",
    };
  }

  return {
    isInternalTeamChat: false,
    internalTeamRole: null,
  };
}
