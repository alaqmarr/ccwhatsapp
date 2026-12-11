package handlers

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

type ecoDetectedIssueDTO struct {
	ID             string `json:"id"`
	Severity       string `json:"severity"`
	Category       string `json:"category"`
	Site           string `json:"site"`
	Title          string `json:"title"`
	Detail         string `json:"detail"`
	AffectedEntity string `json:"affectedEntity"`
	SkuOrCode      string `json:"skuOrCode,omitempty"`
	SourceURL      string `json:"sourceUrl,omitempty"`
	TargetURL      string `json:"targetUrl,omitempty"`
	AdminEditURL   string `json:"adminEditUrl,omitempty"`
	AutoFixAction  string `json:"autoFixAction,omitempty"`
	Suggestion     string `json:"suggestion"`
}

var (
	reIssLocalhost    = regexp.MustCompile(`(?i)localhost|127\.0\.0\.1|:300[0-9]`)
	reIssProdPrefix   = regexp.MustCompile(`(?i)^(?:cc|ce53):(?:product|machine|consumable):`)
	reIssPodiumTxt    = regexp.MustCompile(`(?i)podium|lectern|pulpit`)
	reIssCeDomainHint = regexp.MustCompile(`(?i)classicedge|machines`)
	reIssHostPrefix   = regexp.MustCompile(`(?i)^https?://[^/]+`)
)

func scanShortlinksForIssuesGo(linkRows []map[string]string, allSlugsSet map[string]bool, push func(ecoDetectedIssueDTO)) {
	for _, r := range linkRows {
		code := r["code"]
		title := r["title"]
		targetURL := strings.TrimSpace(r["targetUrl"])
		prodSlug := strings.TrimSpace(r["productSlug"])
		linkType := firstNonEmptyStr(r["linkType"], "PRODUCT")
		shortURL := "https://ccapl.cc/" + code

		if reIssLocalhost.MatchString(targetURL) {
			push(ecoDetectedIssueDTO{
				Severity:       "CRITICAL",
				Category:       "SHORTLINKS_AND_CROSS_SITE",
				Site:           "SHORTLINK_ROUTER",
				Title:          "Shortlink points to localhost / internal port",
				Detail:         fmt.Sprintf(`Shortlink %s ("%s") redirects to "%s", which will fail for external WhatsApp customers.`, shortURL, title, targetURL),
				AffectedEntity: fmt.Sprintf("%s (%s)", code, title),
				SkuOrCode:      code,
				SourceURL:      shortURL,
				TargetURL:      targetURL,
				AutoFixAction:  "SYNC_SHORTLINKS",
				Suggestion:     "Click 'Auto-Fix & Sync Shortlinks' to rewrite the target URL to the public https:// domain.",
			})
		} else if strings.HasPrefix(targetURL, "http://") {
			push(ecoDetectedIssueDTO{
				Severity:       "WARNING",
				Category:       "SHORTLINKS_AND_CROSS_SITE",
				Site:           "SHORTLINK_ROUTER",
				Title:          "Shortlink uses unencrypted HTTP target URL",
				Detail:         fmt.Sprintf(`Shortlink %s ("%s") points to "%s" instead of https://.`, shortURL, title, targetURL),
				AffectedEntity: fmt.Sprintf("%s (%s)", code, title),
				SkuOrCode:      code,
				SourceURL:      shortURL,
				TargetURL:      targetURL,
				AutoFixAction:  "SYNC_SHORTLINKS",
				Suggestion:     "Upgrade target URL to https:// via 'Auto-Fix & Sync Shortlinks'.",
			})
		}

		if linkType == "PRODUCT" && prodSlug != "" {
			bare := strings.ToLower(reIssProdPrefix.ReplaceAllString(prodSlug, ""))
			if bare != "" && !strings.HasPrefix(bare, "cat:") && !allSlugsSet[bare] && !allSlugsSet[strings.ToLower(prodSlug)] {
				push(ecoDetectedIssueDTO{
					Severity:       "WARNING",
					Category:       "SHORTLINKS_AND_CROSS_SITE",
					Site:           "SHORTLINK_ROUTER",
					Title:          "Orphaned product shortlink (slug not found in catalog)",
					Detail:         fmt.Sprintf(`Shortlink %s references product_slug="%s", which does not match any active product in Classic Concepts or Classic Edge 53.`, shortURL, prodSlug),
					AffectedEntity: fmt.Sprintf("%s -> %s", code, prodSlug),
					SkuOrCode:      code,
					SourceURL:      shortURL,
					TargetURL:      targetURL,
					Suggestion:     "Verify if this product was renamed or deleted on classicconcepts.in / classicedge.in and update the shortlink target.",
				})
			}
		}
	}
}

func runAcrioEcosystemIssuesIdentifierPG(ctx context.Context, a *runtime.App, askPrompt string, forceFresh bool, actorName string) map[string]any {
	started := time.Now()
	if forceFresh {
		catalogCacheMu.Lock()
		catalogCCExpires = time.Time{}
		catalogCEExpires = time.Time{}
		catalogCacheMu.Unlock()
	}

	catalog := getCachedEcosystemCatalogGo(ctx, a)
	var linkRows []map[string]string
	if a != nil && a.Pool != nil {
		lRows, err := a.Pool.Query(ctx, `
			SELECT COALESCE(code, ''), COALESCE(title, ''), COALESCE(target_url, ''),
			       COALESCE(product_slug, ''), COALESCE(link_type, 'PRODUCT')
			FROM conversations.custom_links ORDER BY created_at DESC
		`)
		if err == nil {
			for lRows.Next() {
				var c, t, tu, ps, lt string
				if lRows.Scan(&c, &t, &tu, &ps, &lt) == nil {
					linkRows = append(linkRows, map[string]string{"code": c, "title": t, "targetUrl": tu, "productSlug": ps, "linkType": lt})
				}
			}
			lRows.Close()
		}
	}

	type tplMeta struct {
		name, status, rej, cta string
	}
	var tplRows []tplMeta
	if a != nil && a.Pool != nil {
		tRows, err := a.Pool.Query(ctx, `
			SELECT COALESCE(name, ''), COALESCE(approval_status, ''), COALESCE(rejection_reason, ''), COALESCE(cta_url, '')
			FROM marketing.templates ORDER BY created_at DESC
		`)
		if err == nil {
			for tRows.Next() {
				var t tplMeta
				if tRows.Scan(&t.name, &t.status, &t.rej, &t.cta) == nil {
					tplRows = append(tplRows, t)
				}
			}
			tRows.Close()
		}
	}

	issues := make([]ecoDetectedIssueDTO, 0)
	seq := 1
	push := func(iss ecoDetectedIssueDTO) {
		iss.ID = fmt.Sprintf("iss_%d", seq)
		seq++
		issues = append(issues, iss)
	}

	allSlugsSet := make(map[string]bool)
	skuMap := make(map[string][]ecosystemCatalogItem)
	for _, it := range catalog.AllItems {
		sl := strings.ToLower(strings.TrimSpace(it.Slug))
		if sl != "" {
			allSlugsSet[sl] = true
			allSlugsSet["cc:product:"+sl] = true
			allSlugsSet["ce53:machine:"+sl] = true
			allSlugsSet["ce53:consumable:"+sl] = true
			allSlugsSet["ce53:product:"+sl] = true
		}
		if it.SKU != nil && strings.TrimSpace(*it.SKU) != "" {
			k := strings.ToUpper(strings.TrimSpace(*it.SKU))
			skuMap[k] = append(skuMap[k], it)
		}
	}

	scanShortlinksForIssuesGo(linkRows, allSlugsSet, push)

	for _, prod := range catalog.ClassicConceptsProducts {
		dispName := cleanDisplayProductNameGo(prod.Name)
		pubURL := firstNonEmptyStr(prod.URL, "https://classicconcepts.in/shop/p/"+prod.Slug)
		admURL := "https://classicconcepts.in/admin/products/" + prod.ID
		skuCode := prod.Slug
		if prod.SKU != nil && strings.TrimSpace(*prod.SKU) != "" {
			skuCode = *prod.SKU
		}
		if !strings.Contains(prod.ShortURL, "ccapl.cc/") {
			push(ecoDetectedIssueDTO{
				Severity:       "WARNING",
				Category:       "SHORTLINKS_AND_CROSS_SITE",
				Site:           "CLASSIC_CONCEPTS",
				Title:          "Product missing ccapl.cc shortlink",
				Detail:         fmt.Sprintf("%s (%s) does not have a registered ccapl.cc shortlink for WhatsApp replies.", dispName, prod.Slug),
				AffectedEntity: dispName,
				SkuOrCode:      skuCode,
				SourceURL:      pubURL,
				AdminEditURL:   admURL,
				AutoFixAction:  "SYNC_SHORTLINKS",
				Suggestion:     "Run 'Auto-Fix & Sync Shortlinks' to generate its 6-char ccapl.cc link.",
			})
		}

		var allImgs []string
		if prod.MainImage != nil && strings.TrimSpace(*prod.MainImage) != "" {
			allImgs = append(allImgs, strings.TrimSpace(*prod.MainImage))
		}
		allImgs = append(allImgs, prod.Images...)
		if len(allImgs) == 0 {
			push(ecoDetectedIssueDTO{
				Severity:       "CRITICAL",
				Category:       "PRODUCT_MEDIA_AND_R2",
				Site:           "CLASSIC_CONCEPTS",
				Title:          "Product has no photos in storage",
				Detail:         fmt.Sprintf("%s has 0 images. Customers on classicconcepts.in cannot see the product.", dispName),
				AffectedEntity: dispName,
				SkuOrCode:      skuCode,
				SourceURL:      pubURL,
				AdminEditURL:   admURL,
				Suggestion:     "Upload product photos to R2 storage in the Product Editor.",
			})
		} else {
			for _, u := range allImgs {
				if !strings.HasPrefix(strings.ToLower(strings.TrimSpace(u)), "https://") {
					push(ecoDetectedIssueDTO{
						Severity:       "WARNING",
						Category:       "PRODUCT_MEDIA_AND_R2",
						Site:           "CLASSIC_CONCEPTS",
						Title:          "Product has relative or non-HTTPS image URL",
						Detail:         fmt.Sprintf(`%s has image URL not served over https:// (%s).`, dispName, u),
						AffectedEntity: dispName,
						SkuOrCode:      skuCode,
						SourceURL:      pubURL,
						TargetURL:      u,
						AdminEditURL:   admURL,
						Suggestion:     "Ensure all product images use full https://media.classicconcepts.in/... URLs.",
					})
					break
				}
			}
		}

		if prod.BasePrice == nil || *prod.BasePrice <= 0 {
			push(ecoDetectedIssueDTO{
				Severity:       "WARNING",
				Category:       "PRICING_AND_SPECS",
				Site:           "CLASSIC_CONCEPTS",
				Title:          "Product has no selling price (Price on Request)",
				Detail:         fmt.Sprintf("%s has no selling price configured.", dispName),
				AffectedEntity: dispName,
				SkuOrCode:      skuCode,
				SourceURL:      pubURL,
				AdminEditURL:   admURL,
				Suggestion:     "Set a verified selling price in the Product Editor if this is a ready-stock model.",
			})
		} else if prod.RegularPrice != nil && *prod.RegularPrice > 0 && *prod.RegularPrice < *prod.BasePrice {
			push(ecoDetectedIssueDTO{
				Severity:       "CRITICAL",
				Category:       "PRICING_AND_SPECS",
				Site:           "CLASSIC_CONCEPTS",
				Title:          "MRP is lower than selling price",
				Detail:         fmt.Sprintf("%s has selling price higher than MRP.", dispName),
				AffectedEntity: dispName,
				SkuOrCode:      skuCode,
				SourceURL:      pubURL,
				AdminEditURL:   admURL,
				Suggestion:     "Update Base/MRP Price and Discount Price so Selling Price <= MRP.",
			})
		}

		if reIssPodiumTxt.MatchString(prod.CategoryName + " " + prod.Name) {
			hasH, hasT := false, false
			for _, d := range prod.Dimensions {
				kLow := strings.ToLower(d.Label + " " + d.Key)
				if strings.Contains(kLow, "height") {
					hasH = true
				}
				if strings.Contains(kLow, "top") || strings.Contains(kLow, "reading") {
					hasT = true
				}
			}
			if !hasH || !hasT {
				push(ecoDetectedIssueDTO{
					Severity:       "WARNING",
					Category:       "PRICING_AND_SPECS",
					Site:           "CLASSIC_CONCEPTS",
					Title:          "Podium missing structured dimensions",
					Detail:         fmt.Sprintf("%s is missing Height or Top Sheet dimension details.", dispName),
					AffectedEntity: dispName,
					SkuOrCode:      skuCode,
					SourceURL:      pubURL,
					AdminEditURL:   admURL,
					Suggestion:     "Add Height and Top Sheet dimensions on the product page.",
				})
			}
		}
	}

	for sku, arr := range skuMap {
		if len(arr) > 1 {
			site := "CLASSIC_CONCEPTS"
			if arr[0].Brand == "CLASSIC_EDGE_53" {
				site = "CLASSIC_EDGE_53"
			}
			push(ecoDetectedIssueDTO{
				Severity:       "WARNING",
				Category:       "PRICING_AND_SPECS",
				Site:           site,
				Title:          fmt.Sprintf(`Duplicate SKU "%s" shared by %d items`, sku, len(arr)),
				Detail:         fmt.Sprintf(`SKU "%s" is assigned to %d catalog items.`, sku, len(arr)),
				AffectedEntity: sku,
				SkuOrCode:      sku,
				SourceURL:      arr[0].URL,
				Suggestion:     "Assign a unique SKU code to each distinct product.",
			})
		}
	}

	for _, ce := range catalog.ClassicEdgeItems {
		dispName := cleanDisplayProductNameGo(ce.Name)
		pubURL := firstNonEmptyStr(ce.URL, "https://classicedge.in/machines/"+ce.Slug)
		skuCode := ce.Slug
		if ce.SKU != nil && *ce.SKU != "" {
			skuCode = *ce.SKU
		}
		if !strings.Contains(ce.ShortURL, "ccapl.cc/") {
			push(ecoDetectedIssueDTO{
				Severity:       "WARNING",
				Category:       "SHORTLINKS_AND_CROSS_SITE",
				Site:           "CLASSIC_EDGE_53",
				Title:          "Classic Edge 53 item missing ccapl.cc shortlink",
				Detail:         fmt.Sprintf("%s (%s) does not have a registered ccapl.cc shortlink.", dispName, ce.ItemType),
				AffectedEntity: dispName,
				SkuOrCode:      skuCode,
				SourceURL:      pubURL,
				AutoFixAction:  "SYNC_SHORTLINKS",
				Suggestion:     "Run 'Auto-Fix & Sync Shortlinks' to generate its ccapl.cc shortlink.",
			})
		}
		if ce.ItemType == "MACHINE" && (ce.MainImage == nil || *ce.MainImage == "") && len(ce.Images) == 0 {
			push(ecoDetectedIssueDTO{
				Severity:       "WARNING",
				Category:       "PRODUCT_MEDIA_AND_R2",
				Site:           "CLASSIC_EDGE_53",
				Title:          "Machine missing primary photo",
				Detail:         fmt.Sprintf(`Classic Edge 53 machine "%s" has no image URL configured.`, dispName),
				AffectedEntity: dispName,
				SkuOrCode:      skuCode,
				SourceURL:      pubURL,
				Suggestion:     "Add a machine image URL in the Classic Edge 53 catalog.",
			})
		}
	}

	for _, t := range tplRows {
		if t.status == "REJECTED" || t.status == "PAUSED" {
			sev := "INFO"
			if t.status == "REJECTED" {
				sev = "WARNING"
			}
			push(ecoDetectedIssueDTO{
				Severity:       sev,
				Category:       "TEMPLATES_AND_CONTENT",
				Site:           "WHATSAPP_HUB",
				Title:          fmt.Sprintf(`WhatsApp Template "%s" is %s`, t.name, t.status),
				Detail:         fmt.Sprintf(`Template "%s" has status=%s.`, t.name, t.status),
				AffectedEntity: t.name,
				SourceURL:      "/dashboard/templates",
				Suggestion:     "Review template wording or variables in Templates & Button Flows.",
			})
		}
		if t.cta != "" && reIssLocalhost.MatchString(t.cta) {
			push(ecoDetectedIssueDTO{
				Severity:       "CRITICAL",
				Category:       "TEMPLATES_AND_CONTENT",
				Site:           "WHATSAPP_HUB",
				Title:          fmt.Sprintf(`Template "%s" button URL points to localhost`, t.name),
				Detail:         fmt.Sprintf(`Template "%s" has cta_url="%s".`, t.name, t.cta),
				AffectedEntity: t.name,
				SourceURL:      "/dashboard/templates",
				TargetURL:      t.cta,
				Suggestion:     "Update the template button URL to use https://classicconcepts.in or https://ccapl.cc.",
			})
		}
	}

	recentLogsCnt := 0
	errTurns := 0
	if a != nil && a.Pool != nil {
		logRows, lErr := a.Pool.Query(ctx, `
			SELECT COALESCE(outcome_source, '')
			FROM billing_ops.ai_trace_logs
			ORDER BY timestamp_utc DESC
			LIMIT 120
		`)
		if lErr == nil {
			for logRows.Next() {
				var oSrc string
				if logRows.Scan(&oSrc) == nil {
					recentLogsCnt++
					if oSrc == "ERROR" {
						errTurns++
					}
				}
			}
			logRows.Close()
		}
	}
	if errTurns > 0 {
		push(ecoDetectedIssueDTO{
			Severity:       "WARNING",
			Category:       "AI_LOGS_AND_BRIDGES",
			Site:           "WHATSAPP_HUB",
			Title:          fmt.Sprintf("%d recent AI turn(s) recorded ERROR in ai.logs", errTurns),
			Detail:         fmt.Sprintf("Found %d error trace(s) in the last %d AI log entries.", errTurns, recentLogsCnt),
			AffectedEntity: "ai.logs",
			SourceURL:      "/dashboard/ai-logs",
			Suggestion:     "Inspect AI Logs (ai.logs) filtered by Outcome = ERROR.",
		})
	}

	nowUTC := time.Now().UTC()
	workersList := make([]map[string]any, 0)
	var pendingCnt, processingCnt, stuckCnt, failedCnt, completedCnt int64
	recentFailedJobs := make([]map[string]any, 0)
	var totalFailed24h, err131049Cnt, err131053Cnt int64

	if a != nil && a.Pool != nil {
		wRows, wErr := a.Pool.Query(ctx, `
			SELECT worker_name, COALESCE(status, 'UNKNOWN'), COALESCE(last_beat_at, ''), COALESCE(processed_count, 0)
			FROM queue_jobs.worker_heartbeats
			ORDER BY last_beat_at DESC
		`)
		if wErr == nil {
			for wRows.Next() {
				var wName, wStatus, wBeat string
				var wProc int64
				if wRows.Scan(&wName, &wStatus, &wBeat, &wProc) == nil {
					var ageSec int64 = 999999
					isStale := true
					if dt, err := parseISOAny(strings.TrimSpace(wBeat)); err == nil {
						ageSec = int64(math.Max(0, nowUTC.Sub(dt).Seconds()))
						isStale = ageSec > 120
					}
					workersList = append(workersList, map[string]any{
						"workerName":     wName,
						"status":         wStatus,
						"lastBeatAt":     wBeat,
						"ageSeconds":     ageSec,
						"isStale":        isStale,
						"processedCount": wProc,
					})
					if isStale {
						push(ecoDetectedIssueDTO{
							Severity:       "CRITICAL",
							Category:       "AI_LOGS_AND_BRIDGES",
							Site:           "WHATSAPP_HUB",
							Title:          "Background worker heartbeat is overdue",
							Detail:         fmt.Sprintf(`Worker "%s" last pulsed %d seconds ago (status: %s). Auto-replies and queued webhooks may be paused.`, wName, ageSec, wStatus),
							AffectedEntity: wName,
							Suggestion:     "Check `pm2 status` and `pm2 logs ccwhatsapp-worker` on the server, then run Recover Stuck Jobs if needed.",
						})
					}
				}
			}
			wRows.Close()
		}

		qRows, qErr := a.Pool.Query(ctx, `
			SELECT COALESCE(status, 'PENDING'), COUNT(*)
			FROM queue_jobs.jobs
			GROUP BY status
		`)
		if qErr == nil {
			for qRows.Next() {
				var st string
				var cnt int64
				if qRows.Scan(&st, &cnt) == nil {
					switch strings.ToUpper(strings.TrimSpace(st)) {
					case "PENDING":
						pendingCnt += cnt
					case "PROCESSING":
						processingCnt += cnt
					case "FAILED":
						failedCnt += cnt
					case "COMPLETED":
						completedCnt += cnt
					}
				}
			}
			qRows.Close()
		}

		staleCutoffISO := nowUTC.Add(-90 * time.Second).Format(pgQueueISOLayout)
		_ = a.Pool.QueryRow(ctx, `
			SELECT COUNT(*)
			FROM queue_jobs.jobs
			WHERE status = 'PROCESSING' AND COALESCE(NULLIF(processed_at, ''), created_at) < $1
		`, staleCutoffISO).Scan(&stuckCnt)

		if stuckCnt > 0 {
			push(ecoDetectedIssueDTO{
				Severity:       "CRITICAL",
				Category:       "AI_LOGS_AND_BRIDGES",
				Site:           "WHATSAPP_HUB",
				Title:          fmt.Sprintf("%d background job(s) are stuck in PROCESSING", stuckCnt),
				Detail:         fmt.Sprintf("Found %d queue job(s) that have remained in PROCESSING for over 90 seconds.", stuckCnt),
				AffectedEntity: "queue_jobs.jobs",
				AutoFixAction:  "RECOVER_STUCK_JOBS",
				Suggestion:     "Click Auto-Fix or 'Recover Stuck Jobs' to put them back in the pending queue immediately.",
			})
		}

		if failedCnt > 0 {
			push(ecoDetectedIssueDTO{
				Severity:       "WARNING",
				Category:       "AI_LOGS_AND_BRIDGES",
				Site:           "WHATSAPP_HUB",
				Title:          fmt.Sprintf("%d background job(s) ended in FAILED state", failedCnt),
				Detail:         fmt.Sprintf("There are %d failed jobs waiting in queue_jobs.jobs.", failedCnt),
				AffectedEntity: "queue_jobs.jobs",
				AutoFixAction:  "RETRY_FAILED_JOBS",
				Suggestion:     "Inspect the error messages below and click 'Retry Failed Jobs' once resolved.",
			})
		}

		fRows, fErr := a.Pool.Query(ctx, `
			SELECT id, COALESCE(queue_name, ''), COALESCE(status, ''), COALESCE(attempts, 0),
			       COALESCE(error_text, ''), COALESCE(created_at, ''), COALESCE(processed_at, '')
			FROM queue_jobs.jobs
			WHERE status = 'FAILED'
			   OR (status = 'PROCESSING' AND COALESCE(NULLIF(processed_at, ''), created_at) < $1)
			ORDER BY created_at DESC
			LIMIT 10
		`, staleCutoffISO)
		if fErr == nil {
			for fRows.Next() {
				var jid, qn, st, errTxt, crAt, prAt string
				var att int64
				if fRows.Scan(&jid, &qn, &st, &att, &errTxt, &crAt, &prAt) == nil {
					recentFailedJobs = append(recentFailedJobs, map[string]any{
						"id":          jid,
						"queueName":   qn,
						"status":      st,
						"attempts":    att,
						"errorText":   errTxt,
						"createdAt":   crAt,
						"processedAt": prAt,
					})
				}
			}
			fRows.Close()
		}

		since24hISO := nowUTC.Add(-24 * time.Hour).Format(pgQueueISOLayout)
		_ = a.Pool.QueryRow(ctx, `
			SELECT COUNT(*),
			       COALESCE(SUM(CASE WHEN COALESCE(metadata_json, '') LIKE '%131049%' THEN 1 ELSE 0 END), 0),
			       COALESCE(SUM(CASE WHEN COALESCE(metadata_json, '') LIKE '%131053%' THEN 1 ELSE 0 END), 0)
			FROM conversations.messages
			WHERE direction = 'OUTBOUND' AND delivery_status = 'FAILED' AND created_at >= $1
		`, since24hISO).Scan(&totalFailed24h, &err131049Cnt, &err131053Cnt)

		if err131049Cnt > 0 {
			push(ecoDetectedIssueDTO{
				Severity:       "WARNING",
				Category:       "TEMPLATES_AND_CONTENT",
				Site:           "WHATSAPP_HUB",
				Title:          fmt.Sprintf("%d outbound Marketing template(s) blocked by Meta cap (131049) in last 24h", err131049Cnt),
				Detail:         "Meta blocked one or more Marketing templates because the customer received recent promotional messages.",
				AffectedEntity: "Meta Error 131049",
				SourceURL:      "/dashboard/templates",
				Suggestion:     "Switch routine order and follow-up messages to approved Utility templates or click 'Send Utility Template' on failed inbox bubbles.",
			})
		}

		if err131053Cnt > 0 {
			push(ecoDetectedIssueDTO{
				Severity:       "WARNING",
				Category:       "PRODUCT_MEDIA_AND_R2",
				Site:           "WHATSAPP_HUB",
				Title:          fmt.Sprintf("%d media message(s) rejected by Meta format check (131053) in last 24h", err131053Cnt),
				Detail:         "Meta rejected an unsupported photo, audio, or video codec. Automatic Document fallback now catches this during live portal sends.",
				AffectedEntity: "Meta Error 131053",
				Suggestion:     "Use 'Resend as Document' inside the chat if an older failed media message needs to be resent.",
			})
		}
	}

	systemHealth := map[string]any{
		"workers": workersList,
		"queueCounts": map[string]any{
			"pending":         pendingCnt,
			"processing":      processingCnt,
			"stuckProcessing": stuckCnt,
			"failed":          failedCnt,
			"completed":       completedCnt,
		},
		"recentFailedJobs": recentFailedJobs,
		"metaErrors24h": map[string]any{
			"totalFailed": totalFailed24h,
			"code131049":  err131049Cnt,
			"code131053":  err131053Cnt,
		},
	}

	sevRank := map[string]int{"CRITICAL": 0, "WARNING": 1, "INFO": 2}
	sort.Slice(issues, func(i, j int) bool { return sevRank[issues[i].Severity] < sevRank[issues[j].Severity] })

	critCnt, warnCnt, infoCnt := 0, 0, 0
	for _, iss := range issues {
		switch iss.Severity {
		case "CRITICAL":
			critCnt++
		case "WARNING":
			warnCnt++
		default:
			infoCnt++
		}
	}
	scoreF := 100.0 - float64(critCnt)*8.0 - float64(warnCnt)*1.5 - float64(infoCnt)*0.25
	healthScore := int(math.Round(scoreF))
	if healthScore < 0 {
		healthScore = 0
	} else if healthScore > 100 {
		healthScore = 100
	}

	mkSite := func(site, label, domain string, scanned int, online bool) map[string]any {
		c, w, n := 0, 0, 0
		for _, iss := range issues {
			if iss.Site == site {
				switch iss.Severity {
				case "CRITICAL":
					c++
				case "WARNING":
					w++
				default:
					n++
				}
			}
		}
		note := "All checks healthy"
		if c > 0 {
			note = fmt.Sprintf("%d critical issue(s) need attention", c)
		} else if w > 0 {
			note = fmt.Sprintf("%d warning(s) detected", w)
		}
		return map[string]any{
			"site":              site,
			"label":             label,
			"publicDomain":      domain,
			"online":            online,
			"totalItemsScanned": scanned,
			"criticalCount":     c,
			"warningCount":      w,
			"infoCount":         n,
			"statusNote":        note,
		}
	}

	siteSummaries := []map[string]any{
		mkSite("CLASSIC_CONCEPTS", "Classic Concepts Main Site", "classicconcepts.in", len(catalog.ClassicConceptsProducts), len(catalog.ClassicConceptsProducts) > 0),
		mkSite("CLASSIC_EDGE_53", "Classic Edge 53 Machines & Tools", "classicedge.in", len(catalog.ClassicEdgeItems), len(catalog.ClassicEdgeItems) > 0),
		mkSite("SHORTLINK_ROUTER", "Shortlink & Cross-Site Router", "ccapl.cc", len(linkRows), true),
		mkSite("WHATSAPP_HUB", "WhatsApp Hub & ACRIO Concierge", "chat.ccapl.cc", len(tplRows)+recentLogsCnt, true),
	}

	var acrioAnalysis *string
	var acrioModel *string
	if cleanPrompt := strings.TrimSpace(askPrompt); cleanPrompt != "" {
		apiKey, _ := resolveSharedAnthropicAPIKeyPG(ctx, a, "admin")
		if apiKey != "" {
			lim := len(issues)
			if lim > 60 {
				lim = 60
			}
			var digest []string
			for idx, iss := range issues[:lim] {
				digest = append(digest, fmt.Sprintf("%d. [%s | %s | %s] %s - %s (Entity: %s)", idx+1, iss.Severity, iss.Site, iss.Category, iss.Title, iss.Detail, iss.AffectedEntity))
			}
			digestTxt := strings.Join(digest, "\n")
			if digestTxt == "" {
				digestTxt = "None"
			}
			aiRes := callClaudeHaikuMessagesGo(ctx, claudeCallParams{
				APIKey:    apiKey,
				Effort:    "medium",
				MaxTokens: 2500,
				TimeoutMs: 22000,
				System:    "You are ACRIO Issues Identifier (Dev Mode) for Classic Concepts (classicconcepts.in), Classic Edge 53 (classicedge.in), WhatsApp Hub (chat.ccapl.cc), and ccapl.cc. Write direct everyday English with zero em-dashes and zero double-hyphens.",
				Messages: []claudeMessageInput{
					{
						Role: "user",
						Content: fmt.Sprintf("Live Ecosystem Audit Summary:\nHealth Score: %d/100\nClassic Concepts Products: %d\nClassic Edge 53 Items: %d\nShortlinks: %d\nTotal Issues: %d (Critical: %d, Warning: %d, Info: %d)\n\nIssues:\n%s\n\nDeveloper Question:\n%s",
							healthScore, len(catalog.ClassicConceptsProducts), len(catalog.ClassicEdgeItems), len(linkRows), len(issues), critCnt, warnCnt, infoCnt, digestTxt, cleanPrompt),
					},
				},
			})
			if aiRes.Ok && aiRes.Text != "" {
				txt := formatWhatsAppOutboundTextGo(aiRes.Text)
				m := lockedClaudeModel
				acrioAnalysis = &txt
				acrioModel = &m
				recordAndBroadcastAiLogPG(ctx, a, aiTraceLogEntry{
					Website:                   "WHATSAPP_HUB",
					WebsiteLabel:              "Classic Concepts WhatsApp Hub",
					Feature:                   "ACRIO Dev Issues Identifier",
					Actor:                     firstNonEmptyStr(actorName, "DEV"),
					Question:                  cleanPrompt,
					Model:                     lockedClaudeModel,
					Effort:                    "medium",
					OutcomeSource:             "LIVE_AI",
					ResponseCacheStatus:       "BYPASS",
					CatalogCacheStatus:        firstNonEmptyStr(catalog.CCCacheTier, "HIT"),
					ProductLookupTriggered:    true,
					ProductLookupQuery:        cleanPrompt,
					ProductLookupTotalScanned: int64(len(catalog.AllItems)),
					Response:                  txt,
					DurationMs:                time.Since(started).Milliseconds(),
					TokenUsage:                aiRes.Usage,
				})
			}
		}
	}

	nowUTC = time.Now().UTC()
	return map[string]any{
		"scannedAtIso": nowUTC.Format("2006-01-02T15:04:05.000Z"),
		"scannedAtIst": nowUTC.In(taskIstZone).Format("02/01/2006, 3:04:05 pm") + " IST",
		"durationMs":   time.Since(started).Milliseconds(),
		"healthScore":  healthScore,
		"totals": map[string]any{
			"totalIssues":             len(issues),
			"critical":                critCnt,
			"warning":                 warnCnt,
			"info":                    infoCnt,
			"classicConceptsProducts": len(catalog.ClassicConceptsProducts),
			"classicEdgeItems":        len(catalog.ClassicEdgeItems),
			"shortLinksCount":         len(linkRows),
			"templatesCount":          len(tplRows),
			"recentAiLogsScanned":     recentLogsCnt,
		},
		"siteSummaries": siteSummaries,
		"issues":        issues,
		"systemHealth":  systemHealth,
		"acrioAnalysis": acrioAnalysis,
		"acrioModel":    acrioModel,
	}
}

func executeAcrioEcosystemAutoFixPG(ctx context.Context, a *runtime.App, fixType, actorName string) (ok bool, fixedCnt int, message string) {
	if fixType == "RETRY_FAILED_JOBS" && a != nil && a.Pool != nil {
		nowISO := time.Now().UTC().Format(pgQueueISOLayout)
		tag, err := a.Pool.Exec(ctx, `
			UPDATE queue_jobs.jobs
			SET status = 'PENDING', attempts = 0, run_after = $1, error_text = NULL
			WHERE status = 'FAILED'
		`, nowISO)
		if err != nil {
			return false, 0, "Could not reset failed jobs right now."
		}
		if a.Hub != nil {
			a.Hub.Emit("queue:updated", map[string]any{"reason": "queue_wake"})
		}
		cnt := int(tag.RowsAffected())
		return true, cnt, fmt.Sprintf("Re-queued %d failed background job(s) and signaled the worker to process them.", cnt)
	}

	if fixType == "RECOVER_STUCK_JOBS" && a != nil && a.Pool != nil {
		nowUTC := time.Now().UTC()
		nowISO := nowUTC.Format(pgQueueISOLayout)
		staleCutoffISO := nowUTC.Add(-90 * time.Second).Format(pgQueueISOLayout)
		tag, err := a.Pool.Exec(ctx, `
			UPDATE queue_jobs.jobs
			SET status = 'PENDING', run_after = $1, processed_at = NULL
			WHERE status = 'PROCESSING' AND COALESCE(NULLIF(processed_at, ''), created_at) < $2
		`, nowISO, staleCutoffISO)
		if err != nil {
			return false, 0, "Could not recover stuck jobs right now."
		}
		if a.Hub != nil {
			a.Hub.Emit("queue:updated", map[string]any{"reason": "queue_wake"})
		}
		cnt := int(tag.RowsAffected())
		return true, cnt, fmt.Sprintf("Recovered %d stalled PROCESSING job(s) and woke the background worker.", cnt)
	}

	if fixType == "REFRESH_CATALOG_CACHE" {
		catalogCacheMu.Lock()
		catalogCCExpires = time.Time{}
		catalogCEExpires = time.Time{}
		catalogCacheMu.Unlock()
		fresh := getCachedEcosystemCatalogGo(ctx, a)
		return true, len(fresh.AllItems), fmt.Sprintf("Invalidated L1/L2/L3 catalog caches and reloaded %d Classic Concepts products + %d Classic Edge 53 items.", len(fresh.ClassicConceptsProducts), len(fresh.ClassicEdgeItems))
	}

	if fixType == "SYNC_SHORTLINKS" && a != nil && a.Pool != nil {
		catalogCacheMu.Lock()
		catalogCCExpires = time.Time{}
		catalogCEExpires = time.Time{}
		catalogCacheMu.Unlock()
		catalog := getCachedEcosystemCatalogGo(ctx, a)

		type exLink struct {
			id, code, targetURL, prodSlug string
		}
		var rows []exLink
		lRows, err := a.Pool.Query(ctx, `SELECT id, COALESCE(code, ''), COALESCE(target_url, ''), COALESCE(product_slug, '') FROM conversations.custom_links`)
		if err == nil {
			for lRows.Next() {
				var r exLink
				if lRows.Scan(&r.id, &r.code, &r.targetURL, &r.prodSlug) == nil {
					rows = append(rows, r)
				}
			}
			lRows.Close()
		}

		nowISO := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
		existingBySlug := map[string]bool{}
		existingCodes := map[string]bool{}
		for _, r := range rows {
			if r.prodSlug != "" {
				existingBySlug[strings.ToLower(r.prodSlug)] = true
			}
			if r.code != "" {
				existingCodes[strings.ToLower(r.code)] = true
			}
			repaired := strings.TrimSpace(r.targetURL)
			if reIssLocalhost.MatchString(repaired) {
				isCe := strings.HasPrefix(r.prodSlug, "ce53:") || reIssCeDomainHint.MatchString(repaired)
				pathPart := reIssHostPrefix.ReplaceAllString(repaired, "")
				if !strings.HasPrefix(pathPart, "/") {
					pathPart = "/" + pathPart
				}
				dom := "https://classicconcepts.in"
				if isCe {
					dom = "https://classicedge.in"
				}
				repaired = dom + pathPart
			}
			if strings.HasPrefix(repaired, "http://") {
				repaired = "https://" + strings.TrimPrefix(repaired, "http://")
			}
			if repaired != r.targetURL {
				_, _ = a.Pool.Exec(ctx, `UPDATE conversations.custom_links SET target_url = $1 WHERE id = $2`, repaired, r.id)
				fixedCnt++
			}
		}

		for _, item := range catalog.AllItems {
			prefSlug := "cc:product:" + item.Slug
			if item.Brand == "CLASSIC_EDGE_53" {
				prefSlug = fmt.Sprintf("ce53:%s:%s", strings.ToLower(item.ItemType), item.Slug)
			}
			if existingBySlug[strings.ToLower(prefSlug)] || existingBySlug[strings.ToLower(item.Slug)] {
				continue
			}
			code := item.ShortCode
			if code == "" || existingCodes[strings.ToLower(code)] {
				sum := sha256.Sum256([]byte(prefSlug))
				code = base64.RawURLEncoding.EncodeToString(sum[:])[:6]
			}
			existingCodes[strings.ToLower(code)] = true
			existingBySlug[strings.ToLower(prefSlug)] = true
			target := item.URL
			if target == "" {
				if item.Brand == "CLASSIC_EDGE_53" {
					target = "https://classicedge.in/machines/" + item.Slug
				} else {
					target = "https://classicconcepts.in/shop/p/" + item.Slug
				}
			}
			_, _ = a.Pool.Exec(ctx, `
				INSERT INTO conversations.custom_links (
					id, code, title, target_url, link_type, product_slug, utm_campaign,
					created_by_name, clicks_count, created_at
				) VALUES ($1, $2, $3, $4, 'PRODUCT', $5, 'acrio_auto_sync', $6, 0, $7)
				ON CONFLICT DO NOTHING
			`, randomHexID("lnk_", 4), code, cleanDisplayProductNameGo(item.Name), target, prefSlug, firstNonEmptyStr(actorName, "DEV"), nowISO)
			fixedCnt++
		}
		invalidateShortLinkCache(a, ctx)
		invalidateCustomLinksCachePG(a)
		return true, fixedCnt, fmt.Sprintf("Synchronized and repaired %d shortlinks and cross-site product URLs across Classic Concepts, Classic Edge 53, and ccapl.cc.", fixedCnt)
	}

	return false, 0, "Unknown auto-fix action."
}

func HandleDevIssuesIdentifierGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user := a.CurrentUser(ctx, r, false)
	if user == nil || user.Status != "ACTIVE" || !auth.IsDevRole(user.Role) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "DEV access is required to run Issues Identifier.",
		})
		return
	}

	forceFresh := r.URL.Query().Get("fresh") == "1"
	report := runAcrioEcosystemIssuesIdentifierPG(ctx, a, "", forceFresh, user.Name)
	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":     true,
		"report": report,
	})
}

func HandleDevIssuesIdentifierPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user := a.CurrentUser(ctx, r, false)
	if user == nil || user.Status != "ACTIVE" || !auth.IsDevRole(user.Role) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "DEV access is required.",
		})
		return
	}

	rawBytes, _ := runtime.ReadLimitedBody(r, 1<<20)
	var body map[string]any
	_ = json.Unmarshal(rawBytes, &body)
	if body == nil {
		body = map[string]any{}
	}

	action := strings.TrimSpace(jdCleanStr(body["action"], 60))
	switch action {
	case "auto_fix":
		fixType := "SYNC_SHORTLINKS"
		switch jdCleanStr(body["fixType"], 60) {
		case "REFRESH_CATALOG_CACHE":
			fixType = "REFRESH_CATALOG_CACHE"
		case "RETRY_FAILED_JOBS":
			fixType = "RETRY_FAILED_JOBS"
		case "RECOVER_STUCK_JOBS":
			fixType = "RECOVER_STUCK_JOBS"
		}
		ok, fixedCnt, msg := executeAcrioEcosystemAutoFixPG(ctx, a, fixType, user.Name)
		report := runAcrioEcosystemIssuesIdentifierPG(ctx, a, "", true, user.Name)
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":         ok,
			"message":    msg,
			"fixedCount": fixedCnt,
			"report":     report,
		})

	case "ask_acrio":
		prompt := strings.TrimSpace(jdCleanStr(body["prompt"], 2000))
		if prompt == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "Please enter a question or audit prompt for ACRIO.",
			})
			return
		}
		forceFresh := body["forceFresh"] == true
		report := runAcrioEcosystemIssuesIdentifierPG(ctx, a, prompt, forceFresh, user.Name)
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":     true,
			"report": report,
		})

	default:
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Invalid action.",
		})
	}
}
