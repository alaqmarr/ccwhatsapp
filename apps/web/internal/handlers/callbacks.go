package handlers

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

func HandleCallbackRequestsGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user := a.CurrentUser(r.Context(), r, false)
	if user == nil || !auth.HasPermission(user.Role, "inbox:view", user.Status) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "Active staff access required.",
		})
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "requests": []any{}})
		return
	}
	status := strings.TrimSpace(r.URL.Query().Get("status"))
	q := `SELECT id, conversation_id, customer_phone, COALESCE(customer_name, ''),
	             preferred_slot, COALESCE(topic, ''), status,
	             assigned_staff_id, assigned_staff_name, handled_by, created_at, updated_at
	      FROM conversations.callback_requests
	      ORDER BY created_at DESC LIMIT 200`
	args := []any{}
	if status != "" {
		q = `SELECT id, conversation_id, customer_phone, COALESCE(customer_name, ''),
		            preferred_slot, COALESCE(topic, ''), status,
		            assigned_staff_id, assigned_staff_name, handled_by, created_at, updated_at
		     FROM conversations.callback_requests
		     WHERE status = $1
		     ORDER BY created_at DESC LIMIT 200`
		args = append(args, status)
	}
	rows, err := a.Pool.Query(r.Context(), q, args...)
	if err != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to load callback requests."})
		return
	}
	defer rows.Close()

	requests := make([]map[string]any, 0)
	for rows.Next() {
		var (
			id, convID, custPhone, custName, slot, topic, st, createdAt, updatedAt string
			assignedID, assignedName, handledBy                                    *string
		)
		if rows.Scan(
			&id, &convID, &custPhone, &custName,
			&slot, &topic, &st,
			&assignedID, &assignedName, &handledBy, &createdAt, &updatedAt,
		) == nil {
			requests = append(requests, map[string]any{
				"id":                  id,
				"conversation_id":     convID,
				"customer_phone":      custPhone,
				"customer_name":       custName,
				"preferred_slot":      slot,
				"topic":               topic,
				"status":              st,
				"assigned_staff_id":   assignedID,
				"assigned_staff_name": assignedName,
				"handled_by":          handledBy,
				"created_at":          createdAt,
				"updated_at":          updatedAt,
			})
		}
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "requests": requests})
}

func HandleCallbackRequestsPATCH(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user := a.CurrentUser(r.Context(), r, false)
	if user == nil || !auth.HasPermission(user.Role, "inbox:view", user.Status) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "Active staff access required.",
		})
		return
	}
	raw, _ := runtime.ReadLimitedBody(r, 64*1024)
	var body struct {
		ID                string `json:"id"`
		Status            string `json:"status"`
		AssignedStaffID   string `json:"assignedStaffId"`
		AssignedStaffName string `json:"assignedStaffName"`
	}
	_ = json.Unmarshal(raw, &body)

	id := strings.TrimSpace(body.ID)
	status := strings.ToUpper(strings.TrimSpace(body.Status))
	assignedID := strings.TrimSpace(body.AssignedStaffID)

	if id == "" || (status == "" && assignedID == "") {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "id and status or assignedStaffId are required.",
		})
		return
	}
	if status != "" && status != "DONE" && status != "PENDING" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "status must be DONE or PENDING.",
		})
		return
	}

	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "Database unavailable."})
		return
	}
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)
	if assignedID != "" {
		_, _ = a.Pool.Exec(r.Context(), `
			UPDATE conversations.callback_requests
			SET assigned_staff_id = $1, assigned_staff_name = $2, updated_at = $3
			WHERE id = $4
		`, assignedID, strings.TrimSpace(body.AssignedStaffName), nowISO, id)
	}
	if status != "" {
		var handledBy *string
		if status == "DONE" {
			h := strings.TrimSpace(user.Name)
			if h == "" {
				h = strings.TrimSpace(user.Email)
			}
			if h == "" {
				h = "staff"
			}
			handledBy = &h
		}
		_, _ = a.Pool.Exec(r.Context(), `
			UPDATE conversations.callback_requests
			SET status = $1, handled_by = $2, updated_at = $3
			WHERE id = $4
		`, status, handledBy, nowISO, id)
	}
	invalidateDashboardCachePG(a)
	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}
