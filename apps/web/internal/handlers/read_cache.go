package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"ccwhatsapp-web/internal/runtime"
)

type shortTTLEntry[T any] struct {
	val       T
	expiresAt time.Time
}

type shortTTLCache[T any] struct {
	mu         sync.RWMutex
	entries    map[string]shortTTLEntry[T]
	maxEntries int
}

func newShortTTLCache[T any](maxEntries int) *shortTTLCache[T] {
	if maxEntries <= 0 {
		maxEntries = 128
	}
	return &shortTTLCache[T]{
		entries:    make(map[string]shortTTLEntry[T], maxEntries),
		maxEntries: maxEntries,
	}
}

func (c *shortTTLCache[T]) Get(key string) (T, bool) {
	now := time.Now()
	c.mu.RLock()
	ent, ok := c.entries[key]
	c.mu.RUnlock()
	if !ok || !now.Before(ent.expiresAt) {
		var zero T
		return zero, false
	}
	return ent.val, true
}

func (c *shortTTLCache[T]) Set(key string, val T, ttl time.Duration) {
	exp := time.Now().Add(ttl)
	c.mu.Lock()
	if len(c.entries) >= c.maxEntries {
		now := time.Now()
		for k, e := range c.entries {
			if !now.Before(e.expiresAt) {
				delete(c.entries, k)
			}
		}
		if len(c.entries) >= c.maxEntries {
			for k := range c.entries {
				delete(c.entries, k)
				break
			}
		}
	}
	c.entries[key] = shortTTLEntry[T]{val: val, expiresAt: exp}
	c.mu.Unlock()
}

func (c *shortTTLCache[T]) InvalidatePrefix(prefix string) {
	c.mu.Lock()
	for k := range c.entries {
		if strings.HasPrefix(k, prefix) {
			delete(c.entries, k)
		}
	}
	c.mu.Unlock()
}

func poolCacheKeyPrefix(a *runtime.App) string {
	if a == nil || a.Pool == nil {
		return "nil|"
	}
	return fmt.Sprintf("%p|", a.Pool)
}

var (
	customLinksCache        = newShortTTLCache[[]map[string]any](32)
	teamsSimpleCache        = newShortTTLCache[[]map[string]any](32)
	activeStaffCache        = newShortTTLCache[[]activeStaffOption](32)
	bridgeHealthCache       = newShortTTLCache[ecosystemBridgeHealthDTO](32)
	enqSyncThrottleCache    = newShortTTLCache[time.Time](32)
	escalationThrottleCache = newShortTTLCache[time.Time](32)
	jsonRespCache           = newShortTTLCache[[]byte](512)
)

func writeCachedJSONBytes(w http.ResponseWriter, raw []byte) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(raw)
}

func writeJSONAndCache(w http.ResponseWriter, cacheKey string, ttl time.Duration, payload any) {
	raw, err := json.Marshal(payload)
	if err != nil {
		runtime.WriteJSON(w, http.StatusOK, payload)
		return
	}
	if ttl > 0 {
		jsonRespCache.Set(cacheKey, raw, ttl)
	}
	writeCachedJSONBytes(w, raw)
}

func invalidateCustomLinksCachePG(a *runtime.App) {
	p := poolCacheKeyPrefix(a)
	customLinksCache.InvalidatePrefix(p)
	jsonRespCache.InvalidatePrefix("templates:" + p)
	jsonRespCache.InvalidatePrefix("marketing:" + p)
}

func invalidateTeamsSimpleCachePG(a *runtime.App) {
	p := poolCacheKeyPrefix(a)
	teamsSimpleCache.InvalidatePrefix(p)
	jsonRespCache.InvalidatePrefix("templates:" + p)
	jsonRespCache.InvalidatePrefix("analytics:" + p)
}

func invalidateActiveStaffCachePG(a *runtime.App) {
	activeStaffCache.InvalidatePrefix(poolCacheKeyPrefix(a))
}

func invalidateOrdersCachePG(a *runtime.App) {
	p := poolCacheKeyPrefix(a)
	jsonRespCache.InvalidatePrefix("orders:" + p)
	jsonRespCache.InvalidatePrefix("analytics:" + p)
}

func invalidateMarketingCachePG(a *runtime.App) {
	p := poolCacheKeyPrefix(a)
	jsonRespCache.InvalidatePrefix("marketing:" + p)
	jsonRespCache.InvalidatePrefix("templates:" + p)
	jsonRespCache.InvalidatePrefix("analytics:" + p)
}

func invalidateDashboardCachePG(a *runtime.App) {
	p := poolCacheKeyPrefix(a)
	jsonRespCache.InvalidatePrefix("dashboard:" + p)
}

func invalidateAnalyticsCachePG(a *runtime.App) {
	p := poolCacheKeyPrefix(a)
	jsonRespCache.InvalidatePrefix("analytics:" + p)
}

func invalidateUtmAnalyticsCachePG(a *runtime.App) {
	p := poolCacheKeyPrefix(a)
	jsonRespCache.InvalidatePrefix("utm:" + p)
}

func invalidateEnquiriesCachePG(a *runtime.App) {
	p := poolCacheKeyPrefix(a)
	jsonRespCache.InvalidatePrefix("enquiries:" + p)
	jsonRespCache.InvalidatePrefix("dashboard:" + p)
}

func invalidateJustdialCachePG(a *runtime.App) {
	p := poolCacheKeyPrefix(a)
	jsonRespCache.InvalidatePrefix("justdial:" + p)
}

func invalidateOperationalReadCachesPG(a *runtime.App) {
	invalidateDashboardCachePG(a)
	invalidateAnalyticsCachePG(a)
	invalidateOrdersCachePG(a)
	invalidateMarketingCachePG(a)
}

func listCachedTeamsSimplePG(ctx context.Context, a *runtime.App) []map[string]any {
	if a == nil || a.Pool == nil {
		return []map[string]any{}
	}
	cKey := poolCacheKeyPrefix(a) + "teams:simple"
	if cached, ok := teamsSimpleCache.Get(cKey); ok {
		return cached
	}
	rows, err := a.Pool.Query(ctx, `
		SELECT id, name, COALESCE(brand_scope, 'ALL'),
		       COALESCE(p0_wait_minutes, 5), COALESCE(p1_wait_minutes, 12)
		FROM conversations.teams
		ORDER BY priority_rank ASC, name ASC
	`)
	if err != nil {
		return []map[string]any{}
	}
	defer rows.Close()
	out := make([]map[string]any, 0, 8)
	for rows.Next() {
		var tID, tName, bScope string
		var p0, p1 int64
		if rows.Scan(&tID, &tName, &bScope, &p0, &p1) == nil {
			out = append(out, map[string]any{
				"id":            tID,
				"name":          tName,
				"brandScope":    bScope,
				"p0WaitMinutes": p0,
				"p1WaitMinutes": p1,
			})
		}
	}
	teamsSimpleCache.Set(cKey, out, 30*time.Second)
	return out
}
