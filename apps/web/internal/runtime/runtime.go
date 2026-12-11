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
	user      auth.AuthenticatedUser
	expiresAt time.Time
}

const (
	sessionCacheTTL        = 10 * time.Second
	maxSessionCacheEntries = 2048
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

	SessionCacheMu sync.RWMutex
	SessionCache   map[string]cachedSessionEntry
	sessionSF      singleflight.Group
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
		hub.Start(ctx)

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
	delete(a.SessionCache, key)
	a.SessionCacheMu.Unlock()
}

func (a *App) InvalidateUserSessions(userID string) {
	if a == nil || strings.TrimSpace(userID) == "" {
		return
	}
	a.SessionCacheMu.Lock()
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

func (a *App) CurrentUser(ctx context.Context, r *http.Request, allowQueryToken bool) *auth.AuthenticatedUser {
	if a == nil || a.Sessions == nil {
		return nil
	}
	tok := auth.ExtractSessionToken(r, allowQueryToken)
	if tok == "" {
		return nil
	}
	cacheKey := hashSessionTokenKey(tok)
	now := time.Now()
	a.SessionCacheMu.RLock()
	if entry, ok := a.SessionCache[cacheKey]; ok && now.Before(entry.expiresAt) {
		copyUser := entry.user
		a.SessionCacheMu.RUnlock()
		return &copyUser
	}
	a.SessionCacheMu.RUnlock()

	v, _, _ := a.sessionSF.Do(cacheKey, func() (any, error) {
		nowInner := time.Now()
		a.SessionCacheMu.RLock()
		if entry, ok := a.SessionCache[cacheKey]; ok && nowInner.Before(entry.expiresAt) {
			copyUser := entry.user
			a.SessionCacheMu.RUnlock()
			return &copyUser, nil
		}
		a.SessionCacheMu.RUnlock()

		bgCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		userOut, err := a.Sessions.GetSessionUserByToken(bgCtx, tok)
		if err != nil {
			log.Printf("[go-routes] session lookup error: %v", err)
			return (*auth.AuthenticatedUser)(nil), nil
		}
		if userOut != nil {
			a.SessionCacheMu.Lock()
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
				user:      *userOut,
				expiresAt: time.Now().Add(sessionCacheTTL),
			}
			a.SessionCacheMu.Unlock()
		}
		return userOut, nil
	})
	u, _ := v.(*auth.AuthenticatedUser)
	if u == nil {
		return nil
	}
	copyU := *u
	return &copyU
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

	if a.Pool != nil {
		rows, err := a.Pool.Query(ctx, `
			SELECT key, value_json FROM core_auth.setup_state
			WHERE key IN ('facebook_whatsapp_config', 'facebook_config')
		`)
		if err == nil {
			byKey := make(map[string]string, 2)
			for rows.Next() {
				var k, v string
				if rows.Scan(&k, &v) == nil && strings.TrimSpace(v) != "" {
					byKey[k] = v
				}
			}
			rows.Close()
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
					if m := strings.TrimSpace(dbCfg.Mode); m != "" && cfg.Mode != "LIVE_META_CLOUD" {
						cfg.Mode = m
					}
					if pid := strings.TrimSpace(dbCfg.PhoneNumberID); pid != "" && (cfg.PhoneNumberID == "" || isValidNumericID(pid)) {
						cfg.PhoneNumberID = pid
					}
					if tok := strings.TrimSpace(dbCfg.SystemUserAccessToken); tok != "" && (cfg.SystemUserAccessToken == "" || isValidProductionToken(tok)) {
						cfg.SystemUserAccessToken = tok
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
		if a.Cfg == nil || !strings.EqualFold(strings.TrimSpace(a.Cfg.WhatsAppMode), "SANDBOX_SIMULATOR") {
			cfg.Mode = "LIVE_META_CLOUD"
		}
	}

	a.FacebookCfgMu.Lock()
	a.FacebookCfgCached = cfg
	a.FacebookCfgExpires = time.Now().Add(30 * time.Second)
	a.FacebookCfgMu.Unlock()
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
