import type { Client } from "@libsql/client";

/**
 * Records a conversation as read for a single staff user without clearing unread for other staff.
 */
export async function upsertStaffConvRead(
  conv: Client,
  userId: string,
  convId: string,
  nowIso: string
): Promise<void> {
  if (!userId || !convId) return;
  await conv.execute({
    sql: `INSERT INTO staff_conversation_states (user_id, conversation_id, unread_count, last_read_at, updated_at)
          VALUES (?, ?, 0, ?, ?)
          ON CONFLICT(user_id, conversation_id) DO UPDATE SET
            unread_count = 0,
            last_read_at = excluded.last_read_at,
            updated_at = excluded.updated_at`,
    args: [userId, convId, nowIso, nowIso],
  });
}

/**
 * Marks a conversation as unread for a single staff user while preserving their pin state.
 */
export async function upsertStaffConvUnread(
  conv: Client,
  userId: string,
  convId: string,
  nowIso: string
): Promise<number> {
  if (!userId || !convId) return 1;
  await conv.execute({
    sql: `INSERT INTO staff_conversation_states (user_id, conversation_id, unread_count, updated_at)
          SELECT ?, c.id, CASE WHEN COALESCE(c.unread_count, 0) > 0 THEN COALESCE(c.unread_count, 0) ELSE 1 END, ?
          FROM conversations c
          WHERE c.id = ?
          ON CONFLICT(user_id, conversation_id) DO UPDATE SET
            unread_count = CASE
              WHEN staff_conversation_states.unread_count > 0
              THEN staff_conversation_states.unread_count
              ELSE 1
            END,
            updated_at = excluded.updated_at`,
    args: [userId, nowIso, convId],
  });
  const res = await conv.execute({
    sql: `SELECT unread_count FROM staff_conversation_states WHERE user_id = ? AND conversation_id = ? LIMIT 1`,
    args: [userId, convId],
  });
  return Number(res.rows[0]?.unread_count ?? 1);
}

/**
 * Sets or clears per-staff pin state while seeding initial unread_count if no row exists yet.
 */
export async function upsertStaffConvPin(
  conv: Client,
  userId: string,
  convId: string,
  pinnedAt: string | null,
  nowIso: string
): Promise<void> {
  if (!userId || !convId) return;
  await conv.execute({
    sql: `INSERT INTO staff_conversation_states (user_id, conversation_id, unread_count, pinned_at, updated_at)
          SELECT ?, c.id, COALESCE(c.unread_count, 0), ?, ?
          FROM conversations c
          WHERE c.id = ?
          ON CONFLICT(user_id, conversation_id) DO UPDATE SET
            pinned_at = excluded.pinned_at,
            updated_at = excluded.updated_at`,
    args: [userId, pinnedAt, nowIso, convId],
  });
}

/**
 * Snapshots unread_count onto the assigned owner before another staff member clears global unread by answering.
 */
export async function preserveAssignedStaffUnreadBeforeAnswer(
  conv: Client,
  convId: string,
  actorUserId: string,
  assignedStaffId: string | null | undefined,
  currentUnreadCount: number,
  nowIso: string
): Promise<void> {
  const ownerId = String(assignedStaffId || "").trim();
  if (
    ownerId &&
    ownerId !== "ACRIO" &&
    ownerId !== actorUserId &&
    currentUnreadCount > 0
  ) {
    await conv.execute({
      sql: `INSERT INTO staff_conversation_states (user_id, conversation_id, unread_count, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(user_id, conversation_id) DO NOTHING`,
      args: [ownerId, convId, currentUnreadCount, nowIso],
    });
  }
  await upsertStaffConvRead(conv, actorUserId, convId, nowIso);
}

export async function incrementStaffConvUnread(
  conv: Client,
  convId: string,
  nowIso: string
): Promise<void> {
  if (!convId) return;
  await conv.execute({
    sql: `UPDATE staff_conversation_states
          SET unread_count = unread_count + 1,
              updated_at = ?
          WHERE conversation_id = ?`,
    args: [nowIso, convId],
  });
}
