package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"

	"ccwhatsapp-go-api/internal/auth"
	"ccwhatsapp-go-api/internal/config"
	"ccwhatsapp-go-api/internal/server"
	"ccwhatsapp-go-api/internal/sse"
)

func main() {
	cfg := config.Load()
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	var pool *pgxpool.Pool
	lowerDB := strings.ToLower(cfg.DatabaseURL)
	if strings.HasPrefix(lowerDB, "postgres://") || strings.HasPrefix(lowerDB, "postgresql://") {
		poolCfg, err := pgxpool.ParseConfig(cfg.DatabaseURL)
		if err != nil {
			log.Fatalf("[go-api] Invalid DATABASE_URL: %v", err)
		}
		poolCfg.MaxConns = 16
		poolCfg.MinConns = 2
		poolCfg.MaxConnLifetime = 30 * time.Minute
		poolCfg.HealthCheckPeriod = 30 * time.Second
		p, err := pgxpool.NewWithConfig(ctx, poolCfg)
		if err != nil {
			log.Fatalf("[go-api] Failed to create PostgreSQL pool: %v", err)
		}
		pool = p
		defer pool.Close()

		pingCtx, pingCancel := context.WithTimeout(ctx, 5*time.Second)
		if err := pool.Ping(pingCtx); err != nil {
			log.Printf("[go-api] Warning: initial PostgreSQL ping failed: %v", err)
		}
		pingCancel()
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
			_ = client.Ping(pCtx).Err()
			pCancel()
			rdb = client
			defer rdb.Close()
		}
	}

	hub := sse.NewHub(rdb)
	hub.Start(ctx)

	app, err := server.New(cfg, pool, rdb, auth.NewPGSessionStore(pool), hub)
	if err != nil {
		log.Fatalf("[go-api] Failed to initialize server: %v", err)
	}

	addr := cfg.Host + ":" + cfg.Port
	httpSrv := &http.Server{
		Addr:              addr,
		Handler:           app.Router(),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	go func() {
		log.Printf("[ccwhatsapp-go-api] Listening on http://%s (pg=%v, redis=%v, upstream=%s)", addr, pool != nil, rdb != nil, cfg.NextUpstreamURL)
		if err := httpSrv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Fatalf("[go-api] ListenAndServe error: %v", err)
		}
	}()

	<-ctx.Done()
	log.Println("[ccwhatsapp-go-api] Shutting down gracefully...")
	shutCtx, shutCancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer shutCancel()
	_ = httpSrv.Shutdown(shutCtx)
}
