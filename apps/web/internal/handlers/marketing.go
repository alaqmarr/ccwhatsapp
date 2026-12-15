package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"golang.org/x/sync/errgroup"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

type broadcastQueueSafetySettingsDTO struct {
	DefaultPacingMode              string `json:"defaultPacingMode"`
	DelaySeconds                   int64  `json:"delaySeconds"`
	BatchSize                      int64  `json:"batchSize"`
	BatchPauseSeconds              int64  `json:"batchPauseSeconds"`
	SkipRecentHours                int64  `json:"skipRecentHours"`
	DailyMarketingCap              int64  `json:"dailyMarketingCap"`
	AutoPauseOnConsecutiveFailures int64  `json:"autoPauseOnConsecutiveFailures"`
	QuietHoursEnabled              bool   `json:"quietHoursEnabled"`
	SentTodayMarketingCount        int64  `json:"sentTodayMarketingCount"`
}

var (
	reMktMinLtv       = regexp.MustCompile(`(?i)(?:over|above|more than)\s*(?:rs\.?|inr|\x{20b9})?\s*(\d{3,7})`)
	reMktHospitality  = regexp.MustCompile(`(?i)hotel|banquet|hospitality|resort|menu`)
	reMktEducation    = regexp.MustCompile(`(?i)school|college|student|education|award|trophy|memento|convocation`)
	reMktIndustrial   = regexp.MustCompile(`(?i)engineer|industrial|machine|cnc|custom|enclosure|cover|guard`)
	reMktVip          = regexp.MustCompile(`(?i)vip|repeat|high value`)
	reGreetingSpaced  = regexp.MustCompile(`(?i)\b(?:intro|introduction|greeting|greetings|welcome|first contact|new lead)\b`)
	reTransacSpaced   = regexp.MustCompile(`(?i)\b(?:order|tracking|dispatch|quote|quotation|invoice|payment|status|update|reminder|otp|alert)\b`)
)

func clampInt64(v, minV, maxV int64) int64 {
	if v < minV {
		return minV
	}
	if v > maxV {
		return maxV
	}
	return v
}

func pacingDefaultsForModeGo(mode string, cfg broadcastQueueSafetySettingsDTO) (delaySec, batchSz, pauseSec int64) {
	if mode == "EXTRA_CAREFUL" {
		return 8, 15, 30
	}
	if mode == "WARMED_FAST" {
		return 2, 40, 15
	}
	d := cfg.DelaySeconds
	if d <= 0 {
		d = 4
	}
	b := cfg.BatchSize
	if b <= 0 {
		b = 25
	}
	return d, b, cfg.BatchPauseSeconds
}

func getBroadcastQueueSettingsPG(ctx context.Context, a *runtime.App) broadcastQueueSafetySettingsDTO {
	out := broadcastQueueSafetySettingsDTO{
		DefaultPacingMode:              "SAFE_STEADY",
		DelaySeconds:                   4,
		BatchSize:                      25,
		BatchPauseSeconds:              20,
		SkipRecentHours:                24,
		DailyMarketingCap:              250,
		AutoPauseOnConsecutiveFailures: 3,
	}
	if a == nil || a.Pool == nil {
		return out
	}

	var mode string
	var dSec, bSz, pSec, skipH, capD, autoP, qInt int64
	if a.Pool.QueryRow(ctx, `
		SELECT COALESCE(default_pacing_mode, 'SAFE_STEADY'), COALESCE(delay_seconds, 4),
		       COALESCE(batch_size, 25), COALESCE(batch_pause_seconds, 20),
		       COALESCE(skip_recent_hours, 24), COALESCE(daily_marketing_cap, 250),
		       COALESCE(auto_pause_on_consecutive_failures, 3), COALESCE(quiet_hours_enabled, 0)
		FROM marketing.broadcast_queue_settings WHERE id = 'default' LIMIT 1
	`).Scan(&mode, &dSec, &bSz, &pSec, &skipH, &capD, &autoP, &qInt) == nil {
		if mode == "EXTRA_CAREFUL" || mode == "WARMED_FAST" {
			out.DefaultPacingMode = mode
		}
		if dSec >= 1 {
			out.DelaySeconds = dSec
		}
		if bSz >= 5 {
			out.BatchSize = bSz
		}
		if pSec >= 0 {
			out.BatchPauseSeconds = pSec
		}
		if skipH >= 0 {
			out.SkipRecentHours = skipH
		}
		if capD >= 10 {
			out.DailyMarketingCap = capD
		}
		if autoP >= 1 {
			out.AutoPauseOnConsecutiveFailures = autoP
		}
		out.QuietHoursEnabled = qInt == 1
	}

	nowIst := time.Now().In(istLocation)
	startIst := time.Date(nowIst.Year(), nowIst.Month(), nowIst.Day(), 0, 0, 0, 0, istLocation)
	endIst := startIst.Add(24 * time.Hour)
	startUtcISO := startIst.UTC().Format("2006-01-02T15:04:05.000Z")
	endUtcISO := endIst.UTC().Format("2006-01-02T15:04:05.000Z")
	_ = a.Pool.QueryRow(ctx, `
		SELECT COUNT(*)
		FROM marketing.broadcast_recipients r
		JOIN marketing.broadcasts b ON b.id = r.broadcast_id
		WHERE b.billing_category = 'MARKETING'
		  AND (
		    (r.status IN ('SENT', 'DELIVERED', 'READ') AND r.sent_at >= $1)
		    OR (r.status IN ('QUEUED', 'SENDING') AND COALESCE(r.scheduled_at, r.created_at) >= $1 AND COALESCE(r.scheduled_at, r.created_at) < $2)
		  )
	`, startUtcISO, endUtcISO).Scan(&out.SentTodayMarketingCount)
	return out
}

func isFirstContactGreetingTemplateGo(name string) bool {
	norm := strings.ToLower(strings.TrimSpace(name))
	if norm == "" {
		return false
	}
	if norm == "intro_template" || norm == "hello_world" {
		return true
	}
	spaced := strings.NewReplacer("_", " ", "-", " ").Replace(norm)
	if reTransacSpaced.MatchString(spaced) {
		return false
	}
	return reGreetingSpaced.MatchString(spaced)
}

func HandleMarketingGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, ok := requirePermission(a, w, r, "inbox:view")
	if !ok {
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "Database unavailable."})
		return
	}

	if bid := strings.TrimSpace(r.URL.Query().Get("broadcastId")); bid != "" {
		var foundID string
		if a.Pool.QueryRow(ctx, `SELECT id FROM marketing.broadcasts WHERE id = $1 LIMIT 1`, bid).Scan(&foundID) != nil {
			runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Broadcast campaign not found."})
			return
		}
		recipients := make([]map[string]any, 0)
		rows, err := a.Pool.Query(ctx, `
			SELECT id, COALESCE(customer_name, ''), customer_phone, COALESCE(rendered_body, ''),
			       status, skip_or_error_reason, COALESCE(attempts, 0), scheduled_at, sent_at
			FROM marketing.broadcast_recipients
			WHERE broadcast_id = $1
			ORDER BY CASE status
			  WHEN 'SENDING' THEN 1
			  WHEN 'QUEUED' THEN 2
			  WHEN 'FAILED' THEN 3
			  WHEN 'SENT' THEN 4
			  WHEN 'DELIVERED' THEN 5
			  WHEN 'SKIPPED' THEN 6
			  ELSE 7
			END, scheduled_at ASC
			LIMIT 250
		`, bid)
		if err == nil {
			for rows.Next() {
				var id, cName, cPhone, rBody, st, schAt string
				var reason, sentAt *string
				var attempts int64
				if rows.Scan(&id, &cName, &cPhone, &rBody, &st, &reason, &attempts, &schAt, &sentAt) == nil {
					recipients = append(recipients, map[string]any{
						"id":                id,
						"customerName":      cName,
						"customerPhone":     cPhone,
						"renderedBody":      rBody,
						"status":            st,
						"skipOrErrorReason": reason,
						"attempts":          attempts,
						"scheduledAt":       schAt,
						"sentAt":            sentAt,
					})
				}
			}
			rows.Close()
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "recipients": recipients})
		return
	}

	canManageTpls := auth.HasPermission(user.Role, "templates:manage", user.Status)
	canSendBc := auth.HasPermission(user.Role, "marketing:send_broadcasts", user.Status)
	permFlag := "0"
	if canManageTpls {
		permFlag = "1"
	}
	if canSendBc {
		permFlag += "1"
	} else {
		permFlag += "0"
	}
	cacheKey := "marketing:" + poolCacheKeyPrefix(a) + permFlag
	_ = getOrComputeJSONCache(ctx, w, cacheKey, 5*time.Second, func(ctx context.Context) (any, error) {

	var queueSettings broadcastQueueSafetySettingsDTO
	mktRate, otherRate := 0.95, 0.30
	templates := make([]map[string]any, 0)
	lists := make([]map[string]any, 0)
	broadcasts := make([]map[string]any, 0)
	var customLinks []map[string]any

	eg, egCtx := errgroup.WithContext(ctx)
	eg.Go(func() error {
		queueSettings = getBroadcastQueueSettingsPG(egCtx, a)
		return nil
	})
	eg.Go(func() error {
		customLinks = listCustomLinksSlicePG(a, r)
		return nil
	})

	if a != nil && a.Pool != nil {
		eg.Go(func() error {
			var mR, oR *float64
			if a.Pool.QueryRow(egCtx, `SELECT client_marketing_rate_inr, client_other_rate_inr FROM billing_ops.pricing_config WHERE id = 'default' LIMIT 1`).Scan(&mR, &oR) == nil {
				if mR != nil {
					mktRate = *mR
				}
				if oR != nil {
					otherRate = *oR
				}
			}
			tRows, err := a.Pool.Query(egCtx, `
				SELECT id, name, COALESCE(language, 'en'), category, COALESCE(header_type, 'NONE'),
				       header_text, body_text, footer_text, cta_label, cta_url, approval_status, COALESCE(sent_count, 0)
				FROM marketing.templates
				ORDER BY created_at DESC
			`)
			if err == nil {
				defer tRows.Close()
				for tRows.Next() {
					var id, name, lang, cat, hType, bodyText, appStatus string
					var hText, fText, cLbl, cURL *string
					var sCnt int64
					if tRows.Scan(&id, &name, &lang, &cat, &hType, &hText, &bodyText, &fText, &cLbl, &cURL, &appStatus, &sCnt) == nil {
						if hType == "NONE" && hText != nil && *hText != "" {
							hType = "TEXT"
						}
						templates = append(templates, map[string]any{
							"id":             id,
							"name":           name,
							"language":       lang,
							"category":       cat,
							"headerType":     hType,
							"headerText":     hText,
							"bodyText":       bodyText,
							"footerText":     fText,
							"ctaLabel":       cLbl,
							"ctaUrl":         cURL,
							"approvalStatus": appStatus,
							"sentCount":      sCnt,
						})
					}
				}
			}
			return nil
		})

		eg.Go(func() error {
			lRows, err := a.Pool.Query(egCtx, `
				SELECT id, name, description, COALESCE(source_type, 'ACRIO_SMART'), acrio_prompt,
				       COALESCE(members_count, 0), COALESCE(member_phones_json, '[]'), created_by_name, updated_at
				FROM marketing.marketing_lists
				ORDER BY updated_at DESC
			`)
			if err == nil {
				defer lRows.Close()
				for lRows.Next() {
					var id, name, desc, srcType, phonesJSON, by, uAt string
					var prompt *string
					var mCnt int64
					if lRows.Scan(&id, &name, &desc, &srcType, &prompt, &mCnt, &phonesJSON, &by, &uAt) == nil {
						var phones []string
						_ = json.Unmarshal([]byte(phonesJSON), &phones)
						if phones == nil {
							phones = []string{}
						}
						lists = append(lists, map[string]any{
							"id":            id,
							"name":          name,
							"description":   desc,
							"sourceType":    srcType,
							"acrioPrompt":   prompt,
							"membersCount":  mCnt,
							"memberPhones":  phones,
							"createdByName": by,
							"updatedAt":     uAt,
						})
					}
				}
			}
			return nil
		})

		eg.Go(func() error {
			bRows, err := a.Pool.Query(egCtx, `
				SELECT id, name, list_name, template_name, COALESCE(billing_category, 'MARKETING'),
				       status, COALESCE(pacing_mode, 'SAFE_STEADY'), COALESCE(delay_seconds, 4),
				       COALESCE(batch_size, 25), COALESCE(batch_pause_seconds, 20),
				       COALESCE(total_recipients, 0), COALESCE(queued_count, 0), COALESCE(skipped_count, 0),
				       COALESCE(failed_count, 0), COALESCE(sent_count, 0), COALESCE(delivered_count, 0),
				       COALESCE(read_count, 0), paused_reason, scheduled_for, next_dispatch_at,
				       completed_at, COALESCE(client_billed_inr, 0), created_by_name, created_at
				FROM marketing.broadcasts
				ORDER BY created_at DESC
				LIMIT 50
			`)
			if err == nil {
				defer bRows.Close()
				for bRows.Next() {
					var (
						id, name, lName, tName, bCat, st, pMode, by, cAt string
						dSec, bSz, pSec, tot, qC, skC, fC, sC, dlC, rC   int64
						pReason, schFor, nxtDisp, compAt                 *string
						billedInr                                        float64
					)
					if bRows.Scan(
						&id, &name, &lName, &tName, &bCat, &st, &pMode, &dSec, &bSz, &pSec,
						&tot, &qC, &skC, &fC, &sC, &dlC, &rC, &pReason, &schFor, &nxtDisp,
						&compAt, &billedInr, &by, &cAt,
					) == nil {
						broadcasts = append(broadcasts, map[string]any{
							"id":                id,
							"name":              name,
							"listName":          lName,
							"templateName":      tName,
							"billingCategory":   bCat,
							"status":            st,
							"pacingMode":        pMode,
							"delaySeconds":      dSec,
							"batchSize":         bSz,
							"batchPauseSeconds": pSec,
							"totalRecipients":   tot,
							"queuedCount":       qC,
							"skippedCount":      skC,
							"failedCount":       fC,
							"sentCount":         sC,
							"deliveredCount":    dlC,
							"readCount":         rC,
							"pausedReason":      pReason,
							"scheduledFor":      schFor,
							"nextDispatchAt":    nxtDisp,
							"completedAt":       compAt,
							"clientBilledInr":   billedInr,
							"createdByName":     by,
							"createdAt":         cAt,
						})
					}
				}
			}
			return nil
		})
	}

	_ = eg.Wait()

		return map[string]any{
			"ok":                 true,
			"canManageTemplates": canManageTpls,
			"canSendBroadcasts":  canSendBc,
			"rates": map[string]any{
				"marketingRateInr": mktRate,
				"otherRateInr":     otherRate,
			},
			"queueSettings": queueSettings,
			"templates":     templates,
			"lists":         lists,
			"broadcasts":    broadcasts,
			"customLinks":   customLinks,
		}, nil
	})
}

func buildAcrioSmartMarketingSegmentPG(ctx context.Context, a *runtime.App, rawPrompt string) map[string]any {
	started := time.Now()
	cleanPrompt := strings.TrimSpace(rawPrompt)
	p := strings.ToLower(cleanPrompt)

	type segCustomer struct {
		ID               string  `json:"id"`
		Name             string  `json:"name"`
		Phone            string  `json:"phone"`
		CompanyName      *string `json:"companyName"`
		OrganizationType *string `json:"organizationType"`
		AcrioSegment     string  `json:"acrioSegment"`
		LifetimeValueInr float64 `json:"lifetimeValueInr"`
		tagsJSON         string
		notes            string
	}

	var all []segCustomer
	if a != nil && a.Pool != nil {
		rows, err := a.Pool.Query(ctx, `
			SELECT id, name, phone, company_name, organization_type, COALESCE(acrio_segment, ''),
			       COALESCE(tags_json, '[]'), COALESCE(notes, ''), COALESCE(lifetime_value_inr, 0)
			FROM crm_orders.customers
			WHERE opt_in_marketing = 1
			ORDER BY lifetime_value_inr DESC
			LIMIT 2000
		`)
		if err == nil {
			for rows.Next() {
				var c segCustomer
				if rows.Scan(&c.ID, &c.Name, &c.Phone, &c.CompanyName, &c.OrganizationType, &c.AcrioSegment, &c.tagsJSON, &c.notes, &c.LifetimeValueInr) == nil {
					all = append(all, c)
				}
			}
			rows.Close()
		}
	}

	minLtv := 0.0
	if m := reMktMinLtv.FindStringSubmatch(p); len(m) > 1 {
		minLtv, _ = strconv.ParseFloat(m[1], 64)
	}

	filtered := make([]segCustomer, 0, len(all))
	for _, c := range all {
		if minLtv > 0 && c.LifetimeValueInr < minLtv {
			continue
		}
		compStr, orgStr := "", ""
		if c.CompanyName != nil {
			compStr = *c.CompanyName
		}
		if c.OrganizationType != nil {
			orgStr = *c.OrganizationType
		}
		blob := strings.ToLower(strings.Join([]string{c.Name, compStr, orgStr, c.AcrioSegment, c.tagsJSON, c.notes}, " "))
		switch {
		case reMktHospitality.MatchString(p):
			if !reMktHospitality.MatchString(blob) {
				continue
			}
		case reMktEducation.MatchString(p):
			if !reMktEducation.MatchString(blob) {
				continue
			}
		case reMktIndustrial.MatchString(p):
			if !reMktIndustrial.MatchString(blob) {
				continue
			}
		case reMktVip.MatchString(p):
			if c.LifetimeValueInr < 30000 && !reMktVip.MatchString(blob) {
				continue
			}
		}
		filtered = append(filtered, c)
	}

	suggestedName := "ACRIO Targeted Segment"
	if reMktHospitality.MatchString(p) {
		suggestedName = "ACRIO: Hotels & Banquet Buyers"
	} else if reMktEducation.MatchString(p) {
		suggestedName = "ACRIO: Schools, Colleges & Award Leads"
	} else if reMktIndustrial.MatchString(p) {
		suggestedName = "ACRIO: Industrial & Custom Fabrication Clients"
	} else if reMktVip.MatchString(p) {
		suggestedName = "ACRIO: High-Value Repeat Clients"
	}
	explanation := fmt.Sprintf("Matched %d opted-in contacts based on organization category, past order history, and ACRIO conversation tags.", len(filtered))

	usedLiveAi := false
	var usage *aiTokenUsage
	var aiErr string
	adminKey, _ := resolveSharedAnthropicAPIKeyPG(ctx, a, "admin")
	if adminKey != "" && len(cleanPrompt) > 6 && len(all) > 0 {
		limit := len(all)
		if limit > 40 {
			limit = 40
		}
		var sb strings.Builder
		sb.WriteString("Prompt: " + cleanPrompt + "\nOpted-in contacts:\n")
		for _, c := range all[:limit] {
			ot := ""
			if c.OrganizationType != nil {
				ot = *c.OrganizationType
			}
			sb.WriteString(fmt.Sprintf("%s | %s | %s | %s | \u20b9%.0f\n", c.ID, c.Name, ot, c.AcrioSegment, c.LifetimeValueInr))
		}
		res := callClaudeHaikuMessagesGo(ctx, claudeCallParams{
			APIKey:   adminKey,
			MaxTokens: 1600,
			Effort:   "medium",
			TimeoutMs: 20000,
			System:   `You are ACRIO Admin Assistant for Classic Concepts. Write in plain everyday English (zero em-dashes, zero buzzwords). Given a marketing list prompt and CRM contacts, pick matching contact IDs and return ONLY valid JSON: {"suggestedName": "Short Clear List Name", "matchedIds": ["id1"], "explanation": "Short plain explanation"}`,
			Messages: []claudeMessageInput{{Role: "user", Content: sb.String()}},
		})
		usage = res.Usage
		if res.Ok {
			var parsed struct {
				SuggestedName string   `json:"suggestedName"`
				MatchedIDs    []string `json:"matchedIds"`
				Explanation   string   `json:"explanation"`
			}
			if parseClaudeJSONGo(res.Text, &parsed) {
				usedLiveAi = true
				if len(parsed.MatchedIDs) > 0 {
					idSet := make(map[string]bool, len(parsed.MatchedIDs))
					for _, id := range parsed.MatchedIDs {
						idSet[id] = true
					}
					var aiMatched []segCustomer
					for _, c := range all {
						if idSet[c.ID] {
							aiMatched = append(aiMatched, c)
						}
					}
					if len(aiMatched) > 0 {
						filtered = aiMatched
					}
				}
				if strings.TrimSpace(parsed.SuggestedName) != "" {
					suggestedName = sanitizePlainEnglishGo(parsed.SuggestedName)
				}
				if strings.TrimSpace(parsed.Explanation) != "" {
					explanation = sanitizePlainEnglishGo(parsed.Explanation)
				}
			}
		} else {
			aiErr = res.Error
		}
	}

	modelLabel := "local-crm-filter"
	outSrc := "LOCAL_FALLBACK"
	var errPtr *string
	if usedLiveAi {
		modelLabel = lockedClaudeModel
		outSrc = "LIVE_AI"
	} else if aiErr != "" {
		errPtr = &aiErr
	}
	recordAndBroadcastAiLogPG(ctx, a, aiTraceLogEntry{
		Website:             "WHATSAPP_HUB",
		WebsiteLabel:        "Classic Concepts WhatsApp Hub",
		Feature:             "ACRIO Smart Audience Segmenter",
		Actor:               "Marketing Admin",
		Question:            cleanPrompt,
		Model:               modelLabel,
		OutcomeSource:       outSrc,
		ResponseCacheStatus: "BYPASS",
		CatalogCacheStatus:  "BYPASS",
		Response:            fmt.Sprintf("%s (%d contacts): %s", suggestedName, len(filtered), explanation),
		DurationMs:          time.Since(started).Milliseconds(),
		TokenUsage:          usage,
		Error:               errPtr,
	})

	if filtered == nil {
		filtered = []segCustomer{}
	}
	return map[string]any{
		"suggestedName":     suggestedName,
		"description":       sanitizePlainEnglishGo(fmt.Sprintf(`Built by ACRIO from prompt "%s" (%d opted-in WhatsApp contacts matched).`, cleanPrompt, len(filtered))),
		"matchedCustomers":  filtered,
		"filterExplanation": sanitizePlainEnglishGo(explanation),
	}
}

func enqueueBroadcastSafePG(ctx context.Context, a *runtime.App, name, listID, tplID, rawMode, schedForISO, createdBy string, skipRecentOverride *int64) (resp map[string]any, status int) {
	if a == nil || a.Pool == nil {
		return map[string]any{"ok": false, "error": "Database unavailable"}, http.StatusInternalServerError
	}

	var listName, phonesJSON string
	if a.Pool.QueryRow(ctx, `SELECT name, COALESCE(member_phones_json, '[]') FROM marketing.marketing_lists WHERE id = $1 LIMIT 1`, listID).Scan(&listName, &phonesJSON) != nil {
		return map[string]any{"ok": false, "error": "Please select a valid customer list and template."}, http.StatusBadRequest
	}
	var tplName, tplStatus, tplCat, tplBody, varsJSON string
	if a.Pool.QueryRow(ctx, `SELECT name, COALESCE(approval_status, 'DRAFT'), COALESCE(category, 'MARKETING'), COALESCE(body_text, ''), COALESCE(variables_schema_json, '[]') FROM marketing.templates WHERE id = $1 LIMIT 1`, tplID).Scan(&tplName, &tplStatus, &tplCat, &tplBody, &varsJSON) != nil {
		return map[string]any{"ok": false, "error": "Please select a valid customer list and template."}, http.StatusBadRequest
	}
	if tplStatus != "APPROVED" {
		return map[string]any{"ok": false, "error": fmt.Sprintf(`Template "%s" is currently %s. Only Approved templates can be sent in broadcasts.`, tplName, tplStatus)}, http.StatusBadRequest
	}

	var rawPhones []string
	_ = json.Unmarshal([]byte(phonesJSON), &rawPhones)
	seenDigits := make(map[string]bool)
	uniquePhones := make([]string, 0, len(rawPhones))
	for _, p := range rawPhones {
		d := digitsOnlyGo(p)
		if len(d) >= 10 && !seenDigits[d] {
			seenDigits[d] = true
			if strings.HasPrefix(strings.TrimSpace(p), "+") {
				uniquePhones = append(uniquePhones, strings.TrimSpace(p))
			} else {
				uniquePhones = append(uniquePhones, "+"+d)
			}
		}
	}
	if len(uniquePhones) == 0 {
		return map[string]any{"ok": false, "error": "This customer list has no valid WhatsApp phone numbers."}, http.StatusBadRequest
	}

	settings := getBroadcastQueueSettingsPG(ctx, a)
	mode := settings.DefaultPacingMode
	if rawMode == "EXTRA_CAREFUL" || rawMode == "WARMED_FAST" || rawMode == "SAFE_STEADY" {
		mode = rawMode
	}
	delaySec, batchSz, pauseSec := pacingDefaultsForModeGo(mode, settings)
	skipRecent := settings.SkipRecentHours
	if skipRecentOverride != nil && *skipRecentOverride >= 0 {
		skipRecent = *skipRecentOverride
	}

	var varSpecs []waTemplateVarSpecDTO
	_ = json.Unmarshal([]byte(varsJSON), &varSpecs)
	bodyVarIdx := extractUniqueVarNumsGo(tplBody)
	sort.Ints(bodyVarIdx)

	type custProfile struct {
		name    string
		optIn   bool
		company string
		city    string
	}
	custByDigits := make(map[string]custProfile)
	orderByDigits := make(map[string]string)

	variants := make([]string, 0, len(uniquePhones)*2)
	for _, p := range uniquePhones {
		d := digitsOnlyGo(p)
		variants = append(variants, "+"+d, d)
	}
	if len(variants) > 0 {
		cRows, err := a.Pool.Query(ctx, `SELECT phone, name, COALESCE(opt_in_marketing, 1), COALESCE(company_name, ''), COALESCE(city, '') FROM crm_orders.customers WHERE phone = ANY($1)`, variants)
		if err == nil {
			for cRows.Next() {
				var ph, cn, comp, city string
				var opt int64
				if cRows.Scan(&ph, &cn, &opt, &comp, &city) == nil {
					custByDigits[digitsOnlyGo(ph)] = custProfile{name: cn, optIn: opt == 1, company: comp, city: city}
				}
			}
			cRows.Close()
		}
		oRows, err := a.Pool.Query(ctx, `SELECT customer_phone, order_number FROM crm_orders.customer_orders WHERE customer_phone = ANY($1) ORDER BY ordered_at DESC`, variants)
		if err == nil {
			for oRows.Next() {
				var ph, oNum string
				if oRows.Scan(&ph, &oNum) == nil {
					d := digitsOnlyGo(ph)
					if d != "" && orderByDigits[d] == "" {
						orderByDigits[d] = oNum
					}
				}
			}
			oRows.Close()
		}
	}

	existingCustDigits := make(map[string]bool)
	if isFirstContactGreetingTemplateGo(tplName) && len(variants) > 0 {
		exRows, err := a.Pool.Query(ctx, `
			SELECT DISTINCT c.customer_phone
			FROM conversations.conversations c
			INNER JOIN conversations.messages m ON m.conversation_id = c.id
			WHERE c.customer_phone = ANY($1) AND m.message_type != 'INTERNAL_NOTE'
		`, variants)
		if err == nil {
			for exRows.Next() {
				var ph string
				if exRows.Scan(&ph) == nil {
					if d := digitsOnlyGo(ph); d != "" {
						existingCustDigits[d] = true
					}
				}
			}
			exRows.Close()
		}
		for d := range orderByDigits {
			existingCustDigits[d] = true
		}
	}

	recentDigits := make(map[string]bool)
	if tplCat == "MARKETING" && skipRecent > 0 {
		cutoffISO := time.Now().UTC().Add(-time.Duration(skipRecent) * time.Hour).Format("2006-01-02T15:04:05.000Z")
		rRows, err := a.Pool.Query(ctx, `SELECT DISTINCT customer_phone FROM marketing.broadcast_recipients WHERE status IN ('SENT', 'DELIVERED', 'READ') AND sent_at >= $1`, cutoffISO)
		if err == nil {
			for rRows.Next() {
				var ph string
				if rRows.Scan(&ph) == nil {
					if d := digitsOnlyGo(ph); d != "" {
						recentDigits[d] = true
					}
				}
			}
			rRows.Close()
		}
	}

	now := time.Now().UTC()
	nowISO := now.Format("2006-01-02T15:04:05.000Z")
	startBase := now
	if schedForISO != "" {
		if parsed, err := parseISOAny(schedForISO); err == nil && parsed.After(now) {
			startBase = parsed.UTC()
		}
	}
	isScheduledFuture := startBase.After(now.Add(5 * time.Second))
	remDaily := settings.DailyMarketingCap - settings.SentTodayMarketingCount
	if remDaily < 0 {
		remDaily = 0
	}

	bcID := randomHexID("bc_", 4)
	bcName := strings.TrimSpace(name)
	if bcName == "" {
		bcName = listName + " Campaign"
	}

	type recipInsert struct {
		id, cname, phone, varsJSON, body, status, schAt string
		skipReason                                      *string
	}
	inserts := make([]recipInsert, 0, len(uniquePhones))
	var queuedCnt, skippedCnt, cumDelaySec int64

	for _, phone := range uniquePhones {
		d := digitsOnlyGo(phone)
		cust, hasCust := custByDigits[d]
		cName := phone
		optIn := true
		if hasCust {
			if cust.name != "" {
				cName = cust.name
			}
			optIn = cust.optIn
		}
		firstName := extractCustomerFirstNameForOrderGo(cName)
		if firstName == "Customer" && cName == phone {
			firstName = "Sir/Madam"
		}

		skipReason := ""
		switch {
		case isFirstContactGreetingTemplateGo(tplName) && existingCustDigits[d]:
			skipReason = "Intro and Greeting templates are for first-time contacts only"
		case !optIn && tplCat == "MARKETING":
			skipReason = "Customer opted out of promotions"
		case tplCat == "MARKETING" && recentDigits[d]:
			skipReason = fmt.Sprintf("Already received a broadcast in the last %dh", skipRecent)
		case tplCat == "MARKETING" && queuedCnt >= remDaily:
			skipReason = fmt.Sprintf("Daily WhatsApp marketing cap (%d/day) reached", settings.DailyMarketingCap)
		}

		resolvedVars := make([]string, len(bodyVarIdx))
		renderedBody := tplBody
		for pos, idx := range bodyVarIdx {
			src := "custom"
			sampleVal := ""
			if idx == 1 {
				src = "customer.firstName"
			}
			for _, sp := range varSpecs {
				if sp.Index == idx {
					if sp.SourceField != "" {
						src = sp.SourceField
					}
					sampleVal = sp.SampleValue
					break
				}
			}
			val := firstNonEmptyStr(sampleVal, firstName)
			switch src {
			case "customer.firstName":
				val = firstName
			case "customer.fullName":
				val = cName
			case "customer.companyName":
				val = firstNonEmptyStr(cust.company, firstName)
			case "customer.city":
				val = firstNonEmptyStr(cust.city, "India")
			case "order.latestNumber":
				val = firstNonEmptyStr(orderByDigits[d], sampleVal, "CC-2026")
			}
			resolvedVars[pos] = val
			renderedBody = strings.ReplaceAll(renderedBody, "{{"+strconv.Itoa(idx)+"}}", val)
		}
		rvBytes, _ := json.Marshal(resolvedVars)

		if skipReason != "" {
			skippedCnt++
			sr := skipReason
			inserts = append(inserts, recipInsert{
				id: randomHexID("bcr_", 4), cname: cName, phone: phone, varsJSON: string(rvBytes),
				body: renderedBody, status: "SKIPPED", skipReason: &sr, schAt: nowISO,
			})
			continue
		}

		if queuedCnt > 0 {
			cumDelaySec += delaySec
			if queuedCnt%batchSz == 0 {
				cumDelaySec += pauseSec
			}
		}
		schISO := startBase.Add(time.Duration(cumDelaySec) * time.Second).Format("2006-01-02T15:04:05.000Z")
		queuedCnt++
		inserts = append(inserts, recipInsert{
			id: randomHexID("bcr_", 4), cname: cName, phone: phone, varsJSON: string(rvBytes),
			body: renderedBody, status: "QUEUED", schAt: schISO,
		})
	}

	initStatus := "SENDING"
	if queuedCnt == 0 {
		initStatus = "COMPLETED"
	} else if isScheduledFuture {
		initStatus = "SCHEDULED"
	}
	var schForPtr, nextDispPtr, startedPtr, compPtr *string
	baseISO := startBase.Format("2006-01-02T15:04:05.000Z")
	if isScheduledFuture {
		schForPtr = &baseISO
	}
	if queuedCnt > 0 {
		nextDispPtr = &baseISO
		if !isScheduledFuture {
			startedPtr = &nowISO
		}
	} else {
		compPtr = &nowISO
	}

	tx, err := a.Pool.Begin(ctx)
	if err != nil {
		return map[string]any{"ok": false, "error": "Could not start broadcast transaction."}, http.StatusInternalServerError
	}
	defer func() { _ = tx.Rollback(ctx) }()

	_, _ = tx.Exec(ctx, `SELECT pg_advisory_xact_lock(77202609)`)
	if tplCat == "MARKETING" && queuedCnt > 0 {
		nowIstLock := time.Now().In(istLocation)
		startIstLock := time.Date(nowIstLock.Year(), nowIstLock.Month(), nowIstLock.Day(), 0, 0, 0, 0, istLocation)
		endIstLock := startIstLock.Add(24 * time.Hour)
		var lockedUsed int64
		_ = tx.QueryRow(ctx, `
			SELECT COUNT(*)
			FROM marketing.broadcast_recipients r
			JOIN marketing.broadcasts b ON b.id = r.broadcast_id
			WHERE b.billing_category = 'MARKETING'
			  AND (
			    (r.status IN ('SENT', 'DELIVERED', 'READ') AND r.sent_at >= $1)
			    OR (r.status IN ('QUEUED', 'SENDING') AND COALESCE(r.scheduled_at, r.created_at) >= $1 AND COALESCE(r.scheduled_at, r.created_at) < $2)
			  )
		`, startIstLock.UTC().Format("2006-01-02T15:04:05.000Z"), endIstLock.UTC().Format("2006-01-02T15:04:05.000Z")).Scan(&lockedUsed)
		lockedRem := settings.DailyMarketingCap - lockedUsed
		if lockedRem < 0 {
			lockedRem = 0
		}
		if queuedCnt > lockedRem {
			var kept int64
			capReason := fmt.Sprintf("Daily WhatsApp marketing cap (%d/day) reached", settings.DailyMarketingCap)
			for i := range inserts {
				if inserts[i].status != "QUEUED" {
					continue
				}
				if kept < lockedRem {
					kept++
				} else {
					inserts[i].status = "SKIPPED"
					rCopy := capReason
					inserts[i].skipReason = &rCopy
					queuedCnt--
					skippedCnt++
				}
			}
			if queuedCnt == 0 {
				initStatus = "COMPLETED"
				startedPtr = nil
				nextDispPtr = nil
				compPtr = &nowISO
			}
		}
	}

	if _, err := tx.Exec(ctx, `
		INSERT INTO marketing.broadcasts (
			id, name, list_id, list_name, template_id, template_name, billing_category,
			status, pacing_mode, delay_seconds, batch_size, batch_pause_seconds, skip_recent_hours,
			total_recipients, queued_count, skipped_count, failed_count, sent_count, delivered_count, read_count,
			client_billed_inr, actual_meta_cost_inr, scheduled_for, next_dispatch_at, started_at, completed_at,
			created_by_name, created_at
		) VALUES (
			$1, $2, $3, $4, $5, $6, $7,
			$8, $9, $10, $11, $12, $13,
			$14, $15, $16, 0, 0, 0, 0,
			0, 0, $17, $18, $19, $20,
			$21, $22
		)
	`, bcID, bcName, listID, listName, tplID, tplName, tplCat,
		initStatus, mode, delaySec, batchSz, pauseSec, skipRecent,
		len(uniquePhones), queuedCnt, skippedCnt,
		schForPtr, nextDispPtr, startedPtr, compPtr, createdBy, nowISO); err != nil {
		return map[string]any{"ok": false, "error": "Could not save broadcast campaign."}, http.StatusInternalServerError
	}

	const insertBatchChunk = 250
	for start := 0; start < len(inserts); start += insertBatchChunk {
		end := start + insertBatchChunk
		if end > len(inserts) {
			end = len(inserts)
		}
		batch := &pgx.Batch{}
		for _, ins := range inserts[start:end] {
			batch.Queue(`
				INSERT INTO marketing.broadcast_recipients (
					id, broadcast_id, customer_name, customer_phone, variables_json, rendered_body,
					status, skip_or_error_reason, attempts, scheduled_at, created_at
				) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, $9, $10)
			`, ins.id, bcID, ins.cname, ins.phone, ins.varsJSON, ins.body, ins.status, ins.skipReason, ins.schAt, nowISO)
		}
		br := tx.SendBatch(ctx, batch)
		for i := start; i < end; i++ {
			if _, bErr := br.Exec(); bErr != nil {
				_ = br.Close()
				return map[string]any{"ok": false, "error": "Could not queue broadcast recipients."}, http.StatusInternalServerError
			}
		}
		if cErr := br.Close(); cErr != nil {
			return map[string]any{"ok": false, "error": "Could not queue broadcast recipients."}, http.StatusInternalServerError
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return map[string]any{"ok": false, "error": "Failed to commit broadcast queue."}, http.StatusInternalServerError
	}

	if a.Hub != nil {
		a.Hub.Emit("broadcast:progress", map[string]any{
			"broadcastId":  bcID,
			"status":       initStatus,
			"queuedCount":  queuedCnt,
			"skippedCount": skippedCnt,
			"sent":         0,
		})
	}

	return map[string]any{
		"ok":                       true,
		"broadcastId":              bcID,
		"queuedCount":              queuedCnt,
		"skippedCount":             skippedCnt,
		"estimatedDurationSeconds": cumDelaySec,
	}, http.StatusOK
}

func HandleMarketingPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, ok := requireActiveInternalUser(a, w, r)
	if !ok {
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "Database unavailable."})
		return
	}

	rawBytes, _ := runtime.ReadLimitedBody(r, 2<<20)
	var body map[string]any
	_ = json.Unmarshal(rawBytes, &body)
	if body == nil {
		body = map[string]any{}
	}
	action := strings.TrimSpace(jdCleanStr(body["action"], 80))
	nowISO := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")

	switch action {
	case "acrio_preview_segment":
		if !auth.HasPermission(user.Role, "marketing:manage_lists", user.Status) {
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Manager or Admin permission required."})
			return
		}
		preview := buildAcrioSmartMarketingSegmentPG(ctx, a, jdCleanStr(body["prompt"], 1000))
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "preview": preview})

	case "save_acrio_list", "create_list":
		if !auth.HasPermission(user.Role, "marketing:manage_lists", user.Status) {
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Manager or Admin permission required."})
			return
		}
		var phones []string
		if rawP, ok := body["memberPhones"].([]any); ok {
			for _, p := range rawP {
				if s := strings.TrimSpace(jdCleanStr(p, 40)); s != "" {
					phones = append(phones, s)
				}
			}
		}
		if phones == nil {
			phones = []string{}
		}
		pBytes, _ := json.Marshal(phones)
		listID := randomHexID("lst_", 4)
		var acrioPrompt *string
		if pr := strings.TrimSpace(jdCleanStr(body["acrioPrompt"], 1000)); pr != "" {
			acrioPrompt = &pr
		}
		_, _ = a.Pool.Exec(ctx, `
			INSERT INTO marketing.marketing_lists (
				id, name, description, source_type, acrio_prompt, member_phones_json,
				members_count, created_by_name, updated_at, created_at
			) VALUES ($1, $2, $3, 'ACRIO_SMART', $4, $5, $6, $7, $8, $9)
		`, listID, firstNonEmptyStr(jdCleanStr(body["name"], 200), "ACRIO Smart Segment"),
			firstNonEmptyStr(jdCleanStr(body["description"], 400), "Targeted WhatsApp segment"),
			acrioPrompt, string(pBytes), len(phones), user.Name, nowISO, nowISO)
		invalidateMarketingCachePG(a)
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "listId": listID})

	case "delete_list":
		if !auth.HasPermission(user.Role, "marketing:manage_lists", user.Status) {
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Manager or Admin permission required."})
			return
		}
		_, _ = a.Pool.Exec(ctx, `DELETE FROM marketing.marketing_lists WHERE id = $1`, strings.TrimSpace(jdCleanStr(body["listId"], 120)))
		invalidateMarketingCachePG(a)
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})

	case "create_custom_link":
		if !auth.HasPermission(user.Role, "links:use_custom_links", user.Status) {
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Forbidden"})
			return
		}
		targetURL := strings.TrimSpace(jdCleanStr(body["targetUrl"], 1000))
		lowT := strings.ToLower(targetURL)
		if targetURL == "" || (!strings.HasPrefix(lowT, "http://") && !strings.HasPrefix(lowT, "https://")) {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Enter a valid destination URL."})
			return
		}
		rawCode := strings.TrimLeft(strings.TrimSpace(jdCleanStr(body["code"], 40)), "/")
		finalCode := ""
		if rawCode != "" {
			sanitized := reCustomCodeStrip.ReplaceAllString(rawCode, "")
			if len(sanitized) > 6 {
				sanitized = sanitized[:6]
			}
			if sanitized == "" {
				runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Short link code must use letters or numbers (up to 6 characters)."})
				return
			}
			var exID string
			if a.Pool.QueryRow(ctx, `SELECT id FROM conversations.custom_links WHERE LOWER(code) = LOWER($1) LIMIT 1`, sanitized).Scan(&exID) == nil && exID != "" {
				runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": fmt.Sprintf(`Code "%s" is already in use.`, sanitized)})
				return
			}
			finalCode = sanitized
		} else {
			for attempt := 0; attempt < 25; attempt++ {
				cand := generateSixCharShortCode("", attempt)
				var exID string
				if err := a.Pool.QueryRow(ctx, `SELECT id FROM conversations.custom_links WHERE LOWER(code) = LOWER($1) LIMIT 1`, cand).Scan(&exID); err == pgx.ErrNoRows {
					finalCode = cand
					break
				}
			}
			if finalCode == "" {
				finalCode = generateSixCharShortCode(nowISO, 0)
			}
		}
		linkID := randomHexID("lnk_", 4)
		title := firstNonEmptyStr(jdCleanStr(body["title"], 200), "Custom Link")
		lType := firstNonEmptyStr(jdCleanStr(body["linkType"], 60), "CUSTOM_ADMIN")
		utm := strings.TrimSpace(jdCleanStr(body["utmCampaign"], 160))
		_, err := a.Pool.Exec(ctx, `
			INSERT INTO conversations.custom_links (
				id, code, title, target_url, link_type, utm_campaign, created_by_name, clicks_count, created_at
			) VALUES ($1, $2, $3, $4, $5, $6, $7, 0, $8)
		`, linkID, finalCode, title, targetURL, lType, utm, user.Name, nowISO)
		if err != nil {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Could not create short link."})
			return
		}
		invalidateShortLinkCache(a, ctx)
		invalidateCustomLinksCachePG(a)
		invalidateMarketingCachePG(a)
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok": true,
			"link": map[string]any{
				"id":          linkID,
				"code":        finalCode,
				"shortUrl":    resolveShortLinkDomainOrigin() + "/" + finalCode,
				"title":       title,
				"targetUrl":   targetURL,
				"linkType":    lType,
				"utmCampaign": utm,
				"clicksCount": 0,
				"createdAt":   nowISO,
			},
		})

	case "launch_broadcast":
		if !auth.HasPermission(user.Role, "marketing:send_broadcasts", user.Status) {
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Manager or Admin permission required to launch broadcasts."})
			return
		}
		var skipPtr *int64
		if body["skipRecentHours"] != nil {
			v := int64(parseMoneyNumberGo(body["skipRecentHours"]))
			skipPtr = &v
		}
		res, st := enqueueBroadcastSafePG(
			ctx, a,
			jdCleanStr(body["name"], 200),
			jdCleanStr(body["listId"], 120),
			jdCleanStr(body["templateId"], 120),
			jdCleanStr(body["pacingMode"], 40),
			jdCleanStr(body["scheduledFor"], 60),
			user.Name,
			skipPtr,
		)
		if st < 300 {
			invalidateMarketingCachePG(a)
			if a.Hub != nil {
				a.Hub.Emit("queue:updated", map[string]any{"reason": "broadcast_wake"})
			}
		}
		runtime.WriteJSON(w, st, res)

	case "pause_broadcast":
		if !auth.HasPermission(user.Role, "marketing:send_broadcasts", user.Status) {
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Forbidden"})
			return
		}
		bid := strings.TrimSpace(jdCleanStr(body["broadcastId"], 120))
		_, _ = a.Pool.Exec(ctx, `
			UPDATE marketing.broadcasts
			SET status = 'PAUSED', paused_reason = $1, next_dispatch_at = NULL
			WHERE id = $2 AND status IN ('QUEUED', 'SENDING', 'SCHEDULED')
		`, fmt.Sprintf("Paused by %s.", user.Name), bid)
		invalidateMarketingCachePG(a)
		if a.Hub != nil {
			a.Hub.Emit("broadcast:progress", map[string]any{"broadcastId": bid, "status": "PAUSED"})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})

	case "resume_broadcast":
		if !auth.HasPermission(user.Role, "marketing:send_broadcasts", user.Status) {
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Forbidden"})
			return
		}
		bid := strings.TrimSpace(jdCleanStr(body["broadcastId"], 120))
		tx, txErr := a.Pool.Begin(ctx)
		if txErr != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Database transaction failed"})
			return
		}
		var rem int64
		_ = tx.QueryRow(ctx, `SELECT COUNT(*) FROM marketing.broadcast_recipients WHERE broadcast_id = $1 AND status = 'QUEUED'`, bid).Scan(&rem)
		nextSt := "COMPLETED"
		var nextDisp *string
		if rem > 0 {
			nextSt = "SENDING"
			nextDisp = &nowISO
		}
		_, _ = tx.Exec(ctx, `
			UPDATE marketing.broadcasts
			SET status = $1, paused_reason = NULL, consecutive_failures = 0, queued_count = $2, next_dispatch_at = $3
			WHERE id = $4
		`, nextSt, rem, nextDisp, bid)
		_ = tx.Commit(ctx)
		invalidateMarketingCachePG(a)
		if a.Hub != nil {
			a.Hub.Emit("broadcast:progress", map[string]any{"broadcastId": bid, "status": nextSt})
			if rem > 0 {
				a.Hub.Emit("queue:updated", map[string]any{"reason": "broadcast_wake"})
			}
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})

	case "retry_failed_broadcast":
		if !auth.HasPermission(user.Role, "marketing:send_broadcasts", user.Status) {
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Forbidden"})
			return
		}
		bid := strings.TrimSpace(jdCleanStr(body["broadcastId"], 120))
		tx, txErr := a.Pool.Begin(ctx)
		if txErr != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Database transaction failed"})
			return
		}
		_, _ = tx.Exec(ctx, `
			UPDATE marketing.broadcast_recipients
			SET status = 'QUEUED', skip_or_error_reason = NULL, scheduled_at = $1
			WHERE broadcast_id = $2 AND status = 'FAILED'
		`, nowISO, bid)
		var rem int64
		_ = tx.QueryRow(ctx, `SELECT COUNT(*) FROM marketing.broadcast_recipients WHERE broadcast_id = $1 AND status = 'QUEUED'`, bid).Scan(&rem)
		nextSt := "COMPLETED"
		var nextDisp *string
		if rem > 0 {
			nextSt = "SENDING"
			nextDisp = &nowISO
		}
		_, _ = tx.Exec(ctx, `
			UPDATE marketing.broadcasts
			SET status = $1, failed_count = 0, queued_count = $2, paused_reason = NULL, consecutive_failures = 0, next_dispatch_at = $3
			WHERE id = $4
		`, nextSt, rem, nextDisp, bid)
		_ = tx.Commit(ctx)
		invalidateMarketingCachePG(a)
		if a.Hub != nil {
			a.Hub.Emit("broadcast:progress", map[string]any{"broadcastId": bid, "status": nextSt})
			if rem > 0 {
				a.Hub.Emit("queue:updated", map[string]any{"reason": "broadcast_wake"})
			}
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "retried": rem})

	case "cancel_broadcast":
		if !auth.HasPermission(user.Role, "marketing:send_broadcasts", user.Status) {
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Forbidden"})
			return
		}
		bid := strings.TrimSpace(jdCleanStr(body["broadcastId"], 120))
		tx, txErr := a.Pool.Begin(ctx)
		if txErr != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Database transaction failed"})
			return
		}
		_, _ = tx.Exec(ctx, `
			UPDATE marketing.broadcast_recipients
			SET status = 'CANCELLED', skip_or_error_reason = 'Campaign cancelled before sending'
			WHERE broadcast_id = $1 AND status = 'QUEUED'
		`, bid)
		_, _ = tx.Exec(ctx, `
			UPDATE marketing.broadcasts
			SET status = 'CANCELLED', queued_count = 0, next_dispatch_at = NULL, completed_at = $1
			WHERE id = $2
		`, nowISO, bid)
		_ = tx.Commit(ctx)
		invalidateMarketingCachePG(a)
		if a.Hub != nil {
			a.Hub.Emit("broadcast:progress", map[string]any{"broadcastId": bid, "status": "CANCELLED"})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})

	case "update_queue_settings":
		if !auth.HasPermission(user.Role, "marketing:send_broadcasts", user.Status) {
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Forbidden"})
			return
		}
		cur := getBroadcastQueueSettingsPG(ctx, a)
		nextMode := "SAFE_STEADY"
		if body["defaultPacingMode"] == "EXTRA_CAREFUL" || body["defaultPacingMode"] == "WARMED_FAST" {
			nextMode = fmt.Sprintf("%v", body["defaultPacingMode"])
		}
		nextDelay := cur.DelaySeconds
		if body["delaySeconds"] != nil {
			nextDelay = clampInt64(int64(parseMoneyNumberGo(body["delaySeconds"])), 1, 120)
		}
		nextBatch := cur.BatchSize
		if body["batchSize"] != nil {
			nextBatch = clampInt64(int64(parseMoneyNumberGo(body["batchSize"])), 5, 200)
		}
		nextPause := cur.BatchPauseSeconds
		if body["batchPauseSeconds"] != nil {
			nextPause = clampInt64(int64(parseMoneyNumberGo(body["batchPauseSeconds"])), 0, 600)
		}
		nextSkip := cur.SkipRecentHours
		if body["skipRecentHours"] != nil {
			nextSkip = clampInt64(int64(parseMoneyNumberGo(body["skipRecentHours"])), 0, 720)
		}
		nextCap := cur.DailyMarketingCap
		if body["dailyMarketingCap"] != nil {
			nextCap = clampInt64(int64(parseMoneyNumberGo(body["dailyMarketingCap"])), 10, 500000)
		}
		nextAuto := cur.AutoPauseOnConsecutiveFailures
		if body["autoPauseOnConsecutiveFailures"] != nil {
			nextAuto = clampInt64(int64(parseMoneyNumberGo(body["autoPauseOnConsecutiveFailures"])), 1, 20)
		}
		nextQuiet := cur.QuietHoursEnabled
		if qB, ok := body["quietHoursEnabled"].(bool); ok {
			nextQuiet = qB
		}
		qInt := int64(0)
		if nextQuiet {
			qInt = 1
		}
		_, _ = a.Pool.Exec(ctx, `
			INSERT INTO marketing.broadcast_queue_settings (
				id, default_pacing_mode, delay_seconds, batch_size, batch_pause_seconds,
				skip_recent_hours, daily_marketing_cap, auto_pause_on_consecutive_failures,
				quiet_hours_enabled, updated_by, updated_at
			) VALUES ('default', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
			ON CONFLICT (id) DO UPDATE SET
				default_pacing_mode = excluded.default_pacing_mode,
				delay_seconds = excluded.delay_seconds,
				batch_size = excluded.batch_size,
				batch_pause_seconds = excluded.batch_pause_seconds,
				skip_recent_hours = excluded.skip_recent_hours,
				daily_marketing_cap = excluded.daily_marketing_cap,
				auto_pause_on_consecutive_failures = excluded.auto_pause_on_consecutive_failures,
				quiet_hours_enabled = excluded.quiet_hours_enabled,
				updated_by = excluded.updated_by,
				updated_at = excluded.updated_at
		`, nextMode, nextDelay, nextBatch, nextPause, nextSkip, nextCap, nextAuto, qInt, user.Name, nowISO)
		invalidateMarketingCachePG(a)
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":            true,
			"queueSettings": getBroadcastQueueSettingsPG(ctx, a),
		})

	default:
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Unsupported marketing action."})
	}
}
