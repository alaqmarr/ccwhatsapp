package handlers

import (
	"net/http"
	"time"

	"golang.org/x/sync/errgroup"

	"ccwhatsapp-web/internal/runtime"
)

func HandleShellBadgesGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user := a.CurrentUser(r.Context(), r, false)
	if user == nil || user.Status != "ACTIVE" || user.Role == "CLIENT" || a.Pool == nil {
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":               true,
			"unreadChats":      0,
			"dueTasks":         0,
			"pendingCalls":     0,
			"newEnquiries":     0,
			"newJustdialLeads": 0,
		})
		return
	}

	endOfTodayISO := endOfTodayIstUtcIso(time.Now())
	isLeadOrAdmin := user.Role == "DEV" || user.Role == "SUPERADMIN" || user.Role == "ADMIN" || user.Role == "MANAGER"

	var unreadChats, dueTasks, pendingCalls, newEnquiries, newJustdialLeads int64
	g, ctx := errgroup.WithContext(r.Context())

	g.Go(func() error {
		if isLeadOrAdmin {
			_ = a.Pool.QueryRow(ctx, `SELECT COUNT(*) FROM conversations.conversations WHERE status != 'RESOLVED' AND COALESCE(unread_count, 0) > 0`).Scan(&unreadChats)
		} else {
			_ = a.Pool.QueryRow(ctx, `
				SELECT COUNT(*) FROM conversations.conversations
				WHERE status != 'RESOLVED'
				  AND COALESCE(unread_count, 0) > 0
				  AND (assigned_staff_id = $1 OR assigned_staff_id = 'ACRIO' OR assigned_staff_id IS NULL OR assigned_staff_id = '')
			`, user.ID).Scan(&unreadChats)
		}
		return nil
	})

	g.Go(func() error {
		_ = a.Pool.QueryRow(ctx, `
			SELECT COUNT(*) FROM conversations.staff_tasks
			WHERE assigned_staff_id = $1
			  AND status = 'PENDING'
			  AND due_at IS NOT NULL
			  AND due_at <= $2
		`, user.ID, endOfTodayISO).Scan(&dueTasks)
		return nil
	})

	g.Go(func() error {
		_ = a.Pool.QueryRow(ctx, `
			SELECT COUNT(*) FROM conversations.call_dispatch_queue
			WHERE status != 'RESOLVED'
			  AND (assigned_staff_id = $1 OR assigned_staff_id IS NULL OR assigned_staff_id = '')
		`, user.ID).Scan(&pendingCalls)
		return nil
	})

	g.Go(func() error {
		_ = a.Pool.QueryRow(ctx, `SELECT COUNT(*) FROM crm_orders.ecosystem_enquiries WHERE status = 'New'`).Scan(&newEnquiries)
		return nil
	})

	g.Go(func() error {
		_ = a.Pool.QueryRow(ctx, `SELECT COUNT(*) FROM crm_orders.justdial_leads WHERE status = 'New'`).Scan(&newJustdialLeads)
		return nil
	})

	_ = g.Wait()

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":               true,
		"unreadChats":      unreadChats,
		"dueTasks":         dueTasks,
		"pendingCalls":     pendingCalls,
		"newEnquiries":     newEnquiries,
		"newJustdialLeads": newJustdialLeads,
	})
}
