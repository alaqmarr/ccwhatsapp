package config

import (
	"crypto/rand"
	"encoding/hex"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

type Config struct {
	Host                       string
	Port                       string
	DatabaseURL                string
	RedisURL                   string
	RedisDisabled              bool
	NextUpstreamURL            string
	RepoRoot                   string
	DataDir                    string
	UploadsDir                 string
	WebhookAsyncReceipts       bool
	OwnerWhatsAppRaw           string
	TrackingPublicOrigin       string
	ClassicConceptsInternalURL string
	ClassicEdgeInternalURL     string
	EcosystemBridgeKey         string
	MetaAccessToken            string
	MetaAppSecret              string
	WebhookVerifyToken         string
	RatingPublicOrigin         string
	AiLogsFilePath             string
	OpenAiApiKey               string
	GroqApiKey                 string
	NodeEnv                    string
	ExternalOrdersAPIKey       string
	JustdialAllowedParentIDs   string
	JustdialFeedbackEmail      string
	WhatsAppMode               string
	WhatsAppModeExplicit       bool
	MetaBusinessPortfolioID    string
	WhatsAppWabaID             string
	WhatsAppPhoneNumberID      string
	WhatsAppDisplayPhone       string
	WhatsAppVerifiedName       string
	MetaAppID                  string
	AnthropicClientAPIKey      string
	AnthropicAdminAPIKey       string
	AnthropicOrgAdminAPIKey    string
	WhatsAppForceSandbox       bool
	SmtpHost                   string
	SmtpPort                   int
	SmtpUser                   string
	SmtpPass                   string
	SmtpFrom                   string
	WebAppOrigin               string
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

// LoadDotEnvFiles mirrors runtime env file priority without overriding process env vars.
func LoadDotEnvFiles(root string) {
	nodeEnv := strings.ToLower(strings.TrimSpace(os.Getenv("NODE_ENV")))
	files := []string{".env.local", ".env", ".env.production.local", ".env.production"}
	if nodeEnv == "production" {
		files = []string{".env.production.local", ".env.production", ".env.local", ".env"}
	}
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

	rawDataDir := strings.TrimSpace(os.Getenv("DATABASE_DATA_DIR"))
	var dataDir string
	if rawDataDir != "" {
		if abs, err := filepath.Abs(rawDataDir); err == nil {
			dataDir = abs
		} else {
			dataDir = rawDataDir
		}
	} else {
		dataDir = filepath.Join(root, "data")
	}
	uploadsDir := filepath.Join(dataDir, "uploads")
	if rawUploadsDir := strings.TrimSpace(os.Getenv("UPLOADS_DIR")); rawUploadsDir != "" {
		if abs, err := filepath.Abs(rawUploadsDir); err == nil {
			uploadsDir = abs
		} else {
			uploadsDir = rawUploadsDir
		}
	}

	trackingOrigin := strings.TrimSpace(os.Getenv("TRACKING_PUBLIC_ORIGIN"))
	if trackingOrigin == "" {
		trackingOrigin = "https://track.ccapl.cc"
	}

	ccURL := strings.TrimRight(strings.TrimSpace(os.Getenv("CLASSICCONCEPTS_API_URL")), "/")
	if ccURL == "" {
		ccURL = "http://127.0.0.1:3003"
	}
	ceURL := strings.TrimRight(strings.TrimSpace(os.Getenv("CLASSICEDGE_API_URL")), "/")
	if ceURL == "" {
		ceURL = "http://127.0.0.1:3002"
	}
	bridgeKey := strings.TrimSpace(os.Getenv("CC_BRIDGE_KEY"))
	if bridgeKey == "" {
		bridgeKey = strings.TrimSpace(os.Getenv("CC_ECOSYSTEM_BRIDGE_KEY"))
	}
	if bridgeKey == "" {
		bridgeKey = strings.TrimSpace(os.Getenv("INTERNAL_BRIDGE_SECRET"))
	}
	if bridgeKey == "" {
		bridgeKey = "cc_internal_ecosystem_bridge_2026"
	}
	metaToken := strings.TrimSpace(os.Getenv("WHATSAPP_SYSTEM_ACCESS_TOKEN"))
	if metaToken == "" {
		metaToken = strings.TrimSpace(os.Getenv("FACEBOOK_SYSTEM_ACCESS_TOKEN"))
	}
	metaSecret := strings.TrimSpace(os.Getenv("META_APP_SECRET"))
	verifyTok := strings.TrimSpace(os.Getenv("WHATSAPP_VERIFY_TOKEN"))
	if verifyTok == "" {
		verifyTok = "cc_whatsapp_verify_2026"
	}

	ratingOrigin := strings.TrimSpace(os.Getenv("RATING_PUBLIC_ORIGIN"))
	if ratingOrigin == "" {
		ratingOrigin = "https://rate.ccapl.cc"
	}
	aiLogsPath := strings.TrimSpace(os.Getenv("AI_LOGS_FILE_PATH"))
	if aiLogsPath != "" {
		if abs, err := filepath.Abs(aiLogsPath); err == nil {
			aiLogsPath = abs
		}
	} else {
		aiLogsPath = filepath.Join(root, "ai.logs")
	}

	extOrdersKey := strings.TrimSpace(os.Getenv("CC_EXTERNAL_API_KEY"))
	if extOrdersKey == "" {
		extOrdersKey = strings.TrimSpace(os.Getenv("EXTERNAL_ORDERS_API_KEY"))
	}
	metaPortfolioID := firstNonEmptyConfig(os.Getenv("META_BUSINESS_PORTFOLIO_ID"), os.Getenv("WHATSAPP_BUSINESS_PORTFOLIO_ID"))
	wabaID := firstNonEmptyConfig(os.Getenv("WHATSAPP_WABA_ID"), os.Getenv("WHATSAPP_MESSAGING_ACCOUNT_ID"))
	phoneNumID := strings.TrimSpace(os.Getenv("WHATSAPP_PHONE_NUMBER_ID"))
	displayPhone := firstNonEmptyConfig(os.Getenv("WHATSAPP_DISPLAY_PHONE"), "+91 73372 20568")
	verifiedName := firstNonEmptyConfig(os.Getenv("WHATSAPP_VERIFIED_NAME"), "Classic Concepts Acrylic Private Limited")
	metaAppID := strings.TrimSpace(os.Getenv("META_APP_ID"))
	waModeRaw := strings.ToUpper(strings.TrimSpace(os.Getenv("WHATSAPP_MODE")))
	waModeExplicit := waModeRaw == "SANDBOX_SIMULATOR" || waModeRaw == "LIVE_META_CLOUD"
	waMode := waModeRaw
	if !waModeExplicit {
		if phoneNumID != "" && metaToken != "" {
			waMode = "LIVE_META_CLOUD"
		} else {
			waMode = "SANDBOX_SIMULATOR"
		}
	}
	anthShared := strings.TrimSpace(os.Getenv("ANTHROPIC_API_KEY"))
	anthClient := firstNonEmptyConfig(os.Getenv("ANTHROPIC_CLIENT_API_KEY"), anthShared)
	anthAdmin := firstNonEmptyConfig(os.Getenv("ANTHROPIC_ADMIN_API_KEY"), anthShared)
	anthOrgFallback := ""
	if strings.HasPrefix(anthAdmin, "sk-ant-admin") {
		anthOrgFallback = anthAdmin
	}
	anthOrgAdmin := firstNonEmptyConfig(
		os.Getenv("ANTHROPIC_ORG_ADMIN_API_KEY"),
		os.Getenv("ACRIO_ANTHROPIC_ORG_ADMIN_API_KEY"),
		os.Getenv("ACRO_ANTHROPIC_ORG_ADMIN_API_KEY"),
		anthOrgFallback,
	)

	smtpPort := 587
	if rawPort := strings.TrimSpace(os.Getenv("SMTP_PORT")); rawPort != "" {
		if parsed, err := strconv.Atoi(rawPort); err == nil && parsed > 0 {
			smtpPort = parsed
		}
	}
	webOrigin := firstNonEmptyConfig(os.Getenv("NEXT_PUBLIC_APP_URL"), os.Getenv("APP_URL"), "https://chat.ccapl.cc")

	return &Config{
		Host:                       host,
		Port:                       port,
		DatabaseURL:                strings.TrimSpace(os.Getenv("DATABASE_URL")),
		RedisURL:                   redisURL,
		RedisDisabled:              redisDisabled,
		NextUpstreamURL:            strings.TrimRight(nextUpstream, "/"),
		RepoRoot:                   root,
		DataDir:                    dataDir,
		UploadsDir:                 uploadsDir,
		WebhookAsyncReceipts:       strings.TrimSpace(os.Getenv("WEBHOOK_ASYNC_RECEIPTS")) == "1",
		OwnerWhatsAppRaw:           strings.TrimSpace(os.Getenv("OWNER_WHATSAPP_NUMBERS")),
		TrackingPublicOrigin:       strings.TrimRight(trackingOrigin, "/"),
		ClassicConceptsInternalURL: ccURL,
		ClassicEdgeInternalURL:     ceURL,
		EcosystemBridgeKey:         bridgeKey,
		MetaAccessToken:            metaToken,
		MetaAppSecret:              metaSecret,
		WebhookVerifyToken:         verifyTok,
		RatingPublicOrigin:         strings.TrimRight(ratingOrigin, "/"),
		AiLogsFilePath:             aiLogsPath,
		OpenAiApiKey:               strings.TrimSpace(os.Getenv("OPENAI_API_KEY")),
		GroqApiKey:                 strings.TrimSpace(os.Getenv("GROQ_API_KEY")),
		NodeEnv:                    strings.TrimSpace(os.Getenv("NODE_ENV")),
		ExternalOrdersAPIKey:       extOrdersKey,
		JustdialAllowedParentIDs:   strings.TrimSpace(os.Getenv("JUSTDIAL_ALLOWED_PARENT_IDS")),
		JustdialFeedbackEmail:      firstNonEmptyConfig(os.Getenv("JUSTDIAL_FEEDBACK_EMAIL"), "sales@classicconcepts.in"),
		WhatsAppMode:               waMode,
		WhatsAppModeExplicit:       waModeExplicit,
		MetaBusinessPortfolioID:    metaPortfolioID,
		WhatsAppWabaID:             wabaID,
		WhatsAppPhoneNumberID:      phoneNumID,
		WhatsAppDisplayPhone:       displayPhone,
		WhatsAppVerifiedName:       verifiedName,
		MetaAppID:                  metaAppID,
		AnthropicClientAPIKey:      anthClient,
		AnthropicAdminAPIKey:       anthAdmin,
		AnthropicOrgAdminAPIKey:    anthOrgAdmin,
		WhatsAppForceSandbox: func() bool {
			for _, envName := range []string{"WHATSAPP_FORCE_SANDBOX_FOR_TESTS", "WHATSAPP_FORCE_SANDBOX"} {
				v := strings.TrimSpace(os.Getenv(envName))
				if v == "1" || strings.EqualFold(v, "true") {
					return true
				}
			}
			return false
		}(),
		SmtpHost:                   strings.TrimSpace(os.Getenv("SMTP_HOST")),
		SmtpPort:                   smtpPort,
		SmtpUser:                   strings.TrimSpace(os.Getenv("SMTP_USER")),
		SmtpPass:                   strings.TrimSpace(os.Getenv("SMTP_PASS")),
		SmtpFrom:                   strings.TrimSpace(os.Getenv("SMTP_FROM")),
		WebAppOrigin:               strings.TrimRight(webOrigin, "/"),
	}
}

func firstNonEmptyConfig(vals ...string) string {
	for _, v := range vals {
		if t := strings.TrimSpace(v); t != "" {
			return t
		}
	}
	return ""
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
