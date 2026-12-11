package handlers

import (
	"fmt"
	"net/http"
	"sync"
	"time"

	"ccwhatsapp-web/internal/runtime"
)

type cachedBadgeCounts struct {
	unreadChats      int64
	dueTasks         int64
	pendingCalls     int64
	newEnquiries     int64
	newJustdialLeads int64
	expiresAt        time.Time
}

var (
	badgesCacheMu sync.RWMutex
	badgesCache   = make(map[string]cachedBadgeCounts)
)

const badgesCacheTTL = 2 * time.Second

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

	isLeadOrAdmin := user.Role == "DEV" || user.Role == "SUPERADMIN" || user.Role == "ADMIN" || user.Role == "MANAGER"
	cacheKey := fmt.Sprintf("%p:%s:%t", a.Pool, user.ID, isLeadOrAdmin)
	now := time.Now()

	badgesCacheMu.RLock()
	if cached, ok := badgesCache[cacheKey]; ok && now.Before(cached.expiresAt) {
		badgesCacheMu.RUnlock()
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":               true,
			"unreadChats":      cached.unreadChats,
			"dueTasks":         cached.dueTasks,
			"pendingCalls":     cached.pendingCalls,
			"newEnquiries":     cached.newEnquiries,
			"newJustdialLeads": cached.newJustdialLeads,
		})
		return
	}
	badgesCacheMu.RUnlock()

	endOfTodayISO := endOfTodayIstUtcIso(now)
	var unreadChats, dueTasks, pendingCalls, newEnquiries, newJustdialLeads int64

	// Single round-trip scalar subqueries instead of checking out 5 concurrent pool connections.
	if isLeadOrAdmin {
		_ = a.Pool.QueryRow(r.Context(), `
			SELECT
				(SELECT COUNT(*) FROM conversations.conversations WHERE status != 'RESOLVED' AND COALESCE(unread_count, 0) > 0),
				(SELECT COUNT(*) FROM conversations.staff_tasks WHERE assigned_staff_id = $1 AND status = 'PENDING' AND due_at IS NOT NULL AND due_at <= $2),
				(SELECT COUNT(*) FROM conversations.call_dispatch_queue WHERE status != 'RESOLVED' AND (assigned_staff_id = $1 OR assigned_staff_id IS NULL OR assigned_staff_id = '')),
				(SELECT COUNT(*) FROM crm_orders.ecosystem_enquiries WHERE status = 'New'),
				(SELECT COUNT(*) FROM crm_orders.justdial_leads WHERE status = 'New')
		`, user.ID, endOfTodayISO).Scan(&unreadChats, &dueTasks, &pendingCalls, &newEnquiries, &newJustdialLeads)
	} else {
		_ = a.Pool.QueryRow(r.Context(), `
			SELECT
				(SELECT COUNT(*) FROM conversations.conversations WHERE status != 'RESOLVED' AND COALESCE(unread_count, 0) > 0 AND (assigned_staff_id = $1 OR assigned_staff_id = 'ACRIO' OR assigned_staff_id IS NULL OR assigned_staff_id = '')),
				(SELECT COUNT(*) FROM conversations.staff_tasks WHERE assigned_staff_id = $1 AND status = 'PENDING' AND due_at IS NOT NULL AND due_at <= $2),
				(SELECT COUNT(*) FROM conversations.call_dispatch_queue WHERE status != 'RESOLVED' AND (assigned_staff_id = $1 OR assigned_staff_id IS NULL OR assigned_staff_id = '')),
				(SELECT COUNT(*) FROM crm_orders.ecosystem_enquiries WHERE status = 'New'),
				(SELECT COUNT(*) FROM crm_orders.justdial_leads WHERE status = 'New')
		`, user.ID, endOfTodayISO).Scan(&unreadChats, &dueTasks, &pendingCalls, &newEnquiries, &newJustdialLeads)
	}

	badgesCacheMu.Lock()
	if len(badgesCache) >= 512 {
		clear(badgesCache)
	}
	badgesCache[cacheKey] = cachedBadgeCounts{
		unreadChats:      unreadChats,
		dueTasks:         dueTasks,
		pendingCalls:     pendingCalls,
		newEnquiries:     newEnquiries,
		newJustdialLeads: newJustdialLeads,
		expiresAt:        time.Now().Add(badgesCacheTTL),
	}
	badgesCacheMu.Unlock()

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":               true,
		"unreadChats":      unreadChats,
		"dueTasks":         dueTasks,
		"pendingCalls":     pendingCalls,
		"newEnquiries":     newEnquiries,
		"newJustdialLeads": newJustdialLeads,
	})
}
