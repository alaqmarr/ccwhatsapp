package handlers

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"

	"ccwhatsapp-web/internal/runtime"
)

var (
	reWebEnqMachine   = regexp.MustCompile(`(?i)classicedge|machine`)
	reWebEnqDeliver   = regexp.MustCompile(`DELIVER`)
	reWebEnqOutDeliv  = regexp.MustCompile(`OUT_FOR_DELIVERY`)
	reWebEnqTransit   = regexp.MustCompile(`IN_TRANSIT`)
	reWebEnqDispatch  = regexp.MustCompile(`DISPATCH|SHIP`)
	reWebEnqReady     = regexp.MustCompile(`READY`)
	reWebEnqInProd    = regexp.MustCompile(`PROD|PROCESS|PAID`)
	reWebEnqQuoteVerb = regexp.MustCompile(`(?i)\b(quote|quotation|price|pricing|cost|rate|budget|estimate|bulk)\b`)
)

func isAuthorizedBridgeCallGo(a *runtime.App, r *http.Request) bool {
	if a == nil || a.Cfg == nil {
		return false
	}
	key := strings.TrimSpace(r.Header.Get("x-cc-bridge-key"))
	if key == "" {
		return false
	}
	return (a.Cfg.EcosystemBridgeKey != "" && subtle.ConstantTimeCompare([]byte(key), []byte(a.Cfg.EcosystemBridgeKey)) == 1) ||
		(a.Cfg.NodeEnv != "production" && subtle.ConstantTimeCompare([]byte(key), []byte("cc_ecosystem_dev_bridge_key")) == 1)
}

func resolveSushilaMadamStaffPG(ctx context.Context, a *runtime.App) (id, name, email string, found bool) {
	if a == nil || a.Pool == nil {
		return "", "", "", false
	}
	err := a.Pool.QueryRow(ctx, `
		SELECT id, name, COALESCE(email, '')
		FROM core_auth.users
		WHERE status = 'ACTIVE' AND role != 'CLIENT'
		  AND (LOWER(name) LIKE '%sushila%' OR LOWER(email) LIKE '%sushila%')
		LIMIT 1
	`).Scan(&id, &name, &email)
	if err != nil || id == "" {
		return "", "", "", false
	}
	return id, name, email, true
}

func HandleWebsiteEnquiryGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if !isAuthorizedBridgeCallGo(a, r) {
		if _, ok := requireActiveUser(a, w, r); !ok {
			return
		}
	}

	health := checkEcosystemBridgesHealthGo(ctx, a)
	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":     true,
		"health": health,
	})
}

func HandleWebsiteEnquiryPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	if !isAuthorizedBridgeCallGo(a, r) {
		runtime.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "Invalid bridge key"})
		return
	}
	if a == nil || a.Pool == nil {
		runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "Database unavailable"})
		return
	}
	defer func() {
		invalidateEnquiriesCachePG(a)
		invalidateOrdersCachePG(a)
		invalidateAnalyticsCachePG(a)
	}()

	ctx := r.Context()
	rawBytes, _ := runtime.ReadLimitedBody(r, 2<<20)
	var body map[string]any
	_ = json.Unmarshal(rawBytes, &body)
	if body == nil {
		body = map[string]any{}
	}

	evType := strings.ToUpper(firstNonEmptyStr(jdCleanStr(body["type"], 60), jdCleanStr(body["event"], 60), "WEBSITE_ENQUIRY"))
	nowISO := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")

	if evType == "WEBSITE_ORDER" {
		orderNumber := strings.TrimSpace(firstNonEmptyStr(jdCleanStr(body["orderNumber"], 120), jdCleanStr(body["displayOrderId"], 120), jdCleanStr(body["orderId"], 120)))
		if orderNumber == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "orderNumber is required"})
			return
		}
		rawStatus := strings.ToUpper(firstNonEmptyStr(jdCleanStr(body["shipmentStatus"], 60), jdCleanStr(body["status"], 60), "ORDER_CONFIRMED"))
		shipStatus := "ORDER_CONFIRMED"
		switch {
		case reWebEnqDeliver.MatchString(rawStatus):
			shipStatus = "DELIVERED"
		case reWebEnqOutDeliv.MatchString(rawStatus):
			shipStatus = "OUT_FOR_DELIVERY"
		case reWebEnqTransit.MatchString(rawStatus):
			shipStatus = "IN_TRANSIT"
		case reWebEnqDispatch.MatchString(rawStatus):
			shipStatus = "DISPATCHED"
		case reWebEnqReady.MatchString(rawStatus):
			shipStatus = "READY_FOR_DISPATCH"
		case reWebEnqInProd.MatchString(rawStatus):
			shipStatus = "IN_PRODUCTION"
		}
		brand := "CLASSIC_CONCEPTS"
		createdBy := "Classic Concepts (:3003)"
		if body["brand"] == "CLASSIC_EDGE_53" {
			brand = "CLASSIC_EDGE_53"
			createdBy = "Classic Edge 53 (:3002)"
		}
		rawPhone := jdCleanStr(body["customerPhone"], 60)
		if rawPhone == "" {
			rawPhone = jdCleanStr(body["phone"], 60)
		}
		custPhone := firstNonEmptyStr(normalizeWhatsAppPhoneGo(rawPhone), rawPhone)
		custName := firstNonEmptyStr(jdCleanStr(body["customerName"], 160), jdCleanStr(body["name"], 160))
		itemsSum := firstNonEmptyStr(jdCleanStr(body["itemsSummary"], 400), "Website Order")
		pCode := firstNonEmptyStr(jdCleanStr(body["providerCode"], 60), "WORKSHOP")
		pName := firstNonEmptyStr(jdCleanStr(body["providerName"], 120), "Workshop Dispatch")
		awb := jdCleanStr(body["awbNumber"], 120)
		trackURL := jdCleanStr(body["providerTrackingUrl"], 400)

		trk, ok := upsertOrderTrackingPG(ctx, a, orderNumber, nil, brand, custName, custPhone, itemsSum, "", "", "", "", "", "", "", "", pCode, pName, awb, trackURL, shipStatus, createdBy)
		errMsg := ""
		if !ok {
			errMsg = "Failed to upsert order tracking."
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":       ok,
			"tracking": trk,
			"error":    errMsg,
		})
		return
	}

	if evType == "ENQUIRY_REPLY" {
		brand := "CLASSIC_CONCEPTS"
		if body["brand"] == "CLASSIC_EDGE_53" {
			brand = "CLASSIC_EDGE_53"
		}
		extID := strings.TrimSpace(jdCleanStr(body["enquiryId"], 160))
		custName := firstNonEmptyStr(jdCleanStr(body["customerName"], 160), jdCleanStr(body["name"], 160), "Customer")
		custEmail := firstNonEmptyStr(jdCleanStr(body["customerEmail"], 200), jdCleanStr(body["email"], 200))
		rawPhone := firstNonEmptyStr(jdCleanStr(body["customerPhone"], 60), jdCleanStr(body["phone"], 60))
		normPhone := normalizeWhatsAppPhoneGo(rawPhone)
		replyMsg := strings.TrimSpace(jdCleanStr(body["replyMessage"], 6000))
		origMsg := strings.TrimSpace(jdCleanStr(body["originalMessage"], 6000))
		prodName := strings.TrimSpace(jdCleanStr(body["productName"], 240))
		ch := strings.ToUpper(firstNonEmptyStr(jdCleanStr(body["channel"], 30), "EMAIL"))
		repliedBy := firstNonEmptyStr(jdCleanStr(body["repliedByName"], 120), "Admin")

		emailDispatched := false
		if body["dispatchEmailViaHub"] == true && custEmail != "" && replyMsg != "" {
			bTitle := "Classic Concepts"
			if brand == "CLASSIC_EDGE_53" {
				bTitle = "Classic Edge 53"
			}
			mailRes := dispatchSystemEmailPG(ctx, a, systemEmailInput{
				To:            custEmail,
				RecipientName: custName,
				Subject:       "Re: Your Enquiry - " + bTitle,
				Text:          fmt.Sprintf("Hello %s,\n\n%s\n\nWarm regards,\nThe %s Team", custName, replyMsg, bTitle),
				DispatchType:  "WEBSITE_ENQUIRY_REPLY",
			})
			emailDispatched = mailRes.Ok
		}

		waDispatched := false
		var convID string
		if normPhone != "" {
			var winExp *string
			_ = a.Pool.QueryRow(ctx, `SELECT id, window_expires_at FROM conversations.conversations WHERE customer_phone = $1 LIMIT 1`, normPhone).Scan(&convID, &winExp)

			if ch == "WHATSAPP" && replyMsg != "" {
				if !isWhatsAppServiceWindowOpenGo(winExp, time.Now()) {
					runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
						"ok":                      false,
						"whatsappDispatchedByHub": false,
						"windowClosed":            true,
						"error":                   "24-hour customer service window is closed. Send an approved WhatsApp template instead.",
					})
					return
				}
				waRes := sendWhatsAppCloudMessagePG(ctx, a, sendWhatsAppCloudMessageInput{
					ToPhone:  normPhone,
					BodyText: replyMsg,
				})
				waDispatched = waRes.Ok
				if convID != "" {
					_, _ = a.Pool.Exec(ctx, `
						INSERT INTO conversations.messages (
							id, conversation_id, wa_message_id, direction, sender_type, sender_name, message_type,
							billing_category, body, delivery_status, created_at
						) VALUES ($1, $2, $3, 'OUTBOUND', 'STAFF', $4, 'TEXT', 'FREE_CHAT', $5, $6, $7)
					`, randomHexID("msg_", 5), convID, waRes.WaMessageID, repliedBy, replyMsg, waRes.DeliveryStatus, nowISO)
				}
			} else if convID != "" && replyMsg != "" {
				_, _ = a.Pool.Exec(ctx, `
					INSERT INTO conversations.messages (
						id, conversation_id, direction, sender_type, sender_name, message_type,
						billing_category, body, delivery_status, created_at
					) VALUES ($1, $2, 'INTERNAL', 'STAFF', $3, 'INTERNAL_NOTE', 'INTERNAL', $4, 'SAVED', $5)
				`, randomHexID("msg_", 5), convID, repliedBy, fmt.Sprintf("[Website Enquiry Replied via %s]:\n%s", ch, replyMsg), nowISO)
			}
		}

		updatedEnq := upsertEcosystemEnquiryPG(ctx, a, map[string]any{
			"externalId":       firstNonEmptyStr(extID, randomHexID("ext_", 4)),
			"brand":            brand,
			"customerName":     custName,
			"customerEmail":    custEmail,
			"customerPhone":    firstNonEmptyStr(normPhone, rawPhone),
			"productName":      prodName,
			"message":          origMsg,
			"status":           "Replied",
			"lastReplyText":    replyMsg,
			"lastReplyChannel": ch,
			"repliedByName":    repliedBy,
			"repliedAt":        nowISO,
			"conversationId":   convID,
		})
		syncWebsiteEnquiryStatusAcrossSitesGo(ctx, a, brand, extID, replyMsg, false)
		if a != nil && a.Hub != nil {
			a.Hub.Emit("enquiry:updated", map[string]any{"enquiry": updatedEnq})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":                      true,
			"enquiry":                 updatedEnq,
			"emailDispatchedByHub":    emailDispatched,
			"whatsappDispatchedByHub": waDispatched,
		})
		return
	}

	// Default: WEBSITE_ENQUIRY
	brand := "CLASSIC_CONCEPTS"
	srcDefault := "Classic Concepts Website"
	brandTag := "Classic Concepts"
	if body["brand"] == "CLASSIC_EDGE_53" {
		brand = "CLASSIC_EDGE_53"
		srcDefault = "Classic Edge 53 Website"
		brandTag = "Classic Edge 53"
	}
	custName := firstNonEmptyStr(jdCleanStr(body["customerName"], 160), jdCleanStr(body["name"], 160), "Customer")
	rawPhone := firstNonEmptyStr(jdCleanStr(body["customerPhone"], 60), jdCleanStr(body["phone"], 60))
	custEmail := firstNonEmptyStr(jdCleanStr(body["customerEmail"], 200), jdCleanStr(body["email"], 200))
	prodName := strings.TrimSpace(jdCleanStr(body["productName"], 240))
	srcLabel := firstNonEmptyStr(jdCleanStr(body["source"], 160), srcDefault)
	msgText := strings.TrimSpace(jdCleanStr(body["message"], 6000))
	extID := firstNonEmptyStr(strings.TrimSpace(jdCleanStr(body["enquiryId"], 160)), randomHexID("ext_", 4))

	if msgText == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Enquiry message is required."})
		return
	}

	aiEval := evaluateWebsiteEnquiryWithAiPG(ctx, a, brand, custName, rawPhone, prodName, msgText, "client")
	normPhone := normalizeWhatsAppPhoneGo(rawPhone)
	var convID *string
	waDelivered := false
	assignedStaffName := ""

	if normPhone != "" {
		formSrc := "CLASSICCONCEPTS_FORM"
		if brand == "CLASSIC_EDGE_53" {
			formSrc = "CLASSICEDGE53_FORM"
		}
		contactID, _, _, _, _ := upsertSyncedContactFullPG(ctx, a, syncedContactInput{
			Phone:           normPhone,
			Name:            custName,
			Email:           custEmail,
			Source:          formSrc,
			Stage:           "QUALIFIED",
			AcrioSegment:    aiEval.SmartCategory,
			Tags:            []string{brandTag, "Website Enquiry"},
			LastContactedAt: nowISO,
		})
		var custID string
		_ = a.Pool.QueryRow(ctx, `SELECT id FROM crm_orders.customers WHERE phone = $1 LIMIT 1`, normPhone).Scan(&custID)
		resolvedConvCustomerID := firstNonEmptyStr(custID, contactID)

		var exConvID, exStatus, exStaffID, exStaffName string
		var winExp *string
		_ = a.Pool.QueryRow(ctx, `
			SELECT id, COALESCE(status, 'OPEN'), COALESCE(assigned_staff_id, ''), COALESCE(assigned_staff_name, ''), window_expires_at
			FROM conversations.conversations WHERE customer_phone = $1 LIMIT 1
		`, normPhone).Scan(&exConvID, &exStatus, &exStaffID, &exStaffName, &winExp)

		inboundDisplay := fmt.Sprintf("[Website Enquiry - %s]", brandTag)
		if prodName != "" {
			inboundDisplay += "\nProduct: " + prodName
		}
		inboundDisplay += "\n" + msgText
		preview := inboundDisplay
		if len(preview) > 140 {
			preview = preview[:140]
		}

		if exConvID != "" {
			convID = &exConvID
			keepHuman := exStatus != "RESOLVED" && exStaffID != "" && exStaffID != "ACRIO"
			if keepHuman {
				assignedStaffName = exStaffName
			}
			keepFlag := 0
			if keepHuman {
				keepFlag = 1
			}
			_, _ = a.Pool.Exec(ctx, `
				UPDATE conversations.conversations
				SET status = CASE WHEN $1 = 1 THEN status ELSE 'OPEN' END,
				    customer_name = COALESCE(NULLIF($2, ''), customer_name),
				    priority = $3,
				    smart_category = $4,
				    unread_count = unread_count + 1,
				    last_message_preview = $5,
				    last_message_at = $6,
				    waiting_since = COALESCE(waiting_since, $6)
				WHERE id = $7
			`, keepFlag, custName, aiEval.Priority, aiEval.SmartCategory, preview, nowISO, exConvID)
			incrementStaffConvUnreadPG(ctx, a, exConvID, nowISO)
		} else {
			newCID := randomHexID("conv_", 4)
			convID = &newCID
			tagsB, _ := json.Marshal([]string{brandTag, "Website Form"})
			var cIDPtr *string
			if resolvedConvCustomerID != "" {
				cIDPtr = &resolvedConvCustomerID
			}
			_, _ = a.Pool.Exec(ctx, `
				INSERT INTO conversations.conversations (
					id, customer_phone, customer_name, customer_id, status, priority, smart_category,
					assigned_staff_id, assigned_staff_name, assigned_team_name, escalation_level,
					unread_count, last_message_preview, last_message_at, waiting_since, window_expires_at,
					tags_json, created_at
				) VALUES ($1, $2, $3, $4, 'OPEN', $5, $6, 'ACRIO', 'ACRIO', 'System (ACRIO)', 'P0', 1, $7, $8, $8, NULL, $9, $8)
			`, newCID, normPhone, custName, cIDPtr, aiEval.Priority, aiEval.SmartCategory, preview, nowISO, string(tagsB))
		}

		_, _ = a.Pool.Exec(ctx, `
			INSERT INTO conversations.messages (
				id, conversation_id, direction, sender_type, sender_name, message_type,
				billing_category, body, delivery_status, created_at
			) VALUES ($1, $2, 'INBOUND', 'CUSTOMER', $3, 'TEXT', 'SERVICE', $4, 'DELIVERED', $5)
		`, randomHexID("msg_", 5), *convID, custName, inboundDisplay, nowISO)

		isWinOpen := isWhatsAppServiceWindowOpenGo(winExp, time.Now())
		if isWinOpen {
			dispatch := sendWhatsAppCloudMessagePG(ctx, a, sendWhatsAppCloudMessageInput{
				ToPhone:  normPhone,
				BodyText: aiEval.WhatsappSummaryText,
			})
			waDelivered = dispatch.Ok
			outMsgID := randomHexID("msg_", 5)
			outAt := time.Now().UTC().Add(250 * time.Millisecond).Format("2006-01-02T15:04:05.000Z")
			_, _ = a.Pool.Exec(ctx, `
				INSERT INTO conversations.messages (
					id, conversation_id, wa_message_id, direction, sender_type, sender_name, message_type,
					billing_category, body, delivery_status, created_at
				) VALUES ($1, $2, $3, 'OUTBOUND', 'AUTOMATION', 'ACRIO Website Concierge', 'TEXT', 'ACRIO', $4, $5, $6)
			`, outMsgID, *convID, dispatch.WaMessageID, aiEval.WhatsappSummaryText, dispatch.DeliveryStatus, outAt)
			if dispatch.Ok {
				recordDualPricingLedgerEntryPG(ctx, a, billingLedgerInput{
					MessageID:      outMsgID,
					ConversationID: *convID,
					CustomerPhone:  normPhone,
					Category:       "ACRIO",
					StaffName:      "ACRIO Website Concierge",
					DeliveryMode:   dispatch.Mode,
				})
			}
		} else {
			tplDispatch := sendWebsiteEnquiryReceivedTemplatePG(ctx, a, normPhone, custName)
			waDelivered = tplDispatch.Ok
			outTplID := randomHexID("msg_", 5)
			tplAt := time.Now().UTC().Add(200 * time.Millisecond).Format("2006-01-02T15:04:05.000Z")
			tplBody := fmt.Sprintf("Sent WhatsApp template *cc_website_enquiry_received* to %s (%s).", custName, normPhone)
			_, _ = a.Pool.Exec(ctx, `
				INSERT INTO conversations.messages (
					id, conversation_id, wa_message_id, direction, sender_type, sender_name, message_type,
					billing_category, body, template_name, delivery_status, created_at
				) VALUES ($1, $2, $3, 'OUTBOUND', 'AUTOMATION', 'ACRIO Website Concierge', 'TEMPLATE', 'MARKETING', $4, 'cc_website_enquiry_received', $5, $6)
			`, outTplID, *convID, tplDispatch.WaMessageID, tplBody, tplDispatch.DeliveryStatus, tplAt)
			if tplDispatch.Ok {
				recordDualPricingLedgerEntryPG(ctx, a, billingLedgerInput{
					MessageID:      outTplID,
					ConversationID: *convID,
					CustomerPhone:  normPhone,
					Category:       "MARKETING",
					StaffName:      "ACRIO Website Concierge",
					DeliveryMode:   tplDispatch.Mode,
				})
			}
			noteAt := time.Now().UTC().Add(250 * time.Millisecond).Format("2006-01-02T15:04:05.000Z")
			_, _ = a.Pool.Exec(ctx, `
				INSERT INTO conversations.messages (
					id, conversation_id, direction, sender_type, sender_name, message_type,
					billing_category, body, delivery_status, created_at
				) VALUES ($1, $2, 'INTERNAL', 'AUTOMATION', 'ACRIO Website Concierge', 'INTERNAL_NOTE', 'INTERNAL', $3, 'SAVED', $4)
			`, randomHexID("msg_", 5), *convID, fmt.Sprintf("Sent WhatsApp template *cc_website_enquiry_received* to %s (%s).\n\nPrepared AI summary:\n%s", custName, normPhone, aiEval.WhatsappSummaryText), noteAt)
		}

		isMachine := brand == "CLASSIC_EDGE_53" || reWebEnqMachine.MatchString(srcLabel)
		if isMachine {
			if sID, sName, _, ok := resolveSushilaMadamStaffPG(ctx, a); ok {
				assignedStaffName = sName
				_, _ = a.Pool.Exec(ctx, `
					UPDATE conversations.conversations
					SET status = 'ASSIGNED', assigned_staff_id = $1, assigned_staff_name = $2,
					    assigned_team_id = 'team_ce53_machines', assigned_team_name = 'Classic Edge 53 Machines Team',
					    escalation_level = 'P0', waiting_since = COALESCE(waiting_since, $3)
					WHERE id = $4
				`, sID, sName, nowISO, *convID)
				logConversationAssignmentPG(ctx, a, logAssignmentInput{
					ConversationID:   *convID,
					CustomerPhone:    normPhone,
					CustomerName:     custName,
					FromStaffID:      strPtr("ACRIO"),
					FromStaffName:    strPtr("ACRIO Website Concierge"),
					FromTeamName:     strPtr("Website Enquiry Router"),
					ToStaffID:        &sID,
					ToStaffName:      sName,
					ToTeamID:         strPtr("team_ce53_machines"),
					ToTeamName:       "Classic Edge 53 Machines Team",
					EscalationLevel:  "P0",
					AssignmentSource: "MACHINE_WEBSITE_AUTO",
					AssignedByName:   "Machine Website Router",
					Reason:           "Auto-assigned Classic Edge 53 machine website enquiry to " + sName,
					AssignedAt:       nowISO,
				})
				noteAt := time.Now().UTC().Add(300 * time.Millisecond).Format("2006-01-02T15:04:05.000Z")
				_, _ = a.Pool.Exec(ctx, `
					INSERT INTO conversations.messages (
						id, conversation_id, direction, sender_type, sender_name, message_type,
						billing_category, body, delivery_status, created_at
					) VALUES ($1, $2, 'INTERNAL', 'SYSTEM', 'Machine Enquiry Router', 'INTERNAL_NOTE', 'INTERNAL', $3, 'SAVED', $4)
				`, randomHexID("msg_ce53_", 4), *convID, fmt.Sprintf("Auto-assigned machine website enquiry from %s directly to @%s.", srcLabel, sName), noteAt)
				if a.Hub != nil {
					a.Hub.Emit("conversation:assigned", map[string]any{
						"conversationId":    *convID,
						"assignedTeamName":  "Classic Edge 53 Machines Team",
						"assignedStaffName": sName,
						"escalationLevel":   "P0",
					})
				}
			}
		}

		// Sales Team fallback sequential A-Z assignment when not yet assigned
		if assignedStaffName == "" {
			teamID := "team_sales"
			teamName := "Sales Team"
			if isMachine {
				teamID = "team_ce53_machines"
				teamName = "Classic Edge 53 Machines Team"
			}
			var cands []sequentialCandidate
			allStaff := listActiveNonClientStaffWithAvailabilityPG(ctx, a)
			for _, s := range allStaff {
				if s.Role != "DEV" && s.AssignmentsEnabled && s.IsAvailableNow {
					cands = append(cands, sequentialCandidate{ID: s.ID, Name: s.Name, Role: s.Role})
				}
			}
			if pick := pickNextSequentialStaffAtoZPG(ctx, a, cands, "smart_assign_"+teamID); pick != nil {
				assignedStaffName = pick.Chosen.Name
				_, _ = a.Pool.Exec(ctx, `
					UPDATE conversations.conversations
					SET status = 'ASSIGNED', assigned_staff_id = $1, assigned_staff_name = $2,
					    assigned_team_id = $3, assigned_team_name = $4,
					    escalation_level = 'P0', waiting_since = COALESCE(waiting_since, $5)
					WHERE id = $6
				`, pick.Chosen.ID, pick.Chosen.Name, teamID, teamName, nowISO, *convID)
				logConversationAssignmentPG(ctx, a, logAssignmentInput{
					ConversationID:   *convID,
					CustomerPhone:    normPhone,
					CustomerName:     custName,
					FromStaffID:      strPtr("ACRIO"),
					FromStaffName:    strPtr("ACRIO Website Concierge"),
					FromTeamName:     strPtr("System (ACRIO)"),
					ToStaffID:        &pick.Chosen.ID,
					ToStaffName:      pick.Chosen.Name,
					ToTeamID:         &teamID,
					ToTeamName:       teamName,
					EscalationLevel:  "P0",
					AssignmentSource: "SMART_ASSIGN",
					AssignedByName:   "Website Enquiry Router",
					Reason:           fmt.Sprintf("New %s website enquiry routed to %s for follow-up.", brandTag, teamName),
					AssignedAt:       nowISO,
				})
			}
		}

		if a != nil && a.Hub != nil {
			a.Hub.Emit("message:new", map[string]any{"conversationId": *convID, "source": "WEBSITE_ENQUIRY"})
			a.Hub.Emit("conversation:assigned", map[string]any{"conversationId": *convID})
		}
	}

	cidStr := ""
	if convID != nil {
		cidStr = *convID
	}
	upsertEcosystemEnquiryPG(ctx, a, map[string]any{
		"externalId":       extID,
		"brand":            brand,
		"customerName":     custName,
		"customerEmail":    custEmail,
		"customerPhone":    firstNonEmptyStr(normPhone, rawPhone),
		"productName":      prodName,
		"source":           srcLabel,
		"message":          msgText,
		"status":           "New",
		"aiSuggestedReply": aiEval.SmartReplyText,
		"conversationId":   cidStr,
		"createdAt":        nowISO,
	})

	waFlag := 0
	if waDelivered {
		waFlag = 1
	}
	_, _ = a.Pool.Exec(ctx, `
		INSERT INTO crm_orders.website_enquiry_sync_logs (
			id, external_key, brand, customer_phone, customer_email, customer_name,
			conversation_id, smart_reply_text, assigned_staff_name, whatsapp_dispatched,
			email_dispatched, created_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 0, $11)
		ON CONFLICT (external_key) DO UPDATE SET
			brand = excluded.brand,
			customer_name = excluded.customer_name,
			customer_phone = excluded.customer_phone,
			customer_email = excluded.customer_email,
			smart_reply_text = excluded.smart_reply_text,
			assigned_staff_name = excluded.assigned_staff_name,
			conversation_id = excluded.conversation_id,
			whatsapp_dispatched = excluded.whatsapp_dispatched,
			created_at = excluded.created_at
	`, randomHexID("wes_", 5), brand+":"+extID, brand, firstNonEmptyStr(normPhone, rawPhone), custEmail, custName,
		convID, aiEval.SmartReplyText, assignedStaffName, waFlag, nowISO)

	if a != nil && a.Hub != nil {
		a.Hub.Emit("enquiry:updated", map[string]any{"externalId": extID, "brand": brand})
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":                  true,
		"conversationId":      convID,
		"whatsappDelivered":   waDelivered,
		"whatsappDispatched":  waDelivered,
		"smartCategory":       aiEval.SmartCategory,
		"priority":            aiEval.Priority,
		"smartReplyText":      aiEval.SmartReplyText,
		"whatsappSummaryText": aiEval.WhatsappSummaryText,
		"matchedItems":        aiEval.MatchedItems,
	})
}
