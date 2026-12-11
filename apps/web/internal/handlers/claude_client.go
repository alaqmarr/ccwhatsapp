package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"ccwhatsapp-web/internal/runtime"
)

const lockedClaudeModel = "claude-haiku-5-5"

type claudeMessageInput struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type claudeCallParams struct {
	APIKey          string
	System          string
	Messages        []claudeMessageInput
	MaxTokens       int
	Effort          string
	DisableThinking bool
	TimeoutMs       int
}

type claudeCallResult struct {
	Ok         bool
	Text       string
	StatusCode int
	DurationMs int64
	Usage      *aiTokenUsage
	Error      string
}

var buzzwordReplacements = []struct {
	re   *regexp.Regexp
	repl string
}{
	{regexp.MustCompile(`\x{2014}`), ", "},
	{regexp.MustCompile(`\s+\x{2013}\s+`), ", "},
	{regexp.MustCompile(`\s*--+\s*`), ", "},
	{regexp.MustCompile(`(?i)\bbespoke\b`), "custom-made"},
	{regexp.MustCompile(`(?i)\bmeticulously\b`), "carefully"},
	{regexp.MustCompile(`(?i)\bmeticulous\b`), "careful"},
	{regexp.MustCompile(`(?i)\bseamlessly\b`), "smoothly"},
	{regexp.MustCompile(`(?i)\bseamless\b`), "smooth"},
	{regexp.MustCompile(`(?i)\bunparalleled\b`), "top"},
	{regexp.MustCompile(`(?i)\bstate[- ]of[- ]the[- ]art\b`), "modern"},
	{regexp.MustCompile(`(?i)\bcutting[- ]edge\b`), "modern"},
	{regexp.MustCompile(`(?i)\boptical[- ]grade\b`), "crystal-clear"},
	{regexp.MustCompile(`(?i)\bconsultative\b`), "helpful"},
	{regexp.MustCompile(`(?i)\bdelving\b`), "checking"},
	{regexp.MustCompile(`(?i)\bdelved\b`), "checked"},
	{regexp.MustCompile(`(?i)\bdelves\b`), "checks"},
	{regexp.MustCompile(`(?i)\bdelve\b`), "check"},
	{regexp.MustCompile(`(?i)\belevating\b`), "improving"},
	{regexp.MustCompile(`(?i)\belevated\b`), "improved"},
	{regexp.MustCompile(`(?i)\belevates\b`), "improves"},
	{regexp.MustCompile(`(?i)\belevate\b`), "improve"},
	{regexp.MustCompile(`(?i)\brobustly\b`), "strongly"},
	{regexp.MustCompile(`(?i)\brobust\b`), "strong"},
	{regexp.MustCompile(`(?i)\butiliz(?:ing|ation)\b`), "using"},
	{regexp.MustCompile(`(?i)\butilis(?:ing|ation)\b`), "using"},
	{regexp.MustCompile(`(?i)\butilized\b`), "used"},
	{regexp.MustCompile(`(?i)\butilised\b`), "used"},
	{regexp.MustCompile(`(?i)\butilizes\b`), "uses"},
	{regexp.MustCompile(`(?i)\butilises\b`), "uses"},
	{regexp.MustCompile(`(?i)\butilize\b`), "use"},
	{regexp.MustCompile(`(?i)\butilise\b`), "use"},
	{regexp.MustCompile(`(?i)\bleveraging\b`), "using"},
	{regexp.MustCompile(`(?i)\bleveraged\b`), "used"},
	{regexp.MustCompile(`(?i)\bleverages\b`), "uses"},
	{regexp.MustCompile(`(?i)\bleverage\b`), "use"},
}

var (
	reMdBoldStars      = regexp.MustCompile(`\*\*([^*\n]+)\*\*`)
	reMdHeading        = regexp.MustCompile(`(?m)^#{1,6}\s+(.+)$`)
	rePlainMultiSpaces = regexp.MustCompile(`[ \t]{2,}`)
	reMultiNewlines    = regexp.MustCompile(`\n{3,}`)
)

func sanitizePlainEnglishGo(raw string) string {
	out := strings.ReplaceAll(strings.ReplaceAll(raw, "\r\n", "\n"), "\r", "\n")
	out = strings.ReplaceAll(out, `\n`, "\n")
	for _, r := range buzzwordReplacements {
		out = r.re.ReplaceAllString(out, r.repl)
	}
	out = rePlainMultiSpaces.ReplaceAllString(out, " ")
	out = reMultiNewlines.ReplaceAllString(out, "\n\n")
	return strings.TrimSpace(out)
}

func formatWhatsAppOutboundTextGo(raw string) string {
	out := strings.ReplaceAll(strings.ReplaceAll(raw, "\r\n", "\n"), "\r", "\n")
	out = reMdHeading.ReplaceAllString(out, "*$1*")
	out = reMdBoldStars.ReplaceAllString(out, "*$1*")
	return sanitizePlainEnglishGo(out)
}

func parseClaudeJSONGo(raw string, dst any) bool {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return false
	}
	// Strip outer code fence if present
	if idx := strings.Index(trimmed, "```"); idx >= 0 {
		inner := trimmed[idx+3:]
		if nl := strings.IndexByte(inner, '\n'); nl >= 0 && nl < 16 {
			inner = inner[nl+1:]
		}
		if endFence := strings.LastIndex(inner, "```"); endFence >= 0 {
			inner = inner[:endFence]
		}
		trimmed = strings.TrimSpace(inner)
	}
	if json.Unmarshal([]byte(trimmed), dst) == nil {
		return true
	}
	startObj := strings.IndexByte(trimmed, '{')
	endObj := strings.LastIndexByte(trimmed, '}')
	if startObj >= 0 && endObj > startObj {
		sub := trimmed[startObj : endObj+1]
		if json.Unmarshal([]byte(sub), dst) == nil {
			return true
		}
	}
	return false
}

var (
	siblingKeyMu       sync.Mutex
	siblingKeyCache    = map[string]string{}
	siblingKeyCachedAt time.Time
)

func resolveSiblingClassicConceptsAnthropicKey(repoRoot string, isAdmin bool) string {
	siblingKeyMu.Lock()
	defer siblingKeyMu.Unlock()
	if time.Since(siblingKeyCachedAt) > 30*time.Second || len(siblingKeyCache) == 0 {
		nextCache := map[string]string{}
		rootDir := strings.TrimSpace(repoRoot)
		if rootDir == "" {
			rootDir = "."
		}
		candidates := []string{
			filepath.Join(rootDir, "..", "classicconcepts", ".env.production"),
			filepath.Join(rootDir, "..", "classicconcepts", ".env"),
			filepath.Join(rootDir, "..", "classicconcepts", ".env.local"),
		}
		for _, p := range candidates {
			raw, err := os.ReadFile(p)
			if err != nil {
				continue
			}
			for _, rawLine := range strings.Split(strings.ReplaceAll(string(raw), "\r\n", "\n"), "\n") {
				line := strings.TrimSpace(rawLine)
				if line == "" || strings.HasPrefix(line, "#") {
					continue
				}
				eq := strings.IndexByte(line, '=')
				if eq <= 0 {
					continue
				}
				k := strings.TrimSpace(strings.TrimPrefix(line[:eq], "export "))
				if k != "ANTHROPIC_CLIENT_API_KEY" && k != "ANTHROPIC_ADMIN_API_KEY" && k != "ANTHROPIC_API_KEY" {
					continue
				}
				v := strings.TrimSpace(line[eq+1:])
				if len(v) >= 2 && ((v[0] == '"' && v[len(v)-1] == '"') || (v[0] == '\'' && v[len(v)-1] == '\'')) {
					v = v[1 : len(v)-1]
				}
				if strings.HasPrefix(v, "sk-ant-") && nextCache[k] == "" {
					nextCache[k] = v
				}
			}
		}
		siblingKeyCache = nextCache
		siblingKeyCachedAt = time.Now()
	}
	if isAdmin {
		if k := siblingKeyCache["ANTHROPIC_ADMIN_API_KEY"]; k != "" {
			return k
		}
	} else {
		if k := siblingKeyCache["ANTHROPIC_CLIENT_API_KEY"]; k != "" {
			return k
		}
	}
	return siblingKeyCache["ANTHROPIC_API_KEY"]
}

func resolveSharedAnthropicAPIKeyPG(ctx context.Context, a *runtime.App, role string) (apiKey string, source string) {
	isAdmin := strings.EqualFold(strings.TrimSpace(role), "admin")
	if a != nil && a.Cfg != nil {
		if isAdmin && strings.HasPrefix(a.Cfg.AnthropicAdminAPIKey, "sk-ant-") {
			return a.Cfg.AnthropicAdminAPIKey, "env"
		}
		if !isAdmin && strings.HasPrefix(a.Cfg.AnthropicClientAPIKey, "sk-ant-") {
			return a.Cfg.AnthropicClientAPIKey, "env"
		}
	}
	if a != nil && a.Pool != nil {
		var rawJSON string
		if a.Pool.QueryRow(ctx, `SELECT value_json FROM core_auth.setup_state WHERE key = 'ai_config' LIMIT 1`).Scan(&rawJSON) == nil && rawJSON != "" {
			var parsed struct {
				AnthropicAPIKey string `json:"anthropicApiKey"`
				ClientAPIKey    string `json:"clientApiKey"`
				AdminAPIKey     string `json:"adminApiKey"`
			}
			if json.Unmarshal([]byte(rawJSON), &parsed) == nil {
				cand := parsed.ClientAPIKey
				if isAdmin {
					cand = parsed.AdminAPIKey
				}
				if strings.TrimSpace(cand) == "" {
					cand = parsed.AnthropicAPIKey
				}
				cand = strings.TrimSpace(cand)
				if strings.HasPrefix(cand, "sk-ant-") {
					return cand, "whatsapp_settings"
				}
			}
		}
	}
	repoRoot := ""
	if a != nil && a.Cfg != nil {
		repoRoot = a.Cfg.RepoRoot
	}
	if siblingKey := resolveSiblingClassicConceptsAnthropicKey(repoRoot, isAdmin); siblingKey != "" {
		return siblingKey, "classicconcepts_env"
	}
	return "", "none"
}

func saveSharedAnthropicAPIKeyPG(ctx context.Context, a *runtime.App, clientKey, adminKey string) error {
	if a == nil || a.Pool == nil {
		return fmt.Errorf("database unavailable")
	}
	cClean := strings.TrimSpace(clientKey)
	aClean := strings.TrimSpace(adminKey)
	if aClean == "" {
		aClean = cClean
	}
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)
	valBytes, _ := json.Marshal(map[string]any{
		"anthropicApiKey": cClean,
		"clientApiKey":    cClean,
		"adminApiKey":     aClean,
		"model":           lockedClaudeModel,
	})
	_, err := a.Pool.Exec(ctx, `
		INSERT INTO core_auth.setup_state (key, value_json, updated_at)
		VALUES ('ai_config', $1, $2)
		ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
	`, string(valBytes), nowISO)
	return err
}

func callClaudeHaikuMessagesGo(ctx context.Context, p claudeCallParams) claudeCallResult {
	started := time.Now()
	if strings.TrimSpace(p.APIKey) == "" {
		return claudeCallResult{Ok: false, Error: "Anthropic API key is not configured."}
	}
	maxTok := p.MaxTokens
	if maxTok <= 0 {
		maxTok = 1024
	}
	if !p.DisableThinking && maxTok < 4096 {
		maxTok = 4096
	}
	effort := firstNonEmptyStr(p.Effort, "medium")

	reqBody := map[string]any{
		"model":      lockedClaudeModel,
		"max_tokens": maxTok,
		"messages":   p.Messages,
	}
	if strings.TrimSpace(p.System) != "" {
		reqBody["system"] = []map[string]any{
			{"type": "text", "text": strings.TrimSpace(p.System)},
		}
	}
	if !p.DisableThinking {
		reqBody["thinking"] = map[string]any{"type": "adaptive"}
		reqBody["output_config"] = map[string]any{"effort": effort}
	}

	rawBytes, _ := json.Marshal(reqBody)
	timeout := 24 * time.Second
	if p.TimeoutMs > 0 {
		timeout = time.Duration(p.TimeoutMs) * time.Millisecond
	}
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, "https://api.anthropic.com/v1/messages", bytes.NewReader(rawBytes))
	if err != nil {
		return claudeCallResult{Ok: false, DurationMs: time.Since(started).Milliseconds(), Error: err.Error()}
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("x-api-key", strings.TrimSpace(p.APIKey))
	req.Header.Set("anthropic-version", "2023-06-01")

	client := sharedHTTPClient(timeout)
	resp, err := client.Do(req)
	dur := time.Since(started).Milliseconds()
	if err != nil {
		return claudeCallResult{Ok: false, DurationMs: dur, Error: err.Error()}
	}
	respBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	_ = resp.Body.Close()

	var parsed struct {
		Content []struct {
			Type     string `json:"type"`
			Text     string `json:"text"`
			Thinking string `json:"thinking"`
		} `json:"content"`
		Usage struct {
			InputTokens              int64 `json:"input_tokens"`
			OutputTokens             int64 `json:"output_tokens"`
			ThinkingTokens           int64 `json:"thinking_tokens"`
			CacheReadInputTokens     int64 `json:"cache_read_input_tokens"`
			CacheCreationInputTokens int64 `json:"cache_creation_input_tokens"`
		} `json:"usage"`
		Error *struct {
			Message string `json:"message"`
		} `json:"error"`
	}
	_ = json.Unmarshal(respBytes, &parsed)

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		errMsg := fmt.Sprintf("Anthropic HTTP %d", resp.StatusCode)
		if parsed.Error != nil && parsed.Error.Message != "" {
			errMsg = parsed.Error.Message
		}
		return claudeCallResult{Ok: false, StatusCode: resp.StatusCode, DurationMs: dur, Error: errMsg}
	}

	var texts []string
	var thinkingChars int
	for _, blk := range parsed.Content {
		if blk.Type == "text" && strings.TrimSpace(blk.Text) != "" {
			texts = append(texts, strings.TrimSpace(blk.Text))
		} else if blk.Type == "thinking" {
			thinkingChars += len(blk.Thinking)
		}
	}
	combined := strings.Join(texts, "\n")
	thinkTok := parsed.Usage.ThinkingTokens
	if thinkTok == 0 && thinkingChars > 0 {
		thinkTok = int64((thinkingChars + 3) / 4)
	}
	usage := &aiTokenUsage{
		InputTokens:              parsed.Usage.InputTokens,
		OutputTokens:             parsed.Usage.OutputTokens,
		ThinkingTokens:           thinkTok,
		CacheReadInputTokens:     parsed.Usage.CacheReadInputTokens,
		CacheCreationInputTokens: parsed.Usage.CacheCreationInputTokens,
	}
	if combined == "" {
		return claudeCallResult{Ok: false, StatusCode: resp.StatusCode, DurationMs: dur, Usage: usage, Error: "Anthropic response contained empty text block."}
	}
	return claudeCallResult{
		Ok:         true,
		Text:       combined,
		StatusCode: resp.StatusCode,
		DurationMs: dur,
		Usage:      usage,
	}
}

func recordAndBroadcastAiLogPG(ctx context.Context, a *runtime.App, entry aiTraceLogEntry) {
	if entry.ID == "" {
		entry.ID = generateAiTraceID()
	}
	nowUTC := time.Now().UTC()
	if entry.TimestampUtc == "" {
		entry.TimestampUtc = nowUTC.Format(time.RFC3339Nano)
	}
	if entry.TimestampIst == "" {
		entry.TimestampIst = formatUtcToIstLogTimestamp(entry.TimestampUtc)
	}
	if entry.Website == "" {
		entry.Website = "WHATSAPP_HUB"
	}
	if entry.WebsiteLabel == "" {
		entry.WebsiteLabel = "Classic Concepts WhatsApp Hub"
	}
	if entry.ResponseCacheStatus == "" {
		entry.ResponseCacheStatus = "BYPASS"
	}
	if entry.CatalogCacheStatus == "" {
		entry.CatalogCacheStatus = "BYPASS"
	}
	if entry.ProductsLookedUp == nil {
		entry.ProductsLookedUp = []map[string]any{}
	}
	if entry.Steps == nil {
		entry.Steps = []map[string]any{}
	}

	if a != nil && a.Pool != nil {
		var inTok, outTok, thinkTok, crTok, cwTok int64
		if entry.TokenUsage != nil {
			inTok = entry.TokenUsage.InputTokens
			outTok = entry.TokenUsage.OutputTokens
			thinkTok = entry.TokenUsage.ThinkingTokens
			crTok = entry.TokenUsage.CacheReadInputTokens
			cwTok = entry.TokenUsage.CacheCreationInputTokens
		}
		lookupFlag := 0
		if entry.ProductLookupTriggered {
			lookupFlag = 1
		}
		payloadBytes, _ := json.Marshal(entry)
		_, _ = a.Pool.Exec(ctx, `
			INSERT INTO billing_ops.ai_trace_logs (
				id, timestamp_utc, website, outcome_source, response_cache_status,
				catalog_cache_status, product_lookup_triggered, input_tokens, output_tokens,
				thinking_tokens, cache_read_tokens, cache_creation_tokens, error_text, payload_json
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
			ON CONFLICT (id) DO NOTHING
		`,
			entry.ID, entry.TimestampUtc, entry.Website, entry.OutcomeSource,
			entry.ResponseCacheStatus, entry.CatalogCacheStatus, lookupFlag,
			inTok, outTok, thinkTok, crTok, cwTok, entry.Error, string(payloadBytes),
		)
	}
	if a != nil && a.Hub != nil {
		a.Hub.Emit("ai:log", entry)
	}
}
