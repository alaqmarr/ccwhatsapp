package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"ccwhatsapp-web/internal/runtime"
)

type ecosystemEnquiryRecordDTO struct {
	ID               string  `json:"id"`
	ExternalID       string  `json:"externalId"`
	Brand            string  `json:"brand"`
	BrandLabel       string  `json:"brandLabel"`
	CustomerName     string  `json:"customerName"`
	CustomerEmail    string  `json:"customerEmail"`
	CustomerPhone    string  `json:"customerPhone"`
	ProductName      string  `json:"productName"`
	Source           string  `json:"source"`
	Message          string  `json:"message"`
	Status           string  `json:"status"`
	AiSuggestedReply string  `json:"aiSuggestedReply"`
	LastReplyText    string  `json:"lastReplyText"`
	LastReplyChannel string  `json:"lastReplyChannel"`
	RepliedByName    string  `json:"repliedByName"`
	RepliedAt        *string `json:"repliedAt"`
	ConversationID   *string `json:"conversationId"`
	ClaimedByID      string  `json:"claimedById"`
	ClaimedByName    string  `json:"claimedByName"`
	ClaimedAt        *string `json:"claimedAt"`
	CreatedAt        string  `json:"createdAt"`
	UpdatedAt        string  `json:"updatedAt"`
}

type evaluatedEnquiryMatchedItemDTO struct {
	Name       string   `json:"name"`
	BrandLabel string   `json:"brandLabel"`
	ShortURL   string   `json:"shortUrl"`
	PriceInr   *float64 `json:"priceInr"`
}

type evaluatedWebsiteEnquiryDTO struct {
	SmartReplyText      string                           `json:"smartReplyText"`
	WhatsappSummaryText string                           `json:"whatsappSummaryText"`
	SmartCategory       string                           `json:"smartCategory"`
	Priority            string                           `json:"priority"`
	RecommendedTeamID   string                           `json:"recommendedTeamId"`
	MatchedItems        []evaluatedEnquiryMatchedItemDTO `json:"matchedItems"`
}

var (
	ecoClaimColsOnce sync.Once
	enqSyncInFlight  sync.Map
	reEnqPrefixStrip = regexp.MustCompile(`^(?:cc_|ce53_|ce_)`)
	reEnqExtKeyStrip = regexp.MustCompile(`^(?:CLASSIC_CONCEPTS:|CLASSIC_EDGE_53:)`)
	reEnqStaffNote   = regexp.MustCompile(`(?i)\[Staff Note(?:\s*/\s*Tone)?:\s*([^\]]+)\]`)
	reEnqDecline     = regexp.MustCompile(`(?i)\b(we\s+don'?t\s+deal|do\s+not\s+deal|we\s+do\s+not\s+make|don'?t\s+make|don'?t\s+manufacture|do\s+not\s+manufacture|we\s+don'?t\s+(?:supply|sell|offer|provide)|not\s+in\s+our\s+range|out\s+of\s+scope)\b`)
	reEnqTestProbe   = regexp.MustCompile(`(?i)^(?:test|testing|abcd|dummy|sample|asdf)$`)
	reEnqMachines    = regexp.MustCompile(`(?i)\b(machine|machines|laser|router|polish|polishing|diamond|bending|bender|heater|yn|ce53|blade|cutter)\b`)
	reEnqPodiums     = regexp.MustCompile(`(?i)\b(podium|lectern|pulpit|stage|auditorium)\b`)
	reEnqTrophies    = regexp.MustCompile(`(?i)\b(trophy|trophies|memento|mementos|award|plaque)\b`)
	reEnqHotel       = regexp.MustCompile(`(?i)\b(hotel|banquet|menu|qr|resort|table\s*stand)\b`)
	reEnqCustom      = regexp.MustCompile(`(?i)\b(cover|guard|enclosure|box|custom|mm|inch|corian|solid\s*surface|cladding|sheet|block)\b`)
	reEnqUrgent      = regexp.MustCompile(`(?i)urgent|tomorrow|friday|today|week`)
	reEnqMachineTag  = regexp.MustCompile(`(?i)^\[Machine:\s*[^\]]+\]\s*`)
)

func ensureEnquiriesClaimColsPG(ctx context.Context, a *runtime.App) {
	if a == nil || a.Pool == nil {
		return
	}
	ecoClaimColsOnce.Do(func() {
		_, _ = a.Pool.Exec(ctx, `ALTER TABLE crm_orders.ecosystem_enquiries ADD COLUMN IF NOT EXISTS claimed_by_id TEXT DEFAULT ''`)
		_, _ = a.Pool.Exec(ctx, `ALTER TABLE crm_orders.ecosystem_enquiries ADD COLUMN IF NOT EXISTS claimed_by_name TEXT DEFAULT ''`)
		_, _ = a.Pool.Exec(ctx, `ALTER TABLE crm_orders.ecosystem_enquiries ADD COLUMN IF NOT EXISTS claimed_at TEXT`)
	})
}

func brandLabelForCodeGo(brand string) string {
	if brand == "CLASSIC_EDGE_53" {
		return "Classic Edge 53 (classicedge53.com)"
	}
	return "Classic Concepts (classicconcepts.in)"
}

func upsertEcosystemEnquiryPG(ctx context.Context, a *runtime.App, params map[string]any) *ecosystemEnquiryRecordDTO {
	if a == nil || a.Pool == nil {
		return nil
	}
	ensureEnquiriesClaimColsPG(ctx, a)

	brand := "CLASSIC_CONCEPTS"
	if fmt.Sprintf("%v", params["brand"]) == "CLASSIC_EDGE_53" {
		brand = "CLASSIC_EDGE_53"
	}
	cleanExt := strings.TrimSpace(reEnqPrefixStrip.ReplaceAllString(jdCleanStr(params["externalId"], 160), ""))
	if cleanExt == "" {
		cleanExt = randomHexID("", 5)
	}
	prefix := "cc"
	if brand == "CLASSIC_EDGE_53" {
		prefix = "ce53"
	}
	id := prefix + "_" + cleanExt
	brandLabel := brandLabelForCodeGo(brand)
	nowISO := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")

	var exStatus, exCreatedAt, exAi, exLastReply, exLastChan, exRepBy string
	var exRepAt, exConvID *string
	_ = a.Pool.QueryRow(ctx, `
		SELECT COALESCE(status, 'New'), COALESCE(created_at, ''), COALESCE(ai_suggested_reply, ''),
		       COALESCE(last_reply_text, ''), COALESCE(last_reply_channel, ''), COALESCE(replied_by_name, ''),
		       replied_at, conversation_id
		FROM crm_orders.ecosystem_enquiries WHERE id = $1 LIMIT 1
	`, id).Scan(&exStatus, &exCreatedAt, &exAi, &exLastReply, &exLastChan, &exRepBy, &exRepAt, &exConvID)

	finalStatus := "New"
	if strings.EqualFold(jdCleanStr(params["status"], 40), "replied") || strings.EqualFold(exStatus, "replied") {
		finalStatus = "Replied"
	}
	finalCreatedAt := firstNonEmptyStr(strings.TrimSpace(jdCleanStr(params["createdAt"], 80)), exCreatedAt, nowISO)
	finalAi := firstNonEmptyStr(strings.TrimSpace(jdCleanStr(params["aiSuggestedReply"], 6000)), exAi)
	finalLastReply := firstNonEmptyStr(strings.TrimSpace(jdCleanStr(params["lastReplyText"], 6000)), exLastReply)
	finalLastChan := firstNonEmptyStr(strings.TrimSpace(jdCleanStr(params["lastReplyChannel"], 40)), exLastChan)
	finalRepBy := firstNonEmptyStr(strings.TrimSpace(jdCleanStr(params["repliedByName"], 120)), exRepBy)

	var finalRepAt *string
	if rAt := strings.TrimSpace(jdCleanStr(params["repliedAt"], 80)); rAt != "" {
		finalRepAt = &rAt
	} else if exRepAt != nil {
		finalRepAt = exRepAt
	} else if finalStatus == "Replied" {
		finalRepAt = &nowISO
	}

	var finalConvID *string
	if cid := strings.TrimSpace(jdCleanStr(params["conversationId"], 120)); cid != "" {
		finalConvID = &cid
	} else if exConvID != nil {
		finalConvID = exConvID
	}

	custName := firstNonEmptyStr(strings.TrimSpace(jdCleanStr(params["customerName"], 160)), "Customer")
	custEmail := strings.TrimSpace(jdCleanStr(params["customerEmail"], 200))
	custPhone := strings.TrimSpace(jdCleanStr(params["customerPhone"], 60))
	prodName := strings.TrimSpace(jdCleanStr(params["productName"], 240))
	srcDefault := "Classic Concepts Website"
	if brand == "CLASSIC_EDGE_53" {
		srcDefault = "Classic Edge 53 Website"
	}
	src := firstNonEmptyStr(strings.TrimSpace(jdCleanStr(params["source"], 160)), srcDefault)
	msgTxt := jdCleanStr(params["message"], 6000)

	_, _ = a.Pool.Exec(ctx, `
		INSERT INTO crm_orders.ecosystem_enquiries (
			id, external_id, brand, brand_label, customer_name, customer_email, customer_phone,
			product_name, source, message, status, ai_suggested_reply, last_reply_text,
			last_reply_channel, replied_by_name, replied_at, conversation_id, created_at, updated_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
		ON CONFLICT (id) DO UPDATE SET
			customer_name = COALESCE(NULLIF(excluded.customer_name, ''), crm_orders.ecosystem_enquiries.customer_name),
			customer_email = COALESCE(NULLIF(excluded.customer_email, ''), crm_orders.ecosystem_enquiries.customer_email),
			customer_phone = COALESCE(NULLIF(excluded.customer_phone, ''), crm_orders.ecosystem_enquiries.customer_phone),
			product_name = COALESCE(NULLIF(excluded.product_name, ''), crm_orders.ecosystem_enquiries.product_name),
			source = COALESCE(NULLIF(excluded.source, ''), crm_orders.ecosystem_enquiries.source),
			message = COALESCE(NULLIF(excluded.message, ''), crm_orders.ecosystem_enquiries.message),
			status = excluded.status,
			ai_suggested_reply = COALESCE(NULLIF(excluded.ai_suggested_reply, ''), crm_orders.ecosystem_enquiries.ai_suggested_reply),
			last_reply_text = COALESCE(NULLIF(excluded.last_reply_text, ''), crm_orders.ecosystem_enquiries.last_reply_text),
			last_reply_channel = COALESCE(NULLIF(excluded.last_reply_channel, ''), crm_orders.ecosystem_enquiries.last_reply_channel),
			replied_by_name = COALESCE(NULLIF(excluded.replied_by_name, ''), crm_orders.ecosystem_enquiries.replied_by_name),
			replied_at = COALESCE(excluded.replied_at, crm_orders.ecosystem_enquiries.replied_at),
			conversation_id = COALESCE(excluded.conversation_id, crm_orders.ecosystem_enquiries.conversation_id),
			updated_at = excluded.updated_at
	`, id, cleanExt, brand, brandLabel, custName, custEmail, custPhone,
		prodName, src, msgTxt, finalStatus, finalAi, finalLastReply,
		finalLastChan, finalRepBy, finalRepAt, finalConvID, finalCreatedAt, nowISO)

	var out ecosystemEnquiryRecordDTO
	if a.Pool.QueryRow(ctx, `
		SELECT id, external_id, brand, brand_label, customer_name, COALESCE(customer_email, ''),
		       COALESCE(customer_phone, ''), COALESCE(product_name, ''), COALESCE(source, 'Website Form'),
		       message, COALESCE(status, 'New'), COALESCE(ai_suggested_reply, ''), COALESCE(last_reply_text, ''),
		       COALESCE(last_reply_channel, ''), COALESCE(replied_by_name, ''), replied_at, conversation_id,
		       COALESCE(claimed_by_id, ''), COALESCE(claimed_by_name, ''), claimed_at, created_at, updated_at
		FROM crm_orders.ecosystem_enquiries WHERE id = $1 LIMIT 1
	`, id).Scan(
		&out.ID, &out.ExternalID, &out.Brand, &out.BrandLabel, &out.CustomerName, &out.CustomerEmail,
		&out.CustomerPhone, &out.ProductName, &out.Source, &out.Message, &out.Status, &out.AiSuggestedReply,
		&out.LastReplyText, &out.LastReplyChannel, &out.RepliedByName, &out.RepliedAt, &out.ConversationID,
		&out.ClaimedByID, &out.ClaimedByName, &out.ClaimedAt, &out.CreatedAt, &out.UpdatedAt,
	) == nil {
		return &out
	}
	return &ecosystemEnquiryRecordDTO{
		ID:               id,
		ExternalID:       cleanExt,
		Brand:            brand,
		BrandLabel:       brandLabel,
		CustomerName:     custName,
		CustomerEmail:    custEmail,
		CustomerPhone:    custPhone,
		ProductName:      prodName,
		Source:           src,
		Message:          msgTxt,
		Status:           finalStatus,
		AiSuggestedReply: finalAi,
		LastReplyText:    finalLastReply,
		LastReplyChannel: finalLastChan,
		RepliedByName:    finalRepBy,
		RepliedAt:        finalRepAt,
		ConversationID:   finalConvID,
		CreatedAt:        finalCreatedAt,
		UpdatedAt:        nowISO,
	}
}

func triggerRemoteEnquiriesBridgeSyncGo(ctx context.Context, a *runtime.App, wait bool) {
	if a == nil || a.Pool == nil || a.Cfg == nil {
		return
	}
	if a.Cfg.NodeEnv == "test" || a.Cfg.WhatsAppForceSandbox {
		return
	}
	bridgeKey := strings.TrimSpace(a.Cfg.EcosystemBridgeKey)
	if bridgeKey == "" && a.Cfg.NodeEnv != "production" {
		bridgeKey = "cc_ecosystem_dev_bridge_key"
	}
	if bridgeKey == "" {
		return
	}
	flightKey := poolCacheKeyPrefix(a) + "enq:remote"
	if _, loaded := enqSyncInFlight.LoadOrStore(flightKey, true); loaded {
		return
	}
	run := func(runCtx context.Context) {
		defer enqSyncInFlight.Delete(flightKey)
		targets := []struct {
			url   string
			brand string
		}{
			{url: strings.TrimRight(firstNonEmptyStr(a.Cfg.ClassicConceptsInternalURL, "https://classicconcepts.in"), "/"), brand: "CLASSIC_CONCEPTS"},
			{url: strings.TrimRight(firstNonEmptyStr(a.Cfg.ClassicEdgeInternalURL, "https://classicedge53.com"), "/"), brand: "CLASSIC_EDGE_53"},
		}
		var wg sync.WaitGroup
		httpClient := sharedHTTPClient(1500 * time.Millisecond)
		syncedAny := false
		var syncedMu sync.Mutex
		for _, t := range targets {
			if strings.Contains(strings.ToLower(t.url), "localhost") || strings.Contains(t.url, "127.0.0.1") {
				continue
			}
			wg.Add(1)
			go func(baseURL, bCode string) {
				defer wg.Done()
				reqCtx, cancel := context.WithTimeout(runCtx, 1500*time.Millisecond)
				defer cancel()
				req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, baseURL+"/api/internal/bridge?action=enquiries&limit=100", nil)
				if err != nil {
					return
				}
				req.Header.Set("x-cc-bridge-key", bridgeKey)
				resp, err := httpClient.Do(req)
				if err != nil {
					return
				}
				rawB, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
				_ = resp.Body.Close()
				if resp.StatusCode < 200 || resp.StatusCode >= 300 {
					return
				}
				var parsed struct {
					Enquiries []map[string]any `json:"enquiries"`
				}
				if json.Unmarshal(rawB, &parsed) != nil {
					return
				}
				for _, e := range parsed.Enquiries {
					msgC := reEnqMachineTag.ReplaceAllString(jdCleanStr(e["message"], 4000), "")
					upsertEcosystemEnquiryPG(runCtx, a, map[string]any{
						"externalId":    e["id"],
						"brand":         bCode,
						"customerName":  firstNonEmptyStr(jdCleanStr(e["name"], 160), "Customer"),
						"customerEmail": e["email"],
						"customerPhone": e["phone"],
						"productName":   e["productName"],
						"source":        e["source"],
						"message":       msgC,
						"status":        firstNonEmptyStr(jdCleanStr(e["status"], 40), "New"),
						"createdAt":     e["createdAt"],
					})
					syncedMu.Lock()
					syncedAny = true
					syncedMu.Unlock()
				}
			}(t.url, t.brand)
		}
		wg.Wait()
		if syncedAny {
			invalidateEnquiriesCachePG(a)
		}
	}
	if wait {
		run(ctx)
		return
	}
	go func() {
		bgCtx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
		defer cancel()
		run(bgCtx)
	}()
}

func syncAndListEcosystemEnquiriesPG(ctx context.Context, a *runtime.App, brand, status, search string, limit int, forceSync ...bool) []ecosystemEnquiryRecordDTO {
	if a == nil || a.Pool == nil {
		return []ecosystemEnquiryRecordDTO{}
	}
	ensureEnquiriesClaimColsPG(ctx, a)

	syncExplicit := len(forceSync) > 0 && forceSync[0]
	syncThrottleKey := poolCacheKeyPrefix(a) + "enq:sync"
	lastSync, syncedRecently := enqSyncThrottleCache.Get(syncThrottleKey)
	shouldRunSync := syncExplicit || !syncedRecently || time.Since(lastSync) >= 30*time.Second
	if shouldRunSync {
		enqSyncThrottleCache.Set(syncThrottleKey, time.Now(), 30*time.Second)
		triggerRemoteEnquiriesBridgeSyncGo(ctx, a, syncExplicit)

		// Merge recent website_enquiry_sync_logs rows not yet projected (skip already projected IDs in 1 query)
		sRows, sErr := a.Pool.Query(ctx, `
			SELECT external_key, brand, COALESCE(customer_name, 'Customer'), COALESCE(customer_phone, ''),
			       COALESCE(customer_email, ''), conversation_id, COALESCE(smart_reply_text, ''), COALESCE(created_at, '')
			FROM crm_orders.website_enquiry_sync_logs
			ORDER BY created_at DESC LIMIT 100
		`)
		if sErr == nil {
			type sLog struct {
				computedID, extID, br, cName, cPhone, cEmail, aiRep, cAt string
				convID                                                   *string
			}
			var sls []sLog
			candidateIDs := make([]string, 0, 100)
			for sRows.Next() {
				var extKey, br, cName, cPhone, cEmail, aiRep, cAt string
				var convID *string
				if sRows.Scan(&extKey, &br, &cName, &cPhone, &cEmail, &convID, &aiRep, &cAt) == nil {
					bCode := "CLASSIC_CONCEPTS"
					prefix := "cc_"
					if br == "CLASSIC_EDGE_53" {
						bCode = "CLASSIC_EDGE_53"
						prefix = "ce53_"
					}
					extID := reEnqExtKeyStrip.ReplaceAllString(extKey, "")
					cleanExt := strings.TrimSpace(reEnqPrefixStrip.ReplaceAllString(extID, ""))
					if extID == "" || cleanExt == "" {
						continue
					}
					cid := prefix + cleanExt
					sls = append(sls, sLog{
						computedID: cid, extID: extID, br: bCode, cName: cName, cPhone: cPhone,
						cEmail: cEmail, convID: convID, aiRep: aiRep, cAt: cAt,
					})
					candidateIDs = append(candidateIDs, cid)
				}
			}
			sRows.Close()

			if len(sls) > 0 {
				existingIDs := make(map[string]bool, len(sls))
				if exRows, exErr := a.Pool.Query(ctx, `SELECT id FROM crm_orders.ecosystem_enquiries WHERE id = ANY($1)`, candidateIDs); exErr == nil {
					for exRows.Next() {
						var exID string
						if exRows.Scan(&exID) == nil {
							existingIDs[exID] = true
						}
					}
					exRows.Close()
				}
				for _, x := range sls {
					if existingIDs[x.computedID] {
						continue
					}
					cidStr := ""
					if x.convID != nil {
						cidStr = *x.convID
					}
					upsertEcosystemEnquiryPG(ctx, a, map[string]any{
						"externalId":       x.extID,
						"brand":            x.br,
						"customerName":     firstNonEmptyStr(x.cName, "Customer"),
						"customerEmail":    x.cEmail,
						"customerPhone":    x.cPhone,
						"source":           brandLabelForCodeGo(x.br),
						"message":          x.aiRep,
						"aiSuggestedReply": x.aiRep,
						"conversationId":   cidStr,
						"createdAt":        x.cAt,
					})
				}
			}
		}
	}

	var clauses []string
	var args []any
	addArg := func(v any) string {
		args = append(args, v)
		return fmt.Sprintf("$%d", len(args))
	}
	if brand == "CLASSIC_CONCEPTS" || brand == "CLASSIC_EDGE_53" {
		clauses = append(clauses, "brand = "+addArg(brand))
	}
	if status == "New" || status == "Replied" {
		clauses = append(clauses, "status = "+addArg(status))
	}
	if s := strings.TrimSpace(search); s != "" {
		pat := "%" + s + "%"
		ph := addArg(pat)
		clauses = append(clauses, fmt.Sprintf("(customer_name ILIKE %s OR customer_email ILIKE %s OR customer_phone ILIKE %s OR message ILIKE %s OR product_name ILIKE %s)", ph, ph, ph, ph, ph))
	}
	whereSQL := ""
	if len(clauses) > 0 {
		whereSQL = "WHERE " + strings.Join(clauses, " AND ")
	}
	if limit <= 0 || limit > 500 {
		limit = 250
	}
	limPH := addArg(limit)

	rows, err := a.Pool.Query(ctx, `
		SELECT id, external_id, brand, brand_label, customer_name, COALESCE(customer_email, ''),
		       COALESCE(customer_phone, ''), COALESCE(product_name, ''), COALESCE(source, 'Website Form'),
		       message, COALESCE(status, 'New'), COALESCE(ai_suggested_reply, ''), COALESCE(last_reply_text, ''),
		       COALESCE(last_reply_channel, ''), COALESCE(replied_by_name, ''), replied_at, conversation_id,
		       COALESCE(claimed_by_id, ''), COALESCE(claimed_by_name, ''), claimed_at, created_at, updated_at
		FROM crm_orders.ecosystem_enquiries
		`+whereSQL+`
		ORDER BY CASE WHEN status = 'New' THEN 0 ELSE 1 END, created_at DESC
		LIMIT `+limPH, args...)
	if err != nil {
		return []ecosystemEnquiryRecordDTO{}
	}
	defer rows.Close()

	out := make([]ecosystemEnquiryRecordDTO, 0)
	for rows.Next() {
		var r ecosystemEnquiryRecordDTO
		if rows.Scan(
			&r.ID, &r.ExternalID, &r.Brand, &r.BrandLabel, &r.CustomerName, &r.CustomerEmail,
			&r.CustomerPhone, &r.ProductName, &r.Source, &r.Message, &r.Status, &r.AiSuggestedReply,
			&r.LastReplyText, &r.LastReplyChannel, &r.RepliedByName, &r.RepliedAt, &r.ConversationID,
			&r.ClaimedByID, &r.ClaimedByName, &r.ClaimedAt, &r.CreatedAt, &r.UpdatedAt,
		) == nil {
			out = append(out, r)
		}
	}
	return out
}

func syncWebsiteEnquiryStatusAcrossSitesGo(ctx context.Context, a *runtime.App, brand, externalID, replyMessage string, sendEmailOnSite bool) (bridgeUpdated, dbUpdated, emailDeliveredBySite bool, emailErr string) {
	if a == nil || a.Cfg == nil || a.Cfg.NodeEnv == "test" {
		return false, false, false, ""
	}
	bridgeKey := strings.TrimSpace(a.Cfg.EcosystemBridgeKey)
	if bridgeKey == "" {
		return false, false, false, ""
	}
	baseURL := strings.TrimRight(firstNonEmptyStr(a.Cfg.ClassicConceptsInternalURL, "https://classicconcepts.in"), "/")
	if brand == "CLASSIC_EDGE_53" {
		baseURL = strings.TrimRight(firstNonEmptyStr(a.Cfg.ClassicEdgeInternalURL, "https://classicedge53.com"), "/")
	}
	if strings.Contains(strings.ToLower(baseURL), "localhost") || strings.Contains(baseURL, "127.0.0.1") {
		return false, false, false, ""
	}

	payload, _ := json.Marshal(map[string]any{
		"action":          "mark_enquiry_replied",
		"enquiryId":       externalID,
		"replyMessage":    replyMessage,
		"sendEmailOnSite": sendEmailOnSite,
	})
	reqCtx, cancel := context.WithTimeout(ctx, 3500*time.Millisecond)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, baseURL+"/api/internal/bridge", bytes.NewReader(payload))
	if err != nil {
		return false, false, false, ""
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("x-cc-bridge-key", bridgeKey)
	resp, err := sharedHTTPClient(3500 * time.Millisecond).Do(req)
	if err != nil {
		return false, false, false, ""
	}
	rawB, _ := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
	_ = resp.Body.Close()
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		var parsed map[string]any
		if json.Unmarshal(rawB, &parsed) == nil && parsed["ok"] == true {
			bridgeUpdated = true
			dbUpdated = parsed["dbUpdated"] == true
			emailDeliveredBySite = parsed["emailDelivered"] == true
			if parsed["emailError"] != nil {
				emailErr = fmt.Sprintf("%v", parsed["emailError"])
			}
		}
	}
	return bridgeUpdated, dbUpdated, emailDeliveredBySite, emailErr
}

func evaluateWebsiteEnquiryWithAiPG(ctx context.Context, a *runtime.App, brand, customerName, customerPhone, productName, message, keyRole string) evaluatedWebsiteEnquiryDTO {
	started := time.Now()
	firstName := "there"
	if fields := strings.Fields(strings.TrimSpace(customerName)); len(fields) > 0 {
		firstName = fields[0]
	}

	staffNote := ""
	if m := reEnqStaffNote.FindStringSubmatch(message); len(m) >= 2 {
		staffNote = strings.TrimSpace(m[1])
	}
	cleanMsg := strings.TrimSpace(reEnqStaffNote.ReplaceAllString(message, ""))
	isStaffDecline := staffNote != "" && reEnqDecline.MatchString(staffNote)
	isTestProbe := (reEnqTestProbe.MatchString(cleanMsg) && productName == "") || reEnqTestProbe.MatchString(cleanMsg)

	combinedQuery := strings.TrimSpace(productName + " " + cleanMsg)
	lower := strings.ToLower(combinedQuery)

	catalog := getCachedEcosystemCatalogGo(ctx, a)
	var matches []ecosystemCatalogItem
	if !isStaffDecline && !isTestProbe {
		matches = searchEcosystemCatalogGo(catalog.AllItems, combinedQuery, 4)
	}

	smartCategory := "General Enquiry"
	if brand == "CLASSIC_EDGE_53" {
		smartCategory = "Acrylic Machines (CE53)"
	}
	priority := "HIGH"
	if isStaffDecline || isTestProbe {
		priority = "NORMAL"
	} else {
		switch {
		case reEnqMachines.MatchString(lower):
			smartCategory = "Acrylic Machines (CE53)"
			priority = "HIGH"
		case reEnqPodiums.MatchString(lower):
			smartCategory = "Podiums & Stage"
			if reEnqUrgent.MatchString(lower) {
				priority = "URGENT"
			} else {
				priority = "HIGH"
			}
		case reEnqTrophies.MatchString(lower):
			smartCategory = "Awards & Trophies"
		case reEnqHotel.MatchString(lower):
			smartCategory = "Hotel & Banquet"
		case reEnqCustom.MatchString(lower):
			smartCategory = "Custom Fabrication"
		}
	}

	brandName := "Classic Concepts"
	if brand == "CLASSIC_EDGE_53" {
		brandName = "Classic Edge 53"
	}

	matchedDTOs := make([]evaluatedEnquiryMatchedItemDTO, 0, len(matches))
	var matchContextLines []string
	for _, m := range matches {
		cName := cleanDisplayProductNameGo(m.Name)
		sURL := firstNonEmptyStr(m.ShortURL, m.URL)
		matchedDTOs = append(matchedDTOs, evaluatedEnquiryMatchedItemDTO{
			Name:       cName,
			BrandLabel: m.BrandLabel,
			ShortURL:   sURL,
			PriceInr:   m.BasePrice,
		})
		pTxt := "Price on Request"
		if m.BasePrice != nil && *m.BasePrice > 0 {
			pTxt = fmt.Sprintf("Rs. %s", formatInrPlainGo(fmt.Sprintf("%.0f", *m.BasePrice)))
		}
		matchContextLines = append(matchContextLines, fmt.Sprintf("* %s (%s): %s | Link: %s", cName, m.BrandLabel, pTxt, sURL))
	}

	if isTestProbe {
		testWA := fmt.Sprintf("Hi %s, thanks for reaching out to *%s*. Please reply with the product or requirement you need help with.", firstName, brandName)
		return evaluatedWebsiteEnquiryDTO{
			SmartReplyText:      strings.ReplaceAll(testWA, "*", ""),
			WhatsappSummaryText: testWA,
			SmartCategory:       "General Enquiry",
			Priority:            "NORMAL",
			RecommendedTeamID:   "team_sales",
			MatchedItems:        []evaluatedEnquiryMatchedItemDTO{},
		}
	}

	role := "client"
	if strings.EqualFold(strings.TrimSpace(keyRole), "admin") {
		role = "admin"
	}
	apiKey, _ := resolveSharedAnthropicAPIKeyPG(ctx, a, role)

	if apiKey != "" {
		ctxBlock := strings.Join(matchContextLines, "\n")
		if isStaffDecline {
			ctxBlock = "Matched Products: NONE (Staff confirmed we do not deal in this item; do NOT pitch any products or machines)."
		} else if ctxBlock == "" {
			ctxBlock = "No direct ready catalog match; confirm whether custom fabrication applies or ask 1 to 2 short clarifying details."
		}
		prodShow := "General"
		if productName != "" {
			prodShow = cleanDisplayProductNameGo(productName)
		}
		noteLine := ""
		if staffNote != "" {
			noteLine = "\nStaff Note / Instruction: " + staffNote
		}
		aiRes := callClaudeHaikuMessagesGo(ctx, claudeCallParams{
			APIKey:          apiKey,
			MaxTokens:       1000,
			Effort:          "low",
			DisableThinking: true,
			TimeoutMs:       24000,
			System: `You draft concise, plain-English enquiry replies for Classic Concepts (acrylic products) & Classic Edge 53 (acrylic machines) matching the Brand specified in context.
RULES:
1. Address the customer's first name politely in simple everyday English. Keep replies crisp and direct (3 to 6 short lines).
2. If [Staff Note / Instruction] says we do not deal in or cannot make the requested item, politely decline in 2 to 4 short lines and STOP.
3. Otherwise answer what they asked using ONLY verified https://ccapl.cc/<id> shortlinks and prices in context, and ask 1 to 2 practical details (quantity, delivery city, or size).
4. Zero em-dashes, zero double-hyphens, zero buzzwords.
Return ONLY valid JSON:
{
  "smartCategory": "Default or refined category string",
  "priority": "NORMAL | HIGH | URGENT",
  "smartReplyText": "Concise email-friendly plain text reply",
  "whatsappSummaryText": "Concise WhatsApp-formatted reply (*bold* + shortlinks)"
}`,
			Messages: []claudeMessageInput{
				{
					Role: "user",
					Content: fmt.Sprintf("Brand: %s\nCustomer: %s (First Name: %s)\nDefault Category: %s\nDefault Priority: %s\nProduct Selected: %s\nCustomer Enquiry: %s%s\n%s",
						brandName, customerName, firstName, smartCategory, priority, prodShow, firstNonEmptyStr(cleanMsg, message), noteLine, ctxBlock),
				},
			},
		})
		if aiRes.Ok && aiRes.Text != "" {
			var parsed struct {
				SmartCategory       string `json:"smartCategory"`
				Priority            string `json:"priority"`
				SmartReplyText      string `json:"smartReplyText"`
				WhatsappSummaryText string `json:"whatsappSummaryText"`
			}
			if parseClaudeJSONGo(aiRes.Text, &parsed) && strings.TrimSpace(parsed.SmartReplyText) != "" {
				cleanEmail := strings.ReplaceAll(sanitizePlainEnglishGo(parsed.SmartReplyText), "*", "")
				cleanWA := formatWhatsAppOutboundTextGo(firstNonEmptyStr(parsed.WhatsappSummaryText, parsed.SmartReplyText))
				resCat := firstNonEmptyStr(parsed.SmartCategory, smartCategory)
				if isStaffDecline {
					resCat = "General Enquiry"
				}
				resPri := firstNonEmptyStr(parsed.Priority, priority)
				logSite := "CLASSIC_CONCEPTS"
				if brand == "CLASSIC_EDGE_53" {
					logSite = "CLASSIC_EDGE_53"
				}
				recordAndBroadcastAiLogPG(ctx, a, aiTraceLogEntry{
					Website:                logSite,
					WebsiteLabel:           brandLabelForCodeGo(logSite),
					Feature:                "Website Form Enquiry AI Evaluator",
					Actor:                  customerName,
					Question:               message,
					Model:                  lockedClaudeModel,
					Effort:                 "low",
					OutcomeSource:          "LIVE_AI",
					ResponseCacheStatus:    "BYPASS",
					CatalogCacheStatus:     firstNonEmptyStr(catalog.CCCacheTier, "HIT"),
					ProductLookupTriggered: !isStaffDecline,
					ProductLookupQuery:     combinedQuery,
					ProductLookupTotalScanned: int64(len(catalog.AllItems)),
					Response:               cleanWA,
					DurationMs:             time.Since(started).Milliseconds(),
					TokenUsage:             aiRes.Usage,
				})
				return evaluatedWebsiteEnquiryDTO{
					SmartReplyText:      cleanEmail,
					WhatsappSummaryText: cleanWA,
					SmartCategory:       resCat,
					Priority:            resPri,
					RecommendedTeamID:   "team_sales",
					MatchedItems:        matchedDTOs,
				}
			}
		}
	}

	// Plain-English fallback when API key missing or mock disabled
	if isStaffDecline {
		declineTxt := fmt.Sprintf("Hi %s,\n\nThank you for reaching out to %s. At present we do not supply or manufacture the item mentioned in your message.\n\nIf you need custom acrylic displays, podiums, trophies, or machines in the future, please feel free to contact us.", firstName, brandName)
		return evaluatedWebsiteEnquiryDTO{
			SmartReplyText:      declineTxt,
			WhatsappSummaryText: declineTxt,
			SmartCategory:       "General Enquiry",
			Priority:            "NORMAL",
			RecommendedTeamID:   "team_sales",
			MatchedItems:        []evaluatedEnquiryMatchedItemDTO{},
		}
	}

	fallbackWA := fmt.Sprintf("Hi %s,\n\nThank you for contacting *%s* regarding %s. Our team has received your enquiry.\n\nPlease share your required quantity, size, or delivery city so we can send the exact quotation.", firstName, brandName, firstNonEmptyStr(productName, "your requirement"))
	if len(matchedDTOs) > 0 {
		fallbackWA = fmt.Sprintf("Hi %s,\n\nThank you for contacting *%s*. Here is the matching product link from our catalog:\n* %s: %s\n\nPlease share your quantity and delivery city so our Sales Team can confirm the quotation.", firstName, brandName, matchedDTOs[0].Name, matchedDTOs[0].ShortURL)
	}
	return evaluatedWebsiteEnquiryDTO{
		SmartReplyText:      strings.ReplaceAll(fallbackWA, "*", ""),
		WhatsappSummaryText: fallbackWA,
		SmartCategory:       smartCategory,
		Priority:            priority,
		RecommendedTeamID:   "team_sales",
		MatchedItems:        matchedDTOs,
	}
}

func HandleEnquiriesGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if _, ok := requireActiveInternalUser(a, w, r); !ok {
		return
	}

	q := r.URL.Query()
	brand := firstNonEmptyStr(strings.TrimSpace(q.Get("brand")), "ALL")
	status := firstNonEmptyStr(strings.TrimSpace(q.Get("status")), "ALL")
	search := strings.TrimSpace(q.Get("search"))
	lim := 250
	if n := int(parseMoneyNumberGo(q.Get("limit"))); n >= 1 && n <= 500 {
		lim = n
	}

	forceSync := q.Get("sync") == "1"
	isDefaultUnfiltered := brand == "ALL" && status == "ALL" && search == "" && lim == 250 && !forceSync
	cacheKey := ""
	if isDefaultUnfiltered {
		cacheKey = "enquiries:" + poolCacheKeyPrefix(a) + brand + "|" + status + "|" + search + "|" + fmt.Sprintf("%d", lim)
	}
	_ = getOrComputeJSONCache(ctx, w, cacheKey, 10*time.Second, func(ctx context.Context) (any, error) {

		enquiries := syncAndListEcosystemEnquiriesPG(ctx, a, brand, status, search, lim, forceSync)

	var totalCnt, newCnt, repCnt, ccCnt, ceCnt int
	if isDefaultUnfiltered && len(enquiries) < 250 {
		totalCnt = len(enquiries)
		for _, e := range enquiries {
			if e.Status == "New" {
				newCnt++
			} else if e.Status == "Replied" {
				repCnt++
			}
			if e.Brand == "CLASSIC_CONCEPTS" {
				ccCnt++
			} else if e.Brand == "CLASSIC_EDGE_53" {
				ceCnt++
			}
		}
	} else if a != nil && a.Pool != nil {
		var tC, nC, rC, c1C, c2C int64
		_ = a.Pool.QueryRow(ctx, `
			SELECT COUNT(*),
			       COALESCE(SUM(CASE WHEN COALESCE(status, 'New') = 'New' THEN 1 ELSE 0 END), 0),
			       COALESCE(SUM(CASE WHEN status = 'Replied' THEN 1 ELSE 0 END), 0),
			       COALESCE(SUM(CASE WHEN brand = 'CLASSIC_CONCEPTS' THEN 1 ELSE 0 END), 0),
			       COALESCE(SUM(CASE WHEN brand = 'CLASSIC_EDGE_53' THEN 1 ELSE 0 END), 0)
			FROM crm_orders.ecosystem_enquiries
		`).Scan(&tC, &nC, &rC, &c1C, &c2C)
		totalCnt, newCnt, repCnt, ccCnt, ceCnt = int(tC), int(nC), int(rC), int(c1C), int(c2C)
	}

		bridgeHealth := checkEcosystemBridgesHealthGo(ctx, a)
		return map[string]any{
			"ok":        true,
			"enquiries": enquiries,
			"stats": map[string]any{
				"total":        totalCnt,
				"newCount":     newCnt,
				"repliedCount": repCnt,
				"ccCount":      ccCnt,
				"ce53Count":    ceCnt,
			},
			"bridgeHealth": bridgeHealth,
		}, nil
	})
}

func HandleEnquiriesPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, ok := requireActiveInternalUser(a, w, r)
	if !ok {
		return
	}
	if a == nil || a.Pool == nil {
		runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "Database unavailable."})
		return
	}

	ensureEnquiriesClaimColsPG(ctx, a)
	rawBytes, _ := runtime.ReadLimitedBody(r, 2<<20)
	var body map[string]any
	_ = json.Unmarshal(rawBytes, &body)
	if body == nil {
		body = map[string]any{}
	}

	action := firstNonEmptyStr(strings.TrimSpace(jdCleanStr(body["action"], 60)), "send_reply")
	nowISO := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")

	switch action {
	case "draft_ai_reply":
		enqMap, _ := body["enquiry"].(map[string]any)
		getEnqField := func(key string, maxLen int) string {
			v := strings.TrimSpace(jdCleanStr(body[key], maxLen))
			if v == "" && enqMap != nil {
				v = strings.TrimSpace(jdCleanStr(enqMap[key], maxLen))
			}
			return v
		}
		brand := "CLASSIC_CONCEPTS"
		if getEnqField("brand", 60) == "CLASSIC_EDGE_53" {
			brand = "CLASSIC_EDGE_53"
		}
		custName := firstNonEmptyStr(getEnqField("customerName", 160), "Customer")
		prodName := getEnqField("productName", 240)
		msgTxt := getEnqField("message", 4000)
		customTone := firstNonEmptyStr(
			strings.TrimSpace(jdCleanStr(body["customTone"], 600)),
			strings.TrimSpace(jdCleanStr(body["toneInstruction"], 600)),
		)
		combinedMsg := msgTxt
		if customTone != "" {
			combinedMsg += "\n\n[Staff Note / Tone: " + customTone + "]"
		}
		evalRes := evaluateWebsiteEnquiryWithAiPG(ctx, a, brand, custName, getEnqField("customerPhone", 60), prodName, combinedMsg, "admin")
		if id := getEnqField("id", 120); id != "" {
			_, _ = a.Pool.Exec(ctx, `UPDATE crm_orders.ecosystem_enquiries SET ai_suggested_reply = $1, updated_at = $2 WHERE id = $3`, evalRes.SmartReplyText, nowISO, id)
			invalidateEnquiriesCachePG(a)
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":                 true,
			"draft":              evalRes.SmartReplyText,
			"draftEmailReply":    evalRes.SmartReplyText,
			"draftWhatsAppReply": evalRes.WhatsappSummaryText,
			"smartCategory":      evalRes.SmartCategory,
			"matchedItems":       evalRes.MatchedItems,
		})

	case "send_reply":
		id := strings.TrimSpace(jdCleanStr(body["id"], 120))
		replyMsg := strings.TrimSpace(jdCleanStr(body["replyMessage"], 6000))
		chRaw := strings.ToUpper(firstNonEmptyStr(jdCleanStr(body["channel"], 30), "EMAIL"))
		channel := "EMAIL"
		if chRaw == "WHATSAPP" || chRaw == "BOTH" {
			channel = chRaw
		}
		if id == "" || replyMsg == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Enquiry ID and reply message are required."})
			return
		}

		var (
			externalID, brand, custName, custEmail, rawPhone, prodName, origMsg, srcStr, createdStr string
			rowConvID                                                                               *string
		)
		err := a.Pool.QueryRow(ctx, `
			SELECT external_id, brand, customer_name, COALESCE(customer_email, ''), COALESCE(customer_phone, ''),
			       COALESCE(product_name, ''), message, COALESCE(source, 'Website Form'), conversation_id, created_at
			FROM crm_orders.ecosystem_enquiries WHERE id = $1 LIMIT 1
		`, id).Scan(&externalID, &brand, &custName, &custEmail, &rawPhone, &prodName, &origMsg, &srcStr, &rowConvID, &createdStr)
		if err != nil {
			runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Enquiry not found."})
			return
		}

		normPhone := normalizeWhatsAppPhoneGo(rawPhone)
		wantsEmail := channel == "EMAIL" || channel == "BOTH"
		wantsWA := channel == "WHATSAPP" || channel == "BOTH"

		bridgeUpdated, dbUpdated, siteEmailOK, siteEmailErr := syncWebsiteEnquiryStatusAcrossSitesGo(ctx, a, brand, externalID, replyMsg, wantsEmail)

		emailDelivered := false
		emailErr := ""
		if wantsEmail {
			if siteEmailOK {
				emailDelivered = true
			} else if strings.TrimSpace(custEmail) != "" {
				bTitle := "Classic Concepts"
				if brand == "CLASSIC_EDGE_53" {
					bTitle = "Classic Edge 53"
				}
				convPtr := ptrStrVal(rowConvID)
				mailRes := dispatchSystemEmailPG(ctx, a, systemEmailInput{
					To:             custEmail,
					RecipientName:  custName,
					Subject:        "Re: Your Enquiry - " + bTitle,
					Text:           fmt.Sprintf("Hello %s,\n\n%s\n\nYour original enquiry:\n%s\n\nWarm regards,\n%s\nThe %s Team\nPhone: +91 79016 50662 | WhatsApp: +91 73372 20568", custName, replyMsg, origMsg, user.Name, bTitle),
					DispatchType:   "WEBSITE_ENQUIRY_REPLY",
					ConversationID: convPtr,
				})
				emailDelivered = mailRes.Ok
				if !mailRes.Ok {
					emailErr = firstNonEmptyStr(mailRes.Error, siteEmailErr, "Email dispatch failed")
				}
			} else {
				emailErr = "Customer email address is missing on this enquiry."
			}
		}

		waDelivered := false
		waErr := ""
		convID := ptrStrVal(rowConvID)
		if normPhone != "" {
			formSrc := "CLASSICCONCEPTS_FORM"
			brandTag := "Classic Concepts"
			if brand == "CLASSIC_EDGE_53" {
				formSrc = "CLASSICEDGE53_FORM"
				brandTag = "Classic Edge 53"
			}
			contactID, _, _, _, _ := upsertSyncedContactFullPG(ctx, a, syncedContactInput{
				Phone:           normPhone,
				Name:            custName,
				Email:           custEmail,
				Source:          formSrc,
				LastContactedAt: nowISO,
			})
			var custID string
			_ = a.Pool.QueryRow(ctx, `SELECT id FROM crm_orders.customers WHERE phone = $1 LIMIT 1`, normPhone).Scan(&custID)
			resolvedConvCustomerID := firstNonEmptyStr(custID, contactID)

			var exConvID string
			var winExp *string
			if a.Pool.QueryRow(ctx, `SELECT id, window_expires_at FROM conversations.conversations WHERE customer_phone = $1 LIMIT 1`, normPhone).Scan(&exConvID, &winExp) == nil && exConvID != "" {
				convID = exConvID
			} else if !wantsWA {
				convID = randomHexID("conv_", 4)
				preview := replyMsg
				if len(preview) > 140 {
					preview = preview[:140]
				}
				tagsB, _ := json.Marshal([]string{brandTag, "Website Enquiry"})
				var cIDArg *string
				if resolvedConvCustomerID != "" {
					cIDArg = &resolvedConvCustomerID
				}
				_, _ = a.Pool.Exec(ctx, `
					INSERT INTO conversations.conversations (
						id, customer_phone, customer_name, customer_id, status, priority, smart_category,
						assigned_staff_id, assigned_staff_name, assigned_team_name, escalation_level,
						unread_count, last_message_preview, last_message_at, waiting_since, window_expires_at,
						tags_json, created_at
					) VALUES ($1, $2, $3, $4, 'OPEN', 'NORMAL', 'General Enquiry', $5, $6, 'Sales Team', 'P0', 0, $7, $8, NULL, NULL, $9, $10)
				`, convID, normPhone, custName, cIDArg, user.ID, user.Name, preview, nowISO, string(tagsB), nowISO)
			}

			if wantsWA {
				if !isWhatsAppServiceWindowOpenGo(winExp, time.Now()) {
					waErr = "24-hour customer service window is closed (or customer has not messaged on WhatsApp). Send an approved WhatsApp template instead."
					if !wantsEmail {
						runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "windowClosed": true, "error": waErr})
						return
					}
				} else {
					waRes := sendWhatsAppCloudMessagePG(ctx, a, sendWhatsAppCloudMessageInput{
						ToPhone:  normPhone,
						BodyText: replyMsg,
					})
					waDelivered = waRes.Ok
					if !waRes.Ok {
						waErr = firstNonEmptyStr(waRes.Error, "WhatsApp send failed")
					}
					if convID != "" {
						outMsgID := randomHexID("msg_", 5)
						_, _ = a.Pool.Exec(ctx, `
							INSERT INTO conversations.messages (
								id, conversation_id, wa_message_id, direction, sender_type, sender_name, sender_staff_id,
								message_type, billing_category, body, delivery_status, created_at
							) VALUES ($1, $2, $3, 'OUTBOUND', 'STAFF', $4, $5, 'TEXT', 'FREE_CHAT', $6, $7, $8)
						`, outMsgID, convID, waRes.WaMessageID, user.Name, user.ID, replyMsg, waRes.DeliveryStatus, nowISO)
						if waDelivered {
							prev := user.Name + ": " + replyMsg
							if len(prev) > 140 {
								prev = prev[:140]
							}
							_, _ = a.Pool.Exec(ctx, `
								UPDATE conversations.conversations
								SET last_message_preview = $1, last_message_at = $2, waiting_since = NULL, unread_count = 0
								WHERE id = $3
							`, prev, nowISO, convID)
						} else {
							_, _ = a.Pool.Exec(ctx, `
								UPDATE conversations.conversations
								SET last_message_status = $1
								WHERE id = $2
							`, waRes.DeliveryStatus, convID)
						}
					}
				}
			} else if convID != "" {
				_, _ = a.Pool.Exec(ctx, `
					INSERT INTO conversations.messages (
						id, conversation_id, direction, sender_type, sender_name, sender_staff_id,
						message_type, billing_category, body, delivery_status, created_at
					) VALUES ($1, $2, 'INTERNAL', 'STAFF', $3, $4, 'INTERNAL_NOTE', 'INTERNAL', $5, 'SAVED', $6)
				`, randomHexID("msg_", 5), convID, user.Name, user.ID, fmt.Sprintf("[Website Enquiry Email Reply Sent by %s]:\n%s", user.Name, replyMsg), nowISO)
			}
		} else if wantsWA {
			waErr = "Customer phone number is missing or invalid for WhatsApp."
		}

		if wantsEmail && !emailDelivered && (!wantsWA || !waDelivered) {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": firstNonEmptyStr(emailErr, waErr, "Failed to send reply.")})
			return
		}
		if wantsWA && !wantsEmail && !waDelivered {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": firstNonEmptyStr(waErr, "Failed to send WhatsApp reply.")})
			return
		}

		updatedEnq := upsertEcosystemEnquiryPG(ctx, a, map[string]any{
			"externalId":       externalID,
			"brand":            brand,
			"customerName":     custName,
			"customerEmail":    custEmail,
			"customerPhone":    firstNonEmptyStr(normPhone, rawPhone),
			"productName":      prodName,
			"source":           srcStr,
			"message":          origMsg,
			"status":           "Replied",
			"lastReplyText":    replyMsg,
			"lastReplyChannel": channel,
			"repliedByName":    user.Name,
			"repliedAt":        nowISO,
			"conversationId":   convID,
			"createdAt":        createdStr,
		})
		invalidateEnquiriesCachePG(a)
		if a != nil && a.Hub != nil {
			a.Hub.Emit("enquiry:updated", map[string]any{"enquiry": updatedEnq})
			if convID != "" {
				a.Hub.Emit("message:new", map[string]any{"conversationId": convID, "senderName": user.Name, "text": replyMsg})
			}
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":                true,
			"enquiry":           updatedEnq,
			"emailDelivered":    emailDelivered,
			"whatsappDelivered": waDelivered,
			"bridgeUpdated":     bridgeUpdated,
			"dbUpdated":         dbUpdated,
			"emailError":        emailErr,
			"whatsappError":     waErr,
		})

	case "claim", "unclaim":
		id := strings.TrimSpace(jdCleanStr(body["id"], 120))
		if id == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Enquiry id required"})
			return
		}
		if action == "claim" {
			_, _ = a.Pool.Exec(ctx, `
				UPDATE crm_orders.ecosystem_enquiries
				SET claimed_by_id = $1, claimed_by_name = $2, claimed_at = $3, updated_at = $3
				WHERE id = $4
			`, user.ID, user.Name, nowISO, id)
			invalidateEnquiriesCachePG(a)
			if a != nil && a.Hub != nil {
				a.Hub.Emit("enquiry:updated", map[string]any{"id": id, "claimedById": user.ID, "claimedByName": user.Name})
			}
			runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "claimedById": user.ID, "claimedByName": user.Name, "claimedAt": nowISO})
			return
		}
		_, _ = a.Pool.Exec(ctx, `
			UPDATE crm_orders.ecosystem_enquiries
			SET claimed_by_id = '', claimed_by_name = '', claimed_at = NULL, updated_at = $1
			WHERE id = $2
		`, nowISO, id)
		invalidateEnquiriesCachePG(a)
		if a != nil && a.Hub != nil {
			a.Hub.Emit("enquiry:updated", map[string]any{"id": id, "claimedById": "", "claimedByName": ""})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "claimedById": "", "claimedByName": "", "claimedAt": nil})

	default:
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Unsupported action"})
	}
}
