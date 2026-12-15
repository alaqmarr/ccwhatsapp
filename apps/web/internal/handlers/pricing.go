package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

func clientUnitRateForCategoryGo(category string, mktRate, otherRate, freeRate float64) float64 {
	upper := strings.ToUpper(strings.TrimSpace(category))
	if upper == "MARKETING" {
		return mktRate
	}
	if upper == "SERVICE" || upper == "FREE_CHAT" || upper == "AI_AND_FREE_REQUESTS" {
		return freeRate
	}
	return otherRate
}

func computeClientMonthlyPlanTotalsGo(usageBilledInr, platformFeeInr, minBillInr float64) (usageR, feeR, adjR, totalR float64) {
	usageR = roundToDigits(usageBilledInr, 2)
	feeR = roundToDigits(platformFeeInr, 2)
	minR := roundToDigits(minBillInr, 2)
	basePlus := roundToDigits(feeR+usageR, 2)
	adj := minR - basePlus
	if adj < 0 {
		adj = 0
	}
	adjR = roundToDigits(adj, 2)
	totalR = roundToDigits(basePlus+adjR, 2)
	return usageR, feeR, adjR, totalR
}

func loadPricingPayloadPG(ctx context.Context, a *runtime.App, user *auth.AuthenticatedUser, requestedScope string) map[string]any {
	isDevScope := auth.IsDevRole(user.Role) && requestedScope == "dev"

	clientMkt := 1.25
	clientOther := 0.45
	clientFree := 0.25
	monthlyFee := 5500.0
	monthlyMin := 6750.0
	metaMkt := 0.8631
	metaUtil := 0.115
	metaAuth := 0.115
	metaServ := 0.0
	gstPct := 18.0
	usdToInr := 93.4

	if a != nil && a.Pool != nil {
		var cM, cO, cF, mFee, mMin, mM, mU, mA, mS, gPct, fx *float64
		_ = a.Pool.QueryRow(ctx, `
			SELECT client_marketing_rate_inr, client_other_rate_inr, client_free_request_rate_inr,
			       monthly_platform_fee_inr, monthly_minimum_bill_inr,
			       actual_meta_marketing_rate_inr, actual_meta_utility_rate_inr,
			       actual_meta_auth_rate_inr, actual_meta_service_rate_inr,
			       gst_rate_pct, usd_to_inr_rate
			FROM billing_ops.pricing_config
			WHERE id = 'default'
			LIMIT 1
		`).Scan(&cM, &cO, &cF, &mFee, &mMin, &mM, &mU, &mA, &mS, &gPct, &fx)
		if cM != nil {
			clientMkt = *cM
		}
		if cO != nil {
			clientOther = *cO
		}
		if cF != nil {
			clientFree = *cF
		}
		if mFee != nil {
			monthlyFee = *mFee
		}
		if mMin != nil {
			monthlyMin = *mMin
		}
		if mM != nil {
			metaMkt = *mM
		}
		if mU != nil {
			metaUtil = *mU
		}
		if mA != nil {
			metaAuth = *mA
		}
		if mS != nil {
			metaServ = *mS
		}
		if gPct != nil {
			gstPct = *gPct
		}
		if fx != nil {
			usdToInr = *fx
		}
	}

	type catSummary struct {
		category    string
		cnt         int64
		liveCnt     int64
		clientTotal float64
	}
	var catRows []catSummary
	var recentRows []map[string]any
	var liveMsgCnt, sandboxMsgCnt int64
	var liveClientBilled, sandboxClientBilled float64

	if a != nil && a.Pool != nil {
		rows, err := a.Pool.Query(ctx, `
			SELECT category,
			       COUNT(*),
			       SUM(CASE WHEN COALESCE(delivery_mode, 'LIVE_META_CLOUD') = 'LIVE_META_CLOUD' THEN 1 ELSE 0 END),
			       COALESCE(SUM(client_unit_rate_inr), 0)
			FROM billing_ops.message_billing_ledger
			GROUP BY category
		`)
		if err == nil {
			for rows.Next() {
				var cs catSummary
				if rows.Scan(&cs.category, &cs.cnt, &cs.liveCnt, &cs.clientTotal) == nil {
					catRows = append(catRows, cs)
				}
			}
			rows.Close()
		}

		mRows, err := a.Pool.Query(ctx, `
			SELECT COALESCE(delivery_mode, 'LIVE_META_CLOUD'), COUNT(*), COALESCE(SUM(client_unit_rate_inr), 0)
			FROM billing_ops.message_billing_ledger
			GROUP BY COALESCE(delivery_mode, 'LIVE_META_CLOUD')
		`)
		if err == nil {
			for mRows.Next() {
				var mode string
				var cnt int64
				var bSum float64
				if mRows.Scan(&mode, &cnt, &bSum) == nil {
					if mode == "LIVE_META_CLOUD" {
						liveMsgCnt += cnt
						liveClientBilled += bSum
					} else {
						sandboxMsgCnt += cnt
						sandboxClientBilled += bSum
					}
				}
			}
			mRows.Close()
		}

		rRows, err := a.Pool.Query(ctx, `
			SELECT id, customer_phone, category, client_unit_rate_inr, COALESCE(delivery_mode, 'LIVE_META_CLOUD'), staff_name, billed_at
			FROM billing_ops.message_billing_ledger
			ORDER BY billed_at DESC
			LIMIT 25
		`)
		if err == nil {
			gstMult := 1.0 + gstPct/100.0
			for rRows.Next() {
				var id, phone, cat, dMode, staff, billedAt string
				var cRate float64
				if rRows.Scan(&id, &phone, &cat, &cRate, &dMode, &staff, &billedAt) == nil {
					item := map[string]any{
						"id":                id,
						"customerPhone":     phone,
						"category":          cat,
						"clientUnitRateInr": cRate,
						"staffName":         staff,
						"billedAt":          billedAt,
					}
					if isDevScope {
						unitMeta := 0.0
						if dMode == "LIVE_META_CLOUD" {
							switch strings.ToUpper(cat) {
							case "MARKETING":
								unitMeta = metaMkt
							case "AUTHENTICATION":
								unitMeta = metaAuth
							case "ACRIO", "SERVICE":
								unitMeta = metaServ
							default:
								unitMeta = metaUtil
							}
						}
						withGst := roundToDigits(unitMeta*gstMult, 4)
						item["deliveryMode"] = dMode
						item["actualMetaUnitCostInr"] = unitMeta
						item["actualMetaUnitWithGstInr"] = withGst
						item["marginInr"] = roundToDigits(cRate-withGst, 4)
					}
					recentRows = append(recentRows, item)
				}
			}
			rRows.Close()
		}
	}
	if recentRows == nil {
		recentRows = []map[string]any{}
	}

	aiLogsSummary := readAiTraceLogsForAnalyticsPG(ctx, a, "", 5000)

	if !isDevScope {
		byCategory := make([]map[string]any, 0, len(catRows)+1)
		var totalMsgs int64
		usageSum := 0.0
		for _, cr := range catRows {
			billedR := roundToDigits(cr.clientTotal, 2)
			byCategory = append(byCategory, map[string]any{
				"category":       cr.category,
				"messageCount":   cr.cnt,
				"unitRateInr":    clientUnitRateForCategoryGo(cr.category, clientMkt, clientOther, clientFree),
				"totalBilledInr": billedR,
			})
			totalMsgs += cr.cnt
			usageSum += billedR
		}
		aiCnt := aiLogsSummary.TotalRequestCount
		if aiCnt < int64(len(aiLogsSummary.Entries)) {
			aiCnt = int64(len(aiLogsSummary.Entries))
		}
		if aiCnt > 0 && clientFree > 0 {
			aiBilled := roundToDigits(float64(aiCnt)*clientFree, 2)
			byCategory = append(byCategory, map[string]any{
				"category":       "AI_AND_FREE_REQUESTS",
				"messageCount":   aiCnt,
				"unitRateInr":    clientFree,
				"totalBilledInr": aiBilled,
			})
			totalMsgs += aiCnt
			usageSum += aiBilled
		}
		usageR, feeR, adjR, totalR := computeClientMonthlyPlanTotalsGo(usageSum, monthlyFee, monthlyMin)
		return map[string]any{
			"ok":          true,
			"viewMode":    "client_set_pricing",
			"viewerIsDev": auth.IsDevRole(user.Role),
			"currency":    "INR",
			"rates": map[string]any{
				"marketingRateInr":      clientMkt,
				"otherMessagesRateInr":  clientOther,
				"freeRequestRateInr":    clientFree,
				"monthlyPlatformFeeInr": feeR,
				"monthlyMinimumBillInr": roundToDigits(monthlyMin, 2),
			},
			"totals": map[string]any{
				"totalMessages":         totalMsgs,
				"usageBilledInr":        usageR,
				"monthlyPlatformFeeInr": feeR,
				"minimumAdjustmentInr":  adjR,
				"totalBilledInr":        totalR,
			},
			"byCategory":    byCategory,
			"recentEntries": recentRows,
		}
	}

	aiCosts := computeClaudeAiCostBreakdownGo(aiLogsSummary.Entries, usdToInr, gstPct)
	liveAnth := fetchLiveAnthropicActualCostsSnapshotGo(ctx, a, "", "", usdToInr, gstPct)

	waAiBase := aiCosts.WhatsappHub.BaseInr
	waAiGst := aiCosts.WhatsappHub.GstInr
	waAiWithGst := aiCosts.WhatsappHub.TotalWithGstInr
	if waAiWithGst == 0 && liveAnth != nil && liveAnth.Configured {
		waAiBase = roundToDigits(liveAnth.ClientKeyUsd*usdToInr, 2)
		waAiGst = roundToDigits(waAiBase*(gstPct/100.0), 2)
		waAiWithGst = roundToDigits(waAiBase+waAiGst, 2)
	}
	voiceBase := aiCosts.VoiceStt.BaseInr
	voiceGst := aiCosts.VoiceStt.GstInr
	voiceWithGst := aiCosts.VoiceStt.TotalWithGstInr
	haikuBase := maxFloat(0, roundToDigits(waAiBase-voiceBase, 2))
	haikuGst := maxFloat(0, roundToDigits(waAiGst-voiceGst, 2))
	haikuWithGst := maxFloat(0, roundToDigits(waAiWithGst-voiceWithGst, 2))

	metaRateForCat := func(c string) float64 {
		switch strings.ToUpper(c) {
		case "MARKETING":
			return metaMkt
		case "UTILITY":
			return metaUtil
		case "AUTHENTICATION":
			return metaAuth
		case "ACRIO", "SERVICE":
			return metaServ
		default:
			return metaUtil
		}
	}

	metaBaseTotal := 0.0
	metaGstTotal := 0.0
	attachedWaHaiku := false
	byCategory := make([]map[string]any, 0, len(catRows)+1)
	var totalMsgs int64
	usageSum := 0.0

	for _, cr := range catRows {
		billedR := roundToDigits(cr.clientTotal, 2)
		mUnit := metaRateForCat(cr.category)
		mBase := roundToDigits(float64(cr.liveCnt)*mUnit, 4)
		mGst := roundToDigits(mBase*(gstPct/100.0), 4)
		mWithGst := roundToDigits(mBase+mGst, 4)
		metaBaseTotal += mBase
		metaGstTotal += mGst

		isAcrio := cr.category == "ACRIO"
		if isAcrio {
			attachedWaHaiku = true
		}
		aiB, aiG, aiW := 0.0, 0.0, 0.0
		if isAcrio {
			aiB, aiG, aiW = haikuBase, haikuGst, haikuWithGst
		}
		combBase := roundToDigits(mBase+aiB, 2)
		combWithGst := roundToDigits(mWithGst+aiW, 2)

		byCategory = append(byCategory, map[string]any{
			"category":          cr.category,
			"messageCount":      cr.cnt,
			"unitRateInr":       clientUnitRateForCategoryGo(cr.category, clientMkt, clientOther, clientFree),
			"totalBilledInr":    billedR,
			"metaUnitRateInr":   mUnit,
			"metaBaseCostInr":   mBase,
			"metaGstInr":        mGst,
			"metaWithGstInr":    mWithGst,
			"aiBaseCostInr":     aiB,
			"aiGstInr":          aiG,
			"aiWithGstInr":      aiW,
			"actualMetaCostInr": combWithGst,
			"netMarginExGstInr": roundToDigits(billedR-combBase, 2),
			"netMarginInr":      roundToDigits(billedR-combWithGst, 2),
		})
		totalMsgs += cr.cnt
		usageSum += billedR
	}

	reqCnt := aiLogsSummary.TotalRequestCount
	if reqCnt <= 0 {
		reqCnt = aiCosts.TotalRequestsAllModels
	}
	if reqCnt > 0 && clientFree > 0 {
		reqBilled := roundToDigits(float64(reqCnt)*clientFree, 2)
		aiB, aiG, aiW := waAiBase, waAiGst, waAiWithGst
		if attachedWaHaiku {
			aiB, aiG, aiW = voiceBase, voiceGst, voiceWithGst
		}
		byCategory = append(byCategory, map[string]any{
			"category":          "AI_AND_FREE_REQUESTS",
			"messageCount":      reqCnt,
			"unitRateInr":       clientFree,
			"totalBilledInr":    reqBilled,
			"metaUnitRateInr":   0.0,
			"metaBaseCostInr":   0.0,
			"metaGstInr":        0.0,
			"metaWithGstInr":    0.0,
			"aiBaseCostInr":     aiB,
			"aiGstInr":          aiG,
			"aiWithGstInr":      aiW,
			"actualMetaCostInr": aiW,
			"netMarginExGstInr": roundToDigits(reqBilled-aiB, 2),
			"netMarginInr":      roundToDigits(reqBilled-aiW, 2),
		})
		totalMsgs += reqCnt
		usageSum += reqBilled
	}

	usageR, feeR, adjR, totalClientBilled := computeClientMonthlyPlanTotalsGo(usageSum, monthlyFee, monthlyMin)
	clientGst := roundToDigits(totalClientBilled*(gstPct/100.0), 2)
	clientInclGst := roundToDigits(totalClientBilled+clientGst, 2)

	totMetaBase := roundToDigits(metaBaseTotal, 2)
	totMetaGst := roundToDigits(metaGstTotal, 2)
	totMetaWithGst := roundToDigits(totMetaBase+totMetaGst, 2)

	totActualExGst := roundToDigits(totMetaBase+waAiBase, 2)
	totActualGst := roundToDigits(totMetaGst+waAiGst, 2)
	totActualMeta := roundToDigits(totMetaWithGst+waAiWithGst, 2)
	totNetExGst := roundToDigits(totalClientBilled-totActualExGst, 2)
	totNet := roundToDigits(totalClientBilled-totActualMeta, 2)

	effEcoAiWithGst := aiCosts.AllEcosystem.TotalWithGstInr
	if liveAnth != nil && liveAnth.Configured && liveAnth.TotalWithGstInr > effEcoAiWithGst {
		effEcoAiWithGst = liveAnth.TotalWithGstInr
	}
	totEcoCostWithGst := roundToDigits(totMetaWithGst+effEcoAiWithGst, 2)

	marginPct := 0.0
	if totalClientBilled > 0 {
		marginPct = roundToDigits((totNet/totalClientBilled)*100.0, 1)
	}

	return map[string]any{
		"ok":       true,
		"viewMode": "dev_actual_and_margin",
		"currency": "INR",
		"rates": map[string]any{
			"marketingRateInr":           clientMkt,
			"otherMessagesRateInr":       clientOther,
			"freeRequestRateInr":         clientFree,
			"monthlyPlatformFeeInr":      feeR,
			"monthlyMinimumBillInr":      roundToDigits(monthlyMin, 2),
			"actualMetaMarketingRateInr": metaMkt,
			"actualMetaUtilityRateInr":   metaUtil,
			"actualMetaAuthRateInr":      metaAuth,
			"actualMetaServiceRateInr":   metaServ,
			"gstRatePct":                 gstPct,
			"usdToInrRate":               usdToInr,
		},
		"totals": map[string]any{
			"totalMessages":                totalMsgs,
			"liveMessagesCount":            liveMsgCnt,
			"liveClientBilledInr":          roundToDigits(liveClientBilled, 2),
			"sandboxOrSeedMessagesCount":   sandboxMsgCnt,
			"sandboxOrSeedBilledInr":       roundToDigits(sandboxClientBilled, 2),
			"usageBilledInr":               usageR,
			"monthlyPlatformFeeInr":        feeR,
			"minimumAdjustmentInr":         adjR,
			"totalBilledInr":               totalClientBilled,
			"clientGstInr":                 clientGst,
			"clientTotalInclGstInr":        clientInclGst,
			"totalMetaBaseInr":             totMetaBase,
			"totalMetaGstInr":              totMetaGst,
			"totalMetaWithGstInr":          totMetaWithGst,
			"totalActualCostExGstInr":      totActualExGst,
			"totalActualGstInr":            totActualGst,
			"totalActualMetaCostInr":       totActualMeta,
			"totalNetMarginExGstInr":       totNetExGst,
			"totalNetMarginInr":            totNet,
			"totalEcosystemCostWithGstInr": totEcoCostWithGst,
			"marginPercentage":             marginPct,
		},
		"aiCosts":             aiCosts,
		"liveAnthropicBilling": liveAnth,
		"byCategory":          byCategory,
		"recentEntries":       recentRows,
	}
}

func maxFloat(a, b float64) float64 {
	if a > b {
		return a
	}
	return b
}

func HandlePricingGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, ok := requireActiveUser(a, w, r)
	if !ok {
		return
	}
	if !canViewCostBreakdownGo(user.Role) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "Cost breakdown requires Superadmin or Dev access.",
		})
		return
	}

	requestedScope := r.URL.Query().Get("scope")
	if requestedScope == "dev" && !auth.IsDevRole(user.Role) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "Dev profit & Meta wholesale analytics are reserved strictly for DEV.",
		})
		return
	}

	payload := loadPricingPayloadPG(ctx, a, user, requestedScope)
	runtime.WriteJSON(w, http.StatusOK, payload)
}

func HandlePricingPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, ok := requireRole(a, w, r, "Only DEV can configure wholesale & client pricing rates.", "DEV")
	if !ok {
		return
	}

	rawBytes, _ := runtime.ReadLimitedBody(r, 1<<20)
	var body map[string]any
	_ = json.Unmarshal(rawBytes, &body)
	if body == nil {
		body = map[string]any{}
	}

	toFiniteOrNil := func(key string) *float64 {
		val, exists := body[key]
		if !exists || val == nil {
			return nil
		}
		if s, ok := val.(string); ok && strings.TrimSpace(s) == "" {
			return nil
		}
		n := parseMoneyNumberGo(val)
		if n < 0 {
			return nil
		}
		return &n
	}

	if a != nil && a.Pool != nil {
		floatOrDef := func(p *float64, def float64) float64 {
			if p != nil {
				return *p
			}
			return def
		}
		pMkt := toFiniteOrNil("clientMarketingRateInr")
		pOther := toFiniteOrNil("clientOtherRateInr")
		pFree := toFiniteOrNil("clientFreeRequestRateInr")
		pFee := toFiniteOrNil("monthlyPlatformFeeInr")
		pMin := toFiniteOrNil("monthlyMinimumBillInr")
		pMetaMkt := toFiniteOrNil("actualMetaMarketingRateInr")
		pMetaUtil := toFiniteOrNil("actualMetaUtilityRateInr")
		pMetaAuth := toFiniteOrNil("actualMetaAuthRateInr")
		pMetaServ := toFiniteOrNil("actualMetaServiceRateInr")
		pGst := toFiniteOrNil("gstRatePct")
		pFx := toFiniteOrNil("usdToInrRate")
		_, err := a.Pool.Exec(ctx, `
			INSERT INTO billing_ops.pricing_config (
				id, client_marketing_rate_inr, client_other_rate_inr, client_free_request_rate_inr,
				monthly_platform_fee_inr, monthly_minimum_bill_inr,
				actual_meta_marketing_rate_inr, actual_meta_utility_rate_inr,
				actual_meta_auth_rate_inr, actual_meta_service_rate_inr,
				gst_rate_pct, usd_to_inr_rate, updated_by, updated_at
			) VALUES ('default', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
			ON CONFLICT (id) DO UPDATE SET
				client_marketing_rate_inr = CASE WHEN $14 THEN excluded.client_marketing_rate_inr ELSE billing_ops.pricing_config.client_marketing_rate_inr END,
				client_other_rate_inr = CASE WHEN $15 THEN excluded.client_other_rate_inr ELSE billing_ops.pricing_config.client_other_rate_inr END,
				client_free_request_rate_inr = CASE WHEN $16 THEN excluded.client_free_request_rate_inr ELSE billing_ops.pricing_config.client_free_request_rate_inr END,
				monthly_platform_fee_inr = CASE WHEN $17 THEN excluded.monthly_platform_fee_inr ELSE billing_ops.pricing_config.monthly_platform_fee_inr END,
				monthly_minimum_bill_inr = CASE WHEN $18 THEN excluded.monthly_minimum_bill_inr ELSE billing_ops.pricing_config.monthly_minimum_bill_inr END,
				actual_meta_marketing_rate_inr = CASE WHEN $19 THEN excluded.actual_meta_marketing_rate_inr ELSE billing_ops.pricing_config.actual_meta_marketing_rate_inr END,
				actual_meta_utility_rate_inr = CASE WHEN $20 THEN excluded.actual_meta_utility_rate_inr ELSE billing_ops.pricing_config.actual_meta_utility_rate_inr END,
				actual_meta_auth_rate_inr = CASE WHEN $21 THEN excluded.actual_meta_auth_rate_inr ELSE billing_ops.pricing_config.actual_meta_auth_rate_inr END,
				actual_meta_service_rate_inr = CASE WHEN $22 THEN excluded.actual_meta_service_rate_inr ELSE billing_ops.pricing_config.actual_meta_service_rate_inr END,
				gst_rate_pct = CASE WHEN $23 THEN excluded.gst_rate_pct ELSE billing_ops.pricing_config.gst_rate_pct END,
				usd_to_inr_rate = CASE WHEN $24 THEN excluded.usd_to_inr_rate ELSE billing_ops.pricing_config.usd_to_inr_rate END,
				updated_by = excluded.updated_by,
				updated_at = excluded.updated_at
		`,
			floatOrDef(pMkt, 1.25),
			floatOrDef(pOther, 0.45),
			floatOrDef(pFree, 0.25),
			floatOrDef(pFee, 5500.0),
			floatOrDef(pMin, 6750.0),
			floatOrDef(pMetaMkt, 0.8631),
			floatOrDef(pMetaUtil, 0.115),
			floatOrDef(pMetaAuth, 0.115),
			floatOrDef(pMetaServ, 0.0),
			floatOrDef(pGst, 18.0),
			floatOrDef(pFx, 93.4),
			user.Name,
			time.Now().UTC().Format(time.RFC3339Nano),
			pMkt != nil, pOther != nil, pFree != nil, pFee != nil, pMin != nil,
			pMetaMkt != nil, pMetaUtil != nil, pMetaAuth != nil, pMetaServ != nil, pGst != nil, pFx != nil,
		)
		if err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to update pricing config."})
			return
		}
		invalidatePricingConfigCacheGo()
		invalidateAnalyticsCachePG(a)
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}
