package server

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"ccwhatsapp-go-api/internal/auth"
)

type QuickReplyDTO struct {
	ID         string `json:"id"`
	StaffID    string `json:"staffId"`
	StaffName  string `json:"staffName"`
	Cmd        string `json:"cmd"`
	Title      string `json:"title"`
	Body       string `json:"body"`
	IsShared   bool   `json:"isShared"`
	IsMine     bool   `json:"isMine"`
	UsageCount int64  `json:"usageCount"`
	UpdatedAt  string `json:"updatedAt"`
}

var (
	reQuickSpaces  = regexp.MustCompile(`\s+`)
	reQuickInvalid = regexp.MustCompile(`[^a-z0-9_-]`)
)

func normalizeQuickCommand(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	s = reQuickSpaces.ReplaceAllString(s, "-")
	s = reQuickInvalid.ReplaceAllString(s, "")
	if s == "" {
		return ""
	}
	return "/" + s
}

func isQuickReplyManagerRole(role string) bool {
	switch strings.ToUpper(strings.TrimSpace(role)) {
	case "DEV", "SUPERADMIN", "MANAGER", "ADMIN":
		return true
	default:
		return false
	}
}

func randomQuickReplyID() string {
	b := make([]byte, 4)
	_, _ = rand.Read(b)
	return "qr_" + hex.EncodeToString(b)
}

func (a *App) handleQuickReplies(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		user := a.currentUser(r.Context(), r, false)
		if user == nil || !auth.HasPermission(user.Role, "inbox:view", user.Status) {
			writeJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Forbidden"})
			return
		}
		if a.Pool == nil {
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "quickReplies": []QuickReplyDTO{}})
			return
		}
		rows, err := a.Pool.Query(r.Context(), `
			SELECT id, staff_id, COALESCE(staff_name, ''), cmd, title, body,
			       COALESCE(is_shared, 0), COALESCE(usage_count, 0), COALESCE(updated_at, '')
			FROM conversations.staff_quick_replies
			WHERE staff_id = $1 OR COALESCE(is_shared, 0) = 1
			ORDER BY CASE WHEN staff_id = $1 THEN 0 ELSE 1 END, usage_count DESC, updated_at DESC
		`, user.ID)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to load quick replies."})
			return
		}
		defer rows.Close()

		items := make([]QuickReplyDTO, 0)
		for rows.Next() {
			var it QuickReplyDTO
			var isSharedInt int64
			if rows.Scan(&it.ID, &it.StaffID, &it.StaffName, &it.Cmd, &it.Title, &it.Body, &isSharedInt, &it.UsageCount, &it.UpdatedAt) == nil {
				it.IsShared = isSharedInt == 1
				it.IsMine = it.StaffID == user.ID
				items = append(items, it)
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "quickReplies": items})

	case http.MethodPost:
		user := a.currentUser(r.Context(), r, false)
		if user == nil || !auth.HasPermission(user.Role, "inbox:reply", user.Status) {
			writeJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Forbidden"})
			return
		}

		raw, _ := readLimitedBody(r, 256*1024)
		var body struct {
			Action   string `json:"action"`
			ID       string `json:"id"`
			Title    string `json:"title"`
			Body     string `json:"body"`
			Cmd      string `json:"cmd"`
			IsShared bool   `json:"isShared"`
		}
		_ = json.Unmarshal(raw, &body)

		action := strings.TrimSpace(body.Action)
		if action == "" {
			action = "upsert"
		}
		nowISO := time.Now().UTC().Format(time.RFC3339Nano)

		if action == "delete" {
			id := strings.TrimSpace(body.ID)
			if id == "" {
				writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Missing id"})
				return
			}
			if a.Pool == nil {
				writeJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "Database unavailable"})
				return
			}
			var ownerID string
			err := a.Pool.QueryRow(r.Context(), `SELECT staff_id FROM conversations.staff_quick_replies WHERE id = $1 LIMIT 1`, id).Scan(&ownerID)
			if err == pgx.ErrNoRows {
				writeJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Quick reply not found."})
				return
			}
			if err != nil {
				writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to lookup quick reply."})
				return
			}
			if ownerID != user.ID && !isQuickReplyManagerRole(user.Role) {
				writeJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "You can only delete your own quick replies."})
				return
			}
			_, _ = a.Pool.Exec(r.Context(), `DELETE FROM conversations.staff_quick_replies WHERE id = $1`, id)
			writeJSON(w, http.StatusOK, map[string]any{"ok": true})
			return
		}

		if action == "increment_usage" {
			id := strings.TrimSpace(body.ID)
			if id != "" && a.Pool != nil {
				_, _ = a.Pool.Exec(r.Context(), `UPDATE conversations.staff_quick_replies SET usage_count = usage_count + 1 WHERE id = $1`, id)
			}
			writeJSON(w, http.StatusOK, map[string]any{"ok": true})
			return
		}

		title := strings.TrimSpace(body.Title)
		replyBody := strings.TrimSpace(body.Body)
		if title == "" || replyBody == "" {
			writeJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "Title and reply message text are required.",
			})
			return
		}

		cmdSrc := strings.TrimSpace(body.Cmd)
		if cmdSrc == "" {
			fields := strings.Fields(title)
			if len(fields) > 0 {
				cmdSrc = fields[0]
			} else {
				cmdSrc = "reply"
			}
		}
		cmd := normalizeQuickCommand(cmdSrc)
		if cmd == "" {
			cmd = "/reply"
		}

		reqID := strings.TrimSpace(body.ID)
		id := reqID
		if id == "" {
			id = randomQuickReplyID()
		}

		if a.Pool == nil {
			writeJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "Database unavailable"})
			return
		}

		ownerID := user.ID
		createdAt := nowISO
		var usageCount int64

		if reqID != "" {
			var exStaff, exCreated string
			var exUsage int64
			err := a.Pool.QueryRow(r.Context(), `
				SELECT staff_id, COALESCE(created_at, ''), COALESCE(usage_count, 0)
				FROM conversations.staff_quick_replies
				WHERE id = $1 LIMIT 1
			`, reqID).Scan(&exStaff, &exCreated, &exUsage)
			if err == nil {
				if exStaff != user.ID && !isQuickReplyManagerRole(user.Role) {
					writeJSON(w, http.StatusForbidden, map[string]any{
						"ok":    false,
						"error": "You can only edit your own quick replies.",
					})
					return
				}
				if exStaff != "" {
					ownerID = exStaff
				}
				if exCreated != "" {
					createdAt = exCreated
				}
				usageCount = exUsage
			}
		}

		sharedInt := 0
		if body.IsShared {
			sharedInt = 1
		}

		_, err := a.Pool.Exec(r.Context(), `
			INSERT INTO conversations.staff_quick_replies (
				id, staff_id, staff_name, cmd, title, body, is_shared, usage_count, created_at, updated_at
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
			ON CONFLICT (id) DO UPDATE SET
				cmd = EXCLUDED.cmd,
				title = EXCLUDED.title,
				body = EXCLUDED.body,
				is_shared = EXCLUDED.is_shared,
				updated_at = EXCLUDED.updated_at
		`, id, ownerID, user.Name, cmd, title, replyBody, sharedInt, usageCount, createdAt, nowISO)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to save quick reply."})
			return
		}

		writeJSON(w, http.StatusOK, map[string]any{
			"ok": true,
			"quickReply": QuickReplyDTO{
				ID:         id,
				StaffID:    ownerID,
				StaffName:  user.Name,
				Cmd:        cmd,
				Title:      title,
				Body:       replyBody,
				IsShared:   body.IsShared,
				IsMine:     true,
				UsageCount: usageCount,
				UpdatedAt:  nowISO,
			},
		})

	default:
		a.proxyToNext(w, r)
	}
}
