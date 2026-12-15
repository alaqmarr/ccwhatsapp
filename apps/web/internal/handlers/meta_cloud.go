package handlers

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"ccwhatsapp-web/internal/runtime"
)

type cachedPricingRatesGo struct {
	clientMarketing   float64
	clientOther       float64
	clientFreeRequest float64
	metaMarketing     float64
	metaUtility       float64
	metaAuth          float64
	metaAcrio         float64
	expiresAt         time.Time
}

var (
	pricingRatesMu    sync.RWMutex
	pricingRatesCache = make(map[string]cachedPricingRatesGo)
)

func invalidatePricingConfigCacheGo() {
	pricingRatesMu.Lock()
	clear(pricingRatesCache)
	pricingRatesMu.Unlock()
}

func loadPricingRatesCachedPG(ctx context.Context, a *runtime.App) cachedPricingRatesGo {
	rates := cachedPricingRatesGo{
		clientMarketing:   1.25,
		clientOther:       0.45,
		clientFreeRequest: 0.25,
		metaMarketing:     0.8631,
		metaUtility:       0.115,
		metaAuth:          0.115,
		metaAcrio:         0.0,
	}
	if a == nil || a.Pool == nil {
		return rates
	}
	key := fmt.Sprintf("%p", a.Pool)
	now := time.Now()
	pricingRatesMu.RLock()
	if cached, ok := pricingRatesCache[key]; ok && now.Before(cached.expiresAt) {
		pricingRatesMu.RUnlock()
		return cached
	}
	pricingRatesMu.RUnlock()

	var cMkt, cOth, cFree, mMkt, mUtil, mAuth, mSrv *float64
	err := a.Pool.QueryRow(ctx, `
		SELECT client_marketing_rate_inr, client_other_rate_inr, client_free_request_rate_inr,
		       actual_meta_marketing_rate_inr, actual_meta_utility_rate_inr,
		       actual_meta_auth_rate_inr, actual_meta_service_rate_inr
		FROM billing_ops.pricing_config
		WHERE id = 'default'
		LIMIT 1
	`).Scan(&cMkt, &cOth, &cFree, &mMkt, &mUtil, &mAuth, &mSrv)
	if err != nil {
		return rates
	}
	if cMkt != nil {
		rates.clientMarketing = *cMkt
	}
	if cOth != nil {
		rates.clientOther = *cOth
	}
	if cFree != nil {
		rates.clientFreeRequest = *cFree
	}
	if mMkt != nil {
		rates.metaMarketing = *mMkt
	}
	if mUtil != nil {
		rates.metaUtility = *mUtil
	}
	if mAuth != nil {
		rates.metaAuth = *mAuth
	}
	if mSrv != nil {
		rates.metaAcrio = *mSrv
	}
	rates.expiresAt = now.Add(30 * time.Second)
	pricingRatesMu.Lock()
	pricingRatesCache[key] = rates
	pricingRatesMu.Unlock()
	return rates
}

type billingLedgerInput struct {
	MessageID     string
	BroadcastID   string
	ConversationID string
	CustomerPhone string
	Category      string
	StaffName     string
	DeliveryMode  string
}

type billingLedgerResult struct {
	ClientUnitRateInr     float64
	ActualMetaUnitCostInr float64
	MarginInr             float64
}

func recordDualPricingLedgerEntryPG(ctx context.Context, a *runtime.App, in billingLedgerInput) billingLedgerResult {
	if a == nil || a.Pool == nil {
		return billingLedgerResult{}
	}

	rates := loadPricingRatesCachedPG(ctx, a)
	clientMarketing := rates.clientMarketing
	clientOther := rates.clientOther
	clientFreeRequest := rates.clientFreeRequest
	metaMarketing := rates.metaMarketing
	metaUtility := rates.metaUtility
	metaAuth := rates.metaAuth
	metaAcrio := rates.metaAcrio

	cat := strings.ToUpper(strings.TrimSpace(in.Category))
	clientRate := clientOther
	switch cat {
	case "MARKETING":
		clientRate = clientMarketing
	case "SERVICE":
		clientRate = clientFreeRequest
	}

	metaCost := metaUtility
	switch cat {
	case "MARKETING":
		metaCost = metaMarketing
	case "AUTHENTICATION":
		metaCost = metaAuth
	case "ACRIO", "SERVICE":
		metaCost = metaAcrio
	}

	margin := math.Round((clientRate-metaCost)*10000) / 10000
	mode := firstNonEmptyStr(in.DeliveryMode, "LIVE_META_CLOUD")
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)

	var msgArg, brdArg, convArg *string
	if strings.TrimSpace(in.MessageID) != "" {
		v := strings.TrimSpace(in.MessageID)
		msgArg = &v
	}
	if strings.TrimSpace(in.BroadcastID) != "" {
		v := strings.TrimSpace(in.BroadcastID)
		brdArg = &v
	}
	if strings.TrimSpace(in.ConversationID) != "" {
		v := strings.TrimSpace(in.ConversationID)
		convArg = &v
	}

	_, _ = a.Pool.Exec(ctx, `
		INSERT INTO billing_ops.message_billing_ledger (
			id, message_id, broadcast_id, conversation_id, customer_phone,
			category, client_unit_rate_inr, actual_meta_unit_cost_inr, margin_inr,
			delivery_mode, staff_name, billed_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
	`, randomHexID("ldg_", 5), msgArg, brdArg, convArg, in.CustomerPhone,
		cat, clientRate, metaCost, margin, mode, firstNonEmptyStr(in.StaffName, "System"), nowISO)

	return billingLedgerResult{
		ClientUnitRateInr:     clientRate,
		ActualMetaUnitCostInr: metaCost,
		MarginInr:             margin,
	}
}

var templateStatusRank = map[string]int{
	"FAILED":    0,
	"SENDING":   1,
	"QUEUED":    1,
	"PENDING":   1,
	"SENT":      2,
	"DELIVERED": 3,
	"READ":      4,
	"SEEN":      4,
	"PLAYED":    4,
}

func pickHigherDeliveryStatusGo(aStatus, bStatus string) string {
	normA := strings.ToUpper(strings.TrimSpace(aStatus))
	if normA == "" {
		normA = "SENT"
	}
	normB := strings.ToUpper(strings.TrimSpace(bStatus))
	if normB == "" {
		normB = "SENT"
	}
	rA, okA := templateStatusRank[normA]
	if !okA {
		rA = 1
	}
	rB, okB := templateStatusRank[normB]
	if !okB {
		rB = 1
	}
	if rA >= rB {
		return normA
	}
	return normB
}

func findConversationByPhoneFlexiblePG(ctx context.Context, a *runtime.App, normalizedPhone string) (id string, customerName string, customerID *string, found bool) {
	if a == nil || a.Pool == nil {
		return "", "", nil, false
	}
	err := a.Pool.QueryRow(ctx, `
		SELECT id, COALESCE(customer_name, ''), customer_id
		FROM conversations.conversations
		WHERE customer_phone = $1
		LIMIT 1
	`, normalizedPhone).Scan(&id, &customerName, &customerID)
	if err == nil && id != "" {
		return id, customerName, customerID, true
	}
	sfx := phoneSuffix10(normalizedPhone)
	if len(sfx) >= 10 {
		err = a.Pool.QueryRow(ctx, `
			SELECT id, COALESCE(customer_name, ''), customer_id
			FROM conversations.conversations
			WHERE RIGHT(REGEXP_REPLACE(customer_phone, '[^0-9]', '', 'g'), 10) = $1
			LIMIT 1
		`, sfx).Scan(&id, &customerName, &customerID)
		if err == nil && id != "" {
			return id, customerName, customerID, true
		}
	}
	return "", "", nil, false
}

func findOrCreateCustomerForPhonePG(ctx context.Context, a *runtime.App, normalizedPhone, fallbackName, nowISO, segment string) (customerID, customerName string) {
	if a == nil || a.Pool == nil {
		return "", fallbackName
	}
	var existingID, existingName string
	err := a.Pool.QueryRow(ctx, `SELECT id, COALESCE(name, '') FROM crm_orders.customers WHERE phone = $1 LIMIT 1`, normalizedPhone).Scan(&existingID, &existingName)
	if err != nil || existingID == "" {
		sfx := phoneSuffix10(normalizedPhone)
		if len(sfx) >= 10 {
			err = a.Pool.QueryRow(ctx, `
				SELECT id, COALESCE(name, '')
				FROM crm_orders.customers
				WHERE RIGHT(REGEXP_REPLACE(phone, '[^0-9]', '', 'g'), 10) = $1
				LIMIT 1
			`, sfx).Scan(&existingID, &existingName)
		}
	}

	resolvedFallback := firstNonEmptyStr(strings.TrimSpace(fallbackName), normalizedPhone)
	if existingID != "" {
		return existingID, firstNonEmptyStr(strings.TrimSpace(existingName), resolvedFallback)
	}

	custID := randomHexID("cust_", 4)
	_, _ = a.Pool.Exec(ctx, `
		INSERT INTO crm_orders.customers (id, phone, name, acrio_segment, last_interaction_at, created_at)
		VALUES ($1, $2, $3, $4, $5, $6)
		ON CONFLICT (phone) DO NOTHING
	`, custID, normalizedPhone, resolvedFallback, segment, nowISO, nowISO)

	var recheckID string
	if a.Pool.QueryRow(ctx, `SELECT id FROM crm_orders.customers WHERE phone = $1 LIMIT 1`, normalizedPhone).Scan(&recheckID) == nil && recheckID != "" {
		custID = recheckID
	}
	return custID, resolvedFallback
}

type recordOutboundTemplateInput struct {
	ToPhone                    string
	TemplateName               string
	BodyText                   string
	WaMessageID                string
	DeliveryStatus             string
	BillingCategory            string
	SenderName                 string
	CustomerName               string
	IsCustomerOrderUpdate      bool
	SkipTemplateCountIncrement bool
	RecordMetadata             map[string]any
}

func resolveInternalStaffCallerByPhonePG(ctx context.Context, a *runtime.App, normalizedPhone string) (name string, ok bool) {
	if a == nil || a.Pool == nil {
		return "", false
	}
	sfx := phoneSuffix10(normalizedPhone)
	if len(sfx) < 10 {
		return "", false
	}
	rows, err := a.Pool.Query(ctx, `
		SELECT name, COALESCE(whatsapp_number, '')
		FROM core_auth.users
		WHERE status = 'ACTIVE' AND role != 'CLIENT'
	`)
	if err != nil {
		return "", false
	}
	defer rows.Close()
	for rows.Next() {
		var uName, waNum string
		if rows.Scan(&uName, &waNum) != nil {
			continue
		}
		if phoneSuffix10(waNum) == sfx {
			return strings.TrimSpace(uName), true
		}
	}
	return "", false
}

func parseTemplateButtonsForPreview(btnsJSON string) []map[string]any {
	raw := strings.TrimSpace(btnsJSON)
	if raw == "" || raw == "[]" {
		return nil
	}
	var parsed []map[string]any
	if err := json.Unmarshal([]byte(raw), &parsed); err != nil || len(parsed) == 0 {
		return nil
	}
	out := make([]map[string]any, 0, len(parsed))
	for _, b := range parsed {
		if b == nil {
			continue
		}
		item := map[string]any{}
		if v, ok := b["type"]; ok && v != nil {
			if t := strings.TrimSpace(fmt.Sprintf("%v", v)); t != "" {
				item["type"] = t
			}
		}
		if v, ok := b["text"]; ok && v != nil {
			if lbl := strings.TrimSpace(fmt.Sprintf("%v", v)); lbl != "" {
				item["text"] = lbl
			}
		}
		if v, ok := b["url"]; ok && v != nil {
			if u := strings.TrimSpace(fmt.Sprintf("%v", v)); u != "" {
				item["url"] = u
			}
		}
		if v, ok := b["phone_number"]; ok && v != nil {
			if p := strings.TrimSpace(fmt.Sprintf("%v", v)); p != "" {
				item["phoneNumber"] = p
			}
		} else if v2, ok := b["phoneNumber"]; ok && v2 != nil {
			if p2 := strings.TrimSpace(fmt.Sprintf("%v", v2)); p2 != "" {
				item["phoneNumber"] = p2
			}
		}
		if len(item) > 0 {
			out = append(out, item)
		}
	}
	return out
}

func loadTemplatePreviewMetaPG(ctx context.Context, a *runtime.App, templateName string) map[string]any {
	nameTrim := strings.TrimSpace(templateName)
	if a == nil || a.Pool == nil || nameTrim == "" {
		return nil
	}
	var (
		name, cat, hType, bodyText, btnsJSON string
		hText, hMedia, fText                 *string
	)
	err := a.Pool.QueryRow(ctx, `
		SELECT name, COALESCE(category, 'MARKETING'), COALESCE(header_type, 'NONE'),
		       header_text, header_media_url, COALESCE(body_text, ''), footer_text,
		       COALESCE(buttons_json, '[]')
		FROM marketing.templates
		WHERE name = $1
		LIMIT 1
	`, nameTrim).Scan(&name, &cat, &hType, &hText, &hMedia, &bodyText, &fText, &btnsJSON)
	if err != nil {
		return nil
	}
	preview := map[string]any{
		"name":       name,
		"category":   cat,
		"headerType": hType,
		"bodyText":   bodyText,
	}
	if hText != nil && strings.TrimSpace(*hText) != "" {
		preview["headerText"] = strings.TrimSpace(*hText)
	}
	if hMedia != nil && strings.TrimSpace(*hMedia) != "" {
		preview["headerMediaUrl"] = strings.TrimSpace(*hMedia)
	}
	if fText != nil && strings.TrimSpace(*fText) != "" {
		preview["footerText"] = strings.TrimSpace(*fText)
	}
	if btns := parseTemplateButtonsForPreview(btnsJSON); len(btns) > 0 {
		preview["buttons"] = btns
	}
	return preview
}

func recordOutboundTemplateInChatPG(ctx context.Context, a *runtime.App, in recordOutboundTemplateInput) (conversationID, messageID string, ok bool) {
	if a == nil || a.Pool == nil {
		return "", "", false
	}
	normalizedPhone := normalizeWhatsAppPhoneGo(in.ToPhone)
	if normalizedPhone == "" {
		return "", "", false
	}
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)

	billingCat := strings.ToUpper(strings.TrimSpace(in.BillingCategory))
	if billingCat == "" {
		switch in.TemplateName {
		case "cc_quote_request_alert", "cc_staff_assignment_notice", "cc_order_tracking_dispatch",
			"order_confirmed", "cc_production_started", "cc_ready_for_dispatch",
			"cc_order_dispatched", "cc_delivery_review":
			billingCat = "UTILITY"
		default:
			billingCat = "MARKETING"
			var tplCat string
			if a.Pool.QueryRow(ctx, `SELECT COALESCE(category, '') FROM marketing.templates WHERE name = $1 LIMIT 1`, in.TemplateName).Scan(&tplCat) == nil {
				up := strings.ToUpper(strings.TrimSpace(tplCat))
				if up == "UTILITY" || up == "AUTHENTICATION" || up == "MARKETING" {
					billingCat = up
				}
			}
		}
	}

	senderLabel := firstNonEmptyStr(in.SenderName, "ACRIO * "+in.TemplateName)
	isOrderUpdate := in.IsCustomerOrderUpdate
	if !isOrderUpdate && in.RecordMetadata != nil {
		if v, exists := in.RecordMetadata["orderno"]; exists && v != nil && fmt.Sprintf("%v", v) != "" {
			isOrderUpdate = true
		}
		if v, exists := in.RecordMetadata["orderUpdateKey"]; exists && v != nil && fmt.Sprintf("%v", v) != "" {
			isOrderUpdate = true
		}
	}

	if in.TemplateName != "" {
		if in.RecordMetadata == nil {
			in.RecordMetadata = map[string]any{}
		}
		if _, hasPreview := in.RecordMetadata["templatePreview"]; !hasPreview {
			if tp := loadTemplatePreviewMetaPG(ctx, a, in.TemplateName); len(tp) > 0 {
				in.RecordMetadata["templatePreview"] = tp
			}
		}
	}

	var metadataJSON *string
	if len(in.RecordMetadata) > 0 {
		if b, err := json.Marshal(in.RecordMetadata); err == nil {
			s := string(b)
			metadataJSON = &s
		}
	}
	deliveryStatus := firstNonEmptyStr(in.DeliveryStatus, "SENT")
	bodyText := firstNonEmptyStr(in.BodyText, in.TemplateName)
	previewText := strings.Join(strings.Fields(bodyText), " ")
	if len(previewText) > 140 {
		previewText = previewText[:140]
	}

	if strings.TrimSpace(in.WaMessageID) != "" {
		var exID, exConvID, exStatus, exMetaJSON string
		err := a.Pool.QueryRow(ctx, `
			SELECT id, conversation_id, COALESCE(delivery_status, 'SENT'), COALESCE(metadata_json, '')
			FROM conversations.messages
			WHERE wa_message_id = $1
			LIMIT 1
		`, in.WaMessageID).Scan(&exID, &exConvID, &exStatus, &exMetaJSON)
		if err == nil && exID != "" && exConvID != "" {
			existingMeta := map[string]any{}
			if strings.TrimSpace(exMetaJSON) != "" {
				_ = json.Unmarshal([]byte(exMetaJSON), &existingMeta)
			}
			syncedFromStatus, _ := existingMeta["syncedFromMetaStatus"].(bool)
			externalOutbound, _ := existingMeta["externalOutbound"].(bool)
			if syncedFromStatus || externalOutbound {
				mergedMeta := make(map[string]any, len(existingMeta)+len(in.RecordMetadata)+2)
				for k, v := range existingMeta {
					mergedMeta[k] = v
				}
				for k, v := range in.RecordMetadata {
					mergedMeta[k] = v
				}
				mergedMeta["syncedFromMetaStatus"] = false
				mergedMeta["externalOutbound"] = false
				mergedBytes, _ := json.Marshal(mergedMeta)
				bestStatus := pickHigherDeliveryStatusGo(exStatus, deliveryStatus)

				_, _ = a.Pool.Exec(ctx, `
					UPDATE conversations.messages
					SET sender_type = 'AUTOMATION',
					    sender_name = $1,
					    message_type = 'TEMPLATE',
					    billing_category = $2,
					    body = $3,
					    template_name = $4,
					    metadata_json = $5,
					    delivery_status = $6
					WHERE id = $7
				`, senderLabel, billingCat, bodyText, in.TemplateName, string(mergedBytes), bestStatus, exID)

				_, _ = a.Pool.Exec(ctx, `
					UPDATE conversations.conversations
					SET last_message_preview = $1,
					    last_message_at = $2,
					    last_message_direction = 'OUTBOUND',
					    last_message_status = $3
					WHERE id = $4
				`, previewText, nowISO, bestStatus, exConvID)

				src := "MANUAL"
				if isOrderUpdate {
					src = "ORDER"
				}
				upsertSyncedContactPG(ctx, a, syncedContactInput{
					Phone:           normalizedPhone,
					Name:            in.CustomerName,
					Source:          src,
					LastContactedAt: nowISO,
				})
				if !in.SkipTemplateCountIncrement && in.TemplateName != "" {
					_, _ = a.Pool.Exec(ctx, `UPDATE marketing.templates SET sent_count = COALESCE(sent_count, 0) + 1 WHERE name = $1`, in.TemplateName)
				}
				if a.Hub != nil {
					a.Hub.Emit("message:new", map[string]any{
						"conversationId": exConvID,
						"messageId":      exID,
						"waMessageId":    in.WaMessageID,
						"deliveryStatus": bestStatus,
						"senderName":     senderLabel,
						"text":           in.BodyText,
					})
					a.Hub.Emit("conversation:updated", map[string]any{"conversationId": exConvID})
				}
				return exConvID, exID, true
			}
			return exConvID, exID, true
		}
	}

	convID, _, resolvedCustID, found := findConversationByPhoneFlexiblePG(ctx, a, normalizedPhone)
	if !found {
		staffName := ""
		isStaff := false
		if !isOrderUpdate {
			staffName, isStaff = resolveInternalStaffCallerByPhonePG(ctx, a, normalizedPhone)
		}
		candidateConvID := randomHexID("conv_", 4)
		var insertErr error
		if isStaff {
			_, insertErr = a.Pool.Exec(ctx, `
				INSERT INTO conversations.conversations (
					id, customer_phone, customer_name, customer_id, status, priority,
					smart_category, assigned_staff_id, assigned_staff_name, assigned_team_id, assigned_team_name,
					escalation_level, waiting_since, unread_count, last_message_preview, last_message_at,
					last_message_direction, last_message_status, created_at
				) VALUES ($1, $2, $3, NULL, 'OPEN', 'NORMAL', 'Internal Team', 'ACRIO', 'ACRIO', NULL, 'Internal Team Desk', 'P0', NULL, 0, $4, $5, 'OUTBOUND', $6, $7)
			`, candidateConvID, normalizedPhone, staffName+" (Team)", previewText, nowISO, deliveryStatus, nowISO)
			if insertErr == nil {
				convID = candidateConvID
			}
		} else {
			seg := "WhatsApp Template Outreach"
			smartCat := "General Enquiry"
			if isOrderUpdate {
				seg = "Order Customer"
				smartCat = "Order Update"
			}
			cID, cName := findOrCreateCustomerForPhonePG(ctx, a, normalizedPhone, firstNonEmptyStr(in.CustomerName, normalizedPhone), nowISO, seg)
			resolvedCustID = &cID
			_, insertErr = a.Pool.Exec(ctx, `
				INSERT INTO conversations.conversations (
					id, customer_phone, customer_name, customer_id, status, priority,
					smart_category, assigned_staff_id, assigned_staff_name, assigned_team_id, assigned_team_name,
					escalation_level, waiting_since, unread_count, last_message_preview, last_message_at,
					last_message_direction, last_message_status, created_at
				) VALUES ($1, $2, $3, $4, 'OPEN', 'NORMAL', $5, 'ACRIO', 'ACRIO', NULL, 'System (ACRIO)', 'P0', NULL, 0, $6, $7, 'OUTBOUND', $8, $9)
			`, candidateConvID, normalizedPhone, cName, cID, smartCat, previewText, nowISO, deliveryStatus, nowISO)
			if insertErr == nil {
				convID = candidateConvID
			}
		}
		if insertErr != nil {
			fID, _, fCust, fFound := findConversationByPhoneFlexiblePG(ctx, a, normalizedPhone)
			if !fFound {
				return "", "", false
			}
			convID = fID
			resolvedCustID = fCust
		}
	} else if isOrderUpdate && (resolvedCustID == nil || *resolvedCustID == "") {
		cID, _ := findOrCreateCustomerForPhonePG(ctx, a, normalizedPhone, firstNonEmptyStr(in.CustomerName, normalizedPhone), nowISO, "Order Customer")
		resolvedCustID = &cID
	}

	msgID := randomHexID("msg_tpl_", 5)
	var waIDArg *string
	if strings.TrimSpace(in.WaMessageID) != "" {
		v := strings.TrimSpace(in.WaMessageID)
		waIDArg = &v
	}
	_, err := a.Pool.Exec(ctx, `
		INSERT INTO conversations.messages (
			id, conversation_id, wa_message_id, direction, sender_type, sender_name,
			message_type, billing_category, body, template_name, metadata_json, delivery_status, created_at
		) VALUES ($1, $2, $3, 'OUTBOUND', 'AUTOMATION', $4, 'TEMPLATE', $5, $6, $7, $8, $9, $10)
	`, msgID, convID, waIDArg, senderLabel, billingCat, bodyText, in.TemplateName, metadataJSON, deliveryStatus, nowISO)
	if err != nil {
		return "", "", false
	}

	_, _ = a.Pool.Exec(ctx, `
		UPDATE conversations.conversations
		SET last_message_preview = $1,
		    last_message_at = $2,
		    last_message_direction = 'OUTBOUND',
		    last_message_status = $3,
		    customer_id = COALESCE(customer_id, $4)
		WHERE id = $5
	`, previewText, nowISO, deliveryStatus, resolvedCustID, convID)

	src := "MANUAL"
	if isOrderUpdate {
		src = "ORDER"
	}
	upsertSyncedContactPG(ctx, a, syncedContactInput{
		Phone:           normalizedPhone,
		Name:            in.CustomerName,
		Source:          src,
		LastContactedAt: nowISO,
	})

	if !in.SkipTemplateCountIncrement && in.TemplateName != "" {
		_, _ = a.Pool.Exec(ctx, `UPDATE marketing.templates SET sent_count = COALESCE(sent_count, 0) + 1 WHERE name = $1`, in.TemplateName)
	}

	if a.Hub != nil {
		a.Hub.Emit("message:new", map[string]any{
			"conversationId": convID,
			"messageId":      msgID,
			"waMessageId":    waIDArg,
			"deliveryStatus": deliveryStatus,
			"senderName":     senderLabel,
			"text":           in.BodyText,
		})
		a.Hub.Emit("conversation:updated", map[string]any{"conversationId": convID})
	}

	return convID, msgID, true
}

type sendWhatsAppTemplateInput struct {
	ToPhone                    string
	BodyText                   string
	TemplateName               string
	LanguageCode               string
	TemplateComponents         []map[string]any
	SimulateAsyncDelivery      bool
	ForceSandbox               bool
	SkipAutoChatRecord         bool
	RecordSenderName           string
	RecordCustomerName         string
	IsCustomerOrderUpdate      bool
	SkipTemplateCountIncrement bool
	RecordBillingCategory      string
	RecordMetadata             map[string]any
}

type sendWhatsAppTemplateResult struct {
	Ok                     bool
	WaMessageID            string
	Mode                   string
	DeliveryStatus         string
	Error                  string
	MetaErrorCode          int
	RecordedConversationID string
	RecordedMessageID      string
}

func digitsOnlyGo(raw string) string {
	var b strings.Builder
	for i := 0; i < len(raw); i++ {
		if raw[i] >= '0' && raw[i] <= '9' {
			b.WriteByte(raw[i])
		}
	}
	return b.String()
}

func sendWhatsAppCloudTemplatePG(ctx context.Context, a *runtime.App, in sendWhatsAppTemplateInput) sendWhatsAppTemplateResult {
	fbCfg := a.GetFacebookConfig(ctx)
	useSandbox := in.ForceSandbox ||
		testing.Testing() ||
		os.Getenv("WHATSAPP_FORCE_SANDBOX") == "1" ||
		os.Getenv("WHATSAPP_FORCE_SANDBOX_FOR_TESTS") == "1" ||
		(a != nil && a.Cfg != nil && (a.Cfg.WhatsAppForceSandbox || a.Cfg.NodeEnv == "test"))
	mode := fbCfg.Mode
	if useSandbox || mode == "" {
		mode = "SANDBOX_SIMULATOR"
	}

	normalizedPhone := normalizeWhatsAppPhoneGo(in.ToPhone)
	recipientDigits := digitsOnlyGo(normalizedPhone)
	if recipientDigits == "" {
		recipientDigits = digitsOnlyGo(in.ToPhone)
	}
	if len(recipientDigits) < 10 {
		outMode := "SANDBOX_SIMULATOR"
		if mode == "LIVE_META_CLOUD" {
			outMode = "LIVE_META_CLOUD"
		}
		return sendWhatsAppTemplateResult{
			Ok:             false,
			Mode:           outMode,
			DeliveryStatus: "FAILED",
			Error:          "Invalid WhatsApp number.",
		}
	}

	phoneNumID := strings.TrimSpace(fbCfg.PhoneNumberID)
	accessToken := strings.TrimSpace(fbCfg.SystemUserAccessToken)

	if mode == "LIVE_META_CLOUD" && phoneNumID != "" && accessToken != "" {
		langCode := firstNonEmptyStr(in.LanguageCode, "en")
		tplObj := map[string]any{
			"name":     in.TemplateName,
			"language": map[string]any{"code": langCode},
		}
		if len(in.TemplateComponents) > 0 {
			tplObj["components"] = in.TemplateComponents
		}
		payload := map[string]any{
			"messaging_product": "whatsapp",
			"to":                recipientDigits,
			"type":              "template",
			"template":          tplObj,
		}
		bodyBytes, _ := json.Marshal(payload)

		graphURL := "https://graph.facebook.com/v21.0/" + url.PathEscape(phoneNumID) + "/messages"
		reqCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
		defer cancel()

		req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, graphURL, bytes.NewReader(bodyBytes))
		if err != nil {
			return sendWhatsAppTemplateResult{
				Ok:             false,
				Mode:           "LIVE_META_CLOUD",
				DeliveryStatus: "FAILED",
				Error:          err.Error(),
			}
		}
		req.Header.Set("Authorization", "Bearer "+accessToken)
		req.Header.Set("Content-Type", "application/json")

		client := sharedHTTPClient(15 * time.Second)
		resp, err := client.Do(req)
		if err != nil {
			return sendWhatsAppTemplateResult{
				Ok:             false,
				Mode:           "LIVE_META_CLOUD",
				DeliveryStatus: "FAILED",
				Error:          err.Error(),
			}
		}
		respBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
		_ = resp.Body.Close()

		var parsed map[string]any
		_ = json.Unmarshal(respBytes, &parsed)

		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			metaCode := 0
			metaMsg := fmt.Sprintf("Meta HTTP %d", resp.StatusCode)
			metaDetail := ""
			if errObj, ok := parsed["error"].(map[string]any); ok {
				if c, ok := errObj["code"].(float64); ok {
					metaCode = int(c)
				}
				if m, ok := errObj["message"].(string); ok && strings.TrimSpace(m) != "" {
					metaMsg = strings.TrimSpace(m)
				}
				if um, ok := errObj["error_user_msg"].(string); ok && strings.TrimSpace(um) != "" {
					metaDetail = strings.TrimSpace(um)
				} else if ed, ok := errObj["error_data"].(map[string]any); ok {
					if d, ok := ed["details"].(string); ok && strings.TrimSpace(d) != "" {
						metaDetail = strings.TrimSpace(d)
					}
				}
			}
			combinedErr := metaMsg
			if metaDetail != "" && !strings.Contains(metaMsg, metaDetail) {
				combinedErr = metaMsg + " (" + metaDetail + ")"
			}
			return sendWhatsAppTemplateResult{
				Ok:             false,
				Mode:           "LIVE_META_CLOUD",
				DeliveryStatus: "FAILED",
				Error:          combinedErr,
				MetaErrorCode:  metaCode,
			}
		}

		waID := ""
		if msgs, ok := parsed["messages"].([]any); ok && len(msgs) > 0 {
			if m0, ok := msgs[0].(map[string]any); ok {
				if idStr, ok := m0["id"].(string); ok {
					waID = strings.TrimSpace(idStr)
				}
			}
		}
		if waID == "" {
			waID = randomHexID("wamid.live_", 6)
		}

		var recConvID, recMsgID string
		if in.TemplateName != "" && !in.SkipAutoChatRecord {
			recConvID, recMsgID, _ = recordOutboundTemplateInChatPG(ctx, a, recordOutboundTemplateInput{
				ToPhone:                    firstNonEmptyStr(normalizedPhone, in.ToPhone),
				TemplateName:               in.TemplateName,
				BodyText:                   in.BodyText,
				WaMessageID:                waID,
				DeliveryStatus:             "SENT",
				BillingCategory:            in.RecordBillingCategory,
				SenderName:                 in.RecordSenderName,
				CustomerName:               in.RecordCustomerName,
				IsCustomerOrderUpdate:      in.IsCustomerOrderUpdate,
				SkipTemplateCountIncrement: in.SkipTemplateCountIncrement,
				RecordMetadata:             in.RecordMetadata,
			})
		}

		return sendWhatsAppTemplateResult{
			Ok:                     true,
			WaMessageID:            waID,
			Mode:                   "LIVE_META_CLOUD",
			DeliveryStatus:         "SENT",
			RecordedConversationID: recConvID,
			RecordedMessageID:      recMsgID,
		}
	}

	if a != nil && a.Cfg != nil && a.Cfg.NodeEnv == "production" && !useSandbox {
		return sendWhatsAppTemplateResult{
			Ok:             false,
			Mode:           "LIVE_META_CLOUD",
			DeliveryStatus: "FAILED",
			Error:          "Meta WhatsApp Cloud API credentials are missing.",
		}
	}

	b := make([]byte, 4)
	_, _ = rand.Read(b)
	simID := fmt.Sprintf("wamid.sim_%d_%s", time.Now().UnixMilli(), hex.EncodeToString(b))
	simStatus := "DELIVERED"
	if in.SimulateAsyncDelivery {
		simStatus = "SENT"
	}

	var recConvID, recMsgID string
	if in.TemplateName != "" && !in.SkipAutoChatRecord {
		recConvID, recMsgID, _ = recordOutboundTemplateInChatPG(ctx, a, recordOutboundTemplateInput{
			ToPhone:                    firstNonEmptyStr(normalizedPhone, in.ToPhone),
			TemplateName:               in.TemplateName,
			BodyText:                   in.BodyText,
			WaMessageID:                simID,
			DeliveryStatus:             simStatus,
			BillingCategory:            in.RecordBillingCategory,
			SenderName:                 in.RecordSenderName,
			CustomerName:               in.RecordCustomerName,
			IsCustomerOrderUpdate:      in.IsCustomerOrderUpdate,
			SkipTemplateCountIncrement: in.SkipTemplateCountIncrement,
			RecordMetadata:             in.RecordMetadata,
		})
	}

	return sendWhatsAppTemplateResult{
		Ok:                     true,
		WaMessageID:            simID,
		Mode:                   "SANDBOX_SIMULATOR",
		DeliveryStatus:         simStatus,
		RecordedConversationID: recConvID,
		RecordedMessageID:      recMsgID,
	}
}

type orderRecordDTO struct {
	ID                string  `json:"id"`
	ExternalOrderID   *int64  `json:"externalOrderId"`
	OrderNumber       string  `json:"orderNumber"`
	Orderno           string  `json:"orderno"`
	CustomerID        string  `json:"customerId"`
	CustomerPhone     string  `json:"customerPhone"`
	Custname          string  `json:"custname"`
	Custmobile        string  `json:"custmobile"`
	ItemsSummary      string  `json:"itemsSummary"`
	Itemname          string  `json:"itemname"`
	Quantity          int64   `json:"quantity"`
	Qty               string  `json:"qty"`
	TotalAmountInr    float64 `json:"totalAmountInr"`
	Ordamt            string  `json:"ordamt"`
	Paidamt           string  `json:"paidamt"`
	Dueamt            string  `json:"dueamt"`
	Salesperson       string  `json:"salesperson"`
	Dispatchdate      string  `json:"dispatchdate"`
	Orderstatus       string  `json:"orderstatus"`
	Msgstatus         string  `json:"msgstatus"`
	CourierName       string  `json:"courierName"`
	AwbNo             string  `json:"awbNo"`
	PaymentStatus     string  `json:"paymentStatus"`
	FulfillmentStatus string  `json:"fulfillmentStatus"`
	Source            string  `json:"source"`
	OrderedAt         string  `json:"orderedAt"`
	UpdatedAt         string  `json:"updatedAt"`
	ConversationID    *string `json:"conversationId"`
}

var (
	reOrderFourSpaces = regexp.MustCompile(` {4,}`)
	reOrderPlaceholder = regexp.MustCompile(`\{\{(\d+)\}\}`)
)

func sanitizeMetaParamGo(raw string, maxLen int, fallback string) string {
	s := strings.ReplaceAll(raw, "\r", " ")
	s = strings.ReplaceAll(s, "\n", " ")
	s = strings.ReplaceAll(s, "\t", " ")
	s = reOrderFourSpaces.ReplaceAllString(s, " ")
	s = strings.TrimSpace(s)
	if len(s) > maxLen {
		s = s[:maxLen]
	}
	if s == "" {
		return fallback
	}
	return s
}

func formatIndianIntGo(n int64) string {
	if n < 0 {
		return "-" + formatIndianIntGo(-n)
	}
	s := strconv.FormatInt(n, 10)
	if len(s) <= 3 {
		return s
	}
	lastThree := s[len(s)-3:]
	rest := s[:len(s)-3]
	var parts []string
	for len(rest) > 2 {
		parts = append([]string{rest[len(rest)-2:]}, parts...)
		rest = rest[:len(rest)-2]
	}
	if rest != "" {
		parts = append([]string{rest}, parts...)
	}
	return strings.Join(parts, ",") + "," + lastThree
}

func formatInrPlainGo(raw string) string {
	s := strings.TrimSpace(raw)
	for _, ch := range []string{"\u20b9", "$", ",", " "} {
		s = strings.ReplaceAll(s, ch, "")
	}
	if s != "" {
		if num, err := strconv.ParseFloat(s, 64); err == nil && !math.IsNaN(num) && !math.IsInf(num, 0) && num >= 0 {
			return formatIndianIntGo(int64(math.Round(num)))
		}
	}
	fb := sanitizeMetaParamGo(raw, 40, "0")
	fb = strings.TrimPrefix(fb, "\u20b9")
	fb = strings.TrimSpace(fb)
	if fb == "" {
		return "0"
	}
	return fb
}

func formatOrderDateFriendlyGo(raw string, fallbackTodayIfEmpty bool, now time.Time) string {
	trimmed := sanitizeMetaParamGo(raw, 60, "")
	if trimmed == "" {
		if fallbackTodayIfEmpty {
			return now.In(istLocation).Format("02 Jan 2006")
		}
		return "To be confirmed"
	}
	if len(trimmed) == 10 && trimmed[4] == '-' && trimmed[7] == '-' {
		if t, err := time.ParseInLocation("2006-01-02", trimmed, istLocation); err == nil {
			return t.In(istLocation).Format("02 Jan 2006")
		}
	}
	return trimmed
}

func extractCustomerFirstNameForOrderGo(custname string) string {
	cleaned := sanitizeMetaParamGo(custname, 80, "Customer")
	if isPhoneLikeText(cleaned) {
		return "Customer"
	}
	parts := strings.FieldsFunc(cleaned, func(r rune) bool {
		return r == ' ' || r == ',' || r == '(' || r == '\t'
	})
	first := "Customer"
	if len(parts) > 0 && parts[0] != "" {
		first = parts[0]
	}
	return sanitizeMetaParamGo(first, 60, "Customer")
}

func isPhoneLikeText(s string) bool {
	if len(s) < 6 {
		return false
	}
	digits := 0
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c >= '0' && c <= '9' {
			digits++
		} else if c != '+' && c != ' ' && c != '-' && c != '(' && c != ')' {
			return false
		}
	}
	return digits >= 6
}

type mappedOrderTemplateInfo struct {
	StageKey             string
	StageLabel           string
	TemplateName         string
	HasDynamicTrackButton bool
}

var defaultOrderBodyTextByTemplate = map[string]string{
	"order_confirmed":       "Dear {{1}},\n\nThank you for choosing Classic Concepts Acrylic Pvt. Ltd. Your order has been successfully created.\n\nOrder Details\n* Order No.: {{2}}\n* Product: {{3}}\n* Quantity: {{4}}\n* Order Value: \u20b9{{5}}\n* Advance Received: \u20b9{{6}}\n* Balance: \u20b9{{7}}\n* Expected Dispatch: {{8}}\n\nRelationship Manager: {{9}}\nContact: {{10}}\n\nWe will keep you updated on the progress of your order through WhatsApp.",
	"cc_production_started": "Dear {{1}},\n\nYour order #{{2}} has now been initiated for production.\n\nOur team is working on your order and will update you once it is ready for dispatch.",
	"cc_ready_for_dispatch": "Dear {{1}},\n\nYour order has successfully completed production and quality checks and is now ready for dispatch.\n\nOrder Details\n* Product: {{2}}\n* Quantity: {{3}}\n* Balance Amount: \u20b9{{4}}",
	"cc_order_dispatched":   "Dear {{1}},\n\nYour order has been successfully dispatched.\n\nShipment Details\n* Courier / Transport: {{2}}\n* Tracking / LR No.: {{3}}\n* Dispatch Date: {{4}}\n* Tracking Link: {{5}}",
	"cc_delivery_review":    "Dear {{1}},\n\nWe hope your order has reached you safely and you are happy with your experience with Classic Concepts. We would appreciate your valuable feedback.",
}

func getMappedTemplateForOrderStageGo(stageOrShipment string) mappedOrderTemplateInfo {
	upper := strings.ToUpper(strings.TrimSpace(stageOrShipment))
	stageKey := ""
	switch upper {
	case "ORDER_CONFIRMED":
		stageKey = "new"
	case "IN_PRODUCTION":
		stageKey = "under cutting"
	case "READY_FOR_DISPATCH":
		stageKey = "ready to ship"
	case "DISPATCHED", "IN_TRANSIT", "OUT_FOR_DELIVERY":
		stageKey = "shipped"
	case "DELIVERED":
		stageKey = "delivered"
	default:
		stageKey = normalizeOrderStatusStageGo(stageOrShipment)
	}

	tplName := "order_confirmed"
	stageLabel := "Pending"
	switch stageKey {
	case "pending":
		tplName = "order_confirmed"
		stageLabel = "Pending"
	case "new":
		tplName = "order_confirmed"
		stageLabel = "New"
	case "under cutting":
		tplName = "cc_production_started"
		stageLabel = "Under Cutting"
	case "ready to ship":
		tplName = "cc_ready_for_dispatch"
		stageLabel = "Ready to Ship"
	case "shipped":
		tplName = "cc_order_dispatched"
		stageLabel = "Shipped"
	case "delivered":
		tplName = "cc_delivery_review"
		stageLabel = "Delivered"
	default:
		stageLabel = "Order Update"
	}

	return mappedOrderTemplateInfo{
		StageKey:              stageKey,
		StageLabel:            stageLabel,
		TemplateName:          tplName,
		HasDynamicTrackButton: tplName != "cc_delivery_review",
	}
}

type builtOrderTemplatePayload struct {
	TemplateName       string
	StageKey           string
	BodyValues         []string
	ButtonURLSuffix    string
	TemplateComponents []map[string]any
	RenderedText       string
}

func buildMappedOrderTemplatePayloadGo(
	order orderRecordDTO,
	overrideTemplateName string,
	templateBodyText string,
	salespersonPhone string,
	providerTrackingURL string,
	providerName string,
	awbNumber string,
	now time.Time,
) builtOrderTemplatePayload {
	mapped := getMappedTemplateForOrderStageGo(order.Orderstatus)
	tplName := firstNonEmptyStr(overrideTemplateName, mapped.TemplateName)

	firstName := extractCustomerFirstNameForOrderGo(order.Custname)
	orderNo := sanitizeMetaParamGo(firstNonEmptyStr(order.Orderno, order.OrderNumber), 80, "Order")
	productName := sanitizeMetaParamGo(firstNonEmptyStr(order.Itemname, order.ItemsSummary), 180, "Custom Acrylic Order")
	qtyFallback := strconv.FormatInt(order.Quantity, 10)
	if order.Quantity <= 0 {
		qtyFallback = "1"
	}
	qtyText := sanitizeMetaParamGo(firstNonEmptyStr(order.Qty, qtyFallback), 40, "1")
	ordAmtSrc := order.Ordamt
	if strings.TrimSpace(ordAmtSrc) == "" {
		ordAmtSrc = strconv.FormatFloat(order.TotalAmountInr, 'f', -1, 64)
	}
	ordAmtText := formatInrPlainGo(ordAmtSrc)
	paidAmtText := formatInrPlainGo(order.Paidamt)
	dueAmtText := formatInrPlainGo(order.Dueamt)
	dispatchDateText := formatOrderDateFriendlyGo(order.Dispatchdate, tplName == "cc_order_dispatched", now)
	managerName := sanitizeMetaParamGo(order.Salesperson, 80, "Classic Concepts Team")
	managerPhone := sanitizeMetaParamGo(salespersonPhone, 30, "+91 73372 20568")
	courierText := sanitizeMetaParamGo(firstNonEmptyStr(order.CourierName, providerName), 80, "Workshop Dispatch")
	awbText := sanitizeMetaParamGo(firstNonEmptyStr(order.AwbNo, awbNumber), 80, orderNo)
	fallbackTrackLink := "https://track.ccapl.cc/" + url.PathEscape(orderNo)
	trackingLinkText := sanitizeMetaParamGo(providerTrackingURL, 300, fallbackTrackLink)

	var bodyValues []string
	buttonSuffix := ""

	switch tplName {
	case "order_confirmed":
		bodyValues = []string{
			firstName, orderNo, productName, qtyText,
			ordAmtText, paidAmtText, dueAmtText, dispatchDateText,
			managerName, managerPhone,
		}
		buttonSuffix = url.PathEscape(orderNo)
	case "cc_production_started":
		bodyValues = []string{firstName, orderNo}
		buttonSuffix = url.PathEscape(orderNo)
	case "cc_ready_for_dispatch":
		bodyValues = []string{firstName, productName, qtyText, dueAmtText}
		buttonSuffix = url.PathEscape(orderNo)
	case "cc_order_dispatched":
		bodyValues = []string{firstName, courierText, awbText, dispatchDateText, trackingLinkText}
		buttonSuffix = url.PathEscape(orderNo)
	default:
		bodyValues = []string{firstName}
		buttonSuffix = ""
	}

	bodyParams := make([]map[string]any, 0, len(bodyValues))
	for _, val := range bodyValues {
		bodyParams = append(bodyParams, map[string]any{"type": "text", "text": val})
	}
	components := []map[string]any{
		{
			"type":       "body",
			"parameters": bodyParams,
		},
	}
	if buttonSuffix != "" {
		components = append(components, map[string]any{
			"type":       "button",
			"sub_type":   "url",
			"index":      "0",
			"parameters": []map[string]any{{"type": "text", "text": buttonSuffix}},
		})
	}

	rawBody := firstNonEmptyStr(strings.TrimSpace(templateBodyText), defaultOrderBodyTextByTemplate[tplName])
	renderedText := reOrderPlaceholder.ReplaceAllStringFunc(rawBody, func(match string) string {
		sub := reOrderPlaceholder.FindStringSubmatch(match)
		if len(sub) < 2 {
			return match
		}
		idx, err := strconv.Atoi(sub[1])
		if err != nil || idx < 1 || idx > len(bodyValues) {
			return match
		}
		return bodyValues[idx-1]
	})

	return builtOrderTemplatePayload{
		TemplateName:       tplName,
		StageKey:           mapped.StageKey,
		BodyValues:         bodyValues,
		ButtonURLSuffix:    buttonSuffix,
		TemplateComponents: components,
		RenderedText:       renderedText,
	}
}

func resolveSalespersonPhoneForOrderPG(ctx context.Context, a *runtime.App, salespersonName string) string {
	clean := sanitizeMetaParamGo(salespersonName, 80, "")
	if clean == "" || a == nil || a.Pool == nil {
		return "+91 73372 20568"
	}
	sharedOffice := map[string]bool{
		"7337220568": true,
		"7901650662": true,
		"7901650663": true,
	}
	targetLower := strings.ToLower(clean)
	targetParts := strings.Fields(targetLower)
	targetFirst := targetLower
	if len(targetParts) > 0 {
		targetFirst = targetParts[0]
	}

	rows, err := a.Pool.Query(ctx, `
		SELECT name, COALESCE(whatsapp_number, '')
		FROM core_auth.users
		WHERE status = 'ACTIVE' AND whatsapp_number IS NOT NULL AND whatsapp_number != ''
	`)
	if err != nil {
		return "+91 73372 20568"
	}
	defer rows.Close()

	for rows.Next() {
		var uName, waNum string
		if rows.Scan(&uName, &waNum) != nil {
			continue
		}
		nLower := strings.ToLower(strings.TrimSpace(uName))
		nParts := strings.Fields(nLower)
		nFirst := nLower
		if len(nParts) > 0 {
			nFirst = nParts[0]
		}
		if nLower == targetLower ||
			strings.Contains(nLower, targetLower) ||
			(len(targetFirst) >= 3 && nFirst == targetFirst) {
			sfx := phoneSuffix10(waNum)
			if len(sfx) == 10 && !sharedOffice[sfx] {
				return strings.TrimSpace(waNum)
			}
		}
	}
	return "+91 73372 20568"
}

type dispatchOrderTemplateResult struct {
	Ok             bool   `json:"ok"`
	Sent           bool   `json:"sent"`
	TemplateName   string `json:"templateName"`
	StageKey       string `json:"stageKey"`
	SkippedReason  string `json:"skippedReason,omitempty"`
	ConversationID string `json:"conversationId,omitempty"`
	MessageID      string `json:"messageId,omitempty"`
	WaMessageID    string `json:"waMessageId,omitempty"`
	Error          string `json:"error,omitempty"`
}

func dispatchMappedOrderUpdateTemplatePG(
	ctx context.Context,
	a *runtime.App,
	order orderRecordDTO,
	triggerSource string,
	actorName string,
	forceResend bool,
	overrideTemplateName string,
) dispatchOrderTemplateResult {
	mapped := getMappedTemplateForOrderStageGo(order.Orderstatus)
	tplName := firstNonEmptyStr(overrideTemplateName, mapped.TemplateName)
	if a == nil || a.Pool == nil {
		return dispatchOrderTemplateResult{
			Ok:           false,
			Sent:         false,
			TemplateName: tplName,
			StageKey:     mapped.StageKey,
			Error:        "Database unavailable",
		}
	}

	var tplLang, tplStatus, tplBody string
	err := a.Pool.QueryRow(ctx, `
		SELECT COALESCE(language, 'en'), COALESCE(approval_status, ''), COALESCE(body_text, '')
		FROM marketing.templates
		WHERE name = $1
		LIMIT 1
	`, tplName).Scan(&tplLang, &tplStatus, &tplBody)
	if err != nil || strings.ToUpper(strings.TrimSpace(tplStatus)) != "APPROVED" {
		return dispatchOrderTemplateResult{
			Ok:            true,
			Sent:          false,
			TemplateName:  tplName,
			StageKey:      mapped.StageKey,
			SkippedReason: "template_not_approved",
		}
	}

	normalizedPhone := normalizeWhatsAppPhoneGo(firstNonEmptyStr(order.CustomerPhone, order.Custmobile))
	if normalizedPhone == "" {
		return dispatchOrderTemplateResult{
			Ok:            false,
			Sent:          false,
			TemplateName:  tplName,
			StageKey:      mapped.StageKey,
			SkippedReason: "invalid_phone",
			Error:         "Customer phone number is missing or invalid.",
		}
	}

	orderKeyPrefix := strings.ToUpper(strings.TrimSpace(firstNonEmptyStr(order.Orderno, order.OrderNumber, order.ID)))
	orderUpdateKey := orderKeyPrefix + ":" + tplName

	if !forceResend {
		var dupID string
		dupPattern := fmt.Sprintf(`%%"orderUpdateKey":"%s"%%`, orderUpdateKey)
		if a.Pool.QueryRow(ctx, `
			SELECT id FROM conversations.messages
			WHERE direction = 'OUTBOUND'
			  AND message_type = 'TEMPLATE'
			  AND template_name = $1
			  AND metadata_json LIKE $2
			LIMIT 1
		`, tplName, dupPattern).Scan(&dupID) == nil && dupID != "" {
			return dispatchOrderTemplateResult{
				Ok:            true,
				Sent:          false,
				TemplateName:  tplName,
				StageKey:      mapped.StageKey,
				SkippedReason: "already_sent_for_stage",
			}
		}
	}

	var trkProvName, trkAwb, trkURL string
	_ = a.Pool.QueryRow(ctx, `
		SELECT COALESCE(provider_name, ''), COALESCE(awb_number, ''), COALESCE(provider_tracking_url, '')
		FROM crm_orders.order_trackings
		WHERE LOWER(order_id) = LOWER($1)
		LIMIT 1
	`, firstNonEmptyStr(order.Orderno, order.OrderNumber)).Scan(&trkProvName, &trkAwb, &trkURL)

	salespersonPhone := ""
	if tplName == "order_confirmed" {
		salespersonPhone = resolveSalespersonPhoneForOrderPG(ctx, a, order.Salesperson)
	}

	built := buildMappedOrderTemplatePayloadGo(order, tplName, tplBody, salespersonPhone, trkURL, trkProvName, trkAwb, time.Now())
	actorLabel := sanitizeMetaParamGo(actorName, 60, "Order Updates")

	meta := map[string]any{
		"orderUpdateKey": orderUpdateKey,
		"orderId":        order.ID,
		"orderno":        order.Orderno,
		"orderStage":     mapped.StageKey,
		"triggerSource":  triggerSource,
	}
	if built.ButtonURLSuffix != "" {
		meta["buttonUrlSuffix"] = built.ButtonURLSuffix
	}

	sendRes := sendWhatsAppCloudTemplatePG(ctx, a, sendWhatsAppTemplateInput{
		ToPhone:               normalizedPhone,
		BodyText:              built.RenderedText,
		TemplateName:          tplName,
		LanguageCode:          firstNonEmptyStr(tplLang, "en"),
		TemplateComponents:    built.TemplateComponents,
		SimulateAsyncDelivery: true,
		RecordBillingCategory: "UTILITY",
		RecordSenderName:      actorLabel,
		RecordCustomerName:    order.Custname,
		IsCustomerOrderUpdate: true,
		RecordMetadata:        meta,
	})

	if !sendRes.Ok {
		nowISO := time.Now().UTC().Format(time.RFC3339Nano)
		_, _ = a.Pool.Exec(ctx, `UPDATE crm_orders.customer_orders SET msgstatus = 'failed', updated_at = $1 WHERE id = $2`, nowISO, order.ID)
		errMsg := firstNonEmptyStr(sendRes.Error, "Could not deliver mapped order WhatsApp template.")
		return dispatchOrderTemplateResult{
			Ok:           false,
			Sent:         false,
			TemplateName: tplName,
			StageKey:     mapped.StageKey,
			WaMessageID:  sendRes.WaMessageID,
			Error:        errMsg,
		}
	}

	recordedConvID := sendRes.RecordedConversationID
	recordedMsgID := sendRes.RecordedMessageID

	if (recordedConvID == "" || recordedMsgID == "") && sendRes.WaMessageID != "" {
		_ = a.Pool.QueryRow(ctx, `
			SELECT id, conversation_id FROM conversations.messages WHERE wa_message_id = $1 LIMIT 1
		`, sendRes.WaMessageID).Scan(&recordedMsgID, &recordedConvID)
	}
	if recordedConvID == "" || recordedMsgID == "" {
		cID, mID, okRec := recordOutboundTemplateInChatPG(ctx, a, recordOutboundTemplateInput{
			ToPhone:               normalizedPhone,
			TemplateName:          tplName,
			BodyText:              built.RenderedText,
			WaMessageID:           sendRes.WaMessageID,
			DeliveryStatus:        firstNonEmptyStr(sendRes.DeliveryStatus, "SENT"),
			BillingCategory:       "UTILITY",
			SenderName:            actorLabel,
			CustomerName:          order.Custname,
			IsCustomerOrderUpdate: true,
			RecordMetadata:        meta,
		})
		if okRec {
			recordedConvID = cID
			recordedMsgID = mID
		}
	}

	if recordedMsgID != "" && recordedConvID != "" {
		recordDualPricingLedgerEntryPG(ctx, a, billingLedgerInput{
			MessageID:      recordedMsgID,
			ConversationID: recordedConvID,
			CustomerPhone:  normalizedPhone,
			Category:       "UTILITY",
			StaffName:      actorLabel,
			DeliveryMode:   sendRes.Mode,
		})
	}

	nowISO := time.Now().UTC().Format(time.RFC3339Nano)
	shouldPromotePendingToNew := tplName == "order_confirmed" && normalizeOrderStatusStageGo(order.Orderstatus) == "pending"
	finalStage := mapped.StageKey
	if shouldPromotePendingToNew {
		finalStage = "new"
		_, _ = a.Pool.Exec(ctx, `
			UPDATE crm_orders.customer_orders
			SET msgstatus = 'sent',
			    orderstatus = 'new',
			    fulfillment_status = $1,
			    updated_at = $2
			WHERE id = $3
		`, mapOrderStatusToFulfillmentGo("new"), nowISO, order.ID)
	} else {
		_, _ = a.Pool.Exec(ctx, `
			UPDATE crm_orders.customer_orders
			SET msgstatus = 'sent',
			    updated_at = $1
			WHERE id = $2
		`, nowISO, order.ID)
	}

	resolvedCustID := strings.TrimSpace(order.CustomerID)
	if resolvedCustID == "" {
		_ = a.Pool.QueryRow(ctx, `SELECT id FROM crm_orders.customers WHERE phone = $1 LIMIT 1`, normalizedPhone).Scan(&resolvedCustID)
	}
	if resolvedCustID == "" {
		resolvedCustID = "cust_" + phoneSuffix10(normalizedPhone)
	}

	relSummary := fmt.Sprintf("Sent WhatsApp order update (%s) for order %s using %s",
		mapped.StageLabel, firstNonEmptyStr(order.Orderno, order.OrderNumber), tplName)
	_, _ = a.Pool.Exec(ctx, `
		INSERT INTO crm_orders.customer_relations (
			id, customer_id, customer_phone, relation_type, summary, handled_by, occurred_at
		) VALUES ($1, $2, $3, 'ORDER_UPDATE', $4, $5, $6)
	`, randomHexID("rel_", 5), resolvedCustID, normalizedPhone, relSummary, actorLabel, nowISO)

	if a.Hub != nil {
		a.Hub.Emit("order:updated", map[string]any{
			"orderId": order.ID,
			"orderno": order.Orderno,
		})
	}

	return dispatchOrderTemplateResult{
		Ok:             true,
		Sent:           true,
		TemplateName:   tplName,
		StageKey:       finalStage,
		ConversationID: recordedConvID,
		MessageID:      recordedMsgID,
		WaMessageID:    sendRes.WaMessageID,
	}
}
