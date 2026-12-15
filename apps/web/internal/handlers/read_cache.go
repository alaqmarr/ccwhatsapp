package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"golang.org/x/sync/errgroup"
	"golang.org/x/sync/singleflight"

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
	convDrawerCache         = newShortTTLCache[map[string]any](256)
	dashboardTeamCache      = newShortTTLCache[dashboardTeamSnapshot](16)
	enqSyncThrottleCache    = newShortTTLCache[time.Time](32)
	escalationThrottleCache = newShortTTLCache[time.Time](32)
	jsonRespCache           = newShortTTLCache[[]byte](512)
	swrRespCache            = newSWRCache(512)

	jsonRespSF      singleflight.Group
	swrRespSF       singleflight.Group
	teamsSimpleSF   singleflight.Group
	customLinksSF   singleflight.Group
	activeStaffSF   singleflight.Group
	convDrawerSF    singleflight.Group
	contactsMetaSF  singleflight.Group
	badgesSF        singleflight.Group
	dashboardTeamSF singleflight.Group
)

type swrCacheEntry struct {
	raw        []byte
	freshUntil time.Time
	staleUntil time.Time
}

type swrCache struct {
	mu         sync.RWMutex
	entries    map[string]swrCacheEntry
	maxEntries int
}

func newSWRCache(maxEntries int) *swrCache {
	if maxEntries <= 0 {
		maxEntries = 128
	}
	return &swrCache{
		entries:    make(map[string]swrCacheEntry, maxEntries),
		maxEntries: maxEntries,
	}
}

func (c *swrCache) Get(key string) (raw []byte, isFresh bool, isStaleHit bool) {
	now := time.Now()
	c.mu.RLock()
	ent, ok := c.entries[key]
	c.mu.RUnlock()
	if !ok || !now.Before(ent.staleUntil) {
		return nil, false, false
	}
	if now.Before(ent.freshUntil) {
		return ent.raw, true, false
	}
	return ent.raw, false, true
}

func (c *swrCache) Set(key string, raw []byte, freshTTL, staleTTL time.Duration) {
	if staleTTL < freshTTL {
		staleTTL = freshTTL
	}
	now := time.Now()
	c.mu.Lock()
	if len(c.entries) >= c.maxEntries {
		for k, e := range c.entries {
			if !now.Before(e.staleUntil) {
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
	c.entries[key] = swrCacheEntry{
		raw:        raw,
		freshUntil: now.Add(freshTTL),
		staleUntil: now.Add(staleTTL),
	}
	c.mu.Unlock()
}

func (c *swrCache) InvalidatePrefix(prefix string) {
	c.mu.Lock()
	for k := range c.entries {
		if strings.HasPrefix(k, prefix) {
			delete(c.entries, k)
		}
	}
	c.mu.Unlock()
}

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
	if ttl > 0 && cacheKey != "" {
		jsonRespCache.Set(cacheKey, raw, ttl)
	}
	writeCachedJSONBytes(w, raw)
}

func getOrComputeJSONCache(
	ctx context.Context,
	w http.ResponseWriter,
	cacheKey string,
	ttl time.Duration,
	compute func(bgCtx context.Context) (any, error),
) bool {
	if cacheKey != "" {
		if cached, ok := jsonRespCache.Get(cacheKey); ok {
			writeCachedJSONBytes(w, cached)
			return true
		}
		v, err, _ := jsonRespSF.Do(cacheKey, func() (any, error) {
			if cachedInner, ok := jsonRespCache.Get(cacheKey); ok {
				return cachedInner, nil
			}
			bgCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
			defer cancel()
			payload, cErr := compute(bgCtx)
			if cErr != nil {
				return nil, cErr
			}
			raw, mErr := json.Marshal(payload)
			if mErr != nil {
				return nil, mErr
			}
			if ttl > 0 {
				jsonRespCache.Set(cacheKey, raw, ttl)
			}
			return raw, nil
		})
		if err != nil {
			return false
		}
		if raw, ok := v.([]byte); ok {
			writeCachedJSONBytes(w, raw)
			return true
		}
		return false
	}

	payload, err := compute(ctx)
	if err != nil {
		return false
	}
	runtime.WriteJSON(w, http.StatusOK, payload)
	return true
}

func getOrComputeJSONCacheSWR(
	ctx context.Context,
	w http.ResponseWriter,
	cacheKey string,
	freshTTL time.Duration,
	staleTTL time.Duration,
	compute func(bgCtx context.Context) (any, error),
) bool {
	if cacheKey == "" {
		payload, err := compute(ctx)
		if err != nil {
			return false
		}
		runtime.WriteJSON(w, http.StatusOK, payload)
		return true
	}

	raw, isFresh, isStale := swrRespCache.Get(cacheKey)
	if isFresh {
		writeCachedJSONBytes(w, raw)
		return true
	}
	if isStale {
		writeCachedJSONBytes(w, raw)
		go func() {
			_, _, _ = swrRespSF.Do(cacheKey, func() (any, error) {
				bgCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
				defer cancel()
				payload, cErr := compute(bgCtx)
				if cErr != nil {
					return nil, cErr
				}
				freshRaw, mErr := json.Marshal(payload)
				if mErr != nil {
					return nil, mErr
				}
				if freshTTL > 0 {
					swrRespCache.Set(cacheKey, freshRaw, freshTTL, staleTTL)
				}
				return freshRaw, nil
			})
		}()
		return true
	}

	v, err, _ := swrRespSF.Do(cacheKey, func() (any, error) {
		if innerRaw, fOk, _ := swrRespCache.Get(cacheKey); fOk {
			return innerRaw, nil
		}
		bgCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
		defer cancel()
		payload, cErr := compute(bgCtx)
		if cErr != nil {
			return nil, cErr
		}
		freshRaw, mErr := json.Marshal(payload)
		if mErr != nil {
			return nil, mErr
		}
		if freshTTL > 0 {
			swrRespCache.Set(cacheKey, freshRaw, freshTTL, staleTTL)
		}
		return freshRaw, nil
	})
	if err != nil {
		return false
	}
	if outRaw, ok := v.([]byte); ok {
		writeCachedJSONBytes(w, outRaw)
		return true
	}
	return false
}

func invalidateConversationDetailCachePG(a *runtime.App, convID string) {
	p := poolCacheKeyPrefix(a)
	if strings.TrimSpace(convID) != "" {
		jsonRespCache.InvalidatePrefix("convdetail:" + p + strings.TrimSpace(convID) + "|")
		return
	}
	jsonRespCache.InvalidatePrefix("convdetail:" + p)
}

func invalidateConversationDrawerCachePG(a *runtime.App) {
	convDrawerCache.InvalidatePrefix(poolCacheKeyPrefix(a))
	invalidateConversationDetailCachePG(a, "")
}

func invalidateCustomLinksCachePG(a *runtime.App) {
	p := poolCacheKeyPrefix(a)
	customLinksCache.InvalidatePrefix(p)
	jsonRespCache.InvalidatePrefix("templates:" + p)
	jsonRespCache.InvalidatePrefix("marketing:" + p)
	invalidateConversationDrawerCachePG(a)
}

func invalidateTeamsCachePG(a *runtime.App) {
	p := poolCacheKeyPrefix(a)
	teamsSimpleCache.InvalidatePrefix(p)
	jsonRespCache.InvalidatePrefix("teams:" + p)
	jsonRespCache.InvalidatePrefix("templates:" + p)
	jsonRespCache.InvalidatePrefix("analytics:" + p)
}

func invalidateTeamsSimpleCachePG(a *runtime.App) {
	invalidateTeamsCachePG(a)
}

func invalidateStaffCachePG(a *runtime.App) {
	p := poolCacheKeyPrefix(a)
	activeStaffCache.InvalidatePrefix(p)
	jsonRespCache.InvalidatePrefix("staff:" + p)
	jsonRespCache.InvalidatePrefix("teams:" + p)
}

func invalidateActiveStaffCachePG(a *runtime.App) {
	invalidateStaffCachePG(a)
}

func invalidateContactsCachePG(a *runtime.App) {
	if a == nil {
		return
	}
	p := poolCacheKeyPrefix(a)
	if a.Pool != nil {
		contactsMetaMu.Lock()
		delete(contactsMetaCache, fmt.Sprintf("%p", a.Pool))
		contactsMetaMu.Unlock()
	}
	jsonRespCache.InvalidatePrefix("contacts:" + p)
	swrRespCache.InvalidatePrefix("contacts:" + p)
	invalidateConversationDrawerCachePG(a)
}

func invalidateOrdersCachePG(a *runtime.App) {
	p := poolCacheKeyPrefix(a)
	jsonRespCache.InvalidatePrefix("orders:" + p)
	jsonRespCache.InvalidatePrefix("analytics:" + p)
	invalidateConversationDrawerCachePG(a)
}

func invalidateMarketingCachePG(a *runtime.App) {
	p := poolCacheKeyPrefix(a)
	jsonRespCache.InvalidatePrefix("marketing:" + p)
	jsonRespCache.InvalidatePrefix("templates:" + p)
	jsonRespCache.InvalidatePrefix("analytics:" + p)
}

func invalidateDashboardCachePG(a *runtime.App) {
	p := poolCacheKeyPrefix(a)
	dashboardTeamCache.InvalidatePrefix(p)
	jsonRespCache.InvalidatePrefix("dashboard:" + p)
	invalidateBadgesCachePG(a)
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
	invalidateConversationDrawerCachePG(a)
	invalidateBadgesCachePG(a)
}

func invalidateJustdialCachePG(a *runtime.App) {
	p := poolCacheKeyPrefix(a)
	jsonRespCache.InvalidatePrefix("justdial:" + p)
	invalidateBadgesCachePG(a)
}

func invalidateOperationalReadCachesPG(a *runtime.App) {
	invalidateDashboardCachePG(a)
	invalidateAnalyticsCachePG(a)
	invalidateOrdersCachePG(a)
	invalidateMarketingCachePG(a)
}

func init() {
	runtime.RegisterExternalEventInvalidator(func(a *runtime.App, eventType string) {
		switch eventType {
		case "message:new", "note:new", "conversation:updated", "conversation:assigned", "conversation:escalated", "chat:escalated", "conversation:resolved", "message:status", "task:updated", "callback:new", "call_queue:updated":
			invalidateDashboardCachePG(a)
			invalidateConversationDrawerCachePG(a)
			invalidateBadgesCachePG(a)
		case "order:updated", "quotation:updated":
			invalidateOrdersCachePG(a)
			invalidateAnalyticsCachePG(a)
			invalidateDashboardCachePG(a)
			invalidateConversationDrawerCachePG(a)
		case "enquiry:updated":
			invalidateEnquiriesCachePG(a)
			invalidateBadgesCachePG(a)
		case "justdial:updated":
			invalidateJustdialCachePG(a)
			invalidateBadgesCachePG(a)
		case "broadcast:progress", "template:updated":
			invalidateMarketingCachePG(a)
		case "staff:approval_changed", "staff:availability_changed":
			invalidateStaffCachePG(a)
			invalidateTeamsCachePG(a)
			if a != nil {
				a.InvalidateTeamMapCache()
			}
		case "settings:updated":
			if a != nil {
				a.InvalidateFacebookConfigCache()
			}
			invalidateStaffCachePG(a)
			invalidateTeamsCachePG(a)
		case "ai:training_updated":
			invalidateMediaLibraryCache()
		}
	})

	runtime.RegisterStartupWarmer(func(a *runtime.App) {
		if a == nil || a.Pool == nil {
			return
		}
		ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
		defer cancel()
		g, gCtx := errgroup.WithContext(ctx)
		g.Go(func() error {
			_ = a.GetFacebookConfig(gCtx)
			return nil
		})
		g.Go(func() error {
			_ = loadInternalTeamPhoneMapPG(gCtx, a)
			return nil
		})
		g.Go(func() error {
			_ = listCachedTeamsSimplePG(gCtx, a)
			return nil
		})
		g.Go(func() error {
			_ = listActiveNonClientStaffPG(gCtx, a)
			return nil
		})
		g.Go(func() error {
			_ = listCustomLinksSlicePG(a, nil)
			return nil
		})
		g.Go(func() error {
			warmContactsMetaCachePG(gCtx, a)
			return nil
		})
		_ = g.Wait()
	})
}

func listCachedTeamsSimplePG(ctx context.Context, a *runtime.App) []map[string]any {
	if a == nil || a.Pool == nil {
		return []map[string]any{}
	}
	cKey := poolCacheKeyPrefix(a) + "teams:simple"
	if cached, ok := teamsSimpleCache.Get(cKey); ok {
		return cached
	}
	v, _, _ := teamsSimpleSF.Do(cKey, func() (any, error) {
		if cachedInner, ok := teamsSimpleCache.Get(cKey); ok {
			return cachedInner, nil
		}
		bgCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
		defer cancel()
		rows, err := a.Pool.Query(bgCtx, `
			SELECT id, name, COALESCE(brand_scope, 'ALL'),
			       COALESCE(p0_wait_minutes, 5), COALESCE(p1_wait_minutes, 12)
			FROM conversations.teams
			ORDER BY priority_rank ASC, name ASC
		`)
		if err != nil {
			return []map[string]any{}, nil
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
		return out, nil
	})
	if res, ok := v.([]map[string]any); ok {
		return res
	}
	return []map[string]any{}
}
