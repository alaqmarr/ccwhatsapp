package handlers

import (
	"context"
	"fmt"
	"net/http"
	"sync"
	"time"

	"golang.org/x/sync/singleflight"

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

type globalBadgeCounts struct {
	adminUnreadChats int64
	newEnquiries     int64
	newJustdialLeads int64
}

var (
	badgesCacheMu         sync.RWMutex
	badgesCache           = make(map[string]cachedBadgeCounts)
	globalBadgeCountsCache = newShortTTLCache[globalBadgeCounts](32)
	globalBadgesSF         singleflight.Group
)

const badgesCacheTTL = 2 * time.Second

func invalidateBadgesCachePG(a *runtime.App) {
	badgesCacheMu.Lock()
	clear(badgesCache)
	badgesCacheMu.Unlock()
	if a != nil {
		globalBadgeCountsCache.InvalidatePrefix(poolCacheKeyPrefix(a))
	}
}

func getGlobalBadgeCountsPG(ctx context.Context, a *runtime.App) globalBadgeCounts {
	gKey := poolCacheKeyPrefix(a) + "global-badges"
	if cached, ok := globalBadgeCountsCache.Get(gKey); ok {
		return cached
	}
	v, _, _ := globalBadgesSF.Do(gKey, func() (any, error) {
		if cachedInner, ok := globalBadgeCountsCache.Get(gKey); ok {
			return cachedInner, nil
		}
		bgCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		var out globalBadgeCounts
		_ = a.Pool.QueryRow(bgCtx, `
			SELECT
				(SELECT COUNT(*) FROM conversations.conversations WHERE status != 'RESOLVED' AND COALESCE(unread_count, 0) > 0),
				(SELECT COUNT(*) FROM crm_orders.ecosystem_enquiries WHERE status = 'New'),
				(SELECT COUNT(*) FROM crm_orders.justdial_leads WHERE status = 'New')
		`).Scan(&out.adminUnreadChats, &out.newEnquiries, &out.newJustdialLeads)
		globalBadgeCountsCache.Set(gKey, out, badgesCacheTTL)
		return out, nil
	})
	if res, ok := v.(globalBadgeCounts); ok {
		return res
	}
	return globalBadgeCounts{}
}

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

	v, _, _ := badgesSF.Do(cacheKey, func() (any, error) {
		nowInner := time.Now()
		badgesCacheMu.RLock()
		if cachedInner, ok := badgesCache[cacheKey]; ok && nowInner.Before(cachedInner.expiresAt) {
			badgesCacheMu.RUnlock()
			return cachedInner, nil
		}
		badgesCacheMu.RUnlock()

		bgCtx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 5*time.Second)
		defer cancel()
		endOfTodayISO := endOfTodayIstUtcIso(nowInner)
		glob := getGlobalBadgeCountsPG(bgCtx, a)

		var out cachedBadgeCounts
		out.newEnquiries = glob.newEnquiries
		out.newJustdialLeads = glob.newJustdialLeads

		if isLeadOrAdmin {
			out.unreadChats = glob.adminUnreadChats
			_ = a.Pool.QueryRow(bgCtx, `
				SELECT
					(SELECT COUNT(*) FROM conversations.staff_tasks WHERE assigned_staff_id = $1 AND status = 'PENDING' AND due_at IS NOT NULL AND due_at <= $2),
					(SELECT COUNT(*) FROM conversations.call_dispatch_queue WHERE status != 'RESOLVED' AND (assigned_staff_id = $1 OR assigned_staff_id IS NULL OR assigned_staff_id = ''))
			`, user.ID, endOfTodayISO).Scan(&out.dueTasks, &out.pendingCalls)
		} else {
			_ = a.Pool.QueryRow(bgCtx, `
				SELECT
					(SELECT COUNT(*) FROM conversations.conversations WHERE status != 'RESOLVED' AND COALESCE(unread_count, 0) > 0 AND (assigned_staff_id = $1 OR assigned_staff_id = 'ACRIO' OR assigned_staff_id IS NULL OR assigned_staff_id = '')),
					(SELECT COUNT(*) FROM conversations.staff_tasks WHERE assigned_staff_id = $1 AND status = 'PENDING' AND due_at IS NOT NULL AND due_at <= $2),
					(SELECT COUNT(*) FROM conversations.call_dispatch_queue WHERE status != 'RESOLVED' AND (assigned_staff_id = $1 OR assigned_staff_id IS NULL OR assigned_staff_id = ''))
			`, user.ID, endOfTodayISO).Scan(&out.unreadChats, &out.dueTasks, &out.pendingCalls)
		}
		out.expiresAt = time.Now().Add(badgesCacheTTL)

		badgesCacheMu.Lock()
		if len(badgesCache) >= 512 {
			clear(badgesCache)
		}
		badgesCache[cacheKey] = out
		badgesCacheMu.Unlock()
		return out, nil
	})

	counts, _ := v.(cachedBadgeCounts)
	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":               true,
		"unreadChats":      counts.unreadChats,
		"dueTasks":         counts.dueTasks,
		"pendingCalls":     counts.pendingCalls,
		"newEnquiries":     counts.newEnquiries,
		"newJustdialLeads": counts.newJustdialLeads,
	})
}
