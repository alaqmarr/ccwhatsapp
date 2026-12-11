package handlers

import (
	"encoding/json"
	"net/http"
	"regexp"
	"strings"
	"time"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

type automationTeamDTO struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type automationTemplateDTO struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Category string `json:"category"`
}

type automationRuleDTO struct {
	ID               string         `json:"id"`
	Name             string         `json:"name"`
	Description      string         `json:"description"`
	TriggerType      string         `json:"triggerType"`
	TriggerCondition string         `json:"triggerCondition"`
	ActionType       string         `json:"actionType"`
	ActionPayload    map[string]any `json:"actionPayload"`
	PriorityOrder    int64          `json:"priorityOrder"`
	IsEnabled        bool           `json:"isEnabled"`
	RunsCount        int64          `json:"runsCount"`
	LastTriggeredAt  *string        `json:"lastTriggeredAt"`
	CreatedAt        string         `json:"createdAt"`
}

type orderLookupCandidate struct {
	ExplicitOrderID         *string `json:"explicitOrderId"`
	AsksAboutOrder          bool    `json:"asksAboutOrder"`
	HasExplicitOrderKeyword bool    `json:"hasExplicitOrderKeyword"`
}

type dryRunMatchedRule struct {
	ID             string `json:"id"`
	Name           string `json:"name"`
	TriggerType    string `json:"triggerType"`
	ActionType     string `json:"actionType"`
	StopFurtherAi  bool   `json:"stopFurtherAi"`
	SimulatedReply string `json:"simulatedReply,omitempty"`
	AssignedTeamID string `json:"assignedTeamId,omitempty"`
	SmartCategory  string `json:"smartCategory,omitempty"`
}

var (
	reURLStrip          = regexp.MustCompile(`(?i)https?://\S+`)
	reOrderKeyword      = regexp.MustCompile(`(?i)\b(order|orders|track|tracking|dispatch|dispatched|delivery|delivered|shipment|shipped|courier|awb|docket|lr\s*no|invoice)\b`)
	reProductModelCode  = regexp.MustCompile(`(?i)\b(cc[-_\s]?po?[-_\s]?\d{2,4}[a-z]?|ccpo?[-_\s]?\d{2,4}[a-z]?|yn[-_\s]?jw\d{3,4}|abm[-_\s]?\d{3,4}|ce53[-_\s]?[a-z0-9-]+|cw[-_\s]?\d{3,5}|f[-_\s]?(?:308|500)|sd[-_\s]?\d{3,4}[a-z0-9]*|jw[-_\s]?\d{3,4}[a-z]?|zd[-_\s]?\d{3,4}|ce[-_\s]?[a-z]{2,4}[-_\s]?\d{2,4}[a-z]*|a[345][-_\s]?t[-_\s]?stand[-_\s]?\d*|d30)\b`)
	reModelCodeClean    = regexp.MustCompile(`[-_\s]+`)
	reCPodiumHint       = regexp.MustCompile(`(?i)\bc[-\s]*podium\b|\bc[-\s]*shaped\s+pillar`)
	reBrandedOrderID    = regexp.MustCompile(`(?i)\b((?:CC|CE53|CE|ORD)-[A-Z0-9-]{3,18})\b`)
	reLabeledOrderID    = regexp.MustCompile(`(?i)\b(?:order\s*(?:id|no|number|#)|awb|docket|lr\s*no)\s*[:#-]?\s*([A-Z0-9-]{4,22})\b`)
	reStandaloneOrderID = regexp.MustCompile(`(?i)^#?([A-Z]{0,4}-?\d{4,14}|[A-Z0-9]{6,10})$`)
	reTenDigitPhone     = regexp.MustCompile(`^\d{10}$`)
	reHasDigit          = regexp.MustCompile(`\d`)
	reOrderInquiryPhrase = regexp.MustCompile(`(?i)\b(where\s+is\s+my\s+order|order\s+status|track\s+(?:my\s+)?order|dispatch\s+status|delivery\s+status|shipment\s+status|tracking\s+link|check\s+my\s+order)\b`)
)

func extractProductModelCodesGo(query string) []string {
	seen := make(map[string]struct{})
	out := make([]string, 0)
	for _, m := range reProductModelCode.FindAllStringSubmatch(query, -1) {
		if len(m) > 1 && m[1] != "" {
			norm := reModelCodeClean.ReplaceAllString(strings.ToLower(m[1]), "")
			if strings.HasPrefix(norm, "ccpo") && len(norm) > 4 && norm[4] >= '0' && norm[4] <= '9' {
				norm = "ccp0" + norm[4:]
			}
			if _, ok := seen[norm]; !ok {
				seen[norm] = struct{}{}
				out = append(out, norm)
			}
		}
	}
	if reCPodiumHint.MatchString(query) {
		if _, ok := seen["ccp053"]; !ok {
			out = append(out, "ccp053")
		}
	}
	return out
}

func extractOrderLookupCandidateGo(rawText string) orderLookupCandidate {
	trimmed := strings.TrimSpace(rawText)
	withoutURLs := strings.TrimSpace(reURLStrip.ReplaceAllString(trimmed, " "))
	lower := strings.ToLower(withoutURLs)

	hasKeyword := reOrderKeyword.MatchString(lower)
	modelCodes := extractProductModelCodesGo(withoutURLs)
	if !hasKeyword && len(modelCodes) > 0 {
		return orderLookupCandidate{ExplicitOrderID: nil, AsksAboutOrder: false, HasExplicitOrderKeyword: false}
	}

	if bm := reBrandedOrderID.FindStringSubmatch(withoutURLs); len(bm) > 1 && bm[1] != "" {
		if hasKeyword || len(modelCodes) == 0 {
			codeNorm := reNonAlnumOnly.ReplaceAllString(strings.ToLower(bm[1]), "")
			isModel := false
			for _, c := range modelCodes {
				if c == codeNorm {
					isModel = true
					break
				}
			}
			if !isModel || hasKeyword {
				v := strings.ToUpper(bm[1])
				return orderLookupCandidate{ExplicitOrderID: &v, AsksAboutOrder: true, HasExplicitOrderKeyword: hasKeyword}
			}
		}
	}

	if lm := reLabeledOrderID.FindStringSubmatch(withoutURLs); len(lm) > 1 && lm[1] != "" && reHasDigit.MatchString(lm[1]) {
		v := strings.ToUpper(lm[1])
		return orderLookupCandidate{ExplicitOrderID: &v, AsksAboutOrder: true, HasExplicitOrderKeyword: true}
	}

	if sm := reStandaloneOrderID.FindStringSubmatch(withoutURLs); len(sm) > 1 && sm[1] != "" && reHasDigit.MatchString(sm[1]) && !reTenDigitPhone.MatchString(sm[1]) {
		v := strings.ToUpper(sm[1])
		return orderLookupCandidate{ExplicitOrderID: &v, AsksAboutOrder: true, HasExplicitOrderKeyword: false}
	}

	asks := reOrderInquiryPhrase.MatchString(lower)
	return orderLookupCandidate{
		ExplicitOrderID:         nil,
		AsksAboutOrder:          asks,
		HasExplicitOrderKeyword: asks || hasKeyword,
	}
}

func matchAutomationTriggerGo(triggerType, triggerCondition, inboundText string, isNewConversation bool, buttonPayload string) bool {
	tType := strings.ToUpper(strings.TrimSpace(triggerType))
	rawCond := strings.TrimSpace(triggerCondition)
	condLower := strings.ToLower(rawCond)
	textTrimmed := strings.TrimSpace(inboundText)
	lower := strings.ToLower(textTrimmed)

	switch tType {
	case "FIRST_CONTACT":
		return isNewConversation
	case "OUT_OF_HOURS_IST":
		hour := time.Now().In(istLocation).Hour()
		return hour < 9 || hour >= 20
	case "ORDER_INQUIRY":
		det := extractOrderLookupCandidateGo(textTrimmed)
		return det.ExplicitOrderID != nil || det.AsksAboutOrder
	case "BUTTON_PAYLOAD":
		if condLower == "" {
			return false
		}
		target := strings.ToLower(firstNonEmptyStr(buttonPayload, lower))
		for _, w := range strings.Split(condLower, ",") {
			w = strings.TrimSpace(w)
			if w != "" && (target == w || lower == w) {
				return true
			}
		}
		return false
	case "EXACT":
		if condLower == "" {
			return false
		}
		for _, w := range strings.Split(condLower, ",") {
			w = strings.TrimSpace(w)
			if w != "" && lower == w {
				return true
			}
		}
		return false
	case "REGEX":
		if rawCond == "" {
			return false
		}
		rx, err := regexp.Compile("(?i)" + rawCond)
		if err != nil {
			return false
		}
		return rx.MatchString(textTrimmed)
	case "KEYWORD", "CONTAINS":
		if condLower == "" {
			return false
		}
		for _, w := range strings.Split(condLower, ",") {
			w = strings.TrimSpace(w)
			if w != "" && strings.Contains(lower, w) {
				return true
			}
		}
		return false
	default:
		return false
	}
}

func HandleAutomationsGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user := a.CurrentUser(r.Context(), r, false)
	if user == nil || !auth.HasPermission(user.Role, "inbox:view", user.Status) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Forbidden"})
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Database unavailable"})
		return
	}

	ctx := r.Context()
	teams := make([]automationTeamDTO, 0)
	if tRows, err := a.Pool.Query(ctx, `SELECT id, name FROM conversations.teams ORDER BY priority_rank ASC`); err == nil {
		for tRows.Next() {
			var t automationTeamDTO
			if tRows.Scan(&t.ID, &t.Name) == nil {
				teams = append(teams, t)
			}
		}
		tRows.Close()
	}

	templates := make([]automationTemplateDTO, 0)
	if mRows, err := a.Pool.Query(ctx, `SELECT id, name, category FROM marketing.templates WHERE approval_status = 'APPROVED' ORDER BY name ASC`); err == nil {
		for mRows.Next() {
			var tmpl automationTemplateDTO
			if mRows.Scan(&tmpl.ID, &tmpl.Name, &tmpl.Category) == nil {
				templates = append(templates, tmpl)
			}
		}
		mRows.Close()
	}

	automations := make([]automationRuleDTO, 0)
	aRows, err := a.Pool.Query(ctx, `
		SELECT id, name, COALESCE(description, ''), trigger_type, COALESCE(trigger_condition, ''),
		       action_type, COALESCE(action_payload_json, '{}'), COALESCE(priority_order, 10),
		       COALESCE(is_enabled, 1), COALESCE(runs_count, 0), last_triggered_at, COALESCE(created_at, '')
		FROM conversations.automations
		ORDER BY COALESCE(priority_order, 10) ASC, created_at DESC
	`)
	if err == nil {
		for aRows.Next() {
			var (
				rule        automationRuleDTO
				payloadJSON string
				isEnabled   int64
			)
			if sErr := aRows.Scan(
				&rule.ID, &rule.Name, &rule.Description, &rule.TriggerType, &rule.TriggerCondition,
				&rule.ActionType, &payloadJSON, &rule.PriorityOrder, &isEnabled, &rule.RunsCount,
				&rule.LastTriggeredAt, &rule.CreatedAt,
			); sErr == nil {
				rule.IsEnabled = isEnabled == 1
				rule.ActionPayload = map[string]any{}
				if payloadJSON != "" {
					_ = json.Unmarshal([]byte(payloadJSON), &rule.ActionPayload)
				}
				automations = append(automations, rule)
			}
		}
		aRows.Close()
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":                true,
		"teams":             teams,
		"approvedTemplates": templates,
		"automations":       automations,
	})
}

func HandleAutomationsPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user := a.CurrentUser(r.Context(), r, false)
	if user == nil || !auth.HasPermission(user.Role, "inbox:view", user.Status) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "Active staff access required.",
		})
		return
	}

	rawBytes, _ := runtime.ReadLimitedBody(r, 1<<20)
	var body map[string]any
	if err := json.Unmarshal(rawBytes, &body); err != nil || body == nil {
		body = map[string]any{}
	}

	action := firstNonEmptyStr(jdCleanStr(body["action"], 64), "toggle")
	if action != "test_rule" && !auth.HasPermission(user.Role, "automations:manage", user.Status) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "Manager or Admin permission required.",
		})
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "Database unavailable"})
		return
	}
	ctx := r.Context()

	switch action {
	case "toggle":
		id := jdCleanStr(body["id"], 255)
		enabledVal := int64(0)
		if b, ok := body["isEnabled"].(bool); ok && b {
			enabledVal = 1
		}
		_, err := a.Pool.Exec(ctx, `UPDATE conversations.automations SET is_enabled = $1 WHERE id = $2`, enabledVal, id)
		if err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to toggle automation"})
			return
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
		return

	case "create":
		id := randomHexID("auto_", 4)
		name := firstNonEmptyStr(jdCleanStr(body["name"], 255), "Custom Auto-Reply Rule")
		desc := firstNonEmptyStr(jdCleanStr(body["description"], 1000), "Automated WhatsApp workflow rule")
		tType := firstNonEmptyStr(jdCleanStr(body["triggerType"], 64), "CONTAINS")
		tCond := jdCleanStr(body["triggerCondition"], 1000)
		aType := firstNonEmptyStr(jdCleanStr(body["actionType"], 64), "AUTO_REPLY")
		payloadBytes := []byte("{}")
		if body["actionPayload"] != nil {
			if encoded, mErr := json.Marshal(body["actionPayload"]); mErr == nil {
				payloadBytes = encoded
			}
		}
		priority := int64(10)
		if f, ok := body["priorityOrder"].(float64); ok && f > 0 {
			priority = int64(f)
		}
		if priority < 1 {
			priority = 1
		}
		nowISO := time.Now().UTC().Format(time.RFC3339Nano)
		_, err := a.Pool.Exec(ctx, `
			INSERT INTO conversations.automations (
				id, name, description, trigger_type, trigger_condition, action_type, action_payload_json, priority_order, is_enabled, runs_count, created_at
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1, 0, $9)
		`, id, name, desc, tType, tCond, aType, string(payloadBytes), priority, nowISO)
		if err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to create automation"})
			return
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id})
		return

	case "update":
		id := strings.TrimSpace(jdCleanStr(body["id"], 255))
		if id == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Missing rule ID."})
			return
		}
		name := firstNonEmptyStr(jdCleanStr(body["name"], 255), "Custom Auto-Reply Rule")
		desc := jdCleanStr(body["description"], 1000)
		tType := firstNonEmptyStr(jdCleanStr(body["triggerType"], 64), "CONTAINS")
		tCond := jdCleanStr(body["triggerCondition"], 1000)
		aType := firstNonEmptyStr(jdCleanStr(body["actionType"], 64), "AUTO_REPLY")
		payloadBytes := []byte("{}")
		if body["actionPayload"] != nil {
			if encoded, mErr := json.Marshal(body["actionPayload"]); mErr == nil {
				payloadBytes = encoded
			}
		}
		priority := int64(10)
		if f, ok := body["priorityOrder"].(float64); ok && f > 0 {
			priority = int64(f)
		}
		if priority < 1 {
			priority = 1
		}
		_, err := a.Pool.Exec(ctx, `
			UPDATE conversations.automations
			SET name = $1,
			    description = $2,
			    trigger_type = $3,
			    trigger_condition = $4,
			    action_type = $5,
			    action_payload_json = $6,
			    priority_order = $7
			WHERE id = $8
		`, name, desc, tType, tCond, aType, string(payloadBytes), priority, id)
		if err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to update automation"})
			return
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id})
		return

	case "delete":
		id := strings.TrimSpace(jdCleanStr(body["id"], 255))
		_, err := a.Pool.Exec(ctx, `DELETE FROM conversations.automations WHERE id = $1`, id)
		if err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to delete automation"})
			return
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
		return

	case "test_rule":
		sampleText := jdCleanStr(body["sampleText"], 2000)
		isNew := false
		if b, ok := body["isFirstContact"].(bool); ok {
			isNew = b
		} else if b, ok := body["isNewConversation"].(bool); ok {
			isNew = b
		}
		buttonPayload := jdCleanStr(body["buttonPayload"], 255)

		orderLookup := extractOrderLookupCandidateGo(sampleText)
		stoppedAi := orderLookup.ExplicitOrderID != nil || orderLookup.AsksAboutOrder
		matchedRules := make([]dryRunMatchedRule, 0)

		rows, err := a.Pool.Query(ctx, `
			SELECT id, name, trigger_type, COALESCE(trigger_condition, ''), action_type, COALESCE(action_payload_json, '{}')
			FROM conversations.automations
			WHERE is_enabled = 1
			ORDER BY COALESCE(priority_order, 100) ASC, created_at ASC
		`)
		if err == nil {
			for rows.Next() {
				var rID, rName, rTrigType, rTrigCond, rActType, rPayloadJSON string
				if rows.Scan(&rID, &rName, &rTrigType, &rTrigCond, &rActType, &rPayloadJSON) != nil {
					continue
				}
				if !matchAutomationTriggerGo(rTrigType, rTrigCond, sampleText, isNew, buttonPayload) {
					continue
				}
				payload := map[string]any{}
				if rPayloadJSON != "" {
					_ = json.Unmarshal([]byte(rPayloadJSON), &payload)
				}
				stopAI := false
				switch rActType {
				case "AUTO_REPLY", "ASSIGN_TEAM", "AUTO_ASSIGN", "OPT_OUT":
					if v, has := payload["stopFurtherAi"]; has {
						if b, ok := v.(bool); ok {
							stopAI = b
						} else {
							stopAI = true
						}
					} else {
						stopAI = true
					}
				default:
					if b, ok := payload["stopFurtherAi"].(bool); ok {
						stopAI = b
					}
				}
				if stopAI {
					stoppedAi = true
				}
				matchedRules = append(matchedRules, dryRunMatchedRule{
					ID:             rID,
					Name:           rName,
					TriggerType:    rTrigType,
					ActionType:     rActType,
					StopFurtherAi:  stopAI,
					SimulatedReply: jdCleanStr(payload["replyText"], 2000),
					AssignedTeamID: jdCleanStr(payload["teamId"], 128),
					SmartCategory:  jdCleanStr(payload["smartCategory"], 128),
				})
			}
			rows.Close()
		}

		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok": true,
			"simulation": map[string]any{
				"orderLookupDetected": orderLookup,
				"matchedRules":        matchedRules,
				"wouldInvokeAcrioAi":  !stoppedAi,
			},
		})
		return

	default:
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Invalid action"})
		return
	}
}
