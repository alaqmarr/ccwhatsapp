package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

type aiTrainingExampleDTO struct {
	ID               string `json:"id"`
	Title            string `json:"title"`
	Category         string `json:"category"`
	GuidanceType     string `json:"guidanceType"`
	CustomerQuestion string `json:"customerQuestion"`
	IdealAnswer      string `json:"idealAnswer"`
	DoNotSay         string `json:"doNotSay"`
	ProductSlug      string `json:"productSlug"`
	Priority         string `json:"priority"`
	IsEnabled        bool   `json:"isEnabled"`
	UsageCount       int64  `json:"usageCount"`
	CreatedByName    string `json:"createdByName"`
	CreatedAt        string `json:"createdAt"`
	UpdatedAt        string `json:"updatedAt"`
}

type aiTrainingRuleDTO struct {
	ID            string `json:"id"`
	Title         string `json:"title"`
	RuleText      string `json:"ruleText"`
	Scope         string `json:"scope"`
	IsEnabled     bool   `json:"isEnabled"`
	CreatedByName string `json:"createdByName"`
	CreatedAt     string `json:"createdAt"`
	UpdatedAt     string `json:"updatedAt"`
}

type ctwaAdMappingDTO struct {
	ID            string `json:"id"`
	AdSourceID    string `json:"adSourceId"`
	AdHeadline    string `json:"adHeadline"`
	ProductSlug   string `json:"productSlug"`
	ProductSKU    string `json:"productSku"`
	ProductName   string `json:"productName"`
	CustomPitch   string `json:"customPitch"`
	CreatedByName string `json:"createdByName"`
	CreatedAt     string `json:"createdAt"`
	UpdatedAt     string `json:"updatedAt"`
}

var (
	ctwaAdMappingsOnce sync.Once
)

func ensureCtwaAdMappingsTablePG(ctx context.Context, a *runtime.App) {
	if a == nil || a.Pool == nil {
		return
	}
	ctwaAdMappingsOnce.Do(func() {
		_, _ = a.Pool.Exec(ctx, `
			CREATE TABLE IF NOT EXISTS conversations.ctwa_ad_mappings (
				id TEXT PRIMARY KEY,
				ad_source_id TEXT NOT NULL UNIQUE,
				ad_headline TEXT DEFAULT '',
				product_slug TEXT NOT NULL,
				product_sku TEXT DEFAULT '',
				product_name TEXT DEFAULT '',
				custom_pitch TEXT DEFAULT '',
				created_by_name TEXT DEFAULT 'Team',
				created_at TEXT NOT NULL,
				updated_at TEXT NOT NULL
			)
		`)
	})
}

func listCtwaAdMappingsPG(ctx context.Context, a *runtime.App) []ctwaAdMappingDTO {
	out := []ctwaAdMappingDTO{}
	if a == nil || a.Pool == nil {
		return out
	}
	ensureCtwaAdMappingsTablePG(ctx, a)
	rows, err := a.Pool.Query(ctx, `
		SELECT id, COALESCE(ad_source_id, ''), COALESCE(ad_headline, ''),
		       COALESCE(product_slug, ''), COALESCE(product_sku, ''), COALESCE(product_name, ''),
		       COALESCE(custom_pitch, ''), COALESCE(created_by_name, 'Team'),
		       COALESCE(created_at, ''), COALESCE(updated_at, '')
		FROM conversations.ctwa_ad_mappings
		ORDER BY updated_at DESC
	`)
	if err == nil {
		for rows.Next() {
			var m ctwaAdMappingDTO
			if rows.Scan(
				&m.ID, &m.AdSourceID, &m.AdHeadline, &m.ProductSlug, &m.ProductSKU,
				&m.ProductName, &m.CustomPitch, &m.CreatedByName, &m.CreatedAt, &m.UpdatedAt,
			) == nil {
				out = append(out, m)
			}
		}
		rows.Close()
	}
	return out
}

func listAiTrainingDataPG(ctx context.Context, a *runtime.App) (examples []aiTrainingExampleDTO, rules []aiTrainingRuleDTO) {
	examples = []aiTrainingExampleDTO{}
	rules = []aiTrainingRuleDTO{}
	if a == nil || a.Pool == nil {
		return examples, rules
	}

	exRows, err := a.Pool.Query(ctx, `
		SELECT id, COALESCE(title, ''), COALESCE(category, 'Product Knowledge'),
		       COALESCE(guidance_type, 'FIXED_ANSWER'), COALESCE(customer_question, ''),
		       COALESCE(ideal_answer, ''), COALESCE(do_not_say, ''), COALESCE(product_slug, ''),
		       COALESCE(priority, 'NORMAL'), COALESCE(is_enabled, 1), COALESCE(usage_count, 0),
		       COALESCE(created_by_name, 'Team'), COALESCE(created_at, ''), COALESCE(updated_at, '')
		FROM conversations.ai_training_examples
		ORDER BY CASE WHEN priority = 'HIGH' THEN 0 ELSE 1 END, updated_at DESC
	`)
	if err == nil {
		for exRows.Next() {
			var e aiTrainingExampleDTO
			var enabledInt int64
			if exRows.Scan(
				&e.ID, &e.Title, &e.Category, &e.GuidanceType, &e.CustomerQuestion,
				&e.IdealAnswer, &e.DoNotSay, &e.ProductSlug, &e.Priority, &enabledInt,
				&e.UsageCount, &e.CreatedByName, &e.CreatedAt, &e.UpdatedAt,
			) == nil {
				if e.GuidanceType != "INSTRUCTION" {
					e.GuidanceType = "FIXED_ANSWER"
				}
				if e.Priority != "HIGH" {
					e.Priority = "NORMAL"
				}
				e.IsEnabled = enabledInt == 1
				examples = append(examples, e)
			}
		}
		exRows.Close()
	}

	rRows, err := a.Pool.Query(ctx, `
		SELECT id, COALESCE(title, ''), COALESCE(rule_text, ''), COALESCE(scope, 'BOTH'),
		       COALESCE(is_enabled, 1), COALESCE(created_by_name, 'Team'),
		       COALESCE(created_at, ''), COALESCE(updated_at, '')
		FROM conversations.ai_training_rules
		ORDER BY updated_at DESC
	`)
	if err == nil {
		for rRows.Next() {
			var r aiTrainingRuleDTO
			var enabledInt int64
			if rRows.Scan(&r.ID, &r.Title, &r.RuleText, &r.Scope, &enabledInt, &r.CreatedByName, &r.CreatedAt, &r.UpdatedAt) == nil {
				if r.Scope != "CUSTOMER_CHAT" && r.Scope != "STAFF_COPILOT" {
					r.Scope = "BOTH"
				}
				r.IsEnabled = enabledInt == 1
				rules = append(rules, r)
			}
		}
		rRows.Close()
	}

	return examples, rules
}

func findMatchingAiTrainingGuidancePG(ctx context.Context, a *runtime.App, queryText, scope, activeProductSlug string) (rules []aiTrainingRuleDTO, examples []aiTrainingExampleDTO, promptBlock string) {
	allExamples, allRules := listAiTrainingDataPG(ctx, a)
	targetScope := firstNonEmptyStr(scope, "CUSTOMER_CHAT")

	for _, r := range allRules {
		if r.IsEnabled && (r.Scope == "BOTH" || r.Scope == targetScope) {
			rules = append(rules, r)
		}
	}

	qLower := strings.ToLower(strings.TrimSpace(queryText))
	rawToks := strings.FieldsFunc(qLower, func(ch rune) bool {
		return !((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9'))
	})
	var tokens []string
	for _, t := range rawToks {
		if len(t) >= 3 {
			tokens = append(tokens, t)
		}
	}

	type scoredEx struct {
		ex    aiTrainingExampleDTO
		score int
	}
	var scored []scoredEx
	for _, ex := range allExamples {
		if !ex.IsEnabled {
			continue
		}
		sc := 0
		if ex.Priority == "HIGH" {
			sc = 2
		}
		if activeProductSlug != "" && strings.EqualFold(ex.ProductSlug, activeProductSlug) {
			sc += 10
		}
		hay := strings.ToLower(ex.Title + " " + ex.Category + " " + ex.CustomerQuestion)
		for _, tok := range tokens {
			if strings.Contains(hay, tok) {
				sc += 3
			}
		}
		if len(qLower) >= 4 && strings.Contains(strings.ToLower(ex.CustomerQuestion), qLower) {
			sc += 8
		}
		if sc >= 3 || ex.Priority == "HIGH" {
			scored = append(scored, scoredEx{ex: ex, score: sc})
		}
	}
	sort.Slice(scored, func(i, j int) bool { return scored[i].score > scored[j].score })
	if len(scored) > 6 {
		scored = scored[:6]
	}
	for _, s := range scored {
		examples = append(examples, s.ex)
	}

	if len(rules) == 0 && len(examples) == 0 {
		return rules, examples, ""
	}

	var lines []string
	if len(rules) > 0 {
		lines = append(lines, "TEAM-TRAINED BEHAVIORAL RULES (MUST FOLLOW STRICTLY):")
		lim := len(rules)
		if lim > 12 {
			lim = 12
		}
		for _, r := range rules[:lim] {
			lines = append(lines, fmt.Sprintf("* %s: %s", r.Title, r.RuleText))
		}
	}

	var instEx, fixEx []aiTrainingExampleDTO
	for _, ex := range examples {
		if ex.GuidanceType == "INSTRUCTION" {
			instEx = append(instEx, ex)
		} else {
			fixEx = append(fixEx, ex)
		}
	}
	if len(instEx) > 0 {
		lines = append(lines, "TEAM-TRAINED SITUATION INSTRUCTIONS (WHEN TRIGGERED, FOLLOW THESE ACTIONS AND ADAPT NATURALLY):")
		for _, ex := range instEx {
			line := fmt.Sprintf(`* Situation (%s | %s): "%s"`+"\n"+`  Action: %s`, ex.Title, ex.Category, ex.CustomerQuestion, ex.IdealAnswer)
			if ex.DoNotSay != "" {
				line += "\n  DO NOT SAY: " + ex.DoNotSay
			}
			lines = append(lines, line)
		}
	}
	if len(fixEx) > 0 {
		lines = append(lines, "TEAM-TRAINED Q&A EXAMPLES (USE AS REFERENCE ANSWERS):")
		for _, ex := range fixEx {
			line := fmt.Sprintf(`* Q (%s): "%s"`+"\n"+`  Ideal Answer: %s`, ex.Title, ex.CustomerQuestion, ex.IdealAnswer)
			if ex.DoNotSay != "" {
				line += "\n  DO NOT SAY: " + ex.DoNotSay
			}
			lines = append(lines, line)
		}
	}

	return rules, examples, strings.Join(lines, "\n")
}

func HandleAiTrainingGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, ok := requirePermission(a, w, r, "inbox:view")
	if !ok {
		return
	}

	examples, rules := listAiTrainingDataPG(ctx, a)
	adMappings := listCtwaAdMappingsPG(ctx, a)
	catalog := getCachedEcosystemCatalogGo(ctx, a)

	lim := len(catalog.AllItems)
	if lim > 300 {
		lim = 300
	}
	products := make([]map[string]any, 0, lim)
	for _, it := range catalog.AllItems[:lim] {
		products = append(products, map[string]any{
			"slug":       it.Slug,
			"name":       it.Name,
			"sku":        it.SKU,
			"brandLabel": it.BrandLabel,
			"priceInr":   it.BasePrice,
		})
	}

	recentQuestions := make([]map[string]any, 0)
	if a != nil && a.Pool != nil {
		rows, err := a.Pool.Query(ctx, `
			SELECT m.id, m.conversation_id, COALESCE(m.body, ''), COALESCE(m.created_at, ''), COALESCE(c.customer_name, 'Customer')
			FROM conversations.messages m
			JOIN conversations.conversations c ON c.id = m.conversation_id
			WHERE m.direction = 'INBOUND' AND m.message_type = 'TEXT'
			ORDER BY m.created_at DESC
			LIMIT 25
		`)
		if err == nil {
			for rows.Next() {
				var id, cid, bodyTxt, cAt, cName string
				if rows.Scan(&id, &cid, &bodyTxt, &cAt, &cName) == nil {
					if len(bodyTxt) > 220 {
						bodyTxt = bodyTxt[:220]
					}
					recentQuestions = append(recentQuestions, map[string]any{
						"id":             id,
						"conversationId": cid,
						"customerName":   firstNonEmptyStr(cName, "Customer"),
						"question":       bodyTxt,
						"createdAt":      cAt,
					})
				}
			}
			rows.Close()
		}
	}

	canEdit := auth.HasPermission(user.Role, "acrio:manage_training", user.Status) ||
		auth.HasPermission(user.Role, "automations:manage", user.Status)

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":                      true,
		"canEdit":                 canEdit,
		"examples":                examples,
		"rules":                   rules,
		"adMappings":              adMappings,
		"products":                products,
		"recentCustomerQuestions": recentQuestions,
	})
}

func HandleAiTrainingPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, ok := requirePermission(a, w, r, "inbox:view")
	if !ok {
		return
	}

	rawBytes, _ := runtime.ReadLimitedBody(r, 2<<20)
	var body map[string]any
	_ = json.Unmarshal(rawBytes, &body)
	if body == nil {
		body = map[string]any{}
	}

	action := strings.TrimSpace(jdCleanStr(body["action"], 60))
	if action == "simulate" {
		canSim := auth.HasPermission(user.Role, "acrio:manage_training", user.Status) ||
			auth.HasPermission(user.Role, "acrio:use_chat_copilot", user.Status)
		if !canSim {
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Permission denied."})
			return
		}
		if a != nil && a.Limiter != nil {
			if allowed, _ := a.Limiter.Allow("aitrain-sim", user.ID, 20, time.Minute); !allowed {
				runtime.WriteJSON(w, http.StatusTooManyRequests, map[string]any{"ok": false, "error": "Too many simulator requests. Please wait a minute and try again."})
				return
			}
		}
		latestQ := strings.TrimSpace(jdCleanStr(body["question"], 2000))
		if latestQ == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Enter a customer test message first."})
			return
		}
		custName := firstNonEmptyStr(strings.TrimSpace(jdCleanStr(body["customerName"], 120)), "Test Customer")
		started := time.Now()
		catalog := getCachedEcosystemCatalogGo(ctx, a)
		matchedCatalog := searchEcosystemCatalogGo(catalog.AllItems, latestQ, 6)
		rules, examples, guidanceBlock := findMatchingAiTrainingGuidancePG(ctx, a, latestQ, "CUSTOMER_CHAT", "")

		var transcriptLines []string
		if rawTurns, ok := body["turns"].([]any); ok {
			for _, rt := range rawTurns {
				if m, ok := rt.(map[string]any); ok {
					speaker := "Customer"
					if strings.EqualFold(jdCleanStr(m["role"], 30), "assistant") {
						speaker = "ACRIO"
					}
					transcriptLines = append(transcriptLines, speaker+": "+jdCleanStr(m["text"], 1000))
				}
			}
		}

		var catLines []string
		for _, it := range matchedCatalog {
			priceStr := "Price on Request"
			if it.BasePrice != nil && *it.BasePrice > 0 {
				priceStr = fmt.Sprintf("Rs. %s", formatInrPlainGo(fmt.Sprintf("%.0f", *it.BasePrice)))
			}
			linkStr := firstNonEmptyStr(it.ShortURL, it.URL)
			catLines = append(catLines, fmt.Sprintf("* %s (%s): %s | %s", cleanDisplayProductNameGo(it.Name), it.BrandLabel, priceStr, linkStr))
		}

		replyText := fmt.Sprintf("Hi %s, thank you for reaching out to Classic Concepts. Please share the product size or quantity you need and our team will assist you right away.", strings.Fields(custName)[0])
		apiKey, _ := resolveSharedAnthropicAPIKeyPG(ctx, a, "client")
		var tokenUsage *aiTokenUsage
		outSrc := "RULE_FALLBACK"
		if apiKey != "" {
			sysPrompt := "You are ACRIO for Classic Concepts Acrylic Pvt. Ltd. and Classic Edge 53. Write clear, warm, everyday English suitable for WhatsApp. Zero em-dashes, zero double-hyphens, zero buzzwords like bespoke/seamless/robust."
			if guidanceBlock != "" {
				sysPrompt += "\n\n" + guidanceBlock
			}
			userPrompt := fmt.Sprintf("Customer: %s\nLatest Message: %s\n", custName, latestQ)
			if len(transcriptLines) > 0 {
				userPrompt += "\nPrevious Conversation:\n" + strings.Join(transcriptLines, "\n") + "\n"
			}
			if len(catLines) > 0 {
				userPrompt += "\nVerified Catalog Matches:\n" + strings.Join(catLines, "\n")
			} else {
				userPrompt += "\nNo exact ready catalog item matched. Remember Classic Concepts custom manufactures almost any acrylic product in Hyderabad, or if they want acrylic machinery route cleanly."
			}
			aiRes := callClaudeHaikuMessagesGo(ctx, claudeCallParams{
				APIKey:          apiKey,
				System:          sysPrompt,
				Messages:        []claudeMessageInput{{Role: "user", Content: userPrompt}},
				MaxTokens:       900,
				Effort:          "low",
				DisableThinking: true,
				TimeoutMs:       20000,
			})
			tokenUsage = aiRes.Usage
			if aiRes.Ok && strings.TrimSpace(aiRes.Text) != "" {
				replyText = formatWhatsAppOutboundTextGo(aiRes.Text)
				outSrc = "LIVE_AI"
			}
		}

		recordAndBroadcastAiLogPG(ctx, a, aiTraceLogEntry{
			Website:                "WHATSAPP_HUB",
			WebsiteLabel:           "Classic Concepts WhatsApp Hub",
			Feature:                "AI Training Simulator",
			Actor:                  user.Name,
			Question:               latestQ,
			Model:                  lockedClaudeModel,
			Effort:                 "low",
			OutcomeSource:          outSrc,
			ResponseCacheStatus:    "BYPASS",
			CatalogCacheStatus:     firstNonEmptyStr(catalog.CCCacheTier, "HIT"),
			ProductLookupTriggered: true,
			ProductLookupQuery:     latestQ,
			ProductLookupTotalScanned: int64(len(catalog.AllItems)),
			Response:               replyText,
			DurationMs:             time.Since(started).Milliseconds(),
			TokenUsage:             tokenUsage,
		})

		priorState, _ := body["state"].(map[string]any)
		var prevProduct string
		var prodHistory []string
		var turnsCount int64
		if priorState != nil {
			prevProduct = strings.TrimSpace(jdCleanStr(priorState["activeProduct"], 200))
			if rawHist, ok := priorState["productHistory"].([]any); ok {
				for _, h := range rawHist {
					if hs := strings.TrimSpace(jdCleanStr(h, 200)); hs != "" {
						prodHistory = append(prodHistory, hs)
					}
				}
			}
			if tc, ok := priorState["turnsCount"].(float64); ok && tc > 0 {
				turnsCount = int64(tc)
			}
		}
		activeProduct := prevProduct
		if len(matchedCatalog) > 0 {
			activeProduct = firstNonEmptyStr(cleanDisplayProductNameGo(matchedCatalog[0].Name), matchedCatalog[0].Slug)
			already := false
			for _, h := range prodHistory {
				if h == activeProduct {
					already = true
					break
				}
			}
			if !already && activeProduct != "" {
				prodHistory = append(prodHistory, activeProduct)
			}
		}
		if prodHistory == nil {
			prodHistory = []string{}
		}
		smartCategory := "General Enquiry"
		needsHandoff := false
		lowQ := strings.ToLower(latestQ)
		if strings.Contains(lowQ, "order") || strings.Contains(lowQ, "tracking") || strings.Contains(lowQ, "dispatch") {
			smartCategory = "Order & Dispatch"
		} else if len(matchedCatalog) > 0 {
			smartCategory = firstNonEmptyStr(matchedCatalog[0].BrandLabel, "Product Enquiry")
		} else {
			needsHandoff = strings.Contains(lowQ, "custom") || strings.Contains(lowQ, "quote") || strings.Contains(lowQ, "price") || strings.Contains(lowQ, "bulk") || strings.Contains(lowQ, "callback")
		}
		var activeProdPtr *string
		if activeProduct != "" {
			activeProdPtr = &activeProduct
		}
		nextState := map[string]any{
			"activeProduct":  activeProdPtr,
			"productHistory": prodHistory,
			"turnsCount":     turnsCount + 1,
		}

		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok": true,
			"result": map[string]any{
				"replyText":         replyText,
				"needsHumanHandoff": needsHandoff,
				"smartCategory":     smartCategory,
				"nextState":         nextState,
				"matchedRules":      len(rules),
				"matchedExamples":   len(examples),
				"matchedProducts":   matchedCatalog,
				"outcomeSource":     outSrc,
			},
		})
		return
	}

	canManage := auth.HasPermission(user.Role, "acrio:manage_training", user.Status) ||
		auth.HasPermission(user.Role, "automations:manage", user.Status)
	if !canManage {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Permission denied."})
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "Database unavailable."})
		return
	}

	nowISO := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")

	switch action {
	case "upsert_example":
		title := strings.TrimSpace(jdCleanStr(body["title"], 240))
		custQ := strings.TrimSpace(jdCleanStr(body["customerQuestion"], 2000))
		ideal := strings.TrimSpace(jdCleanStr(body["idealAnswer"], 4000))
		if title == "" || custQ == "" || ideal == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "Title, trigger situation or question, and instruction or answer are required.",
			})
			return
		}
		gType := "FIXED_ANSWER"
		if body["guidanceType"] == "INSTRUCTION" {
			gType = "INSTRUCTION"
		}
		cat := firstNonEmptyStr(strings.TrimSpace(jdCleanStr(body["category"], 120)), "Product Knowledge")
		doNotSay := strings.TrimSpace(jdCleanStr(body["doNotSay"], 1000))
		prodSlug := strings.TrimSpace(jdCleanStr(body["productSlug"], 200))
		pri := "NORMAL"
		if body["priority"] == "HIGH" {
			pri = "HIGH"
		}
		enInt := int64(1)
		if b, ok := body["isEnabled"].(bool); ok && !b {
			enInt = 0
		}
		id := strings.TrimSpace(jdCleanStr(body["id"], 120))
		if id == "" {
			id = randomHexID("ait_", 4)
		}

		_, err := a.Pool.Exec(ctx, `
			INSERT INTO conversations.ai_training_examples (
				id, title, category, guidance_type, customer_question, ideal_answer, do_not_say,
				product_slug, priority, is_enabled, usage_count, created_by_name, created_at, updated_at
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 0, $11, $12, $13)
			ON CONFLICT (id) DO UPDATE SET
				title = excluded.title,
				category = excluded.category,
				guidance_type = excluded.guidance_type,
				customer_question = excluded.customer_question,
				ideal_answer = excluded.ideal_answer,
				do_not_say = excluded.do_not_say,
				product_slug = excluded.product_slug,
				priority = excluded.priority,
				is_enabled = excluded.is_enabled,
				updated_at = excluded.updated_at
		`, id, title, cat, gType, custQ, ideal, doNotSay, prodSlug, pri, enInt, user.Name, nowISO, nowISO)
		if err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to save training example."})
			return
		}

		examples, _ := listAiTrainingDataPG(ctx, a)
		var saved any
		for _, e := range examples {
			if e.ID == id {
				saved = e
				break
			}
		}
		if a.Hub != nil {
			a.Hub.Emit("ai:training_updated", map[string]any{"type": "example", "id": id})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "example": saved})

	case "delete_example":
		id := strings.TrimSpace(jdCleanStr(body["id"], 120))
		_, _ = a.Pool.Exec(ctx, `DELETE FROM conversations.ai_training_examples WHERE id = $1`, id)
		if a.Hub != nil {
			a.Hub.Emit("ai:training_updated", map[string]any{"type": "example_deleted", "id": id})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})

	case "upsert_rule":
		title := strings.TrimSpace(jdCleanStr(body["title"], 240))
		ruleText := strings.TrimSpace(jdCleanStr(body["ruleText"], 4000))
		if title == "" || ruleText == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Rule title and instruction are required."})
			return
		}
		sc := "BOTH"
		if body["scope"] == "CUSTOMER_CHAT" || body["scope"] == "STAFF_COPILOT" {
			sc = fmt.Sprintf("%v", body["scope"])
		}
		enInt := int64(1)
		if b, ok := body["isEnabled"].(bool); ok && !b {
			enInt = 0
		}
		id := strings.TrimSpace(jdCleanStr(body["id"], 120))
		if id == "" {
			id = randomHexID("air_", 4)
		}

		_, err := a.Pool.Exec(ctx, `
			INSERT INTO conversations.ai_training_rules (
				id, title, rule_text, scope, is_enabled, created_by_name, created_at, updated_at
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
			ON CONFLICT (id) DO UPDATE SET
				title = excluded.title,
				rule_text = excluded.rule_text,
				scope = excluded.scope,
				is_enabled = excluded.is_enabled,
				updated_at = excluded.updated_at
		`, id, title, ruleText, sc, enInt, user.Name, nowISO, nowISO)
		if err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to save rule."})
			return
		}

		_, rules := listAiTrainingDataPG(ctx, a)
		var saved any
		for _, rl := range rules {
			if rl.ID == id {
				saved = rl
				break
			}
		}
		if a.Hub != nil {
			a.Hub.Emit("ai:training_updated", map[string]any{"type": "rule", "id": id})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "rule": saved})

	case "delete_rule":
		id := strings.TrimSpace(jdCleanStr(body["id"], 120))
		_, _ = a.Pool.Exec(ctx, `DELETE FROM conversations.ai_training_rules WHERE id = $1`, id)
		if a.Hub != nil {
			a.Hub.Emit("ai:training_updated", map[string]any{"type": "rule_deleted", "id": id})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})

	case "upsert_ad_mapping":
		ensureCtwaAdMappingsTablePG(ctx, a)
		adSourceID := strings.TrimSpace(jdCleanStr(body["adSourceId"], 160))
		adHeadline := strings.TrimSpace(jdCleanStr(body["adHeadline"], 300))
		productSlug := strings.TrimSpace(jdCleanStr(body["productSlug"], 240))
		productSKU := strings.TrimSpace(jdCleanStr(body["productSku"], 120))
		productName := strings.TrimSpace(jdCleanStr(body["productName"], 240))
		customPitch := strings.TrimSpace(jdCleanStr(body["customPitch"], 1500))
		if adSourceID == "" || productSlug == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "Ad Source ID and mapped catalog product are required.",
			})
			return
		}
		id := strings.TrimSpace(jdCleanStr(body["id"], 120))
		var err error
		if id != "" {
			tag, uErr := a.Pool.Exec(ctx, `
				UPDATE conversations.ctwa_ad_mappings
				SET ad_source_id = $1,
				    ad_headline = $2,
				    product_slug = $3,
				    product_sku = $4,
				    product_name = $5,
				    custom_pitch = $6,
				    updated_at = $7
				WHERE id = $8
			`, adSourceID, adHeadline, productSlug, productSKU, productName, customPitch, nowISO, id)
			err = uErr
			if err == nil && tag.RowsAffected() == 0 {
				_, err = a.Pool.Exec(ctx, `
					INSERT INTO conversations.ctwa_ad_mappings (
						id, ad_source_id, ad_headline, product_slug, product_sku, product_name,
						custom_pitch, created_by_name, created_at, updated_at
					) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
					ON CONFLICT (ad_source_id) DO UPDATE SET
						ad_headline = excluded.ad_headline,
						product_slug = excluded.product_slug,
						product_sku = excluded.product_sku,
						product_name = excluded.product_name,
						custom_pitch = excluded.custom_pitch,
						updated_at = excluded.updated_at
				`, id, adSourceID, adHeadline, productSlug, productSKU, productName, customPitch, user.Name, nowISO, nowISO)
			}
		} else {
			id = randomHexID("adm_", 4)
			_, err = a.Pool.Exec(ctx, `
				INSERT INTO conversations.ctwa_ad_mappings (
					id, ad_source_id, ad_headline, product_slug, product_sku, product_name,
					custom_pitch, created_by_name, created_at, updated_at
				) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
				ON CONFLICT (ad_source_id) DO UPDATE SET
					ad_headline = excluded.ad_headline,
					product_slug = excluded.product_slug,
					product_sku = excluded.product_sku,
					product_name = excluded.product_name,
					custom_pitch = excluded.custom_pitch,
					updated_at = excluded.updated_at
			`, id, adSourceID, adHeadline, productSlug, productSKU, productName, customPitch, user.Name, nowISO, nowISO)
		}
		if err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{
				"ok":    false,
				"error": "Failed to save ad mapping.",
			})
			return
		}
		allMaps := listCtwaAdMappingsPG(ctx, a)
		var saved any
		for _, m := range allMaps {
			if m.AdSourceID == adSourceID || m.ID == id {
				saved = m
				break
			}
		}
		if a.Hub != nil {
			a.Hub.Emit("ai:training_updated", map[string]any{"type": "ad_mapping", "id": id})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "adMapping": saved})

	case "delete_ad_mapping":
		ensureCtwaAdMappingsTablePG(ctx, a)
		id := strings.TrimSpace(jdCleanStr(body["id"], 120))
		_, _ = a.Pool.Exec(ctx, `DELETE FROM conversations.ctwa_ad_mappings WHERE id = $1`, id)
		if a.Hub != nil {
			a.Hub.Emit("ai:training_updated", map[string]any{"type": "ad_mapping_deleted", "id": id})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})

	default:
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Unsupported action"})
	}
}
