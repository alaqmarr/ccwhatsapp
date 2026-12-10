package config

import (
	"crypto/rand"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type Config struct {
	Host                 string
	Port                 string
	DatabaseURL          string
	RedisURL             string
	RedisDisabled        bool
	NextUpstreamURL      string
	RepoRoot             string
	UploadsDir           string
	WebhookAsyncReceipts bool
	OwnerWhatsAppRaw     string
	TrackingPublicOrigin string
}

func resolveRepoRoot() string {
	if root := strings.TrimSpace(os.Getenv("CCWHATSAPP_ROOT")); root != "" {
		return filepath.Clean(root)
	}
	wd, err := os.Getwd()
	if err == nil {
		dir := wd
		for i := 0; i < 6; i++ {
			if _, err := os.Stat(filepath.Join(dir, "ecosystem.config.cjs")); err == nil {
				return dir
			}
			if _, err := os.Stat(filepath.Join(dir, "apps", "web", "package.json")); err == nil {
				return dir
			}
			parent := filepath.Dir(dir)
			if parent == dir {
				break
			}
			dir = parent
		}
		return wd
	}
	return "."
}

// LoadDotEnvFiles mirrors ecosystem.config.cjs env file priority without overriding process env vars.
func LoadDotEnvFiles(root string) {
	files := []string{".env.production.local", ".env.production", ".env.local", ".env"}
	for _, name := range files {
		raw, err := os.ReadFile(filepath.Join(root, name))
		if err != nil {
			continue
		}
		for _, line := range strings.Split(strings.ReplaceAll(string(raw), "\r\n", "\n"), "\n") {
			trimmed := strings.TrimSpace(line)
			if trimmed == "" || strings.HasPrefix(trimmed, "#") {
				continue
			}
			eqIdx := strings.IndexByte(trimmed, '=')
			if eqIdx <= 0 {
				continue
			}
			key := strings.TrimSpace(strings.TrimPrefix(trimmed[:eqIdx], "export "))
			if key == "" {
				continue
			}
			if _, exists := os.LookupEnv(key); exists {
				continue
			}
			val := strings.TrimSpace(trimmed[eqIdx+1:])
			if len(val) >= 2 && ((val[0] == '"' && val[len(val)-1] == '"') || (val[0] == '\'' && val[len(val)-1] == '\'')) {
				val = val[1 : len(val)-1]
			}
			_ = os.Setenv(key, val)
		}
	}
}

func Load() *Config {
	root := resolveRepoRoot()
	LoadDotEnvFiles(root)

	host := strings.TrimSpace(os.Getenv("GO_API_HOST"))
	if host == "" {
		host = "127.0.0.1"
	}
	port := strings.TrimSpace(os.Getenv("GO_API_PORT"))
	if port == "" {
		port = "3070"
	}
	nextPort := strings.TrimSpace(os.Getenv("PORT"))
	if nextPort == "" {
		nextPort = "3007"
	}
	nextUpstream := strings.TrimSpace(os.Getenv("NEXT_UPSTREAM_URL"))
	if nextUpstream == "" {
		nextUpstream = "http://127.0.0.1:" + nextPort
	}

	redisDisabled := strings.EqualFold(strings.TrimSpace(os.Getenv("REDIS_DISABLED")), "true") ||
		strings.TrimSpace(os.Getenv("REDIS_DISABLED")) == "1"

	redisURL := strings.TrimSpace(os.Getenv("REDIS_URL"))
	if redisURL == "" && !redisDisabled {
		redisURL = "redis://127.0.0.1:6379/1"
	}

	dataDir := strings.TrimSpace(os.Getenv("DATABASE_DATA_DIR"))
	var uploadsDir string
	if dataDir != "" {
		abs, err := filepath.Abs(dataDir)
		if err == nil {
			uploadsDir = filepath.Join(abs, "uploads")
		} else {
			uploadsDir = filepath.Join(dataDir, "uploads")
		}
	} else {
		uploadsDir = filepath.Join(root, "data", "uploads")
	}

	trackingOrigin := strings.TrimSpace(os.Getenv("TRACKING_PUBLIC_ORIGIN"))
	if trackingOrigin == "" {
		trackingOrigin = "https://track.ccapl.cc"
	}

	return &Config{
		Host:                 host,
		Port:                 port,
		DatabaseURL:          strings.TrimSpace(os.Getenv("DATABASE_URL")),
		RedisURL:             redisURL,
		RedisDisabled:        redisDisabled,
		NextUpstreamURL:      strings.TrimRight(nextUpstream, "/"),
		RepoRoot:             root,
		UploadsDir:           uploadsDir,
		WebhookAsyncReceipts: strings.TrimSpace(os.Getenv("WEBHOOK_ASYNC_RECEIPTS")) == "1",
		OwnerWhatsAppRaw:     strings.TrimSpace(os.Getenv("OWNER_WHATSAPP_NUMBERS")),
		TrackingPublicOrigin: strings.TrimRight(trackingOrigin, "/"),
	}
}

type BuildResolver struct {
	repoRoot string
	mu       sync.RWMutex
	cachedID string
	checked  time.Time
	bootID   string
}

func NewBuildResolver(repoRoot string) *BuildResolver {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	return &BuildResolver{
		repoRoot: repoRoot,
		bootID:   "boot-" + hex.EncodeToString(b),
	}
}

func (r *BuildResolver) GetBuildID() string {
	if explicit := strings.TrimSpace(os.Getenv("NEXT_PUBLIC_BUILD_ID")); explicit != "" {
		return explicit
	}
	r.mu.RLock()
	if r.cachedID != "" && time.Since(r.checked) < 15*time.Second {
		val := r.cachedID
		r.mu.RUnlock()
		return val
	}
	r.mu.RUnlock()

	id := r.readBuildIDFromDisk()
	r.mu.Lock()
	r.cachedID = id
	r.checked = time.Now()
	r.mu.Unlock()
	return id
}

func (r *BuildResolver) readBuildIDFromDisk() string {
	candidates := []string{
		filepath.Join(r.repoRoot, "apps", "web", ".next", "BUILD_ID"),
		filepath.Join(r.repoRoot, ".next", "BUILD_ID"),
	}
	for _, p := range candidates {
		if b, err := os.ReadFile(p); err == nil {
			if s := strings.TrimSpace(string(b)); s != "" {
				return s
			}
		}
	}
	headFile := filepath.Join(r.repoRoot, ".git", "HEAD")
	if b, err := os.ReadFile(headFile); err == nil {
		head := strings.TrimSpace(string(b))
		if head != "" {
			if !strings.HasPrefix(head, "ref:") {
				if len(head) > 12 {
					return head[:12]
				}
				return head
			}
			refPath := strings.TrimSpace(strings.TrimPrefix(head, "ref:"))
			refFull := filepath.Join(r.repoRoot, ".git", filepath.FromSlash(refPath))
			if rb, err := os.ReadFile(refFull); err == nil {
				sha := strings.TrimSpace(string(rb))
				if len(sha) > 12 {
					return sha[:12]
				}
				if sha != "" {
					return sha
				}
			}
		}
	}
	return r.bootID
}
