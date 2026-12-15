package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"ccwhatsapp-web/internal/runtime"
)

type anthTokenMetricsDTO struct {
	InputTokens      int64 `json:"inputTokens"`
	OutputTokens     int64 `json:"outputTokens"`
	CacheReadTokens  int64 `json:"cacheReadTokens"`
	CacheWriteTokens int64 `json:"cacheWriteTokens"`
	TotalTokens      int64 `json:"totalTokens"`
}

type anthKeyModelBreakdownDTO struct {
	APIKeyID         string  `json:"apiKeyId"`
	WorkspaceID      *string `json:"workspaceId"`
	Model            string  `json:"model"`
	InputTokens      int64   `json:"inputTokens"`
	OutputTokens     int64   `json:"outputTokens"`
	CacheReadTokens  int64   `json:"cacheReadTokens"`
	CacheWriteTokens int64   `json:"cacheWriteTokens"`
	TotalTokens      int64   `json:"totalTokens"`
}

type anthDailyTokenPointDTO struct {
	DateUtc          string `json:"dateUtc"`
	InputTokens      int64  `json:"inputTokens"`
	OutputTokens     int64  `json:"outputTokens"`
	CacheReadTokens  int64  `json:"cacheReadTokens"`
	CacheWriteTokens int64  `json:"cacheWriteTokens"`
	TotalTokens      int64  `json:"totalTokens"`
}

type anthDailySpendPointDTO struct {
	DateUtc       string             `json:"dateUtc"`
	AmountCents   float64            `json:"amountCents"`
	SpendUsd      float64            `json:"spendUsd"`
	ByDescription map[string]float64 `json:"byDescription"`
}

type anthIntegrationIdentityDTO struct {
	Integration                     string  `json:"integration"`
	Label                           string  `json:"label"`
	Description                     string  `json:"description"`
	RuntimeKeyConfigured            bool    `json:"runtimeKeyConfigured"`
	RuntimeKeyPrefix                *string `json:"runtimeKeyPrefix"`
	RuntimeKeySource                string  `json:"runtimeKeySource"`
	RuntimeKeyType                  string  `json:"runtimeKeyType"`
	OrganizationID                  *string `json:"organizationId"`
	OrganizationName                *string `json:"organizationName"`
	AdminAPIKeyConfigured           bool    `json:"adminApiKeyConfigured"`
	AdminAPIKeyPrefix               *string `json:"adminApiKeyPrefix"`
	AdminAPIKeyEnvVar               string  `json:"adminApiKeyEnvVar"`
	WorkspaceID                     *string `json:"workspaceId"`
	WorkspaceName                   *string `json:"workspaceName"`
	WorkspaceEnvVar                 string  `json:"workspaceEnvVar"`
	APIKeyID                        *string `json:"apiKeyId"`
	APIKeyName                      *string `json:"apiKeyName"`
	APIKeyIDEnvVar                  string  `json:"apiKeyIdEnvVar"`
	SharedWithUnrelatedIntegrations bool    `json:"sharedWithUnrelatedIntegrations"`
}

type anthIntegrationSummaryDTO struct {
	Integration         string                     `json:"integration"`
	Identity            anthIntegrationIdentityDTO `json:"identity"`
	UsageStatus         string                     `json:"usageStatus"`
	UsageStatusMessage  string                     `json:"usageStatusMessage"`
	SpendStatus         string                     `json:"spendStatus"`
	SpendStatusMessage  string                     `json:"spendStatusMessage"`
	PerKeySpendAvailable bool                      `json:"perKeySpendAvailable"`
	SpendLabel          string                     `json:"spendLabel"`
	TotalSpendUsd       *float64                   `json:"totalSpendUsd"`
	TotalSpendCents     *float64                   `json:"totalSpendCents"`
	DailySpend          []anthDailySpendPointDTO   `json:"dailySpend"`
	Tokens              anthTokenMetricsDTO        `json:"tokens"`
	ByKeyAndModel       []anthKeyModelBreakdownDTO `json:"byKeyAndModel"`
	DailyTokens         []anthDailyTokenPointDTO   `json:"dailyTokens"`
}

type anthOrgReportEntry struct {
	FetchedAtMs   int64
	FetchedAtUtc  string
	UsageBuckets  []map[string]any
	CostBuckets   []map[string]any
	OrgID         string
	OrgName       string
	WorkspacesMap map[string]string
	APIKeysMap    map[string]struct {
		Name           string
		WorkspaceID    string
		PartialKeyHint string
		Status         string
	}
}

var (
	anthUsageCacheMu  sync.Mutex
	anthOrgCache      = make(map[string]*anthOrgReportEntry)
	reAnthDatePrefix  = regexp.MustCompile(`^(\d{4}-\d{2}-\d{2})`)
	reAnthCustomDate  = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	reKeyClientPat    = regexp.MustCompile(`(?i)\b(client|acrio)\b`)
	reKeyAdminPat     = regexp.MustCompile(`(?i)\b(admin|acro)\b`)
	reWorkspaceCCName = regexp.MustCompile(`(?i)classic\s*concepts`)
)

func resolveReportWindowUtcGo(preset, startingAt, endingAt string, now time.Time) (normPreset, startUtc, endUtc string) {
	uNow := now.UTC()
	tomorrowUtc := time.Date(uNow.Year(), uNow.Month(), uNow.Day()+1, 0, 0, 0, 0, time.UTC)
	rawP := strings.ToLower(strings.TrimSpace(preset))
	normPreset = "mtd"
	if rawP == "7d" || rawP == "30d" || rawP == "custom" {
		normPreset = rawP
	}

	if normPreset == "custom" && startingAt != "" && endingAt != "" {
		sIn := startingAt
		if !strings.Contains(sIn, "T") {
			sIn += "T00:00:00Z"
		}
		eIn := endingAt
		if !strings.Contains(eIn, "T") {
			eIn += "T00:00:00Z"
		}
		sDate, errS := parseISOAny(sIn)
		eDate, errE := parseISOAny(eIn)
		if errS == nil && errE == nil {
			if reAnthCustomDate.MatchString(strings.TrimSpace(endingAt)) {
				eDate = eDate.Add(24 * time.Hour)
			}
			if eDate.After(sDate) {
				return "custom", sDate.UTC().Format("2006-01-02T15:04:05Z"), eDate.UTC().Format("2006-01-02T15:04:05Z")
			}
		}
	}

	switch normPreset {
	case "7d":
		return "7d", tomorrowUtc.Add(-7 * 24 * time.Hour).Format("2006-01-02T15:04:05Z"), tomorrowUtc.Format("2006-01-02T15:04:05Z")
	case "30d":
		return "30d", tomorrowUtc.Add(-30 * 24 * time.Hour).Format("2006-01-02T15:04:05Z"), tomorrowUtc.Format("2006-01-02T15:04:05Z")
	default:
		mtdStart := time.Date(uNow.Year(), uNow.Month(), 1, 0, 0, 0, 0, time.UTC)
		return "mtd", mtdStart.Format("2006-01-02T15:04:05Z"), tomorrowUtc.Format("2006-01-02T15:04:05Z")
	}
}

func computeUsdFromAnthropicUsageItemGo(item map[string]any) float64 {
	m := strings.ToLower(firstNonEmptyStr(jdCleanStr(item["model"], 100), "claude-haiku-5-5"))
	inR, outR, cw5R, cw1R, crR := 0.1, 0.5, 0.125, 0.2, 0.01
	switch {
	case strings.Contains(m, "haiku-4-5") || strings.Contains(m, "fable"):
		inR, outR, cw5R, cw1R, crR = 1.0, 5.0, 1.25, 2.0, 0.1
	case strings.Contains(m, "sonnet-5") || strings.Contains(m, "sonnet-4"):
		inR, outR, cw5R, cw1R, crR = 3.0, 15.0, 3.75, 6.0, 0.3
	case strings.Contains(m, "opus-5") || strings.Contains(m, "opus-4"):
		inR, outR, cw5R, cw1R, crR = 5.0, 25.0, 6.25, 10.0, 0.5
	}

	inT := parseMoneyNumberGo(jdMapGet(item, "uncached_input_tokens", "input_tokens"))
	outT := parseMoneyNumberGo(item["output_tokens"])
	crT := parseMoneyNumberGo(item["cache_read_input_tokens"])
	var cw5T, cw1T float64
	if ccObj, ok := item["cache_creation"].(map[string]any); ok {
		cw5T = parseMoneyNumberGo(ccObj["ephemeral_5m_input_tokens"])
		cw1T = parseMoneyNumberGo(ccObj["ephemeral_1h_input_tokens"])
	}
	cwFallback := 0.0
	if cw5T+cw1T == 0 {
		cwFallback = parseMoneyNumberGo(item["cache_creation_input_tokens"])
	}
	return (inT*inR + outT*outR + (cw5T+cwFallback)*cw5R + cw1T*cw1R + crT*crR) / 1_000_000.0
}

func extractTokenMetricsGo(item map[string]any) anthTokenMetricsDTO {
	inT := int64(parseMoneyNumberGo(jdMapGet(item, "uncached_input_tokens", "input_tokens")))
	outT := int64(parseMoneyNumberGo(item["output_tokens"]))
	crT := int64(parseMoneyNumberGo(item["cache_read_input_tokens"]))
	var cw5T, cw1T float64
	if ccObj, ok := item["cache_creation"].(map[string]any); ok {
		cw5T = parseMoneyNumberGo(ccObj["ephemeral_5m_input_tokens"])
		cw1T = parseMoneyNumberGo(ccObj["ephemeral_1h_input_tokens"])
	}
	cwT := int64(cw5T + cw1T)
	if cwT == 0 {
		cwT = int64(parseMoneyNumberGo(item["cache_creation_input_tokens"]))
	}
	return anthTokenMetricsDTO{
		InputTokens:      inT,
		OutputTokens:     outT,
		CacheReadTokens:  crT,
		CacheWriteTokens: cwT,
		TotalTokens:      inT + outT + crT + cwT,
	}
}

func addTokenMetricsGo(a, b anthTokenMetricsDTO) anthTokenMetricsDTO {
	return anthTokenMetricsDTO{
		InputTokens:      a.InputTokens + b.InputTokens,
		OutputTokens:     a.OutputTokens + b.OutputTokens,
		CacheReadTokens:  a.CacheReadTokens + b.CacheReadTokens,
		CacheWriteTokens: a.CacheWriteTokens + b.CacheWriteTokens,
		TotalTokens:      a.TotalTokens + b.TotalTokens,
	}
}

func maskKeyPrefixPtrGo(key string) *string {
	clean := strings.TrimSpace(key)
	if clean == "" {
		return nil
	}
	var res string
	if len(clean) <= 16 {
		res = clean[:minInt(6, len(clean))] + "..."
	} else {
		res = clean[:14] + "..." + clean[len(clean)-4:]
	}
	return &res
}

func classifyKeyTypeGo(key string) string {
	clean := strings.TrimSpace(key)
	if clean == "" {
		return "missing"
	}
	if strings.HasPrefix(clean, "sk-ant-admin") {
		return "admin_key"
	}
	if strings.HasPrefix(clean, "sk-ant-svc-") {
		return "service_key"
	}
	return "standard_api_key"
}

func fetchAnthropicAdminGETGo(ctx context.Context, targetURL, apiKey string) (ok bool, status int, data map[string]any, orgHdr string, errMsg string) {
	delays := []time.Duration{400 * time.Millisecond, 1100 * time.Millisecond}
	client := sharedHTTPClient(15 * time.Second)
	for attempt := 0; attempt <= len(delays); attempt++ {
		reqCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
		req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, targetURL, nil)
		if err != nil {
			cancel()
			return false, 0, nil, "", err.Error()
		}
		req.Header.Set("x-api-key", apiKey)
		req.Header.Set("anthropic-version", "2023-06-01")
		req.Header.Set("Accept", "application/json")
		resp, err := client.Do(req)
		if err != nil {
			cancel()
			if attempt < len(delays) {
				select {
				case <-ctx.Done():
					return false, 0, nil, "", ctx.Err().Error()
				case <-time.After(delays[attempt]):
				}
				continue
			}
			return false, 0, nil, "", err.Error()
		}
		orgHdr = strings.TrimSpace(resp.Header.Get("anthropic-organization-id"))
		if (resp.StatusCode == 429 || resp.StatusCode >= 500) && attempt < len(delays) {
			_ = resp.Body.Close()
			cancel()
			select {
			case <-ctx.Done():
				return false, 0, nil, "", ctx.Err().Error()
			case <-time.After(delays[attempt]):
			}
			continue
		}
		rb, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
		_ = resp.Body.Close()
		cancel()
		var parsed map[string]any
		_ = json.Unmarshal(rb, &parsed)
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			em := fmt.Sprintf("Anthropic API returned HTTP %d", resp.StatusCode)
			if errObj, ok := parsed["error"].(map[string]any); ok {
				em = firstNonEmptyStr(jdCleanStr(errObj["message"], 300), em)
			}
			return false, resp.StatusCode, parsed, orgHdr, em
		}
		return true, resp.StatusCode, parsed, orgHdr, ""
	}
	return false, 0, nil, "", "Retries exhausted contacting Anthropic API."
}

func fetchPaginatedAnthropicBucketsGo(ctx context.Context, endpointPath, adminKey, startUtc, endUtc, bucketWidth string, groupBy []string) (ok bool, buckets []map[string]any, orgHdr string, errMsg string) {
	if bucketWidth == "" {
		bucketWidth = "1d"
	}
	nextPage := ""
	for page := 0; page < 50; page++ {
		qs := url.Values{}
		qs.Set("starting_at", startUtc)
		qs.Set("ending_at", endUtc)
		qs.Set("bucket_width", bucketWidth)
		if bucketWidth == "1h" {
			qs.Set("limit", "48")
		} else {
			qs.Set("limit", "31")
		}
		for _, g := range groupBy {
			qs.Add("group_by[]", g)
		}
		if nextPage != "" {
			qs.Set("page", nextPage)
		}
		u := "https://api.anthropic.com" + endpointPath + "?" + qs.Encode()
		reqOk, _, parsed, hdr, em := fetchAnthropicAdminGETGo(ctx, u, adminKey)
		if hdr != "" && orgHdr == "" {
			orgHdr = hdr
		}
		if !reqOk {
			return false, buckets, orgHdr, em
		}
		if dataArr, ok := parsed["data"].([]any); ok {
			for _, it := range dataArr {
				if m, ok := it.(map[string]any); ok {
					buckets = append(buckets, m)
				}
			}
		}
		hasMore, _ := parsed["has_more"].(bool)
		np := strings.TrimSpace(jdCleanStr(parsed["next_page"], 300))
		if !hasMore || np == "" || np == nextPage {
			break
		}
		nextPage = np
	}
	return true, buckets, orgHdr, ""
}

func loadSavedAnthropicBillingConfigPG(ctx context.Context, a *runtime.App) map[string]string {
	out := make(map[string]string)
	if a == nil || a.Pool == nil {
		return out
	}
	var raw string
	if a.Pool.QueryRow(ctx, `SELECT value_json FROM core_auth.setup_state WHERE key = 'anthropic_billing_config' LIMIT 1`).Scan(&raw) == nil && raw != "" {
		_ = json.Unmarshal([]byte(raw), &out)
	}
	return out
}

func buildClaudeUsageAndSpendComparisonPG(ctx context.Context, a *runtime.App, preset, startingAt, endingAt string, forceRefresh bool) map[string]any {
	normPreset, startUtc, endUtc := resolveReportWindowUtcGo(preset, startingAt, endingAt, time.Now())
	savedCfg := loadSavedAnthropicBillingConfigPG(ctx, a)
	clientRuntimeKey, clientRuntimeSrc := resolveSharedAnthropicAPIKeyPG(ctx, a, "client")
	adminRuntimeKey, adminRuntimeSrc := resolveSharedAnthropicAPIKeyPG(ctx, a, "admin")

	envFallbackAdmin := ""
	if strings.HasPrefix(os.Getenv("ANTHROPIC_ADMIN_API_KEY"), "sk-ant-admin") {
		envFallbackAdmin = os.Getenv("ANTHROPIC_ADMIN_API_KEY")
	}
	sharedAdmin := strings.TrimSpace(firstNonEmptyStr(savedCfg["ANTHROPIC_ORG_ADMIN_API_KEY"], os.Getenv("ANTHROPIC_ORG_ADMIN_API_KEY"), envFallbackAdmin))
	acrioAdminKey := strings.TrimSpace(firstNonEmptyStr(savedCfg["ACRIO_ANTHROPIC_ORG_ADMIN_API_KEY"], os.Getenv("ACRIO_ANTHROPIC_ORG_ADMIN_API_KEY"), sharedAdmin))
	acroAdminKey := strings.TrimSpace(firstNonEmptyStr(savedCfg["ACRO_ANTHROPIC_ORG_ADMIN_API_KEY"], os.Getenv("ACRO_ANTHROPIC_ORG_ADMIN_API_KEY"), sharedAdmin))
	acrioHasAdmin := strings.HasPrefix(acrioAdminKey, "sk-ant-admin")
	acroHasAdmin := strings.HasPrefix(acroAdminKey, "sk-ant-admin")

	acrioWsID := strings.TrimSpace(firstNonEmptyStr(savedCfg["ACRIO_ANTHROPIC_WORKSPACE_ID"], os.Getenv("ACRIO_ANTHROPIC_WORKSPACE_ID")))
	acroWsID := strings.TrimSpace(firstNonEmptyStr(savedCfg["ACRO_ANTHROPIC_WORKSPACE_ID"], os.Getenv("ACRO_ANTHROPIC_WORKSPACE_ID")))
	acrioKeyID := strings.TrimSpace(firstNonEmptyStr(savedCfg["ACRIO_ANTHROPIC_API_KEY_ID"], os.Getenv("ACRIO_ANTHROPIC_API_KEY_ID")))
	acroKeyID := strings.TrimSpace(firstNonEmptyStr(savedCfg["ACRO_ANTHROPIC_API_KEY_ID"], os.Getenv("ACRO_ANTHROPIC_API_KEY_ID")))

	acrioOrgID := strings.TrimSpace(firstNonEmptyStr(savedCfg["ACRIO_ANTHROPIC_ORG_ID"], os.Getenv("ACRIO_ANTHROPIC_ORG_ID")))
	acroOrgID := strings.TrimSpace(firstNonEmptyStr(savedCfg["ACRO_ANTHROPIC_ORG_ID"], os.Getenv("ACRO_ANTHROPIC_ORG_ID")))

	sameOrg := (acrioOrgID != "" && acroOrgID != "" && acrioOrgID == acroOrgID) || (acrioHasAdmin && acroHasAdmin && acrioAdminKey == acroAdminKey)

	loadOrgReport := func(label, admKey string) (entry *anthOrgReportEntry, cacheHit, isStale bool, errMsg string) {
		if !strings.HasPrefix(admKey, "sk-ant-admin") {
			return nil, false, false, ""
		}
		tail := admKey
		if len(tail) > 8 {
			tail = tail[len(tail)-8:]
		}
		cacheKey := fmt.Sprintf("%s:%s:%s:%s", label, tail, startUtc, endUtc)
		nowMs := time.Now().UnixMilli()

		anthUsageCacheMu.Lock()
		existing := anthOrgCache[cacheKey]
		anthUsageCacheMu.Unlock()

		if !forceRefresh && existing != nil && nowMs-existing.FetchedAtMs < 5*60*1000 {
			return existing, true, false, ""
		}

		todayUtc := time.Now().UTC().Format("2006-01-02")
		todayStartUtc := todayUtc + "T00:00:00Z"
		coversToday := startUtc <= todayUtc+"T23:59:59Z" && endUtc > todayStartUtc

		var (
			usageOk, costOk, hourlyOk bool
			usageBkts, costBkts       []map[string]any
			hourlyBkts                []map[string]any
			orgHdr, usageErr, costErr string
			wsMap                     = make(map[string]string)
			keysMap                   = make(map[string]struct {
				Name           string
				WorkspaceID    string
				PartialKeyHint string
				Status         string
			})
			orgMeID, orgMeName string
		)

		var wg sync.WaitGroup
		wg.Add(4)
		go func() {
			defer wg.Done()
			usageOk, usageBkts, orgHdr, usageErr = fetchPaginatedAnthropicBucketsGo(ctx, "/v1/organizations/usage_report/messages", admKey, startUtc, endUtc, "1d", []string{"api_key_id", "workspace_id", "model"})
		}()
		go func() {
			defer wg.Done()
			costOk, costBkts, _, costErr = fetchPaginatedAnthropicBucketsGo(ctx, "/v1/organizations/cost_report", admKey, startUtc, endUtc, "1d", []string{"workspace_id", "description"})
		}()
		go func() {
			defer wg.Done()
			if coversToday {
				hourlyOk, hourlyBkts, _, _ = fetchPaginatedAnthropicBucketsGo(ctx, "/v1/organizations/usage_report/messages", admKey, todayStartUtc, endUtc, "1h", []string{"api_key_id", "workspace_id", "model"})
			}
		}()
		go func() {
			defer wg.Done()
			if ok, _, parsed, hdr, _ := fetchAnthropicAdminGETGo(ctx, "https://api.anthropic.com/v1/organizations/me", admKey); ok {
				orgMeID = firstNonEmptyStr(jdCleanStr(parsed["id"], 100), hdr)
				orgMeName = jdCleanStr(parsed["name"], 200)
			}
			if ok, _, parsed, _, _ := fetchAnthropicAdminGETGo(ctx, "https://api.anthropic.com/v1/organizations/workspaces?limit=100", admKey); ok {
				if arr, ok := parsed["data"].([]any); ok {
					for _, rw := range arr {
						if wObj, ok := rw.(map[string]any); ok {
							if id := jdCleanStr(wObj["id"], 100); id != "" {
								wsMap[id] = firstNonEmptyStr(jdCleanStr(wObj["name"], 200), id)
							}
						}
					}
				}
			}
			if ok, _, parsed, _, _ := fetchAnthropicAdminGETGo(ctx, "https://api.anthropic.com/v1/organizations/api_keys?limit=100", admKey); ok {
				if arr, ok := parsed["data"].([]any); ok {
					for _, rk := range arr {
						if kObj, ok := rk.(map[string]any); ok {
							if id := jdCleanStr(kObj["id"], 100); id != "" {
								keysMap[id] = struct {
									Name           string
									WorkspaceID    string
									PartialKeyHint string
									Status         string
								}{
									Name:           firstNonEmptyStr(jdCleanStr(kObj["name"], 200), id),
									WorkspaceID:    jdCleanStr(kObj["workspace_id"], 100),
									PartialKeyHint: jdCleanStr(kObj["partial_key_hint"], 80),
									Status:         jdCleanStr(kObj["status"], 40),
								}
							}
						}
					}
				}
			}
		}()
		wg.Wait()

		if !usageOk || !costOk {
			comb := joinNonEmptyBullets(usageErr, costErr)
			if existing != nil {
				return existing, true, true, comb
			}
			return nil, false, false, comb
		}

		if coversToday && hourlyOk && len(hourlyBkts) > 0 {
			hasToday := false
			for _, b := range usageBkts {
				if m := reAnthDatePrefix.FindString(jdCleanStr(b["starting_at"], 40)); m == todayUtc {
					hasToday = true
					break
				}
			}
			if !hasToday {
				usageBkts = append(usageBkts, hourlyBkts...)
			}
		}

		fresh := &anthOrgReportEntry{
			FetchedAtMs:   nowMs,
			FetchedAtUtc:  time.UnixMilli(nowMs).UTC().Format(time.RFC3339Nano),
			UsageBuckets:  usageBkts,
			CostBuckets:   costBkts,
			OrgID:         firstNonEmptyStr(orgMeID, orgHdr),
			OrgName:       orgMeName,
			WorkspacesMap: wsMap,
			APIKeysMap:    keysMap,
		}
		anthUsageCacheMu.Lock()
		if len(anthOrgCache) >= 64 {
			for k := range anthOrgCache {
				delete(anthOrgCache, k)
				if len(anthOrgCache) < 48 {
					break
				}
			}
		}
		anthOrgCache[cacheKey] = fresh
		anthUsageCacheMu.Unlock()
		return fresh, false, false, ""
	}

	var acrioEntry, acroEntry *anthOrgReportEntry
	var acrioCacheHit, acroCacheHit, acrioStale, acroStale bool
	var acrioErr, acroErr string

	if acrioHasAdmin && acroHasAdmin && sameOrg {
		acrioEntry, acrioCacheHit, acrioStale, acrioErr = loadOrgReport(firstNonEmptyStr(acrioOrgID, "shared-org"), acrioAdminKey)
		acroEntry, acroCacheHit, acroStale, acroErr = acrioEntry, acrioCacheHit, acrioStale, acrioErr
	} else {
		acrioEntry, acrioCacheHit, acrioStale, acrioErr = loadOrgReport(firstNonEmptyStr(acrioOrgID, "acrio-org"), acrioAdminKey)
		acroEntry, acroCacheHit, acroStale, acroErr = loadOrgReport(firstNonEmptyStr(acroOrgID, "acro-org"), acroAdminKey)
	}

	autoMatch := func(e *anthOrgReportEntry, runtimeKey string, fallbackRe *regexp.Regexp) (kID, wsID string) {
		if e == nil {
			return "", ""
		}
		rtClean := strings.TrimSpace(runtimeKey)
		if len(rtClean) >= 14 {
			head, tail := rtClean[:14], rtClean[len(rtClean)-4:]
			for kid, meta := range e.APIKeysMap {
				if strings.HasPrefix(meta.PartialKeyHint, head) && strings.HasSuffix(meta.PartialKeyHint, tail) {
					return kid, meta.WorkspaceID
				}
			}
		}
		for kid, meta := range e.APIKeysMap {
			if meta.Status != "archived" && fallbackRe.MatchString(meta.Name) {
				return kid, meta.WorkspaceID
			}
		}
		for wid, wName := range e.WorkspacesMap {
			if reWorkspaceCCName.MatchString(wName) {
				return "", wid
			}
		}
		return "", ""
	}

	if acrioKeyID == "" || acrioWsID == "" {
		mk, mw := autoMatch(acrioEntry, clientRuntimeKey, reKeyClientPat)
		if acrioKeyID == "" {
			acrioKeyID = mk
		}
		if acrioWsID == "" {
			acrioWsID = mw
		}
	}
	if acroKeyID == "" || acroWsID == "" {
		mk, mw := autoMatch(acroEntry, adminRuntimeKey, reKeyAdminPat)
		if acroKeyID == "" {
			acroKeyID = mk
		}
		if acroWsID == "" {
			acroWsID = mw
		}
	}
	if acrioEntry != nil && acrioKeyID != "" && acrioWsID == "" {
		if m, ok := acrioEntry.APIKeysMap[acrioKeyID]; ok {
			acrioWsID = m.WorkspaceID
		}
	}
	if acroEntry != nil && acroKeyID != "" && acroWsID == "" {
		if m, ok := acroEntry.APIKeysMap[acroKeyID]; ok {
			acroWsID = m.WorkspaceID
		}
	}

	if acrioOrgID == "" && acrioEntry != nil {
		acrioOrgID = acrioEntry.OrgID
	}
	if acroOrgID == "" && acroEntry != nil {
		acroOrgID = acroEntry.OrgID
	}
	sameOrg = (acrioOrgID != "" && acroOrgID != "" && acrioOrgID == acroOrgID) || (acrioHasAdmin && acroHasAdmin && acrioAdminKey == acroAdminKey)
	isSharedWs := sameOrg && acrioWsID != "" && acroWsID != "" && acrioWsID == acroWsID

	spendMode := "UNCONFIGURED_WORKSPACE"
	if isSharedWs {
		spendMode = "SHARED_WORKSPACE"
	} else if acrioWsID != "" && acroWsID != "" {
		spendMode = "SEPARATE_WORKSPACES"
	}

	buildSummary := func(integ, label, desc, rtKey, rtSrc, admKey string, hasAdm bool, admEnv, wsEnv, kidEnv, orgID, wsID, keyID string, e *anthOrgReportEntry, isStale bool, fetchErr string) anthIntegrationSummaryDTO {
		var wsNamePtr, orgNamePtr, keyNamePtr *string
		if e != nil {
			if e.OrgName != "" {
				n := e.OrgName
				orgNamePtr = &n
			}
			if wsID != "" && e.WorkspacesMap[wsID] != "" {
				n := e.WorkspacesMap[wsID]
				wsNamePtr = &n
			}
			if keyID != "" {
				if m, ok := e.APIKeysMap[keyID]; ok && m.Name != "" {
					n := m.Name
					keyNamePtr = &n
				}
			}
		}
		var admPrefixPtr *string
		if hasAdm {
			admPrefixPtr = maskKeyPrefixPtrGo(admKey)
		}
		integFlagKey := strings.ToUpper(strings.TrimSpace(integ)) + "_WORKSPACE_SHARED_WITH_OTHER_INTEGRATIONS"
		sharedWsWithOther := isSharedWs ||
			strings.EqualFold(strings.TrimSpace(savedCfg[integFlagKey]), "true") ||
			strings.EqualFold(strings.TrimSpace(savedCfg["ANTHROPIC_WORKSPACE_SHARED"]), "true")
		if e != nil && wsID != "" {
			for kid, km := range e.APIKeysMap {
				if kid != keyID && km.WorkspaceID == wsID && km.Status != "archived" {
					sharedWsWithOther = true
					break
				}
			}
		}
		ident := anthIntegrationIdentityDTO{
			Integration:                     integ,
			Label:                           label,
			Description:                     desc,
			RuntimeKeyConfigured:            rtKey != "",
			RuntimeKeyPrefix:                maskKeyPrefixPtrGo(rtKey),
			RuntimeKeySource:                rtSrc,
			RuntimeKeyType:                  classifyKeyTypeGo(rtKey),
			OrganizationID:                  strPtrNonEmpty(orgID),
			OrganizationName:                orgNamePtr,
			AdminAPIKeyConfigured:           hasAdm,
			AdminAPIKeyPrefix:               admPrefixPtr,
			AdminAPIKeyEnvVar:               admEnv,
			WorkspaceID:                     strPtrNonEmpty(wsID),
			WorkspaceName:                   wsNamePtr,
			WorkspaceEnvVar:                 wsEnv,
			APIKeyID:                        strPtrNonEmpty(keyID),
			APIKeyName:                      keyNamePtr,
			APIKeyIDEnvVar:                  kidEnv,
			SharedWithUnrelatedIntegrations: sharedWsWithOther,
		}
		out := anthIntegrationSummaryDTO{
			Integration:   integ,
			Identity:      ident,
			DailySpend:    []anthDailySpendPointDTO{},
			ByKeyAndModel: []anthKeyModelBreakdownDTO{},
			DailyTokens:   []anthDailyTokenPointDTO{},
		}
		if !hasAdm {
			out.UsageStatus = "MISSING_CONFIG"
			out.UsageStatusMessage = "Missing Anthropic Admin API key (sk-ant-admin...). Set " + admEnv + "."
			out.SpendStatus = "MISSING_CONFIG"
			out.SpendStatusMessage = out.UsageStatusMessage
			out.SpendLabel = "Admin API Key Required"
			return out
		}
		if e == nil {
			out.UsageStatus = "FETCH_ERROR"
			out.UsageStatusMessage = firstNonEmptyStr(fetchErr, "Failed to fetch usage report from Anthropic.")
			out.SpendStatus = "FETCH_ERROR"
			out.SpendStatusMessage = out.UsageStatusMessage
			out.SpendLabel = "Fetch Error"
			return out
		}

		var tokSum anthTokenMetricsDTO
		kmMap := make(map[string]*anthKeyModelBreakdownDTO)
		dayTokMap := make(map[string]anthTokenMetricsDTO)
		dayUsdMap := make(map[string]float64)
		totalKeyUsd := 0.0

		for _, bkt := range e.UsageBuckets {
			dateUtc := reAnthDatePrefix.FindString(jdCleanStr(bkt["starting_at"], 40))
			items := []map[string]any{bkt}
			if arr, ok := bkt["results"].([]any); ok && len(arr) > 0 {
				items = items[:0]
				for _, r := range arr {
					if m, ok := r.(map[string]any); ok {
						items = append(items, m)
					}
				}
			}
			for _, it := range items {
				iKey := jdCleanStr(it["api_key_id"], 100)
				iWs := jdCleanStr(it["workspace_id"], 100)
				matched := false
				if keyID != "" {
					matched = iKey == keyID
				} else if !isSharedWs && wsID != "" {
					matched = iWs == wsID
				} else if !sameOrg {
					matched = true
				}
				if !matched {
					continue
				}
				tm := extractTokenMetricsGo(it)
				if tm.TotalTokens == 0 {
					continue
				}
				tokSum = addTokenMetricsGo(tokSum, tm)
				usd := computeUsdFromAnthropicUsageItemGo(it)
				totalKeyUsd += usd
				dayUsdMap[dateUtc] += usd
				dayTokMap[dateUtc] = addTokenMetricsGo(dayTokMap[dateUtc], tm)

				modelName := firstNonEmptyStr(jdCleanStr(it["model"], 100), lockedClaudeModel)
				kLbl := firstNonEmptyStr(iKey, keyID, "unattributed_key")
				kmKey := kLbl + "::" + modelName
				if km := kmMap[kmKey]; km != nil {
					km.InputTokens += tm.InputTokens
					km.OutputTokens += tm.OutputTokens
					km.CacheReadTokens += tm.CacheReadTokens
					km.CacheWriteTokens += tm.CacheWriteTokens
					km.TotalTokens += tm.TotalTokens
				} else {
					kmMap[kmKey] = &anthKeyModelBreakdownDTO{
						APIKeyID:         kLbl,
						WorkspaceID:      strPtrNonEmpty(firstNonEmptyStr(iWs, wsID)),
						Model:            modelName,
						InputTokens:      tm.InputTokens,
						OutputTokens:     tm.OutputTokens,
						CacheReadTokens:  tm.CacheReadTokens,
						CacheWriteTokens: tm.CacheWriteTokens,
						TotalTokens:      tm.TotalTokens,
					}
				}
			}
		}

		out.Tokens = tokSum
		for _, km := range kmMap {
			out.ByKeyAndModel = append(out.ByKeyAndModel, *km)
		}
		sort.Slice(out.ByKeyAndModel, func(i, j int) bool {
			return out.ByKeyAndModel[i].TotalTokens > out.ByKeyAndModel[j].TotalTokens
		})
		for d, tm := range dayTokMap {
			out.DailyTokens = append(out.DailyTokens, anthDailyTokenPointDTO{
				DateUtc: d, InputTokens: tm.InputTokens, OutputTokens: tm.OutputTokens,
				CacheReadTokens: tm.CacheReadTokens, CacheWriteTokens: tm.CacheWriteTokens, TotalTokens: tm.TotalTokens,
			})
		}
		sort.Slice(out.DailyTokens, func(i, j int) bool { return out.DailyTokens[i].DateUtc < out.DailyTokens[j].DateUtc })

		if isStale {
			out.UsageStatus = "STALE_DATA"
			out.UsageStatusMessage = "Showing cached usage data from " + e.FetchedAtUtc
		} else if tokSum.TotalTokens == 0 {
			out.UsageStatus = "ZERO_USAGE"
			out.UsageStatusMessage = "0 tokens recorded for " + integ + " in this UTC period."
		} else {
			out.UsageStatus = "LIVE_OK"
			out.UsageStatusMessage = "Attributed live from Anthropic Admin API."
		}

		if isSharedWs {
			u := roundToDigits(totalKeyUsd, 4)
			c := roundToDigits(u*100.0, 2)
			out.PerKeySpendAvailable = true
			out.TotalSpendUsd = &u
			out.TotalSpendCents = &c
			out.SpendStatus = out.UsageStatus
			out.SpendLabel = "API Key Attributed Spend (" + integ + ")"
			out.SpendStatusMessage = "Per-key USD calculated from live usage_report/messages inside shared workspace."
			for d, du := range dayUsdMap {
				out.DailySpend = append(out.DailySpend, anthDailySpendPointDTO{
					DateUtc:       d,
					AmountCents:   roundToDigits(du*100.0, 4),
					SpendUsd:      roundToDigits(du, 6),
					ByDescription: map[string]float64{"Token Usage Attribution": roundToDigits(du, 6)},
				})
			}
			sort.Slice(out.DailySpend, func(i, j int) bool { return out.DailySpend[i].DateUtc < out.DailySpend[j].DateUtc })
			return out
		}

		var totalCents float64
		for _, bkt := range e.CostBuckets {
			items := []map[string]any{bkt}
			if arr, ok := bkt["results"].([]any); ok && len(arr) > 0 {
				items = items[:0]
				for _, r := range arr {
					if m, ok := r.(map[string]any); ok {
						items = append(items, m)
					}
				}
			}
			for _, it := range items {
				iWs := jdCleanStr(it["workspace_id"], 100)
				if wsID != "" && iWs != wsID {
					continue
				}
				if amt, err := strconv.ParseFloat(strings.TrimSpace(jdCleanStr(it["amount"], 40)), 64); err == nil {
					totalCents += amt
				}
			}
		}
		u := roundToDigits(totalCents/100.0, 6)
		c := roundToDigits(totalCents, 4)
		out.TotalSpendUsd = &u
		out.TotalSpendCents = &c
		out.PerKeySpendAvailable = wsID != ""
		out.SpendLabel = firstNonEmptyStr(wsID, "Workspace Spend")
		if c == 0 {
			out.SpendStatus = "ZERO_USAGE"
			out.SpendStatusMessage = "$0.00 spend recorded in this UTC period."
		} else {
			out.SpendStatus = "LIVE_OK"
			out.SpendStatusMessage = "Attributed via Anthropic cost_report."
		}
		return out
	}

	acrioSum := buildSummary("ACRIO", "Acrio (WhatsApp & Client Concierge)", "Customer-facing product concierge on WhatsApp Hub (chat.ccapl.cc) and Classic Concepts website",
		clientRuntimeKey, clientRuntimeSrc, acrioAdminKey, acrioHasAdmin,
		"ANTHROPIC_ORG_ADMIN_API_KEY (or ACRIO_ANTHROPIC_ORG_ADMIN_API_KEY)", "ACRIO_ANTHROPIC_WORKSPACE_ID", "ACRIO_ANTHROPIC_API_KEY_ID",
		acrioOrgID, acrioWsID, acrioKeyID, acrioEntry, acrioStale, acrioErr)

	acroSum := buildSummary("ACRO", "Acro (Admin Co-Pilot & Catalog Editor)", "Administrator AI co-pilot for product autofill, inline editing, SEO, and smart customer lists",
		adminRuntimeKey, adminRuntimeSrc, acroAdminKey, acroHasAdmin,
		"ANTHROPIC_ORG_ADMIN_API_KEY (or ACRO_ANTHROPIC_ORG_ADMIN_API_KEY)", "ACRO_ANTHROPIC_WORKSPACE_ID", "ACRO_ANTHROPIC_API_KEY_ID",
		acroOrgID, acroWsID, acroKeyID, acroEntry, acroStale, acroErr)

	missingVars := make([]string, 0)
	if !acrioHasAdmin && !acroHasAdmin {
		missingVars = append(missingVars, "ANTHROPIC_ORG_ADMIN_API_KEY")
	}
	if acrioWsID == "" {
		missingVars = append(missingVars, "ACRIO_ANTHROPIC_WORKSPACE_ID")
	}
	if acroWsID == "" {
		missingVars = append(missingVars, "ACRO_ANTHROPIC_WORKSPACE_ID")
	}
	if acrioKeyID == "" {
		missingVars = append(missingVars, "ACRIO_ANTHROPIC_API_KEY_ID")
	}
	if acroKeyID == "" {
		missingVars = append(missingVars, "ACRO_ANTHROPIC_API_KEY_ID")
	}

	overallStatus := "LIVE_OK"
	overallMsg := "Live Anthropic Organization usage and cost reports loaded."
	if !acrioHasAdmin && !acroHasAdmin {
		overallStatus = "MISSING_CONFIG"
		overallMsg = "Anthropic Organization Admin API key (sk-ant-admin...) is not configured yet. Runtime inference keys (sk-ant-svc-...) cannot access /v1/organizations/usage_report/messages or /v1/organizations/cost_report."
	} else if acrioEntry == nil && acroEntry == nil {
		overallStatus = "FETCH_ERROR"
		overallMsg = firstNonEmptyStr(acrioErr, acroErr, "Failed to fetch Anthropic organization reports.")
	} else if acrioStale || acroStale {
		overallStatus = "STALE_DATA"
		overallMsg = "Serving cached report due to temporary upstream error."
	} else if acrioWsID == "" || acroWsID == "" || acrioKeyID == "" || acroKeyID == "" {
		overallStatus = "UNAVAILABLE_ATTRIBUTION"
		overallMsg = "Admin API report fetched, but workspace IDs or API key IDs need to be mapped to attribute Acrio and Acro side by side."
	}

	var lastRefresh *string
	if acrioEntry != nil {
		lastRefresh = &acrioEntry.FetchedAtUtc
	} else if acroEntry != nil {
		lastRefresh = &acroEntry.FetchedAtUtc
	}

	var sharedWsSpend any
	var orgTotalSpendPtr *float64
	var otherWsSpendPtr *float64
	var orgUnattrTokens anthTokenMetricsDTO

	aggregateCostBucketsGo := func(buckets []map[string]any, targetWsID string, allowOrgTotal bool) (totalUsd, totalCents float64, daily []anthDailySpendPointDTO) {
		daily = []anthDailySpendPointDTO{}
		dayCentsMap := make(map[string]float64)
		dayDescMap := make(map[string]map[string]float64)
		for _, bkt := range buckets {
			dateUtc := reAnthDatePrefix.FindString(jdCleanStr(bkt["starting_at"], 40))
			items := []map[string]any{bkt}
			if arr, ok := bkt["results"].([]any); ok && len(arr) > 0 {
				items = items[:0]
				for _, r := range arr {
					if m, ok := r.(map[string]any); ok {
						items = append(items, m)
					}
				}
			}
			for _, it := range items {
				iWs := jdCleanStr(it["workspace_id"], 100)
				if !allowOrgTotal && targetWsID != "" && iWs != targetWsID {
					continue
				}
				cents, err := strconv.ParseFloat(strings.TrimSpace(jdCleanStr(it["amount"], 40)), 64)
				if err != nil {
					continue
				}
				totalCents += cents
				if dateUtc != "" {
					dayCentsMap[dateUtc] += cents
					if dayDescMap[dateUtc] == nil {
						dayDescMap[dateUtc] = make(map[string]float64)
					}
					descKey := firstNonEmptyStr(jdCleanStr(it["description"], 120), "Anthropic Usage")
					dayDescMap[dateUtc][descKey] += cents / 100.0
				}
			}
		}
		totalCents = roundToDigits(totalCents, 4)
		totalUsd = roundToDigits(totalCents/100.0, 6)
		for d, cVal := range dayCentsMap {
			byDesc := make(map[string]float64)
			for dk, dv := range dayDescMap[d] {
				byDesc[dk] = roundToDigits(dv, 6)
			}
			daily = append(daily, anthDailySpendPointDTO{
				DateUtc:       d,
				AmountCents:   roundToDigits(cVal, 4),
				SpendUsd:      roundToDigits(cVal/100.0, 6),
				ByDescription: byDesc,
			})
		}
		sort.Slice(daily, func(i, j int) bool { return daily[i].DateUtc < daily[j].DateUtc })
		return totalUsd, totalCents, daily
	}

	var sharedUsdForOther float64
	hasSharedUsd := false
	if isSharedWs && acrioWsID != "" && acrioEntry != nil {
		sUsd, sCents, sDaily := aggregateCostBucketsGo(acrioEntry.CostBuckets, acrioWsID, false)
		unattrKeys := make([]string, 0)
		for kid, km := range acrioEntry.APIKeysMap {
			if kid != acrioKeyID && kid != acroKeyID && km.WorkspaceID == acrioWsID && km.Status != "archived" {
				unattrKeys = append(unattrKeys, kid)
			}
		}
		sort.Strings(unattrKeys)
		servesOthers := acrioSum.Identity.SharedWithUnrelatedIntegrations || acroSum.Identity.SharedWithUnrelatedIntegrations || len(unattrKeys) > 0
		wsNameVal := acrioEntry.WorkspacesMap[acrioWsID]
		wsDisplay := firstNonEmptyStr(wsNameVal, acrioWsID)
		spendLabel := "Shared Workspace Combined Spend (" + wsDisplay + ": Acrio + Acro)"
		if servesOthers {
			spendLabel = "Workspace Total (" + wsDisplay + ": Includes Acrio, Acro & Unrelated Integrations)"
		}
		var wsNamePtr *string
		if wsNameVal != "" {
			wsNamePtr = &wsNameVal
		}
		sharedWsSpend = map[string]any{
			"workspaceId":                 acrioWsID,
			"workspaceName":               wsNamePtr,
			"sharedBetweenAcrioAndAcro":   true,
			"servesUnrelatedIntegrations": servesOthers,
			"spendLabel":                  spendLabel,
			"totalSpendUsd":               sUsd,
			"totalSpendCents":             sCents,
			"dailySpend":                  sDaily,
			"unattributedKeyIds":          unattrKeys,
		}
		sharedUsdForOther = sUsd
		hasSharedUsd = true
	}

	primaryEntry := acrioEntry
	if primaryEntry == nil {
		primaryEntry = acroEntry
	}
	if primaryEntry != nil {
		orgUsd, _, _ := aggregateCostBucketsGo(primaryEntry.CostBuckets, "", true)
		orgTotalSpendPtr = &orgUsd

		if hasSharedUsd {
			rem := roundToDigits(maxFloat(0, orgUsd-sharedUsdForOther), 4)
			otherWsSpendPtr = &rem
		} else if acrioSum.TotalSpendUsd != nil {
			tracked := *acrioSum.TotalSpendUsd
			if sameOrg && acroSum.TotalSpendUsd != nil {
				tracked += *acroSum.TotalSpendUsd
			}
			rem := roundToDigits(maxFloat(0, orgUsd-tracked), 4)
			otherWsSpendPtr = &rem
		}

		for _, bkt := range primaryEntry.UsageBuckets {
			items := []map[string]any{bkt}
			if arr, ok := bkt["results"].([]any); ok && len(arr) > 0 {
				items = items[:0]
				for _, r := range arr {
					if m, ok := r.(map[string]any); ok {
						items = append(items, m)
					}
				}
			}
			for _, it := range items {
				kid := jdCleanStr(it["api_key_id"], 100)
				if kid != acrioKeyID && kid != acroKeyID {
					orgUnattrTokens = addTokenMetricsGo(orgUnattrTokens, extractTokenMetricsGo(it))
				}
			}
		}
	}

	return map[string]any{
		"ok":                             true,
		"reportingTimeZone":              "UTC",
		"preset":                         normPreset,
		"startingAtUtc":                  startUtc,
		"endingAtUtc":                    endUtc,
		"generatedAtUtc":                 time.Now().UTC().Format(time.RFC3339Nano),
		"lastSuccessfulRefreshUtc":       lastRefresh,
		"cacheHit":                       acrioCacheHit || acroCacheHit,
		"isStale":                        acrioStale || acroStale,
		"sameOrganization":               sameOrg,
		"spendAttributionMode":           spendMode,
		"overallStatus":                  overallStatus,
		"overallStatusMessage":           overallMsg,
		"acrio":                          acrioSum,
		"acro":                           acroSum,
		"sharedWorkspaceSpend":           sharedWsSpend,
		"organizationTotalSpendUsd":      orgTotalSpendPtr,
		"otherWorkspacesSpendUsd":        otherWsSpendPtr,
		"organizationUnattributedTokens": orgUnattrTokens,
		"requiredEnvConfigGuide": map[string]any{
			"missingVariables": missingVars,
			"instructions": []string{
				`1. Generate an Organization Admin API key (starts with "sk-ant-admin...") in Anthropic Console.`,
				`2. Set ANTHROPIC_ORG_ADMIN_API_KEY="sk-ant-admin..." in .env.`,
				`3. Set ACRIO_ANTHROPIC_WORKSPACE_ID and ACRO_ANTHROPIC_WORKSPACE_ID.`,
				`4. Set ACRIO_ANTHROPIC_API_KEY_ID and ACRO_ANTHROPIC_API_KEY_ID.`,
			},
		},
		"warnings": []string{},
	}
}

func HandleDevClaudeUsageGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if _, ok := requireRole(a, w, r, "DEV access is required to view Claude API Usage & Spend.", "DEV"); !ok {
		return
	}

	q := r.URL.Query()
	report := buildClaudeUsageAndSpendComparisonPG(
		ctx, a,
		firstNonEmptyStr(q.Get("preset"), "mtd"),
		q.Get("starting_at"),
		q.Get("ending_at"),
		q.Get("refresh") == "1",
	)
	runtime.WriteJSONWithHeaders(w, http.StatusOK, map[string]string{"Cache-Control": "no-store"}, report)
}

func HandleDevClaudeUsagePOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if _, ok := requireRole(a, w, r, "DEV access is required to configure Claude API Usage & Spend.", "DEV"); !ok {
		return
	}

	rawBytes, _ := runtime.ReadLimitedBody(r, 1<<20)
	var body map[string]any
	if strings.TrimSpace(string(rawBytes)) != "" {
		if err := json.Unmarshal(rawBytes, &body); err != nil {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Invalid JSON body."})
			return
		}
	}
	if body == nil {
		body = map[string]any{}
	}

	existing := loadSavedAnthropicBillingConfigPG(ctx, a)
	updates := map[string]string{
		"ANTHROPIC_ORG_ADMIN_API_KEY":                   jdCleanStr(body["sharedOrgAdminApiKey"], 400),
		"ACRIO_ANTHROPIC_ORG_ADMIN_API_KEY":             jdCleanStr(body["acrioAdminApiKey"], 400),
		"ACRO_ANTHROPIC_ORG_ADMIN_API_KEY":              jdCleanStr(body["acroAdminApiKey"], 400),
		"ACRIO_ANTHROPIC_WORKSPACE_ID":                  jdCleanStr(body["acrioWorkspaceId"], 120),
		"ACRO_ANTHROPIC_WORKSPACE_ID":                   jdCleanStr(body["acroWorkspaceId"], 120),
		"ACRIO_ANTHROPIC_API_KEY_ID":                    jdCleanStr(body["acrioApiKeyId"], 120),
		"ACRO_ANTHROPIC_API_KEY_ID":                     jdCleanStr(body["acroApiKeyId"], 120),
	}
	for k, v := range updates {
		if _, exists := body[map[string]string{
			"ANTHROPIC_ORG_ADMIN_API_KEY":       "sharedOrgAdminApiKey",
			"ACRIO_ANTHROPIC_ORG_ADMIN_API_KEY": "acrioAdminApiKey",
			"ACRO_ANTHROPIC_ORG_ADMIN_API_KEY":  "acroAdminApiKey",
			"ACRIO_ANTHROPIC_WORKSPACE_ID":      "acrioWorkspaceId",
			"ACRO_ANTHROPIC_WORKSPACE_ID":       "acroWorkspaceId",
			"ACRIO_ANTHROPIC_API_KEY_ID":        "acrioApiKeyId",
			"ACRO_ANTHROPIC_API_KEY_ID":         "acroApiKeyId",
		}[k]]; !exists {
			continue
		}
		if strings.TrimSpace(v) == "" {
			delete(existing, k)
		} else {
			existing[k] = strings.TrimSpace(v)
		}
	}
	if v, ok := body["acrioWorkspaceSharedWithOthers"]; ok && v != nil {
		existing["ACRIO_WORKSPACE_SHARED_WITH_OTHER_INTEGRATIONS"] = fmt.Sprintf("%v", v)
	}
	if v, ok := body["acroWorkspaceSharedWithOthers"]; ok && v != nil {
		existing["ACRO_WORKSPACE_SHARED_WITH_OTHER_INTEGRATIONS"] = fmt.Sprintf("%v", v)
	}

	if a != nil && a.Pool != nil {
		mergedBytes, _ := json.Marshal(existing)
		if _, err := a.Pool.Exec(ctx, `
			INSERT INTO core_auth.setup_state (key, value_json, updated_at)
			VALUES ('anthropic_billing_config', $1, $2)
			ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
		`, string(mergedBytes), time.Now().UTC().Format(time.RFC3339Nano)); err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{
				"ok":    false,
				"error": "Could not save Claude billing settings right now.",
			})
			return
		}
	}
	anthUsageCacheMu.Lock()
	anthOrgCache = make(map[string]*anthOrgReportEntry)
	anthUsageCacheMu.Unlock()

	report := buildClaudeUsageAndSpendComparisonPG(
		ctx, a,
		firstNonEmptyStr(jdCleanStr(body["preset"], 20), "mtd"),
		jdCleanStr(body["startingAt"], 40),
		jdCleanStr(body["endingAt"], 40),
		true,
	)
	runtime.WriteJSON(w, http.StatusOK, report)
}
