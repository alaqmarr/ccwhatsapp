package server

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"golang.org/x/sync/errgroup"
)

type StaffNotificationDTO struct {
	ID             string  `json:"id"`
	StaffID        string  `json:"staffId"`
	Type           string  `json:"type"`
	ConversationID string  `json:"conversationId"`
	MessageID      string  `json:"messageId"`
	FromName       string  `json:"fromName"`
	CustomerName   string  `json:"customerName"`
	Text           string  `json:"text"`
	IsRead         bool    `json:"isRead"`
	IsArchived     bool    `json:"isArchived"`
	ArchivedAt     *string `json:"archivedAt"`
	CreatedAt      string  `json:"createdAt"`
}

func normalizeNotifScope(raw string) string {
	switch strings.ToUpper(strings.TrimSpace(raw)) {
	case "ARCHIVED":
		return "ARCHIVED"
	case "ALL":
		return "ALL"
	default:
		return "ACTIVE"
	}
}

func parseNotificationIDs(raw any) []string {
	arr, ok := raw.([]any)
	if !ok {
		return nil
	}
	out := make([]string, 0, len(arr))
	for _, item := range arr {
		if s, ok := item.(string); ok {
			if t := strings.TrimSpace(s); t != "" {
				out = append(out, t)
			}
		}
	}
	return out
}

func (a *App) handleNotifications(w http.ResponseWriter, r *http.Request) {
	user := a.currentUser(r.Context(), r, false)
	if user == nil || user.Status != "ACTIVE" {
		writeJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "Active staff access required.",
		})
		return
	}

	switch r.Method {
	case http.MethodGet:
		if a.Pool == nil {
			writeJSON(w, http.StatusOK, map[string]any{
				"ok":            true,
				"notifications": []StaffNotificationDTO{},
				"unreadCount":   0,
				"archivedCount": 0,
			})
			return
		}
		showArchived := r.URL.Query().Get("archived") == "1"
		notifications := make([]StaffNotificationDTO, 0)
		var unreadCount, archivedCount int64

		g, gCtx := errgroup.WithContext(r.Context())

		g.Go(func() error {
			q := `SELECT id, staff_id, type, conversation_id, COALESCE(message_id, ''),
			             COALESCE(from_name, ''), COALESCE(customer_name, ''), COALESCE(text, ''),
			             COALESCE(is_read, 0), COALESCE(is_archived, 0), archived_at, created_at
			      FROM conversations.staff_notifications
			      WHERE staff_id = $1 AND COALESCE(is_archived, 0) = 0
			      ORDER BY created_at DESC LIMIT 40`
			if showArchived {
				q = `SELECT id, staff_id, type, conversation_id, COALESCE(message_id, ''),
				            COALESCE(from_name, ''), COALESCE(customer_name, ''), COALESCE(text, ''),
				            COALESCE(is_read, 0), COALESCE(is_archived, 0), archived_at, created_at
				     FROM conversations.staff_notifications
				     WHERE staff_id = $1 AND COALESCE(is_archived, 0) = 1
				     ORDER BY COALESCE(archived_at, created_at) DESC LIMIT 40`
			}
			rows, err := a.Pool.Query(gCtx, q, user.ID)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var n StaffNotificationDTO
				var isReadInt, isArchInt int64
				if rows.Scan(
					&n.ID, &n.StaffID, &n.Type, &n.ConversationID, &n.MessageID,
					&n.FromName, &n.CustomerName, &n.Text,
					&isReadInt, &isArchInt, &n.ArchivedAt, &n.CreatedAt,
				) == nil {
					n.IsRead = isReadInt == 1
					n.IsArchived = isArchInt == 1
					notifications = append(notifications, n)
				}
			}
			return rows.Err()
		})

		g.Go(func() error {
			return a.Pool.QueryRow(gCtx, `
				SELECT COUNT(*) FROM conversations.staff_notifications
				WHERE staff_id = $1 AND COALESCE(is_read, 0) = 0 AND COALESCE(is_archived, 0) = 0
			`, user.ID).Scan(&unreadCount)
		})

		g.Go(func() error {
			return a.Pool.QueryRow(gCtx, `
				SELECT COUNT(*) FROM conversations.staff_notifications
				WHERE staff_id = $1 AND COALESCE(is_archived, 0) = 1
			`, user.ID).Scan(&archivedCount)
		})

		if err := g.Wait(); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to load notifications."})
			return
		}

		writeJSON(w, http.StatusOK, map[string]any{
			"ok":            true,
			"notifications": notifications,
			"unreadCount":   unreadCount,
			"archivedCount": archivedCount,
		})

	case http.MethodPost:
		raw, _ := readLimitedBody(r, 128*1024)
		var body struct {
			IDs    []string `json:"ids"`
			Action string   `json:"action"`
			Scope  string   `json:"scope"`
		}
		_ = json.Unmarshal(raw, &body)
		action := strings.ToLower(strings.TrimSpace(body.Action))
		if action == "" {
			action = "mark_read"
		}

		switch action {
		case "archive", "unarchive":
			affected := a.archiveNotificationsPG(r, user.ID, body.IDs, action == "unarchive")
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "affected": affected})
		case "delete":
			deleted := a.deleteNotificationsPG(r, user.ID, body.IDs, normalizeNotifScope(body.Scope))
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "deleted": deleted})
		default:
			affected := a.markNotificationsReadPG(r, user.ID, body.IDs)
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "affected": affected})
		}

	case http.MethodPatch:
		raw, _ := readLimitedBody(r, 128*1024)
		var body struct {
			IDs    []string `json:"ids"`
			Action string   `json:"action"`
		}
		_ = json.Unmarshal(raw, &body)
		action := strings.ToLower(strings.TrimSpace(body.Action))

		switch action {
		case "archive", "unarchive":
			affected := a.archiveNotificationsPG(r, user.ID, body.IDs, action == "unarchive")
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "affected": affected})
		case "mark_read":
			affected := a.markNotificationsReadPG(r, user.ID, body.IDs)
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "affected": affected})
		default:
			writeJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "Unsupported notification action.",
			})
		}

	case http.MethodDelete:
		raw, _ := readLimitedBody(r, 128*1024)
		var body struct {
			IDs   any    `json:"ids"`
			Scope string `json:"scope"`
		}
		if len(raw) > 0 {
			_ = json.Unmarshal(raw, &body)
		}
		ids := parseNotificationIDs(body.IDs)
		if len(ids) == 0 {
			if qid := strings.TrimSpace(r.URL.Query().Get("id")); qid != "" {
				ids = []string{qid}
			}
		}
		scopeRaw := body.Scope
		if strings.TrimSpace(scopeRaw) == "" {
			scopeRaw = r.URL.Query().Get("scope")
		}
		deleted := a.deleteNotificationsPG(r, user.ID, ids, normalizeNotifScope(scopeRaw))
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "deleted": deleted})

	default:
		a.proxyToNext(w, r)
	}
}

func (a *App) markNotificationsReadPG(r *http.Request, staffID string, ids []string) int64 {
	if a.Pool == nil {
		return 0
	}
	var affected int64
	if len(ids) > 0 {
		tag, err := a.Pool.Exec(r.Context(), `
			UPDATE conversations.staff_notifications
			SET is_read = 1
			WHERE staff_id = $1 AND id = ANY($2)
		`, staffID, ids)
		if err == nil {
			affected = tag.RowsAffected()
		}
	} else {
		tag, err := a.Pool.Exec(r.Context(), `
			UPDATE conversations.staff_notifications
			SET is_read = 1
			WHERE staff_id = $1 AND COALESCE(is_archived, 0) = 0
		`, staffID)
		if err == nil {
			affected = tag.RowsAffected()
		}
	}
	if a.Hub != nil {
		a.Hub.Emit("staff:mention", map[string]any{
			"staffId": staffID,
			"action":  "read",
			"silent":  true,
		})
	}
	return affected
}

func (a *App) archiveNotificationsPG(r *http.Request, staffID string, ids []string, restore bool) int64 {
	if a.Pool == nil {
		return 0
	}
	var affected int64
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)
	if restore {
		if len(ids) > 0 {
			tag, err := a.Pool.Exec(r.Context(), `
				UPDATE conversations.staff_notifications
				SET is_archived = 0, archived_at = NULL
				WHERE staff_id = $1 AND id = ANY($2)
			`, staffID, ids)
			if err == nil {
				affected = tag.RowsAffected()
			}
		} else {
			tag, err := a.Pool.Exec(r.Context(), `
				UPDATE conversations.staff_notifications
				SET is_archived = 0, archived_at = NULL
				WHERE staff_id = $1 AND COALESCE(is_archived, 0) = 1
			`, staffID)
			if err == nil {
				affected = tag.RowsAffected()
			}
		}
	} else if len(ids) > 0 {
		tag, err := a.Pool.Exec(r.Context(), `
			UPDATE conversations.staff_notifications
			SET is_archived = 1, is_read = 1, archived_at = $1
			WHERE staff_id = $2 AND id = ANY($3)
		`, nowISO, staffID, ids)
		if err == nil {
			affected = tag.RowsAffected()
		}
	} else {
		tag, err := a.Pool.Exec(r.Context(), `
			UPDATE conversations.staff_notifications
			SET is_archived = 1, is_read = 1, archived_at = $1
			WHERE staff_id = $2 AND COALESCE(is_archived, 0) = 0
		`, nowISO, staffID)
		if err == nil {
			affected = tag.RowsAffected()
		}
	}
	if a.Hub != nil {
		act := "archived"
		if restore {
			act = "restored"
		}
		a.Hub.Emit("staff:mention", map[string]any{
			"staffId": staffID,
			"action":  act,
			"silent":  true,
		})
	}
	return affected
}

func (a *App) deleteNotificationsPG(r *http.Request, staffID string, ids []string, scope string) int64 {
	if a.Pool == nil {
		return 0
	}
	var deleted int64
	if len(ids) > 0 {
		tag, err := a.Pool.Exec(r.Context(), `
			DELETE FROM conversations.staff_notifications
			WHERE staff_id = $1 AND id = ANY($2)
		`, staffID, ids)
		if err == nil {
			deleted = tag.RowsAffected()
		}
	} else if scope == "ARCHIVED" {
		tag, err := a.Pool.Exec(r.Context(), `
			DELETE FROM conversations.staff_notifications
			WHERE staff_id = $1 AND COALESCE(is_archived, 0) = 1
		`, staffID)
		if err == nil {
			deleted = tag.RowsAffected()
		}
	} else if scope == "ACTIVE" {
		tag, err := a.Pool.Exec(r.Context(), `
			DELETE FROM conversations.staff_notifications
			WHERE staff_id = $1 AND COALESCE(is_archived, 0) = 0
		`, staffID)
		if err == nil {
			deleted = tag.RowsAffected()
		}
	} else {
		tag, err := a.Pool.Exec(r.Context(), `
			DELETE FROM conversations.staff_notifications
			WHERE staff_id = $1
		`, staffID)
		if err == nil {
			deleted = tag.RowsAffected()
		}
	}
	if a.Hub != nil {
		a.Hub.Emit("staff:mention", map[string]any{
			"staffId": staffID,
			"action":  "deleted",
			"silent":  true,
		})
	}
	return deleted
}
