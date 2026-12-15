package handlers

import (
	"context"
	"strings"
	"sync"

	"ccwhatsapp-web/internal/runtime"
)

var staffConvStateSchemaReadyPools sync.Map

func init() {
	runtime.RegisterStartupWarmer(func(a *runtime.App) {
		if a == nil || a.Pool == nil {
			return
		}
		ensureStaffConvStateSchemaPG(context.Background(), a)
	})
}

// ensureStaffConvStateSchemaPG creates conversations.staff_conversation_states and its indexes once per pool.
func ensureStaffConvStateSchemaPG(ctx context.Context, a *runtime.App) {
	if a == nil || a.Pool == nil {
		return
	}
	if _, ok := staffConvStateSchemaReadyPools.Load(a.Pool); ok {
		return
	}
	stmts := []string{
		`CREATE TABLE IF NOT EXISTS conversations.staff_conversation_states (
			user_id TEXT NOT NULL,
			conversation_id TEXT NOT NULL,
			unread_count INTEGER NOT NULL DEFAULT 0,
			last_read_at TEXT,
			pinned_at TEXT,
			updated_at TEXT NOT NULL,
			PRIMARY KEY (user_id, conversation_id)
		)`,
		`CREATE INDEX IF NOT EXISTS idx_scs_user_pinned ON conversations.staff_conversation_states (user_id, pinned_at)`,
		`CREATE INDEX IF NOT EXISTS idx_scs_user_unread ON conversations.staff_conversation_states (user_id, unread_count)`,
		`CREATE INDEX IF NOT EXISTS idx_scs_conv ON conversations.staff_conversation_states (conversation_id)`,
	}
	for _, stmt := range stmts {
		if _, err := a.Pool.Exec(ctx, stmt); err != nil {
			return
		}
	}
	staffConvStateSchemaReadyPools.Store(a.Pool, true)
}

func upsertStaffConvReadPG(ctx context.Context, a *runtime.App, userID, convID, nowISO string) {
	if a == nil || a.Pool == nil || strings.TrimSpace(userID) == "" || strings.TrimSpace(convID) == "" {
		return
	}
	ensureStaffConvStateSchemaPG(ctx, a)
	_, _ = a.Pool.Exec(ctx, `
		INSERT INTO conversations.staff_conversation_states (user_id, conversation_id, unread_count, last_read_at, updated_at)
		VALUES ($1, $2, 0, $3, $3)
		ON CONFLICT (user_id, conversation_id) DO UPDATE
		SET unread_count = 0,
		    last_read_at = EXCLUDED.last_read_at,
		    updated_at = EXCLUDED.updated_at
	`, userID, convID, nowISO)
}

func upsertStaffConvUnreadPG(ctx context.Context, a *runtime.App, userID, convID, nowISO string) int64 {
	if a == nil || a.Pool == nil || strings.TrimSpace(userID) == "" || strings.TrimSpace(convID) == "" {
		return 1
	}
	ensureStaffConvStateSchemaPG(ctx, a)
	var updated int64 = 1
	err := a.Pool.QueryRow(ctx, `
		INSERT INTO conversations.staff_conversation_states (user_id, conversation_id, unread_count, updated_at)
		SELECT $1, c.id, GREATEST(COALESCE(c.unread_count, 0), 1), $3
		FROM conversations.conversations c
		WHERE c.id = $2
		ON CONFLICT (user_id, conversation_id) DO UPDATE
		SET unread_count = CASE
			WHEN conversations.staff_conversation_states.unread_count > 0
			THEN conversations.staff_conversation_states.unread_count
			ELSE 1
		END,
		    updated_at = EXCLUDED.updated_at
		RETURNING unread_count
	`, userID, convID, nowISO).Scan(&updated)
	if err != nil {
		return 1
	}
	return updated
}

func upsertStaffConvPinPG(ctx context.Context, a *runtime.App, userID, convID string, pinnedAt *string, nowISO string) {
	if a == nil || a.Pool == nil || strings.TrimSpace(userID) == "" || strings.TrimSpace(convID) == "" {
		return
	}
	ensureStaffConvStateSchemaPG(ctx, a)
	_, _ = a.Pool.Exec(ctx, `
		INSERT INTO conversations.staff_conversation_states (user_id, conversation_id, unread_count, pinned_at, updated_at)
		SELECT $1, c.id, COALESCE(c.unread_count, 0), $3, $4
		FROM conversations.conversations c
		WHERE c.id = $2
		ON CONFLICT (user_id, conversation_id) DO UPDATE
		SET pinned_at = EXCLUDED.pinned_at,
		    updated_at = EXCLUDED.updated_at
	`, userID, convID, pinnedAt, nowISO)
}

func preserveAssignedStaffUnreadBeforeAnswerPG(ctx context.Context, a *runtime.App, convID, actorUserID, nowISO string) {
	if a == nil || a.Pool == nil || strings.TrimSpace(convID) == "" {
		return
	}
	ensureStaffConvStateSchemaPG(ctx, a)
	var (
		asgStaffID  *string
		unreadCount int64
	)
	if a.Pool.QueryRow(ctx, `
		SELECT assigned_staff_id, COALESCE(unread_count, 0)
		FROM conversations.conversations
		WHERE id = $1
		LIMIT 1
	`, convID).Scan(&asgStaffID, &unreadCount) == nil && asgStaffID != nil {
		ownerID := strings.TrimSpace(*asgStaffID)
		if ownerID != "" && ownerID != "ACRIO" && ownerID != actorUserID && unreadCount > 0 {
			_, _ = a.Pool.Exec(ctx, `
				INSERT INTO conversations.staff_conversation_states (user_id, conversation_id, unread_count, updated_at)
				VALUES ($1, $2, $3, $4)
				ON CONFLICT (user_id, conversation_id) DO NOTHING
			`, ownerID, convID, unreadCount, nowISO)
		}
	}
	if strings.TrimSpace(actorUserID) != "" {
		upsertStaffConvReadPG(ctx, a, actorUserID, convID, nowISO)
	}
}

func incrementStaffConvUnreadPG(ctx context.Context, a *runtime.App, convID, nowISO string) {
	if a == nil || a.Pool == nil || strings.TrimSpace(convID) == "" {
		return
	}
	ensureStaffConvStateSchemaPG(ctx, a)
	_, _ = a.Pool.Exec(ctx, `
		UPDATE conversations.staff_conversation_states
		SET unread_count = unread_count + 1,
		    updated_at = $2
		WHERE conversation_id = $1
	`, convID, nowISO)
}

func loadUserConvUnreadMapPG(ctx context.Context, a *runtime.App, userID string) map[string]int64 {
	out := make(map[string]int64)
	if a == nil || a.Pool == nil || strings.TrimSpace(userID) == "" {
		return out
	}
	ensureStaffConvStateSchemaPG(ctx, a)
	rows, err := a.Pool.Query(ctx, `
		SELECT conversation_id, COALESCE(unread_count, 0)
		FROM conversations.staff_conversation_states
		WHERE user_id = $1
	`, userID)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var cid string
		var cnt int64
		if rows.Scan(&cid, &cnt) == nil && cid != "" {
			out[cid] = cnt
		}
	}
	return out
}
