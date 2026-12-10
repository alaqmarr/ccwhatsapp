package server

import (
	"context"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"

	"ccwhatsapp-go-api/internal/auth"
	"ccwhatsapp-go-api/internal/config"
	"ccwhatsapp-go-api/internal/ratelimit"
	"ccwhatsapp-go-api/internal/sse"
)

type App struct {
	Cfg           *config.Config
	Pool          *pgxpool.Pool
	Redis         *redis.Client
	Sessions      auth.SessionStore
	Hub           *sse.Hub
	Limiter       *ratelimit.Limiter
	BuildResolver *config.BuildResolver
	NextProxy     *httputil.ReverseProxy

	presenceMu    sync.Mutex
	localPresence map[string]map[string]ChatPresenceViewer

	teamMapMu      sync.RWMutex
	teamMapCached  map[string]InternalTeamPhoneEntry
	teamMapExpires time.Time

	webhookCfgMu      sync.RWMutex
	webhookSecret     string
	webhookVerifyTok  string
	webhookCfgExpires time.Time
}

func New(cfg *config.Config, pool *pgxpool.Pool, rdb *redis.Client, sessions auth.SessionStore, hub *sse.Hub) (*App, error) {
	if sessions == nil && pool != nil {
		sessions = auth.NewPGSessionStore(pool)
	}
	var proxy *httputil.ReverseProxy
	if strings.TrimSpace(cfg.NextUpstreamURL) != "" {
		target, err := url.Parse(cfg.NextUpstreamURL)
		if err != nil {
			return nil, err
		}
		rp := httputil.NewSingleHostReverseProxy(target)
		rp.FlushInterval = -1
		defaultDirector := rp.Director
		rp.Director = func(req *http.Request) {
			origHost := req.Host
			defaultDirector(req)
			if origHost != "" {
				req.Host = origHost
				req.Header.Set("X-Forwarded-Host", origHost)
			}
		}
		rp.ErrorHandler = func(w http.ResponseWriter, r *http.Request, err error) {
			writeJSON(w, http.StatusBadGateway, map[string]any{
				"ok":    false,
				"error": "Upstream application unavailable",
			})
		}
		proxy = rp
	}

	return &App{
		Cfg:           cfg,
		Pool:          pool,
		Redis:         rdb,
		Sessions:      sessions,
		Hub:           hub,
		Limiter:       ratelimit.NewLimiter(),
		BuildResolver: config.NewBuildResolver(cfg.RepoRoot),
		NextProxy:     proxy,
		localPresence: make(map[string]map[string]ChatPresenceViewer),
	}, nil
}

func (a *App) Router() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", a.handleHealthz)
	mux.HandleFunc("/api/version", a.handleVersion)
	mux.HandleFunc("/api/realtime/stream", a.handleRealtimeStream)
	mux.HandleFunc("/api/presence", a.handlePresence)
	mux.HandleFunc("/api/media/", a.handleMedia)
	mux.HandleFunc("/l/", a.handleShortLinkRedirect)
	mux.HandleFunc("/api/shell-badges", a.handleShellBadges)
	mux.HandleFunc("/api/conversations", a.handleConversationsCollection)
	mux.HandleFunc("/api/conversations/", a.handleConversationItem)
	mux.HandleFunc("/api/webhooks/whatsapp", a.handleWhatsAppWebhook)
	mux.HandleFunc("/api/utm-analytics/collect", a.handleUtmCollect)
	mux.HandleFunc("/", a.proxyToNext)
	return mux
}

func (a *App) proxyToNext(w http.ResponseWriter, r *http.Request) {
	if a.NextProxy == nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{
			"ok":    false,
			"error": "Upstream not configured",
		})
		return
	}
	a.NextProxy.ServeHTTP(w, r)
}

func (a *App) currentUser(ctx context.Context, r *http.Request, allowQueryToken bool) *auth.AuthenticatedUser {
	if a.Sessions == nil {
		return nil
	}
	tok := auth.ExtractSessionToken(r, allowQueryToken)
	if tok == "" {
		return nil
	}
	u, err := a.Sessions.GetSessionUserByToken(ctx, tok)
	if err != nil {
		log.Printf("[go-api] session lookup error: %v", err)
		return nil
	}
	return u
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(payload)
}

func writeJSONWithHeaders(w http.ResponseWriter, status int, headers map[string]string, payload any) {
	for k, v := range headers {
		w.Header().Set(k, v)
	}
	writeJSON(w, status, payload)
}

func readLimitedBody(r *http.Request, maxBytes int64) ([]byte, error) {
	defer r.Body.Close()
	return io.ReadAll(io.LimitReader(r.Body, maxBytes))
}
