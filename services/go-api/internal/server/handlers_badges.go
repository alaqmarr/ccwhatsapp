package server

import (
	"net/http"
	"time"

	"golang.org/x/sync/errgroup"
)

var istLocation = time.FixedZone("Asia/Kolkata", 5*3600+30*60)

func parseISOAny(raw string) (time.Time, error) {
	if t, err := time.Parse(time.RFC3339Nano, raw); err == nil {
		return t, nil
	}
	if t, err := time.Parse(time.RFC3339, raw); err == nil {
		return t, nil
	}
	return time.Parse("2006-01-02 15:04:05", raw)
}

func endOfTodayIstUtcIso(now time.Time) string {
	local := now.In(istLocation)
	endLocal := time.Date(local.Year(), local.Month(), local.Day(), 23, 59, 59, 999_000_000, istLocation)
	return endLocal.UTC().Format("2006-01-02T15:04:05.000Z")
}

func (a *App) handleShellBadges(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "Method not allowed"})
		return
	}
	user := a.currentUser(r.Context(), r, false)
	if user == nil || user.Status != "ACTIVE" || user.Role == "CLIENT" {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":               true,
			"unreadChats":      0,
			"dueTasks":         0,
			"pendingCalls":     0,
			"newEnquiries":     0,
			"newJustdialLeads": 0,
		})
		return
	}

	if a.Pool == nil {
		a.proxyToNext(w, r)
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

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":               true,
		"unreadChats":      unreadChats,
		"dueTasks":         dueTasks,
		"pendingCalls":     pendingCalls,
		"newEnquiries":     newEnquiries,
		"newJustdialLeads": newJustdialLeads,
	})
}
