package runtime

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
	"golang.org/x/sync/singleflight"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/config"
	"ccwhatsapp-web/internal/ratelimit"
	"ccwhatsapp-web/internal/sse"
)

type ChatPresenceViewer struct {
	UserID    string `json:"userId"`
	UserName  string `json:"userName"`
	State     string `json:"state"`
	UpdatedAt int64  `json:"updatedAt"`
}

type InternalTeamPhoneEntry struct {
	ID         string
	Name       string
	Role       string
	Department string
	PhoneKey   string
}

type FacebookConfig struct {
	Mode                  string
	PhoneNumberID         string
	SystemUserAccessToken string
	MetaAppSecret         string
	WebhookVerifyToken    string
}

type cachedSessionEntry struct {
	user             auth.AuthenticatedUser
	expiresAt        time.Time
	sessionExpiresAt time.Time
	lastRenewedAt    time.Time
}

const (
	sessionCacheTTL        = 10 * time.Second
	maxSessionCacheEntries = 2048
	sessionRenewCooldown   = 10 * time.Minute
)

type App struct {
	Cfg           *config.Config
	Pool          *pgxpool.Pool
	Redis         *redis.Client
	Sessions      auth.SessionStore
	Hub           *sse.Hub
	Limiter       *ratelimit.Limiter
	BuildResolver *config.BuildResolver

	PresenceMu    sync.Mutex
	LocalPresence map[string]map[string]ChatPresenceViewer

	TeamMapMu      sync.RWMutex
	TeamMapCached  map[string]InternalTeamPhoneEntry
	TeamMapExpires time.Time

	FacebookCfgMu      sync.RWMutex
	FacebookCfgCached  FacebookConfig
	FacebookCfgExpires time.Time

	SessionCacheMu    sync.RWMutex
	SessionCache      map[string]cachedSessionEntry
	sessionCacheEpoch uint64
	sessionSF         singleflight.Group

	PoolMu sync.RWMutex
}

var (
	sharedOnce sync.Once
	sharedApp  *App

	extInvalidatorMu sync.RWMutex
	extInvalidatorFn func(a *App, eventType string)

	startupWarmersMu sync.Mutex
	startupWarmers   []func(a *App)
)

// RegisterExternalEventInvalidator registers a callback invoked whenever an external worker event arrives over Redis Pub/Sub.
func RegisterExternalEventInvalidator(fn func(a *App, eventType string)) {
	extInvalidatorMu.Lock()
	extInvalidatorFn = fn
	extInvalidatorMu.Unlock()
}

// RegisterStartupWarmer registers a non-blocking warm-up callback executed once the shared runtime is ready.
func RegisterStartupWarmer(fn func(a *App)) {
	if fn == nil {
		return
	}
	startupWarmersMu.Lock()
	startupWarmers = append(startupWarmers, fn)
	existing := sharedApp
	startupWarmersMu.Unlock()
	if existing != nil {
		go fn(existing)
	}
}

func runStartupWarmers(app *App) {
	if app == nil {
		return
	}
	startupWarmersMu.Lock()
	fns := append([]func(a *App){}, startupWarmers...)
	startupWarmersMu.Unlock()
	for _, fn := range fns {
		if fn != nil {
			go fn(app)
		}
	}
}

func attachExternalEventInvalidator(app *App) {
	if app == nil || app.Hub == nil {
		return
	}
	app.Hub.OnExternalEvent = func(eventType string) {
		extInvalidatorMu.RLock()
		fn := extInvalidatorFn
		extInvalidatorMu.RUnlock()
		if fn != nil {
			fn(app, eventType)
		}
	}
}

// Shared returns the single process-wide Go runtime instance shared by all route.go handlers.
func Shared() *App {
	sharedOnce.Do(func() {
		cfg := config.Load()
		ctx := context.Background()

		var pool *pgxpool.Pool
		lowerDB := strings.ToLower(cfg.DatabaseURL)
		if strings.HasPrefix(lowerDB, "postgres://") || strings.HasPrefix(lowerDB, "postgresql://") {
			poolCfg, err := pgxpool.ParseConfig(cfg.DatabaseURL)
			if err != nil {
				log.Printf("[go-routes] Invalid DATABASE_URL: %v", err)
			} else {
				poolCfg.MaxConns = 25
				poolCfg.MinConns = 4
				poolCfg.MaxConnLifetime = 30 * time.Minute
				poolCfg.HealthCheckPeriod = 30 * time.Second
				p, err := pgxpool.NewWithConfig(ctx, poolCfg)
				if err != nil {
					log.Printf("[go-routes] Failed to create PostgreSQL pool: %v", err)
				} else {
					pool = p
					pingCtx, pingCancel := context.WithTimeout(ctx, 5*time.Second)
					if err := pool.Ping(pingCtx); err != nil {
						log.Printf("[go-routes] Initial PostgreSQL ping warning: %v", err)
					}
					pingCancel()
				}
			}
		}

		var rdb *redis.Client
		if !cfg.RedisDisabled && cfg.RedisURL != "" {
			opts, err := redis.ParseURL(cfg.RedisURL)
			if err == nil {
				opts.DialTimeout = 800 * time.Millisecond
				opts.ReadTimeout = 1200 * time.Millisecond
				opts.WriteTimeout = 1200 * time.Millisecond
				client := redis.NewClient(opts)
				pCtx, pCancel := context.WithTimeout(ctx, 1*time.Second)
				if err := client.Ping(pCtx).Err(); err != nil {
					log.Printf("[go-routes] Redis initial ping warning (reconnecting automatically): %v", err)
				}
				pCancel()
				rdb = client
			}
		}

		hub := sse.NewHub(rdb)
		sharedApp = &App{
			Cfg:           cfg,
			Pool:          pool,
			Redis:         rdb,
			Sessions:      auth.NewPGSessionStore(pool),
			Hub:           hub,
			Limiter:       ratelimit.NewLimiter(),
			BuildResolver: config.NewBuildResolver(cfg.RepoRoot),
			LocalPresence: make(map[string]map[string]ChatPresenceViewer),
			SessionCache:  make(map[string]cachedSessionEntry),
		}
		attachExternalEventInvalidator(sharedApp)
		hub.Start(ctx)
		go runStartupWarmers(sharedApp)
	})
	return sharedApp
}

// NewForTest builds an isolated App instance for Go unit and parity tests.
func NewForTest(cfg *config.Config, pool *pgxpool.Pool, rdb *redis.Client, sessions auth.SessionStore, hub *sse.Hub) *App {
	if cfg == nil {
		cfg = config.Load()
	}
	if sessions == nil && pool != nil {
		sessions = auth.NewPGSessionStore(pool)
	}
	if hub == nil {
		hub = sse.NewHub(rdb)
	}
	app := &App{
		Cfg:           cfg,
		Pool:          pool,
		Redis:         rdb,
		Sessions:      sessions,
		Hub:           hub,
		Limiter:       ratelimit.NewLimiter(),
		BuildResolver: config.NewBuildResolver(cfg.RepoRoot),
		LocalPresence: make(map[string]map[string]ChatPresenceViewer),
		SessionCache:  make(map[string]cachedSessionEntry),
	}
	attachExternalEventInvalidator(app)
	return app
}

func hashSessionTokenKey(tok string) string {
	sum := sha256.Sum256([]byte(tok))
	return hex.EncodeToString(sum[:])
}

func (a *App) InvalidateSessionToken(token string) {
	if a == nil || strings.TrimSpace(token) == "" {
		return
	}
	key := hashSessionTokenKey(strings.TrimSpace(token))
	a.SessionCacheMu.Lock()
	a.sessionCacheEpoch++
	delete(a.SessionCache, key)
	a.SessionCacheMu.Unlock()
}

func (a *App) InvalidateUserSessions(userID string) {
	if a == nil || strings.TrimSpace(userID) == "" {
		return
	}
	a.SessionCacheMu.Lock()
	a.sessionCacheEpoch++
	for k, entry := range a.SessionCache {
		if entry.user.ID == userID {
			delete(a.SessionCache, k)
		}
	}
	a.SessionCacheMu.Unlock()
}

func (a *App) InvalidateTeamMapCache() {
	if a == nil {
		return
	}
	a.TeamMapMu.Lock()
	a.TeamMapExpires = time.Time{}
	a.TeamMapCached = nil
	a.TeamMapMu.Unlock()
}

// PoolSafe returns the active pgxpool.Pool synchronized with EnsurePool.
func (a *App) PoolSafe() *pgxpool.Pool {
	if a == nil {
		return nil
	}
	a.PoolMu.RLock()
	p := a.Pool
	a.PoolMu.RUnlock()
	return p
}

// EnsurePool attempts lazy PG pool recovery if the runtime started before PostgreSQL was reachable.
func (a *App) EnsurePool(ctx context.Context) *pgxpool.Pool {
	if a == nil {
		return nil
	}
	a.PoolMu.RLock()
	existingPool := a.Pool
	a.PoolMu.RUnlock()
	if existingPool != nil {
		return existingPool
	}
	if a.Cfg == nil || strings.TrimSpace(a.Cfg.DatabaseURL) == "" {
		return nil
	}
	lowerDB := strings.ToLower(a.Cfg.DatabaseURL)
	if !strings.HasPrefix(lowerDB, "postgres://") && !strings.HasPrefix(lowerDB, "postgresql://") {
		return nil
	}
	a.PoolMu.Lock()
	defer a.PoolMu.Unlock()
	if a.Pool != nil {
		return a.Pool
	}
	poolCfg, err := pgxpool.ParseConfig(a.Cfg.DatabaseURL)
	if err != nil {
		return nil
	}
	poolCfg.MaxConns = 25
	poolCfg.MinConns = 4
	poolCfg.MaxConnLifetime = 30 * time.Minute
	poolCfg.HealthCheckPeriod = 30 * time.Second
	p, err := pgxpool.NewWithConfig(ctx, poolCfg)
	if err != nil {
		return nil
	}
	pingCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	err = p.Ping(pingCtx)
	cancel()
	if err != nil {
		p.Close()
		return nil
	}
	a.Pool = p
	a.Sessions = auth.NewPGSessionStore(p)
	return a.Pool
}

func parseSessionExpiryTime(raw string) time.Time {
	s := strings.TrimSpace(raw)
	if s == "" {
		return time.Time{}
	}
	if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
		return t.UTC()
	}
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t.UTC()
	}
	if t, err := time.Parse("2006-01-02 15:04:05", s); err == nil {
		return t.UTC()
	}
	return time.Time{}
}

func (a *App) maybeRenewSession(ctx context.Context, sessStore auth.SessionStore, tok string, cacheKey string, sessExp time.Time) string {
	if a == nil || tok == "" || sessExp.IsZero() {
		return ""
	}
	now := time.Now().UTC()
	if time.Until(sessExp) >= auth.SessionRenewThreshold {
		return ""
	}
	extStore, ok := sessStore.(auth.SessionExpiryStore)
	if !ok {
		return ""
	}

	var prevRenewedAt time.Time
	claimed := false
	a.SessionCacheMu.Lock()
	if entry, exists := a.SessionCache[cacheKey]; exists {
		if entry.lastRenewedAt.IsZero() || now.Sub(entry.lastRenewedAt) >= sessionRenewCooldown {
			prevRenewedAt = entry.lastRenewedAt
			entry.lastRenewedAt = now
			a.SessionCache[cacheKey] = entry
			claimed = true
		}
	}
	a.SessionCacheMu.Unlock()
	if !claimed {
		return ""
	}

	nextExp := now.Add(auth.SessionTTL)
	nextExpISO := nextExp.Format("2006-01-02T15:04:05.000Z")
	bgCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 1500*time.Millisecond)
	defer cancel()
	if err := extStore.ExtendSessionExpiry(bgCtx, tok, nextExpISO); err != nil {
		a.SessionCacheMu.Lock()
		if entry, exists := a.SessionCache[cacheKey]; exists && entry.lastRenewedAt.Equal(now) {
			entry.lastRenewedAt = prevRenewedAt
			a.SessionCache[cacheKey] = entry
		}
		a.SessionCacheMu.Unlock()
		return ""
	}

	a.SessionCacheMu.Lock()
	if entry, exists := a.SessionCache[cacheKey]; exists && entry.lastRenewedAt.Equal(now) {
		entry.sessionExpiresAt = nextExp
		a.SessionCache[cacheKey] = entry
	}
	a.SessionCacheMu.Unlock()
	return tok
}

func (a *App) CurrentUserWithStatus(ctx context.Context, r *http.Request, allowQueryToken bool) (*auth.AuthenticatedUser, error, string) {
	if a == nil {
		return nil, nil, ""
	}
	a.PoolMu.RLock()
	sessStore := a.Sessions
	a.PoolMu.RUnlock()
	if sessStore == nil {
		if a.EnsurePool(ctx) == nil {
			return nil, nil, ""
		}
		a.PoolMu.RLock()
		sessStore = a.Sessions
		a.PoolMu.RUnlock()
		if sessStore == nil {
			return nil, nil, ""
		}
	}
	tok := auth.ExtractSessionToken(r, allowQueryToken)
	if tok == "" {
		return nil, nil, ""
	}
	cacheKey := hashSessionTokenKey(tok)
	now := time.Now().UTC()
	a.SessionCacheMu.RLock()
	if entry, ok := a.SessionCache[cacheKey]; ok && now.Before(entry.expiresAt) {
		copyUser := entry.user
		sessExp := entry.sessionExpiresAt
		a.SessionCacheMu.RUnlock()
		renewedTok := a.maybeRenewSession(ctx, sessStore, tok, cacheKey, sessExp)
		return &copyUser, nil, renewedTok
	}
	a.SessionCacheMu.RUnlock()

	type sfSessionResult struct {
		user       *auth.AuthenticatedUser
		sessExp    time.Time
		renewedTok string
	}
	v, err, _ := a.sessionSF.Do(cacheKey, func() (any, error) {
		nowInner := time.Now().UTC()
		a.SessionCacheMu.RLock()
		epochBefore := a.sessionCacheEpoch
		if entry, ok := a.SessionCache[cacheKey]; ok && nowInner.Before(entry.expiresAt) {
			copyUser := entry.user
			sessExp := entry.sessionExpiresAt
			a.SessionCacheMu.RUnlock()
			return sfSessionResult{
				user:       &copyUser,
				sessExp:    sessExp,
				renewedTok: a.maybeRenewSession(ctx, sessStore, tok, cacheKey, sessExp),
			}, nil
		}
		a.SessionCacheMu.RUnlock()

		var (
			userOut *auth.AuthenticatedUser
			expRaw  string
			err     error
		)
		for attempt := 0; attempt < 2; attempt++ {
			bgCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
			if extStore, ok := sessStore.(auth.SessionExpiryStore); ok {
				userOut, expRaw, err = extStore.GetSessionUserWithExpiryByToken(bgCtx, tok)
			} else {
				userOut, err = sessStore.GetSessionUserByToken(bgCtx, tok)
			}
			cancel()
			if err == nil {
				break
			}
			if attempt == 0 {
				time.Sleep(75 * time.Millisecond)
			}
		}
		if err != nil {
			log.Printf("[go-routes] session lookup error: %v", err)
			return sfSessionResult{}, err
		}
		sessExp := parseSessionExpiryTime(expRaw)
		if userOut != nil {
			a.SessionCacheMu.Lock()
			if a.sessionCacheEpoch == epochBefore {
				if a.SessionCache == nil {
					a.SessionCache = make(map[string]cachedSessionEntry)
				}
				if len(a.SessionCache) >= maxSessionCacheEntries {
					for k, v := range a.SessionCache {
						if !nowInner.Before(v.expiresAt) {
							delete(a.SessionCache, k)
						}
					}
					if len(a.SessionCache) >= maxSessionCacheEntries {
						clear(a.SessionCache)
					}
				}
				a.SessionCache[cacheKey] = cachedSessionEntry{
					user:             *userOut,
					expiresAt:        nowInner.Add(sessionCacheTTL),
					sessionExpiresAt: sessExp,
				}
			}
			a.SessionCacheMu.Unlock()
		}
		renewedTok := a.maybeRenewSession(ctx, sessStore, tok, cacheKey, sessExp)
		return sfSessionResult{
			user:       userOut,
			sessExp:    sessExp,
			renewedTok: renewedTok,
		}, nil
	})
	if err != nil {
		return nil, err, ""
	}
	res, _ := v.(sfSessionResult)
	if res.user == nil {
		return nil, nil, ""
	}
	copyU := *res.user
	return &copyU, nil, res.renewedTok
}

func (a *App) CurrentUser(ctx context.Context, r *http.Request, allowQueryToken bool) *auth.AuthenticatedUser {
	u, _, _ := a.CurrentUserWithStatus(ctx, r, allowQueryToken)
	return u
}

func (a *App) InvalidateFacebookConfigCache() {
	if a == nil {
		return
	}
	a.FacebookCfgMu.Lock()
	a.FacebookCfgExpires = time.Time{}
	a.FacebookCfgMu.Unlock()
}

func (a *App) GetFacebookConfig(ctx context.Context) FacebookConfig {
	a.FacebookCfgMu.RLock()
	if time.Now().Before(a.FacebookCfgExpires) {
		cached := a.FacebookCfgCached
		a.FacebookCfgMu.RUnlock()
		return cached
	}
	a.FacebookCfgMu.RUnlock()

	cfg := FacebookConfig{
		Mode: "SANDBOX_SIMULATOR",
	}
	if a.Cfg != nil {
		cfg.PhoneNumberID = strings.TrimSpace(a.Cfg.WhatsAppPhoneNumberID)
		cfg.SystemUserAccessToken = strings.TrimSpace(a.Cfg.MetaAccessToken)
		cfg.MetaAppSecret = strings.TrimSpace(a.Cfg.MetaAppSecret)
		cfg.WebhookVerifyToken = strings.TrimSpace(a.Cfg.WebhookVerifyToken)
		if strings.TrimSpace(a.Cfg.WhatsAppMode) != "" {
			cfg.Mode = strings.TrimSpace(a.Cfg.WhatsAppMode)
		}
	}
	if cfg.WebhookVerifyToken == "" {
		cfg.WebhookVerifyToken = "cc_whatsapp_verify_2026"
	}

	pool := a.PoolSafe()
	dbReadOK := pool == nil
	dbModeOverride := ""
	dbHasValidPair := false
	if pool != nil {
		rows, err := pool.Query(ctx, `
			SELECT key, value_json FROM core_auth.setup_state
			WHERE key IN ('facebook_whatsapp_config', 'facebook_config')
		`)
		if err == nil {
			dbReadOK = true
			byKey := make(map[string]string, 2)
			for rows.Next() {
				var k, v string
				if rows.Scan(&k, &v) == nil && strings.TrimSpace(v) != "" {
					byKey[k] = v
				}
			}
			rows.Close()
			if rows.Err() != nil {
				dbReadOK = false
			}
			for _, k := range []string{"facebook_config", "facebook_whatsapp_config"} {
				rawJSON, ok := byKey[k]
				if !ok {
					continue
				}
				var dbCfg struct {
					Mode                  string `json:"mode"`
					PhoneNumberID         string `json:"phoneNumberId"`
					SystemUserAccessToken string `json:"systemUserAccessToken"`
					MetaAppSecret         string `json:"metaAppSecret"`
					WebhookVerifyToken    string `json:"webhookVerifyToken"`
				}
				if json.Unmarshal([]byte(rawJSON), &dbCfg) == nil {
					if pid := strings.TrimSpace(dbCfg.PhoneNumberID); pid != "" && (cfg.PhoneNumberID == "" || isValidNumericID(pid)) {
						cfg.PhoneNumberID = pid
					}
					if tok := strings.TrimSpace(dbCfg.SystemUserAccessToken); tok != "" && (cfg.SystemUserAccessToken == "" || isValidProductionToken(tok)) {
						cfg.SystemUserAccessToken = tok
					}
					if isValidNumericID(dbCfg.PhoneNumberID) && isValidProductionToken(dbCfg.SystemUserAccessToken) {
						dbHasValidPair = true
					}
					if m := strings.TrimSpace(dbCfg.Mode); m != "" && (a.Cfg == nil || !a.Cfg.WhatsAppModeExplicit) {
						dbModeOverride = m
						cfg.Mode = m
					} else if m != "" && cfg.Mode != "LIVE_META_CLOUD" {
						cfg.Mode = m
					}
					if sec := strings.TrimSpace(dbCfg.MetaAppSecret); sec != "" {
						cfg.MetaAppSecret = sec
					}
					if vt := strings.TrimSpace(dbCfg.WebhookVerifyToken); vt != "" {
						cfg.WebhookVerifyToken = vt
					}
				}
			}
		}
	}
	if a.Cfg != nil && a.Cfg.WhatsAppForceSandbox {
		cfg.Mode = "SANDBOX_SIMULATOR"
	} else if cfg.PhoneNumberID != "" && cfg.SystemUserAccessToken != "" && cfg.Mode != "LIVE_META_CLOUD" {
		explicitEnvSandbox := a.Cfg != nil && a.Cfg.WhatsAppModeExplicit && strings.EqualFold(strings.TrimSpace(a.Cfg.WhatsAppMode), "SANDBOX_SIMULATOR")
		explicitDbSandbox := strings.EqualFold(dbModeOverride, "SANDBOX_SIMULATOR") && dbHasValidPair
		if !explicitEnvSandbox && !explicitDbSandbox {
			cfg.Mode = "LIVE_META_CLOUD"
		}
	}

	if dbReadOK {
		a.FacebookCfgMu.Lock()
		a.FacebookCfgCached = cfg
		a.FacebookCfgExpires = time.Now().Add(30 * time.Second)
		a.FacebookCfgMu.Unlock()
	}
	return cfg
}

func isValidNumericID(s string) bool {
	if len(s) < 8 || len(s) > 25 {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

func isValidProductionToken(s string) bool {
	if len(s) < 40 {
		return false
	}
	lower := strings.ToLower(s)
	for _, bad := range []string{"stress", "dummy", "mock", "_test", "placeholder"} {
		if strings.Contains(lower, bad) {
			return false
		}
	}
	return true
}

func WriteJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(payload)
}

func WriteJSONWithHeaders(w http.ResponseWriter, status int, headers map[string]string, payload any) {
	for k, v := range headers {
		w.Header().Set(k, v)
	}
	WriteJSON(w, status, payload)
}

func ReadLimitedBody(r *http.Request, maxBytes int64) ([]byte, error) {
	defer r.Body.Close()
	return io.ReadAll(io.LimitReader(r.Body, maxBytes))
}
