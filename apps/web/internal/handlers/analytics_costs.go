package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"

	"golang.org/x/sync/singleflight"

	"ccwhatsapp-web/internal/runtime"
)

const (
	claudeHaikuInputPer1M      = 0.1
	claudeHaikuOutputPer1M     = 0.5
	claudeHaikuCacheWritePer1M = 0.125
	claudeHaikuCacheReadPer1M  = 0.01

	voiceGroqPerHourUSD    = 0.04
	voiceOpenAIPerMinUSD   = 0.003
	voiceWhisper1PerMinUSD = 0.006
)

type aiCostBucketDTO struct {
	TracesCount      int64   `json:"tracesCount"`
	BilledCalls      int64   `json:"billedCalls"`
	InputTokens      int64   `json:"inputTokens"`
	OutputTokens     int64   `json:"outputTokens"`
	CacheReadTokens  int64   `json:"cacheReadTokens"`
	CacheWriteTokens int64   `json:"cacheWriteTokens"`
	AudioSeconds     float64 `json:"audioSeconds"`
	VoiceUsd         float64 `json:"voiceUsd"`
	InputUsd         float64 `json:"inputUsd"`
	OutputUsd        float64 `json:"outputUsd"`
	CacheReadUsd     float64 `json:"cacheReadUsd"`
	CacheWriteUsd    float64 `json:"cacheWriteUsd"`
	TotalUsd         float64 `json:"totalUsd"`
	BaseInr          float64 `json:"baseInr"`
	GstInr           float64 `json:"gstInr"`
	TotalWithGstInr  float64 `json:"totalWithGstInr"`
}

type aiModelUsageRowDTO struct {
	Model             string  `json:"model"`
	Label             string  `json:"label"`
	Provider          string  `json:"provider"`
	TotalRequests     int64   `json:"totalRequests"`
	BilledCalls       int64   `json:"billedCalls"`
	CachedOrFreeCalls int64   `json:"cachedOrFreeCalls"`
	InputTokens       int64   `json:"inputTokens"`
	OutputTokens      int64   `json:"outputTokens"`
	CacheReadTokens   int64   `json:"cacheReadTokens"`
	CacheWriteTokens  int64   `json:"cacheWriteTokens"`
	AudioSeconds      float64 `json:"audioSeconds"`
	TotalUsd          float64 `json:"totalUsd"`
	BaseInr           float64 `json:"baseInr"`
	GstInr            float64 `json:"gstInr"`
	TotalWithGstInr   float64 `json:"totalWithGstInr"`
}

type ecosystemAiCostSummaryDTO struct {
	UsdToInrRate              float64              `json:"usdToInrRate"`
	GstRatePct                float64              `json:"gstRatePct"`
	WhatsappHub               aiCostBucketDTO      `json:"whatsappHub"`
	WebsitesOnly              aiCostBucketDTO      `json:"websitesOnly"`
	ClassicConcepts           aiCostBucketDTO      `json:"classicConcepts"`
	ClassicEdge53             aiCostBucketDTO      `json:"classicEdge53"`
	AllEcosystem              aiCostBucketDTO      `json:"allEcosystem"`
	VoiceStt                  voiceSttSummaryDTO   `json:"voiceStt"`
	ByModel                   []aiModelUsageRowDTO `json:"byModel"`
	TotalRequestsAllModels    int64                `json:"totalRequestsAllModels"`
	FreeOrCachedRequestsCount int64                `json:"freeOrCachedRequestsCount"`
}

type voiceSttSummaryDTO struct {
	TotalRequests     int64   `json:"totalRequests"`
	BilledCalls       int64   `json:"billedCalls"`
	CachedOrFreeCalls int64   `json:"cachedOrFreeCalls"`
	AudioMinutes      float64 `json:"audioMinutes"`
	TotalUsd          float64 `json:"totalUsd"`
	BaseInr           float64 `json:"baseInr"`
	GstInr            float64 `json:"gstInr"`
	TotalWithGstInr   float64 `json:"totalWithGstInr"`
}

func roundToDigits(val float64, digits int) float64 {
	mult := math.Pow(10, float64(digits))
	return math.Round(val*mult) / mult
}

func classifyAiModelMetaGo(rawModel string) (key, label, provider string) {
	clean := strings.TrimSpace(rawModel)
	lower := strings.ToLower(clean)
	switch {
	case strings.Contains(lower, "groq:") || strings.Contains(lower, "whisper-large-v3-turbo"):
		return "groq:whisper-large-v3-turbo", "Groq Whisper Large v3 Turbo (Voice)", "Groq"
	case strings.Contains(lower, "openai:") || strings.Contains(lower, "gpt-4o-mini-transcribe"):
		return "openai:gpt-4o-mini-transcribe", "OpenAI gpt-4o-mini-transcribe (Voice)", "OpenAI"
	case strings.Contains(lower, "whisper-1"):
		return "openai:whisper-1", "OpenAI Whisper-1 (Voice)", "OpenAI"
	case strings.Contains(lower, "voice:cache") || strings.Contains(lower, "voice:english-fast") ||
		strings.Contains(lower, "cache") || strings.Contains(lower, "local") || lower == "none" || clean == "":
		k := clean
		if k == "" {
			k = "local:free-or-cached"
		}
		lbl := k
		if clean == "voice:cache-hit" {
			lbl = "Voice Cache Hit (Zero Cost)"
		} else if clean == "voice:english-fast-path" {
			lbl = "Short English Voice Fast Path (Zero Claude)"
		} else if clean == "" {
			lbl = "Deterministic / Cached Response"
		}
		return k, lbl, "Local / Cache"
	case strings.Contains(lower, "claude"):
		return "claude-haiku-5-5", "Anthropic Claude Haiku 5.5 (ACRIO)", "Anthropic"
	default:
		return clean, clean, "Local / Cache"
	}
}

func computeVoiceEntryUsdGo(modelName string, audioSeconds float64) float64 {
	lower := strings.ToLower(strings.TrimSpace(modelName))
	secs := audioSeconds
	if secs <= 0 {
		secs = 10
	}
	if strings.Contains(lower, "groq:") || strings.Contains(lower, "whisper-large-v3-turbo") {
		return (secs / 3600.0) * voiceGroqPerHourUSD
	}
	if strings.Contains(lower, "openai:") || strings.Contains(lower, "gpt-4o-mini-transcribe") {
		return (secs / 60.0) * voiceOpenAIPerMinUSD
	}
	if strings.Contains(lower, "whisper-1") {
		return (secs / 60.0) * voiceWhisper1PerMinUSD
	}
	return 0
}

func finalizeCostBucketGo(b aiCostBucketDTO, usdToInrRate, gstRatePct float64) aiCostBucketDTO {
	inUsd := (float64(b.InputTokens) * claudeHaikuInputPer1M) / 1_000_000.0
	outUsd := (float64(b.OutputTokens) * claudeHaikuOutputPer1M) / 1_000_000.0
	crUsd := (float64(b.CacheReadTokens) * claudeHaikuCacheReadPer1M) / 1_000_000.0
	cwUsd := (float64(b.CacheWriteTokens) * claudeHaikuCacheWritePer1M) / 1_000_000.0
	totalUsd := inUsd + outUsd + crUsd + cwUsd + b.VoiceUsd
	baseInr := totalUsd * usdToInrRate
	gstInr := baseInr * (gstRatePct / 100.0)
	totalWithGst := baseInr + gstInr

	b.AudioSeconds = roundToDigits(b.AudioSeconds, 1)
	b.VoiceUsd = roundToDigits(b.VoiceUsd, 6)
	b.InputUsd = roundToDigits(inUsd, 4)
	b.OutputUsd = roundToDigits(outUsd, 4)
	b.CacheReadUsd = roundToDigits(crUsd, 4)
	b.CacheWriteUsd = roundToDigits(cwUsd, 4)
	b.TotalUsd = roundToDigits(totalUsd, 4)
	b.BaseInr = roundToDigits(baseInr, 2)
	b.GstInr = roundToDigits(gstInr, 2)
	b.TotalWithGstInr = roundToDigits(totalWithGst, 2)
	return b
}

func computeClaudeAiCostBreakdownGo(entries []aiTraceLogEntry, usdToInrRate, gstRatePct float64) ecosystemAiCostSummaryDTO {
	if usdToInrRate <= 0 {
		usdToInrRate = 93.4
	}
	if gstRatePct < 0 {
		gstRatePct = 18.0
	}

	var wa, cc, ce, web, all aiCostBucketDTO
	modelMap := make(map[string]*aiModelUsageRowDTO)

	var voiceTotalReq, voiceBilled, voiceFreeOrCached, freeOrCachedCount int64
	var voiceSecsTotal, voiceUsdTotal float64

	addEntry := func(bucket *aiCostBucketDTO, e aiTraceLogEntry, recordGlobal bool) {
		var inT, outT, crT, cwT int64
		var audSec float64
		if e.TokenUsage != nil {
			inT = e.TokenUsage.InputTokens
			outT = e.TokenUsage.OutputTokens
			crT = e.TokenUsage.CacheReadInputTokens
			cwT = e.TokenUsage.CacheCreationInputTokens
			audSec = e.TokenUsage.AudioSeconds
		}
		mKey, mLabel, mProv := classifyAiModelMetaGo(e.Model)
		isVoiceStt := mProv == "Groq" || mProv == "OpenAI"
		entryVoiceUsd := 0.0
		if isVoiceStt && e.OutcomeSource == "LIVE_AI" {
			entryVoiceUsd = computeVoiceEntryUsdGo(e.Model, audSec)
		}
		hasTokens := (inT + outT + crT + cwT) > 0
		isBilled := hasTokens || entryVoiceUsd > 0

		bucket.TracesCount++
		if isBilled {
			bucket.BilledCalls++
		}
		bucket.InputTokens += inT
		bucket.OutputTokens += outT
		bucket.CacheReadTokens += crT
		bucket.CacheWriteTokens += cwT
		bucket.AudioSeconds += audSec
		bucket.VoiceUsd += entryVoiceUsd

		if !recordGlobal {
			return
		}
		if !isBilled {
			freeOrCachedCount++
		}
		if isVoiceStt || strings.HasPrefix(e.Feature, "voice_") {
			voiceTotalReq++
			voiceSecsTotal += audSec
			if entryVoiceUsd > 0 {
				voiceBilled++
				voiceUsdTotal += entryVoiceUsd
			} else {
				voiceFreeOrCached++
			}
		}

		row := modelMap[mKey]
		if row == nil {
			row = &aiModelUsageRowDTO{
				Model:    mKey,
				Label:    mLabel,
				Provider: mProv,
			}
			modelMap[mKey] = row
		}
		row.TotalRequests++
		if isBilled {
			row.BilledCalls++
		} else {
			row.CachedOrFreeCalls++
		}
		row.InputTokens += inT
		row.OutputTokens += outT
		row.CacheReadTokens += crT
		row.CacheWriteTokens += cwT
		row.AudioSeconds += audSec
		if hasTokens {
			row.TotalUsd += (float64(inT)*claudeHaikuInputPer1M +
				float64(outT)*claudeHaikuOutputPer1M +
				float64(crT)*claudeHaikuCacheReadPer1M +
				float64(cwT)*claudeHaikuCacheWritePer1M) / 1_000_000.0
		}
		row.TotalUsd += entryVoiceUsd
	}

	for _, e := range entries {
		addEntry(&all, e, true)
		switch e.Website {
		case "WHATSAPP_HUB":
			addEntry(&wa, e, false)
		case "CLASSIC_CONCEPTS":
			addEntry(&cc, e, false)
			addEntry(&web, e, false)
		case "CLASSIC_EDGE_53":
			addEntry(&ce, e, false)
			addEntry(&web, e, false)
		}
	}

	byModel := make([]aiModelUsageRowDTO, 0, len(modelMap))
	for _, r := range modelMap {
		baseInr := r.TotalUsd * usdToInrRate
		gstInr := baseInr * (gstRatePct / 100.0)
		byModel = append(byModel, aiModelUsageRowDTO{
			Model:             r.Model,
			Label:             r.Label,
			Provider:          r.Provider,
			TotalRequests:     r.TotalRequests,
			BilledCalls:       r.BilledCalls,
			CachedOrFreeCalls: r.CachedOrFreeCalls,
			InputTokens:       r.InputTokens,
			OutputTokens:      r.OutputTokens,
			CacheReadTokens:   r.CacheReadTokens,
			CacheWriteTokens:  r.CacheWriteTokens,
			AudioSeconds:      roundToDigits(r.AudioSeconds, 1),
			TotalUsd:          roundToDigits(r.TotalUsd, 4),
			BaseInr:           roundToDigits(baseInr, 2),
			GstInr:            roundToDigits(gstInr, 2),
			TotalWithGstInr:   roundToDigits(baseInr+gstInr, 2),
		})
	}
	sort.Slice(byModel, func(i, j int) bool {
		if byModel[i].TotalUsd != byModel[j].TotalUsd {
			return byModel[i].TotalUsd > byModel[j].TotalUsd
		}
		return byModel[i].TotalRequests > byModel[j].TotalRequests
	})

	voiceBase := voiceUsdTotal * usdToInrRate
	voiceGst := voiceBase * (gstRatePct / 100.0)

	return ecosystemAiCostSummaryDTO{
		UsdToInrRate:    usdToInrRate,
		GstRatePct:      gstRatePct,
		WhatsappHub:     finalizeCostBucketGo(wa, usdToInrRate, gstRatePct),
		WebsitesOnly:    finalizeCostBucketGo(web, usdToInrRate, gstRatePct),
		ClassicConcepts: finalizeCostBucketGo(cc, usdToInrRate, gstRatePct),
		ClassicEdge53:   finalizeCostBucketGo(ce, usdToInrRate, gstRatePct),
		AllEcosystem:    finalizeCostBucketGo(all, usdToInrRate, gstRatePct),
		VoiceStt: voiceSttSummaryDTO{
			TotalRequests:     voiceTotalReq,
			BilledCalls:       voiceBilled,
			CachedOrFreeCalls: voiceFreeOrCached,
			AudioMinutes:      roundToDigits(voiceSecsTotal/60.0, 2),
			TotalUsd:          roundToDigits(voiceUsdTotal, 4),
			BaseInr:           roundToDigits(voiceBase, 2),
			GstInr:            roundToDigits(voiceGst, 2),
			TotalWithGstInr:   roundToDigits(voiceBase+voiceGst, 2),
		},
		ByModel:                   byModel,
		TotalRequestsAllModels:    int64(len(entries)),
		FreeOrCachedRequestsCount: freeOrCachedCount,
	}
}

type aiWebsiteTokenSummary struct {
	TracesCount      int64
	BilledCalls      int64
	InputTokens      int64
	OutputTokens     int64
	CacheReadTokens  int64
	CacheWriteTokens int64
}

type aiLogsSummaryForAnalytics struct {
	Entries                    []aiTraceLogEntry
	TotalRequestCount          int64
	LiveAiRequestCount         int64
	TotalInputTokens           int64
	TotalOutputTokens          int64
	TotalCombinedTokens        int64
	TotalCacheReadTokens       int64
	TotalCacheCreationTokens   int64
	AllTimeRequestCount        int64
	AllTimeInputTokens         int64
	AllTimeOutputTokens        int64
	AllTimeCombinedTokens      int64
	AllTimeCacheReadTokens     int64
	AllTimeCacheCreationTokens int64
	ByWebsitePeriod            map[string]aiWebsiteTokenSummary
}

func readAiTraceLogsForAnalyticsPG(ctx context.Context, a *runtime.App, sinceUTC string, limit int) aiLogsSummaryForAnalytics {
	out := aiLogsSummaryForAnalytics{
		Entries:         []aiTraceLogEntry{},
		ByWebsitePeriod: make(map[string]aiWebsiteTokenSummary),
	}
	if a == nil || a.Pool == nil {
		return out
	}
	if limit <= 0 {
		limit = 5000
	}

	wRows, wErr := a.Pool.Query(ctx, `
		SELECT COALESCE(website, ''),
		       COUNT(*),
		       COALESCE(SUM(CASE WHEN outcome_source = 'LIVE_AI' THEN 1 ELSE 0 END), 0),
		       COALESCE(SUM(CASE WHEN (input_tokens + output_tokens + cache_read_tokens + cache_creation_tokens) > 0 THEN 1 ELSE 0 END), 0),
		       COALESCE(SUM(input_tokens), 0),
		       COALESCE(SUM(output_tokens), 0),
		       COALESCE(SUM(cache_read_tokens), 0),
		       COALESCE(SUM(cache_creation_tokens), 0)
		FROM billing_ops.ai_trace_logs
		WHERE ($1 = '' OR timestamp_utc >= $1)
		GROUP BY COALESCE(website, '')
	`, sinceUTC)
	if wErr == nil {
		defer wRows.Close()
		for wRows.Next() {
			var site string
			var cnt, liveCnt, billedCnt, inT, outT, crT, cwT int64
			if wRows.Scan(&site, &cnt, &liveCnt, &billedCnt, &inT, &outT, &crT, &cwT) == nil {
				out.TotalRequestCount += cnt
				out.LiveAiRequestCount += liveCnt
				out.TotalInputTokens += inT
				out.TotalOutputTokens += outT
				out.TotalCacheReadTokens += crT
				out.TotalCacheCreationTokens += cwT
				cur := out.ByWebsitePeriod[site]
				cur.TracesCount += cnt
				cur.BilledCalls += billedCnt
				cur.InputTokens += inT
				cur.OutputTokens += outT
				cur.CacheReadTokens += crT
				cur.CacheWriteTokens += cwT
				out.ByWebsitePeriod[site] = cur
			}
		}
	}
	out.TotalCombinedTokens = out.TotalInputTokens + out.TotalOutputTokens

	if sinceUTC == "" {
		out.AllTimeRequestCount = out.TotalRequestCount
		out.AllTimeInputTokens = out.TotalInputTokens
		out.AllTimeOutputTokens = out.TotalOutputTokens
		out.AllTimeCombinedTokens = out.TotalCombinedTokens
		out.AllTimeCacheReadTokens = out.TotalCacheReadTokens
		out.AllTimeCacheCreationTokens = out.TotalCacheCreationTokens
	} else {
		_ = a.Pool.QueryRow(ctx, `
			SELECT COUNT(*),
			       COALESCE(SUM(input_tokens), 0),
			       COALESCE(SUM(output_tokens), 0),
			       COALESCE(SUM(cache_read_tokens), 0),
			       COALESCE(SUM(cache_creation_tokens), 0)
			FROM billing_ops.ai_trace_logs
		`).Scan(&out.AllTimeRequestCount, &out.AllTimeInputTokens, &out.AllTimeOutputTokens, &out.AllTimeCacheReadTokens, &out.AllTimeCacheCreationTokens)
		out.AllTimeCombinedTokens = out.AllTimeInputTokens + out.AllTimeOutputTokens
	}

	rows, err := a.Pool.Query(ctx, `
		SELECT payload_json
		FROM billing_ops.ai_trace_logs
		WHERE ($1 = '' OR timestamp_utc >= $1)
		ORDER BY timestamp_utc DESC
		LIMIT $2
	`, sinceUTC, limit)
	if err != nil {
		return out
	}
	defer rows.Close()

	for rows.Next() {
		var pJSON string
		if rows.Scan(&pJSON) != nil {
			continue
		}
		var e aiTraceLogEntry
		if json.Unmarshal([]byte(pJSON), &e) == nil && e.ID != "" {
			out.Entries = append(out.Entries, e)
		}
	}
	return out
}

func computeClaudeAiCostBreakdownSummaryGo(summary aiLogsSummaryForAnalytics, usdToInrRate, gstRatePct float64) ecosystemAiCostSummaryDTO {
	if usdToInrRate <= 0 {
		usdToInrRate = 93.4
	}
	if gstRatePct < 0 {
		gstRatePct = 18.0
	}
	res := computeClaudeAiCostBreakdownGo(summary.Entries, usdToInrRate, gstRatePct)
	applySqlTotals := func(dst *aiCostBucketDTO, sqlTot aiWebsiteTokenSummary) {
		if sqlTot.TracesCount > dst.TracesCount {
			dst.TracesCount = sqlTot.TracesCount
		}
		if sqlTot.BilledCalls > dst.BilledCalls {
			dst.BilledCalls = sqlTot.BilledCalls
		}
		if sqlTot.InputTokens > dst.InputTokens {
			dst.InputTokens = sqlTot.InputTokens
		}
		if sqlTot.OutputTokens > dst.OutputTokens {
			dst.OutputTokens = sqlTot.OutputTokens
		}
		if sqlTot.CacheReadTokens > dst.CacheReadTokens {
			dst.CacheReadTokens = sqlTot.CacheReadTokens
		}
		if sqlTot.CacheWriteTokens > dst.CacheWriteTokens {
			dst.CacheWriteTokens = sqlTot.CacheWriteTokens
		}
		*dst = finalizeCostBucketGo(*dst, usdToInrRate, gstRatePct)
	}
	if summary.TotalRequestCount > int64(len(summary.Entries)) {
		if waTot, ok := summary.ByWebsitePeriod["WHATSAPP_HUB"]; ok {
			applySqlTotals(&res.WhatsappHub, waTot)
		}
		if ccTot, ok := summary.ByWebsitePeriod["CLASSIC_CONCEPTS"]; ok {
			applySqlTotals(&res.ClassicConcepts, ccTot)
		}
		if ceTot, ok := summary.ByWebsitePeriod["CLASSIC_EDGE_53"]; ok {
			applySqlTotals(&res.ClassicEdge53, ceTot)
		}
		ccTot := summary.ByWebsitePeriod["CLASSIC_CONCEPTS"]
		ceTot := summary.ByWebsitePeriod["CLASSIC_EDGE_53"]
		webTot := aiWebsiteTokenSummary{
			TracesCount:      ccTot.TracesCount + ceTot.TracesCount,
			BilledCalls:      ccTot.BilledCalls + ceTot.BilledCalls,
			InputTokens:      ccTot.InputTokens + ceTot.InputTokens,
			OutputTokens:     ccTot.OutputTokens + ceTot.OutputTokens,
			CacheReadTokens:  ccTot.CacheReadTokens + ceTot.CacheReadTokens,
			CacheWriteTokens: ccTot.CacheWriteTokens + ceTot.CacheWriteTokens,
		}
		applySqlTotals(&res.WebsitesOnly, webTot)
		var allBilled int64
		for _, v := range summary.ByWebsitePeriod {
			allBilled += v.BilledCalls
		}
		applySqlTotals(&res.AllEcosystem, aiWebsiteTokenSummary{
			TracesCount:      summary.TotalRequestCount,
			BilledCalls:      allBilled,
			InputTokens:      summary.TotalInputTokens,
			OutputTokens:     summary.TotalOutputTokens,
			CacheReadTokens:  summary.TotalCacheReadTokens,
			CacheWriteTokens: summary.TotalCacheCreationTokens,
		})
		res.TotalRequestsAllModels = summary.TotalRequestCount
	}
	return res
}

type liveAnthropicActualCostsSnapshot struct {
	Configured              bool     `json:"configured"`
	OrganizationName        *string  `json:"organizationName,omitempty"`
	WorkspaceID             *string  `json:"workspaceId,omitempty"`
	WorkspaceName           *string  `json:"workspaceName,omitempty"`
	StartingAtUtc           string   `json:"startingAtUtc"`
	EndingAtUtc             string   `json:"endingAtUtc"`
	WorkspaceSpendUsd       float64  `json:"workspaceSpendUsd"`
	OrganizationSpendUsd    *float64 `json:"organizationSpendUsd,omitempty"`
	OtherWorkspacesSpendUsd *float64 `json:"otherWorkspacesSpendUsd,omitempty"`
	BaseInr                 float64  `json:"baseInr"`
	GstInr                  float64  `json:"gstInr"`
	TotalWithGstInr         float64  `json:"totalWithGstInr"`
	ClientKeyUsd            float64  `json:"clientKeyUsd"`
	ClientKeyWithGst        float64  `json:"clientKeyWithGst"`
	AdminKeyUsd             float64  `json:"adminKeyUsd"`
	AdminKeyWithGst         float64  `json:"adminKeyWithGst"`
}

type cachedLiveAnthropicEntry struct {
	val       *liveAnthropicActualCostsSnapshot
	expiresAt time.Time
}

var (
	liveAnthropicCacheMu sync.Mutex
	liveAnthropicCache   = make(map[string]cachedLiveAnthropicEntry)
	liveAnthropicSF      singleflight.Group
)

func resolveAnthropicOrgAdminKeyPG(ctx context.Context, a *runtime.App) (adminKey string, clientKeyID string, adminKeyID string, workspaceID string) {
	if a != nil && a.Cfg != nil {
		adminKey = strings.TrimSpace(a.Cfg.AnthropicOrgAdminAPIKey)
	}
	if a != nil && a.Pool != nil {
		var rawJSON string
		if a.Pool.QueryRow(ctx, `SELECT value_json FROM core_auth.setup_state WHERE key = 'anthropic_billing_config' LIMIT 1`).Scan(&rawJSON) == nil && rawJSON != "" {
			var parsed map[string]string
			if json.Unmarshal([]byte(rawJSON), &parsed) == nil {
				if adminKey == "" {
					adminKey = firstNonEmptyStr(parsed["ANTHROPIC_ORG_ADMIN_API_KEY"], parsed["ACRIO_ANTHROPIC_ORG_ADMIN_API_KEY"], parsed["ACRO_ANTHROPIC_ORG_ADMIN_API_KEY"])
				}
				clientKeyID = strings.TrimSpace(parsed["ACRIO_ANTHROPIC_API_KEY_ID"])
				adminKeyID = strings.TrimSpace(parsed["ACRO_ANTHROPIC_API_KEY_ID"])
				workspaceID = firstNonEmptyStr(parsed["ACRIO_ANTHROPIC_WORKSPACE_ID"], parsed["ACRO_ANTHROPIC_WORKSPACE_ID"])
			}
		}
	}
	return adminKey, clientKeyID, adminKeyID, workspaceID
}

func fetchLiveAnthropicActualCostsSnapshotGo(ctx context.Context, a *runtime.App, startingAtUtc, endingAtUtc string, usdToInrRate, gstRatePct float64) *liveAnthropicActualCostsSnapshot {
	if a != nil && a.Cfg != nil && (a.Cfg.WhatsAppForceSandbox || a.Cfg.NodeEnv == "test") {
		return nil
	}
	adminKey, clientKeyID, adminKeyID, workspaceID := resolveAnthropicOrgAdminKeyPG(ctx, a)
	if !strings.HasPrefix(adminKey, "sk-ant-admin") {
		return nil
	}
	if usdToInrRate <= 0 {
		usdToInrRate = 93.4
	}
	if gstRatePct < 0 {
		gstRatePct = 18.0
	}
	if startingAtUtc == "" || strings.HasPrefix(startingAtUtc, "1970-") {
		startingAtUtc = time.Now().UTC().Add(-30 * 24 * time.Hour).Format("2006-01-02T00:00:00Z")
	}
	if endingAtUtc == "" {
		endingAtUtc = time.Now().UTC().Format("2006-01-02T15:04:05Z")
	}

	startDayKey := startingAtUtc
	if len(startDayKey) > 10 {
		startDayKey = startDayKey[:10]
	}
	endBucket := time.Now().UTC().Truncate(10 * time.Minute).Format("2006-01-02T15:04Z")
	cacheKey := fmt.Sprintf("%s|%s|%.2f|%.2f|%s", startDayKey, endBucket, usdToInrRate, gstRatePct, workspaceID)
	liveAnthropicCacheMu.Lock()
	if cached, ok := liveAnthropicCache[cacheKey]; ok && time.Now().Before(cached.expiresAt) {
		liveAnthropicCacheMu.Unlock()
		return cached.val
	}
	liveAnthropicCacheMu.Unlock()

	v, _, _ := liveAnthropicSF.Do(cacheKey, func() (any, error) {
		liveAnthropicCacheMu.Lock()
		if cached, ok := liveAnthropicCache[cacheKey]; ok && time.Now().Before(cached.expiresAt) {
			liveAnthropicCacheMu.Unlock()
			return cached.val, nil
		}
		liveAnthropicCacheMu.Unlock()

		reqCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3000*time.Millisecond)
		defer cancel()

		client := sharedHTTPClient(3000 * time.Millisecond)
		qs := url.Values{}
		qs.Set("starting_at", startingAtUtc)
		qs.Set("ending_at", endingAtUtc)
		qs.Set("bucket_width", "1d")
		qs.Set("limit", "31")
		qs.Add("group_by[]", "workspace_id")
		if workspaceID != "" {
			qs.Add("workspace_ids[]", workspaceID)
		}

		storeNeg := func() *liveAnthropicActualCostsSnapshot {
			liveAnthropicCacheMu.Lock()
			if len(liveAnthropicCache) >= 64 {
				clear(liveAnthropicCache)
			}
			liveAnthropicCache[cacheKey] = cachedLiveAnthropicEntry{
				val:       nil,
				expiresAt: time.Now().Add(60 * time.Second),
			}
			liveAnthropicCacheMu.Unlock()
			return nil
		}

		req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, "https://api.anthropic.com/v1/organizations/cost_report?"+qs.Encode(), nil)
		if err != nil {
			return storeNeg(), nil
		}
		req.Header.Set("x-api-key", adminKey)
		req.Header.Set("anthropic-version", "2023-06-01")
		req.Header.Set("Accept", "application/json")

		resp, err := client.Do(req)
		if err != nil {
			return storeNeg(), nil
		}
		defer resp.Body.Close()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return storeNeg(), nil
		}

		var parsed struct {
			Data []struct {
				Results []struct {
					Amount string `json:"amount"`
				} `json:"results"`
			} `json:"data"`
		}
		if json.NewDecoder(resp.Body).Decode(&parsed) != nil {
			return storeNeg(), nil
		}

		var totalCentsUSD float64
		for _, bucket := range parsed.Data {
			for _, res := range bucket.Results {
				var v float64
				if _, err := fmt.Sscanf(strings.TrimSpace(res.Amount), "%f", &v); err == nil {
					totalCentsUSD += v
				}
			}
		}
		wsUSD := roundToDigits(totalCentsUSD/100.0, 4)
		baseInr := roundToDigits(wsUSD*usdToInrRate, 2)
		gstInr := roundToDigits(baseInr*(gstRatePct/100.0), 2)
		totalWithGst := roundToDigits(baseInr+gstInr, 2)

		wsName := "Classic Concepts"
		_ = clientKeyID
		_ = adminKeyID

		snap := &liveAnthropicActualCostsSnapshot{
			Configured:        true,
			WorkspaceName:     &wsName,
			StartingAtUtc:     startingAtUtc,
			EndingAtUtc:       endingAtUtc,
			WorkspaceSpendUsd: wsUSD,
			BaseInr:           baseInr,
			GstInr:            gstInr,
			TotalWithGstInr:   totalWithGst,
			ClientKeyUsd:      wsUSD,
			ClientKeyWithGst:  totalWithGst,
		}

		liveAnthropicCacheMu.Lock()
		if len(liveAnthropicCache) >= 64 {
			clear(liveAnthropicCache)
		}
		liveAnthropicCache[cacheKey] = cachedLiveAnthropicEntry{
			val:       snap,
			expiresAt: time.Now().Add(5 * time.Minute),
		}
		liveAnthropicCacheMu.Unlock()
		return snap, nil
	})
	if snap, ok := v.(*liveAnthropicActualCostsSnapshot); ok {
		return snap
	}
	return nil
}
