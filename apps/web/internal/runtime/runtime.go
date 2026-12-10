package runtime

import (
	"context"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"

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
	SystemUserAccessToken string
	MetaAppSecret         string
	WebhookVerifyToken    string
}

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
}

var (
	sharedOnce sync.Once
	sharedApp  *App
)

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
				poolCfg.MaxConns = 20
				poolCfg.MinConns = 2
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
					_ = client.Close()
				} else {
					rdb = client
				}
				pCancel()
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
		}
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
	return &App{
		Cfg:           cfg,
		Pool:          pool,
		Redis:         rdb,
		Sessions:      sessions,
		Hub:           hub,
		Limiter:       ratelimit.NewLimiter(),
		BuildResolver: config.NewBuildResolver(cfg.RepoRoot),
		LocalPresence: make(map[string]map[string]ChatPresenceViewer),
	}
}

func (a *App) CurrentUser(ctx context.Context, r *http.Request, allowQueryToken bool) *auth.AuthenticatedUser {
	if a == nil || a.Sessions == nil {
		return nil
	}
	tok := auth.ExtractSessionToken(r, allowQueryToken)
	if tok == "" {
		return nil
	}
	u, err := a.Sessions.GetSessionUserByToken(ctx, tok)
	if err != nil {
		log.Printf("[go-routes] session lookup error: %v", err)
		return nil
	}
	return u
}

func (a *App) GetFacebookConfig(ctx context.Context) FacebookConfig {
	a.FacebookCfgMu.RLock()
	if time.Now().Before(a.FacebookCfgExpires) {
		cached := a.FacebookCfgCached
		a.FacebookCfgMu.RUnlock()
		return cached
	}
	a.FacebookCfgMu.RUnlock()

	cfg := FacebookConfig{}
	if a.Cfg != nil {
		cfg.SystemUserAccessToken = strings.TrimSpace(a.Cfg.MetaAccessToken)
		cfg.MetaAppSecret = strings.TrimSpace(a.Cfg.MetaAppSecret)
		cfg.WebhookVerifyToken = strings.TrimSpace(a.Cfg.WebhookVerifyToken)
	}
	if cfg.WebhookVerifyToken == "" {
		cfg.WebhookVerifyToken = "cc_whatsapp_verify_2026"
	}

	if a.Pool != nil {
		var rawJSON string
		err := a.Pool.QueryRow(ctx, `SELECT value_json FROM core_auth.setup_state WHERE key = 'facebook_config' LIMIT 1`).Scan(&rawJSON)
		if err == nil && strings.TrimSpace(rawJSON) != "" {
			var dbCfg struct {
				SystemUserAccessToken string `json:"systemUserAccessToken"`
				MetaAppSecret         string `json:"metaAppSecret"`
				WebhookVerifyToken    string `json:"webhookVerifyToken"`
			}
			if json.Unmarshal([]byte(rawJSON), &dbCfg) == nil {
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

	a.FacebookCfgMu.Lock()
	a.FacebookCfgCached = cfg
	a.FacebookCfgExpires = time.Now().Add(30 * time.Second)
	a.FacebookCfgMu.Unlock()
	return cfg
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
