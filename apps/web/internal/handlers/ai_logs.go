package handlers

import (
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

const aiLogsFileHeader = `# ==============================================================================
# CLASSIC CONCEPTS ECOSYSTEM - UNIFIED AI & PRODUCT LOOKUP FLIGHT LOG (ai.logs)
# Websites Monitored: WhatsApp Hub (ACRIO) • classicconcepts.in • classicedge53.com
# Timestamps stored in UTC ISO-8601 and formatted in IST (Asia/Kolkata) on server
# ==============================================================================
`

var (
	aiLogFileMu  sync.Mutex
	aiLogWriteWG sync.WaitGroup
)

type aiTokenUsage struct {
	InputTokens              int64   `json:"inputTokens,omitempty"`
	OutputTokens             int64   `json:"outputTokens,omitempty"`
	ThinkingTokens           int64   `json:"thinkingTokens,omitempty"`
	CacheReadInputTokens     int64   `json:"cacheReadInputTokens,omitempty"`
	CacheCreationInputTokens int64   `json:"cacheCreationInputTokens,omitempty"`
	AudioSeconds             float64 `json:"audioSeconds,omitempty"`
}

type aiTraceLogEntry struct {
	ID                        string           `json:"id"`
	TimestampUtc              string           `json:"timestampUtc"`
	TimestampIst              string           `json:"timestampIst"`
	Website                   string           `json:"website"`
	WebsiteLabel              string           `json:"websiteLabel"`
	Feature                   string           `json:"feature"`
	Actor                     string           `json:"actor"`
	Question                  string           `json:"question"`
	Model                     string           `json:"model"`
	Effort                    string           `json:"effort,omitempty"`
	OutcomeSource             string           `json:"outcomeSource"`
	ResponseCacheStatus       string           `json:"responseCacheStatus"`
	CatalogCacheStatus        string           `json:"catalogCacheStatus"`
	CacheDetails              string           `json:"cacheDetails"`
	ProductLookupTriggered    bool             `json:"productLookupTriggered"`
	ProductLookupQuery        string           `json:"productLookupQuery"`
	ProductLookupBudget       *string          `json:"productLookupBudget,omitempty"`
	ProductLookupTotalScanned int64            `json:"productLookupTotalScanned"`
	ProductsLookedUp          []map[string]any `json:"productsLookedUp"`
	Steps                     []map[string]any `json:"steps"`
	Response                  string           `json:"response"`
	DurationMs                int64            `json:"durationMs"`
	TokenUsage                *aiTokenUsage    `json:"tokenUsage,omitempty"`
	Error                     *string          `json:"error,omitempty"`
}

func formatUtcToIstLogTimestamp(utcISO string) string {
	t, err := parseISOAny(strings.TrimSpace(utcISO))
	if err != nil {
		t = time.Now().UTC()
	}
	return t.In(istLocation).Format("2006-01-02 15:04:05 IST")
}

func generateAiTraceID() string {
	b := make([]byte, 3)
	_, _ = rand.Read(b)
	return "ail_" + strconv.FormatInt(time.Now().UnixMilli(), 36) + "_" + hex.EncodeToString(b)
}

func resolveAiLogsPath(a *runtime.App) string {
	if a.Cfg != nil && a.Cfg.AiLogsFilePath != "" {
		return a.Cfg.AiLogsFilePath
	}
	root := "."
	if a.Cfg != nil && a.Cfg.RepoRoot != "" {
		root = a.Cfg.RepoRoot
	}
	return filepath.Join(root, "ai.logs")
}

func isAuthorizedInternalAiLogsCaller(a *runtime.App, r *http.Request) bool {
	provided := strings.TrimSpace(r.Header.Get("x-cc-bridge-key"))
	expected := ""
	if a.Cfg != nil {
		expected = a.Cfg.EcosystemBridgeKey
	}
	if provided != "" && expected != "" && len(provided) == len(expected) &&
		subtle.ConstantTimeCompare([]byte(provided), []byte(expected)) == 1 {
		return true
	}

	if a.Cfg != nil && a.Cfg.NodeEnv == "production" {
		return false
	}

	host := strings.ToLower(r.Host)
	if host == "" {
		host = strings.ToLower(r.Header.Get("Host"))
	}
	fwd := strings.ToLower(r.Header.Get("X-Forwarded-For"))
	isLocalHost := strings.HasPrefix(host, "127.0.0.1") ||
		strings.HasPrefix(host, "localhost") ||
		strings.HasPrefix(host, "[::1]")
	isLocalFwd := fwd == "" ||
		strings.HasPrefix(fwd, "127.0.0.1") ||
		strings.HasPrefix(fwd, "::1") ||
		strings.Contains(fwd, "localhost")
	return isLocalHost && isLocalFwd
}

func ensureAiLogFileInitialized(filePath string) {
	if filePath == "" {
		return
	}
	_ = os.MkdirAll(filepath.Dir(filePath), 0o755)
	if _, err := os.Stat(filePath); os.IsNotExist(err) {
		_ = os.WriteFile(filePath, []byte(aiLogsFileHeader+"\n"), 0o644)
	}
}

func formatAiTraceBlockText(entry aiTraceLogEntry) string {
	indentLines := func(raw string) string {
		s := strings.TrimSpace(raw)
		if s == "" {
			s = "(empty)"
		}
		lines := strings.Split(strings.ReplaceAll(s, "\r\n", "\n"), "\n")
		for i := range lines {
			lines[i] = "  " + lines[i]
		}
		return strings.Join(lines, "\n")
	}
	tokenStr := ""
	if entry.TokenUsage != nil {
		tokenStr = fmt.Sprintf(
			" | TOKENS: in=%d, think=%d, out=%d, cache_read=%d, cache_write=%d",
			entry.TokenUsage.InputTokens,
			entry.TokenUsage.ThinkingTokens,
			entry.TokenUsage.OutputTokens,
			entry.TokenUsage.CacheReadInputTokens,
			entry.TokenUsage.CacheCreationInputTokens,
		)
	}
	errLine := ""
	if entry.Error != nil && strings.TrimSpace(*entry.Error) != "" {
		errLine = "\nERROR / DIAGNOSTIC:\n" + indentLines(*entry.Error)
	}
	metaBytes, _ := json.Marshal(entry)
	actor := firstNonEmptyStr(entry.Actor, "Anonymous")
	return strings.Join([]string{
		"================================================================================",
		fmt.Sprintf("[%s | %s] TRACE_ID: %s", entry.TimestampIst, entry.TimestampUtc, entry.ID),
		fmt.Sprintf("WEBSITE: %s (%s) | FEATURE: %s", entry.WebsiteLabel, entry.Website, entry.Feature),
		fmt.Sprintf("ACTOR: %s | MODEL: %s | OUTCOME: %s (%dms)%s", actor, entry.Model, entry.OutcomeSource, entry.DurationMs, tokenStr),
		fmt.Sprintf("CACHE: response=%s | catalog=%s | %s", entry.ResponseCacheStatus, entry.CatalogCacheStatus, entry.CacheDetails),
		"QUESTION / INPUT:\n" + indentLines(entry.Question),
		fmt.Sprintf("PRODUCT LOOKUP (triggered=%v, query=%q, matched=%d of %d)", entry.ProductLookupTriggered, entry.ProductLookupQuery, len(entry.ProductsLookedUp), entry.ProductLookupTotalScanned),
		"RESPONSE FOLLOWED:\n" + indentLines(entry.Response) + errLine,
		"META_JSON: " + string(metaBytes),
		"",
	}, "\n")
}

func appendAiTraceBlockAsync(filePath string, entry aiTraceLogEntry) {
	if filePath == "" {
		return
	}
	block := formatAiTraceBlockText(entry) + "\n"
	aiLogWriteWG.Add(1)
	go func() {
		defer aiLogWriteWG.Done()
		aiLogFileMu.Lock()
		defer aiLogFileMu.Unlock()
		ensureAiLogFileInitialized(filePath)
		f, err := os.OpenFile(filePath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
		if err != nil {
			return
		}
		_, _ = f.WriteString(block)
		_ = f.Close()
	}()
}

func readBoundedAiLogTail(filePath string, maxBytes int64, maxLines int) (fileSizeBytes int64, totalLines int, tailText string) {
	aiLogFileMu.Lock()
	defer aiLogFileMu.Unlock()
	ensureAiLogFileInitialized(filePath)
	st, err := os.Stat(filePath)
	if err != nil || st.Size() == 0 {
		return 0, 0, ""
	}
	fileSizeBytes = st.Size()
	toRead := fileSizeBytes
	if maxBytes > 0 && toRead > maxBytes {
		toRead = maxBytes
	}
	f, err := os.Open(filePath)
	if err != nil {
		return fileSizeBytes, 0, ""
	}
	defer f.Close()
	startOffset := fileSizeBytes - toRead
	if startOffset > 0 {
		if _, err := f.Seek(startOffset, io.SeekStart); err != nil {
			return fileSizeBytes, 0, ""
		}
	}
	buf, err := io.ReadAll(io.LimitReader(f, toRead))
	if err != nil {
		return fileSizeBytes, 0, ""
	}
	lines := strings.Split(strings.ReplaceAll(string(buf), "\r\n", "\n"), "\n")
	if startOffset > 0 && len(lines) > 1 {
		lines = lines[1:]
	}
	if maxLines > 0 && len(lines) > maxLines {
		lines = lines[len(lines)-maxLines:]
	}
	totalLines = len(lines)
	tailText = strings.Join(lines, "\n")
	return fileSizeBytes, totalLines, tailText
}

type rawAiLogInput struct {
	ID                        string           `json:"id"`
	TimestampUtc              string           `json:"timestampUtc"`
	Website                   string           `json:"website"`
	WebsiteLabel              string           `json:"websiteLabel"`
	Feature                   string           `json:"feature"`
	Actor                     string           `json:"actor"`
	Question                  string           `json:"question"`
	Model                     string           `json:"model"`
	Effort                    string           `json:"effort"`
	OutcomeSource             string           `json:"outcomeSource"`
	ResponseCacheStatus       string           `json:"responseCacheStatus"`
	CatalogCacheStatus        string           `json:"catalogCacheStatus"`
	CacheDetails              string           `json:"cacheDetails"`
	ProductLookupTriggered    bool             `json:"productLookupTriggered"`
	ProductLookupQuery        string           `json:"productLookupQuery"`
	ProductLookupBudget       *string          `json:"productLookupBudget"`
	ProductLookupTotalScanned int64            `json:"productLookupTotalScanned"`
	ProductsLookedUp          []map[string]any `json:"productsLookedUp"`
	Steps                     []map[string]any `json:"steps"`
	Response                  string           `json:"response"`
	DurationMs                int64            `json:"durationMs"`
	TokenUsage                *aiTokenUsage    `json:"tokenUsage"`
	Error                     *string          `json:"error"`
}

func normalizeAiTraceEntry(item rawAiLogInput) aiTraceLogEntry {
	id := strings.TrimSpace(item.ID)
	if id == "" {
		id = generateAiTraceID()
	}
	tsUtc := strings.TrimSpace(item.TimestampUtc)
	if tsUtc == "" {
		tsUtc = time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
	}
	website := "WHATSAPP_HUB"
	switch item.Website {
	case "CLASSIC_EDGE_53", "CLASSIC_CONCEPTS":
		website = item.Website
	}
	products := item.ProductsLookedUp
	if products == nil {
		products = []map[string]any{}
	}
	steps := item.Steps
	if steps == nil {
		steps = []map[string]any{}
	}
	return aiTraceLogEntry{
		ID:                        id,
		TimestampUtc:              tsUtc,
		TimestampIst:              formatUtcToIstLogTimestamp(tsUtc),
		Website:                   website,
		WebsiteLabel:              firstNonEmptyStr(item.WebsiteLabel, item.Website, "Ecosystem Website"),
		Feature:                   firstNonEmptyStr(item.Feature, "AI Operation"),
		Actor:                     firstNonEmptyStr(item.Actor, "Visitor"),
		Question:                  item.Question,
		Model:                     firstNonEmptyStr(item.Model, "claude-haiku-5-5"),
		Effort:                    item.Effort,
		OutcomeSource:             firstNonEmptyStr(item.OutcomeSource, "LIVE_AI"),
		ResponseCacheStatus:       firstNonEmptyStr(item.ResponseCacheStatus, "BYPASS"),
		CatalogCacheStatus:        firstNonEmptyStr(item.CatalogCacheStatus, "BYPASS"),
		CacheDetails:              item.CacheDetails,
		ProductLookupTriggered:    item.ProductLookupTriggered,
		ProductLookupQuery:        item.ProductLookupQuery,
		ProductLookupBudget:       item.ProductLookupBudget,
		ProductLookupTotalScanned: item.ProductLookupTotalScanned,
		ProductsLookedUp:          products,
		Steps:                     steps,
		Response:                  item.Response,
		DurationMs:                item.DurationMs,
		TokenUsage:                item.TokenUsage,
		Error:                     item.Error,
	}
}

func HandleInternalAiLogsPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	if !isAuthorizedInternalAiLogsCaller(a, r) {
		runtime.WriteJSON(w, http.StatusUnauthorized, map[string]any{
			"ok":    false,
			"error": "Invalid internal bridge key",
		})
		return
	}

	raw, _ := runtime.ReadLimitedBody(r, 4<<20)
	var envelope struct {
		Entries []json.RawMessage `json:"entries"`
	}
	var generic map[string]any
	if json.Unmarshal(raw, &generic) != nil || generic == nil {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Invalid AI log payload",
		})
		return
	}
	_ = json.Unmarshal(raw, &envelope)

	rawItems := envelope.Entries
	if rawItems == nil {
		rawItems = []json.RawMessage{raw}
	}

	logPath := resolveAiLogsPath(a)
	saved := 0
	for _, rawItem := range rawItems {
		var check map[string]any
		if json.Unmarshal(rawItem, &check) != nil || check == nil {
			continue
		}
		var inp rawAiLogInput
		if json.Unmarshal(rawItem, &inp) != nil {
			continue
		}
		entry := normalizeAiTraceEntry(inp)
		payloadBytes, err := json.Marshal(entry)
		if err != nil {
			continue
		}
		if a.Pool != nil {
			var inTok, outTok, thinkTok, cacheReadTok, cacheCreateTok int64
			if entry.TokenUsage != nil {
				inTok = entry.TokenUsage.InputTokens
				outTok = entry.TokenUsage.OutputTokens
				thinkTok = entry.TokenUsage.ThinkingTokens
				cacheReadTok = entry.TokenUsage.CacheReadInputTokens
				cacheCreateTok = entry.TokenUsage.CacheCreationInputTokens
			}
			trigInt := 0
			if entry.ProductLookupTriggered {
				trigInt = 1
			}
			tag, err := a.Pool.Exec(r.Context(), `
				INSERT INTO billing_ops.ai_trace_logs (
					id, timestamp_utc, website, outcome_source, response_cache_status,
					catalog_cache_status, product_lookup_triggered, input_tokens, output_tokens,
					thinking_tokens, cache_read_tokens, cache_creation_tokens, error_text, payload_json
				) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
				ON CONFLICT (id) DO NOTHING
			`, entry.ID, entry.TimestampUtc, entry.Website, entry.OutcomeSource, entry.ResponseCacheStatus,
				entry.CatalogCacheStatus, trigInt, inTok, outTok,
				thinkTok, cacheReadTok, cacheCreateTok, entry.Error, string(payloadBytes))
			if err == nil && tag.RowsAffected() > 0 {
				appendAiTraceBlockAsync(logPath, entry)
			}
		} else {
			appendAiTraceBlockAsync(logPath, entry)
		}
		saved++
		if a.Hub != nil {
			a.Hub.Emit("ai:log", entry)
		}
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":    true,
		"count": saved,
	})
}

func HandleDevAiLogsGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user := a.CurrentUser(r.Context(), r, false)
	if user == nil || user.Status != "ACTIVE" || !auth.IsDevRole(user.Role) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "DEV access is required to view ai.logs.",
		})
		return
	}

	q := r.URL.Query()
	format := strings.ToLower(strings.TrimSpace(q.Get("format")))
	download := q.Get("download") == "1"
	logPath := resolveAiLogsPath(a)

	if format == "raw" || download {
		_, _, content := readBoundedAiLogTail(logPath, 512*1024, 0)
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		if download {
			w.Header().Set("Content-Disposition", `attachment; filename="ai.logs"`)
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(content))
		return
	}

	webFilter := strings.ToUpper(firstNonEmptyStr(q.Get("website"), "ALL"))
	outFilter := strings.ToUpper(firstNonEmptyStr(q.Get("outcome"), "ALL"))
	cacheFilter := strings.ToUpper(firstNonEmptyStr(q.Get("cache"), "ALL"))
	search := strings.ToLower(strings.TrimSpace(q.Get("search")))
	limit := 150
	if l, err := strconv.Atoi(strings.TrimSpace(q.Get("limit"))); err == nil && l >= 1 {
		if l > 5000 {
			l = 5000
		}
		limit = l
	}

	where := make([]string, 0, 4)
	args := make([]any, 0, 5)
	if webFilter != "ALL" {
		args = append(args, webFilter)
		where = append(where, fmt.Sprintf("website = $%d", len(args)))
	}
	if outFilter != "ALL" {
		args = append(args, outFilter)
		where = append(where, fmt.Sprintf("outcome_source = $%d", len(args)))
	}
	if cacheFilter == "HIT" {
		where = append(where, "(response_cache_status = 'HIT' OR catalog_cache_status = 'HIT')")
	} else if cacheFilter == "MISS" {
		where = append(where, "(response_cache_status = 'MISS' OR catalog_cache_status = 'MISS')")
	}
	if search != "" {
		args = append(args, "%"+search+"%")
		where = append(where, fmt.Sprintf("LOWER(payload_json) LIKE $%d", len(args)))
	}
	whereSQL := ""
	if len(where) > 0 {
		whereSQL = "WHERE " + strings.Join(where, " AND ")
	}

	var (
		totalEntries, liveAiCount, cacheHitCount, localFallbackCount int64
		productLookupCount, errorCount                               int64
		totalIn, totalOut, totalThink, totalCacheRead, totalCacheWr  int64
		filtIn, filtOut                                              int64
	)
	byWebsite := map[string]int64{
		"WHATSAPP_HUB":     0,
		"CLASSIC_CONCEPTS": 0,
		"CLASSIC_EDGE_53":  0,
	}
	tokensByWebsite := map[string]map[string]int64{
		"WHATSAPP_HUB":     {"inputTokens": 0, "outputTokens": 0},
		"CLASSIC_CONCEPTS": {"inputTokens": 0, "outputTokens": 0},
		"CLASSIC_EDGE_53":  {"inputTokens": 0, "outputTokens": 0},
	}
	entries := make([]aiTraceLogEntry, 0)

	if a.Pool != nil {
		_ = a.Pool.QueryRow(r.Context(), `
			SELECT
				COUNT(*),
				COALESCE(SUM(CASE WHEN outcome_source = 'LIVE_AI' THEN 1 ELSE 0 END), 0),
				COALESCE(SUM(CASE WHEN outcome_source = 'RESPONSE_CACHE' OR response_cache_status = 'HIT' OR catalog_cache_status = 'HIT' THEN 1 ELSE 0 END), 0),
				COALESCE(SUM(CASE WHEN outcome_source = 'LOCAL_FALLBACK' THEN 1 ELSE 0 END), 0),
				COALESCE(SUM(CASE WHEN product_lookup_triggered = 1 THEN 1 ELSE 0 END), 0),
				COALESCE(SUM(CASE WHEN outcome_source = 'ERROR' OR (error_text IS NOT NULL AND error_text != '') THEN 1 ELSE 0 END), 0),
				COALESCE(SUM(input_tokens), 0),
				COALESCE(SUM(output_tokens), 0),
				COALESCE(SUM(thinking_tokens), 0),
				COALESCE(SUM(cache_read_tokens), 0),
				COALESCE(SUM(cache_creation_tokens), 0)
			FROM billing_ops.ai_trace_logs
		`).Scan(
			&totalEntries, &liveAiCount, &cacheHitCount, &localFallbackCount,
			&productLookupCount, &errorCount,
			&totalIn, &totalOut, &totalThink, &totalCacheRead, &totalCacheWr,
		)

		wRows, err := a.Pool.Query(r.Context(), `
			SELECT website, COUNT(*), COALESCE(SUM(input_tokens), 0), COALESCE(SUM(output_tokens), 0)
			FROM billing_ops.ai_trace_logs
			GROUP BY website
		`)
		if err == nil {
			defer wRows.Close()
			for wRows.Next() {
				var web string
				var cnt, inT, outT int64
				if wRows.Scan(&web, &cnt, &inT, &outT) == nil {
					if _, exists := byWebsite[web]; exists {
						byWebsite[web] = cnt
						tokensByWebsite[web] = map[string]int64{
							"inputTokens":  inT,
							"outputTokens": outT,
						}
					}
				}
			}
		}

		_ = a.Pool.QueryRow(r.Context(), `
			SELECT COALESCE(SUM(input_tokens), 0), COALESCE(SUM(output_tokens), 0)
			FROM billing_ops.ai_trace_logs `+whereSQL, args...).Scan(&filtIn, &filtOut)

		qArgs := append(append([]any{}, args...), limit)
		eRows, err := a.Pool.Query(r.Context(), fmt.Sprintf(`
			SELECT payload_json
			FROM billing_ops.ai_trace_logs
			%s
			ORDER BY timestamp_utc DESC
			LIMIT $%d
		`, whereSQL, len(qArgs)), qArgs...)
		if err == nil {
			defer eRows.Close()
			for eRows.Next() {
				var payloadJSON string
				if eRows.Scan(&payloadJSON) != nil {
					continue
				}
				var entry aiTraceLogEntry
				if json.Unmarshal([]byte(payloadJSON), &entry) == nil && entry.ID != "" {
					entry.TimestampIst = formatUtcToIstLogTimestamp(entry.TimestampUtc)
					entries = append(entries, entry)
				}
			}
		}
	}

	fileSizeBytes, totalLines, rawTail := readBoundedAiLogTail(logPath, 64*1024, 600)
	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":                            true,
		"filePath":                      logPath,
		"fileSizeBytes":                 fileSizeBytes,
		"totalLines":                    totalLines,
		"totalEntries":                  totalEntries,
		"liveAiCount":                   liveAiCount,
		"cacheHitCount":                 cacheHitCount,
		"localFallbackCount":            localFallbackCount,
		"productLookupCount":            productLookupCount,
		"errorCount":                    errorCount,
		"totalInputTokens":              totalIn,
		"totalOutputTokens":             totalOut,
		"totalThinkingTokens":           totalThink,
		"totalCacheReadInputTokens":     totalCacheRead,
		"totalCacheCreationInputTokens": totalCacheWr,
		"totalCombinedTokens":           totalIn + totalOut,
		"filteredInputTokens":           filtIn,
		"filteredOutputTokens":          filtOut,
		"filteredCombinedTokens":        filtIn + filtOut,
		"byWebsite":                     byWebsite,
		"tokensByWebsite":               tokensByWebsite,
		"entries":                       entries,
		"rawTail":                       rawTail,
	})
}

func HandleDevAiLogsDELETE(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user := a.CurrentUser(r.Context(), r, false)
	if user == nil || user.Status != "ACTIVE" || !auth.IsDevRole(user.Role) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "DEV access is required to clear ai.logs.",
		})
		return
	}

	if a.Pool != nil {
		_, _ = a.Pool.Exec(r.Context(), `DELETE FROM billing_ops.ai_trace_logs`)
		_, _ = a.Pool.Exec(r.Context(), `DELETE FROM billing_ops.ai_log_sync_state`)
	}
	logPath := resolveAiLogsPath(a)
	aiLogFileMu.Lock()
	_ = os.MkdirAll(filepath.Dir(logPath), 0o755)
	_ = os.WriteFile(logPath, []byte(aiLogsFileHeader+"\n"), 0o644)
	aiLogFileMu.Unlock()

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"filePath": logPath,
	})
}
