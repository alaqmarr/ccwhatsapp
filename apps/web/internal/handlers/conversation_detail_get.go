package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"golang.org/x/sync/errgroup"

	"ccwhatsapp-web/internal/runtime"
)

type detailMessageDTO struct {
	ID              string         `json:"id"`
	Direction       string         `json:"direction"`
	SenderType      string         `json:"senderType"`
	SenderName      string         `json:"senderName"`
	MessageType     string         `json:"messageType"`
	BillingCategory string         `json:"billingCategory"`
	Body            string         `json:"body"`
	TemplateName    *string        `json:"templateName"`
	WaMessageID     *string        `json:"waMessageId"`
	DeliveryStatus  string         `json:"deliveryStatus"`
	CreatedAt       string         `json:"createdAt"`
	Metadata        map[string]any `json:"metadata"`
}

func hydrateTemplatePreviewsForMessagesPG(ctx context.Context, a *runtime.App, custPhone string, msgs []detailMessageDTO) {
	if a == nil || a.Pool == nil || len(msgs) == 0 {
		return
	}
	stageTemplateFallback := func(stage string) string {
		switch strings.ToLower(strings.TrimSpace(stage)) {
		case "pending", "confirmed", "ordered", "received":
			return "order_confirmed"
		case "production", "in_production", "manufacturing":
			return "cc_production_started"
		case "ready", "ready_for_dispatch", "packed":
			return "cc_ready_for_dispatch"
		case "dispatched", "shipped", "in_transit":
			return "cc_order_dispatched"
		case "delivered", "completed":
			return "cc_delivery_review"
		default:
			return ""
		}
	}

	needIdx := make([]int, 0)
	waLookupIDs := make([]string, 0)
	waIDSeen := map[string]struct{}{}
	for i := range msgs {
		m := &msgs[i]
		if m.Metadata != nil && m.Metadata["templatePreview"] != nil {
			continue
		}
		isTpl := strings.EqualFold(m.MessageType, "TEMPLATE") ||
			(m.TemplateName != nil && strings.TrimSpace(*m.TemplateName) != "") ||
			m.Body == "WhatsApp message sent from business account." ||
			strings.HasPrefix(m.Body, "WhatsApp utility template message sent") ||
			strings.HasPrefix(m.Body, "WhatsApp marketing template message sent") ||
			strings.HasPrefix(m.Body, "WhatsApp authentication template message sent")
		if !isTpl {
			continue
		}
		needIdx = append(needIdx, i)
		if (m.TemplateName == nil || strings.TrimSpace(*m.TemplateName) == "") && m.WaMessageID != nil {
			wid := strings.TrimSpace(*m.WaMessageID)
			if wid != "" {
				if _, ok := waIDSeen[wid]; !ok {
					waIDSeen[wid] = struct{}{}
					waLookupIDs = append(waLookupIDs, wid)
				}
			}
		}
	}
	if len(needIdx) == 0 {
		return
	}

	resolvedByWaID := map[string]string{}
	if len(waLookupIDs) > 0 {
		rows, err := a.Pool.Query(ctx, `
			SELECT r.wa_message_id, t.name
			FROM marketing.broadcast_recipients r
			INNER JOIN marketing.broadcasts c ON c.id = r.broadcast_id
			INNER JOIN marketing.templates t ON t.id = c.template_id
			WHERE r.wa_message_id = ANY($1)
		`, waLookupIDs)
		if err == nil {
			for rows.Next() {
				var wid, tname string
				if rows.Scan(&wid, &tname) == nil && strings.TrimSpace(tname) != "" {
					resolvedByWaID[wid] = strings.TrimSpace(tname)
				}
			}
			rows.Close()
		}
	}

	tplNameSet := map[string]struct{}{}
	tplNames := make([]string, 0)
	addTplName := func(n string) {
		n = strings.TrimSpace(n)
		if n == "" {
			return
		}
		if _, ok := tplNameSet[n]; !ok {
			tplNameSet[n] = struct{}{}
			tplNames = append(tplNames, n)
		}
	}

	custSuffix := phoneSuffix10(custPhone)
	fallbackStaffMatchChecked := false
	fallbackStaffIsStaff := false
	fallbackOrderStageChecked := false
	fallbackOrderTemplate := ""
	resolveHistoricalUtilityTemplate := func() string {
		if custSuffix == "" {
			return ""
		}
		if !fallbackStaffMatchChecked {
			fallbackStaffMatchChecked = true
			var staffID string
			if a.Pool.QueryRow(ctx, `
				SELECT id FROM core_auth.users
				WHERE status = 'ACTIVE'
				  AND RIGHT(REGEXP_REPLACE(COALESCE(whatsapp_number, ''), '[^0-9]', '', 'g'), 10) = $1
				LIMIT 1
			`, custSuffix).Scan(&staffID) == nil && staffID != "" {
				fallbackStaffIsStaff = true
			}
		}
		if fallbackStaffIsStaff {
			return "cc_staff_assignment_notice"
		}
		if !fallbackOrderStageChecked {
			fallbackOrderStageChecked = true
			var oStatus string
			if a.Pool.QueryRow(ctx, `
				SELECT COALESCE(orderstatus, 'pending')
				FROM crm_orders.customer_orders
				WHERE customer_phone = $1
				   OR RIGHT(REGEXP_REPLACE(COALESCE(customer_phone, ''), '[^0-9]', '', 'g'), 10) = $2
				ORDER BY updated_at DESC NULLS LAST, ordered_at DESC NULLS LAST
				LIMIT 1
			`, custPhone, custSuffix).Scan(&oStatus) == nil {
				fallbackOrderTemplate = stageTemplateFallback(oStatus)
			}
		}
		return fallbackOrderTemplate
	}

	msgResolvedTpl := make(map[int]string, len(needIdx))
	for _, idx := range needIdx {
		m := &msgs[idx]
		var resolved string
		if m.TemplateName != nil && strings.TrimSpace(*m.TemplateName) != "" {
			resolved = strings.TrimSpace(*m.TemplateName)
		} else if m.WaMessageID != nil {
			if matched := resolvedByWaID[strings.TrimSpace(*m.WaMessageID)]; matched != "" {
				resolved = matched
			}
		}
		if resolved == "" && m.Metadata != nil {
			if v, ok := m.Metadata["orderStage"]; ok && v != nil {
				resolved = stageTemplateFallback(fmt.Sprintf("%v", v))
			}
		}
		if resolved == "" && (strings.HasPrefix(m.Body, "WhatsApp utility template message sent") || strings.EqualFold(m.BillingCategory, "UTILITY")) {
			resolved = resolveHistoricalUtilityTemplate()
		}
		if resolved != "" {
			msgResolvedTpl[idx] = resolved
			addTplName(resolved)
		}
	}
	if len(tplNames) == 0 {
		return
	}

	previewsByName := map[string]map[string]any{}
	tRows, err := a.Pool.Query(ctx, `
		SELECT name, COALESCE(category, 'MARKETING'), COALESCE(header_type, 'NONE'),
		       header_text, header_media_url, COALESCE(body_text, ''), footer_text,
		       COALESCE(buttons_json, '[]')
		FROM marketing.templates
		WHERE name = ANY($1)
	`, tplNames)
	if err == nil {
		for tRows.Next() {
			var (
				name, cat, hType, bodyText, btnsJSON string
				hText, hMedia, fText                 *string
			)
			if tRows.Scan(&name, &cat, &hType, &hText, &hMedia, &bodyText, &fText, &btnsJSON) == nil {
				p := map[string]any{
					"name":       name,
					"category":   cat,
					"headerType": hType,
					"bodyText":   bodyText,
				}
				if hText != nil && strings.TrimSpace(*hText) != "" {
					p["headerText"] = strings.TrimSpace(*hText)
				}
				if hMedia != nil && strings.TrimSpace(*hMedia) != "" {
					p["headerMediaUrl"] = strings.TrimSpace(*hMedia)
				}
				if fText != nil && strings.TrimSpace(*fText) != "" {
					p["footerText"] = strings.TrimSpace(*fText)
				}
				if btns := parseTemplateButtonsForPreview(btnsJSON); len(btns) > 0 {
					p["buttons"] = btns
				}
				previewsByName[name] = p
			}
		}
		tRows.Close()
	}

	for _, idx := range needIdx {
		tpl := msgResolvedTpl[idx]
		if tpl == "" {
			continue
		}
		m := &msgs[idx]
		if m.TemplateName == nil || strings.TrimSpace(*m.TemplateName) == "" {
			tplCopy := tpl
			m.TemplateName = &tplCopy
		}
		if preview, ok := previewsByName[tpl]; ok && len(preview) > 0 {
			if m.Metadata == nil {
				m.Metadata = map[string]any{}
			}
			m.Metadata["templatePreview"] = preview
		}
	}
}

func scanDetailMessageRows(rows interface {
	Next() bool
	Scan(dest ...any) error
	Close()
}) []detailMessageDTO {
	out := make([]detailMessageDTO, 0)
	if rows == nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var (
			m       detailMessageDTO
			metaRaw *string
		)
		if rows.Scan(
			&m.ID, &m.Direction, &m.SenderType, &m.SenderName,
			&m.MessageType, &m.BillingCategory, &m.Body,
			&m.TemplateName, &m.WaMessageID, &m.DeliveryStatus,
			&m.CreatedAt, &metaRaw,
		) != nil {
			continue
		}
		if metaRaw != nil && strings.TrimSpace(*metaRaw) != "" {
			var metaMap map[string]any
			if json.Unmarshal([]byte(*metaRaw), &metaMap) == nil && metaMap != nil {
				m.Metadata = metaMap
			}
		}
		out = append(out, m)
	}
	return out
}

func loadSharedMediaVaultPG(ctx context.Context, a *runtime.App, customerPhone, conversationID string) []map[string]any {
	out := make([]map[string]any, 0)
	if a == nil || a.Pool == nil {
		return out
	}
	sfx := phoneSuffix10(customerPhone)
	var (
		rows interface {
			Next() bool
			Scan(dest ...any) error
			Close()
		}
		err error
	)
	if len(sfx) >= 10 {
		rows, err = a.Pool.Query(ctx, `
			SELECT id, customer_phone, conversation_id, message_id, wa_media_id, local_media_id,
			       item_kind, COALESCE(title, ''), COALESCE(caption, ''), COALESCE(mime_type, ''),
			       file_size_bytes, latitude, longitude, COALESCE(location_address, ''),
			       COALESCE(maps_url, ''), COALESCE(source_type, 'CLIENT_DIRECT'),
			       COALESCE(source_label, ''), COALESCE(received_via_phone, ''),
			       COALESCE(received_via_name, ''), assigned_staff_id, assigned_staff_name,
			       COALESCE(lead_context, ''), created_at
			FROM conversations.customer_shared_media
			WHERE customer_phone = $1 OR RIGHT(REGEXP_REPLACE(customer_phone, '[^0-9]', '', 'g'), 10) = $2 OR conversation_id = $3
			ORDER BY created_at DESC
			LIMIT 200
		`, customerPhone, sfx, conversationID)
	} else {
		rows, err = a.Pool.Query(ctx, `
			SELECT id, customer_phone, conversation_id, message_id, wa_media_id, local_media_id,
			       item_kind, COALESCE(title, ''), COALESCE(caption, ''), COALESCE(mime_type, ''),
			       file_size_bytes, latitude, longitude, COALESCE(location_address, ''),
			       COALESCE(maps_url, ''), COALESCE(source_type, 'CLIENT_DIRECT'),
			       COALESCE(source_label, ''), COALESCE(received_via_phone, ''),
			       COALESCE(received_via_name, ''), assigned_staff_id, assigned_staff_name,
			       COALESCE(lead_context, ''), created_at
			FROM conversations.customer_shared_media
			WHERE customer_phone = $1 OR conversation_id = $2
			ORDER BY created_at DESC
			LIMIT 200
		`, customerPhone, conversationID)
	}
	if err != nil || rows == nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var (
			id, cPhone, itemKind, title, caption, mimeType, locAddr, mapsURL string
			srcType, srcLabel, recPhone, recName, leadCtx, createdAt         string
			convID, msgID, waMediaID, localMediaID, asgStaffID, asgStaffName *string
			fileSize                                                         *int64
			lat, lng                                                         *float64
		)
		if rows.Scan(
			&id, &cPhone, &convID, &msgID, &waMediaID, &localMediaID,
			&itemKind, &title, &caption, &mimeType,
			&fileSize, &lat, &lng, &locAddr,
			&mapsURL, &srcType, &srcLabel, &recPhone, &recName,
			&asgStaffID, &asgStaffName, &leadCtx, &createdAt,
		) != nil {
			continue
		}
		var downloadURL *string
		if localMediaID != nil && strings.TrimSpace(*localMediaID) != "" {
			u := "/api/media/" + url.PathEscape(strings.TrimSpace(*localMediaID))
			downloadURL = &u
		} else if waMediaID != nil && strings.TrimSpace(*waMediaID) != "" {
			u := "/api/media/" + url.PathEscape(strings.TrimSpace(*waMediaID))
			downloadURL = &u
		}
		out = append(out, map[string]any{
			"id":                id,
			"customerPhone":     cPhone,
			"conversationId":    convID,
			"messageId":         msgID,
			"waMediaId":         waMediaID,
			"localMediaId":      localMediaID,
			"mediaUrl":          downloadURL,
			"downloadUrl":       downloadURL,
			"itemKind":          itemKind,
			"title":             title,
			"caption":           caption,
			"mimeType":          mimeType,
			"fileSizeBytes":     fileSize,
			"latitude":          lat,
			"longitude":         lng,
			"locationAddress":   locAddr,
			"mapsUrl":           mapsURL,
			"sourceType":        srcType,
			"sourceLabel":       srcLabel,
			"receivedViaPhone":  recPhone,
			"receivedViaName":   recName,
			"assignedStaffId":   asgStaffID,
			"assignedStaffName": asgStaffName,
			"leadContext":       leadCtx,
			"createdAt":         createdAt,
		})
	}
	return out
}

func loadConversationDrawerPG(ctx context.Context, a *runtime.App, r *http.Request, customerPhone, conversationID string) map[string]any {
	if a == nil || a.Pool == nil {
		return map[string]any{
			"customer":         nil,
			"orders":           []map[string]any{},
			"orderTrackings":   []map[string]any{},
			"relations":        []map[string]any{},
			"websiteEnquiries": []map[string]any{},
			"customLinks":      []map[string]any{},
			"sharedMediaVault": []map[string]any{},
			"verifiedLocation": map[string]any{
				"placeName":     "Classic Concepts Acrylic Private Limited",
				"address":       "1-6-44/2 Muthyam Reddy Estate, Yadamma Nagar, Kanajiguda, Alwal, Secunderabad, Telangana 500015",
				"businessHours": "Monday - Saturday: 10:00 AM to 7:00 PM (Sunday: Closed)",
				"phone":         "+91 79016 50662",
				"mapsUrl":       "https://maps.google.com/?q=17.4947378,78.496725",
				"latitude":      17.4947378,
				"longitude":     78.496725,
			},
		}
	}

	cKey := poolCacheKeyPrefix(a) + customerPhone + "|" + conversationID
	if cached, ok := convDrawerCache.Get(cKey); ok {
		return cached
	}

	v, _, _ := convDrawerSF.Do(cKey, func() (any, error) {
		if cachedInner, ok := convDrawerCache.Get(cKey); ok {
			return cachedInner, nil
		}
		bgCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
		defer cancel()

		var (
			customerDTO      map[string]any
			orders           = make([]map[string]any, 0)
			relations        = make([]map[string]any, 0)
			orderTrackings   = make([]map[string]any, 0)
			websiteEnquiries = make([]map[string]any, 0)
			customLinks      = make([]map[string]any, 0)
			sharedMediaVault = make([]map[string]any, 0)
		)

		g, gCtx := errgroup.WithContext(bgCtx)

		g.Go(func() error {
			var (
				cID, phone, name, orgType, acrioSeg, notes string
				email, compName, city, gst, prefID, prefNm *string
				tagsJSON                                   *string
				ltv                                        float64
				ordCount                                   int64
				customerEmail                              string
			)
			err := a.Pool.QueryRow(gCtx, `
				SELECT id, COALESCE(phone, ''), COALESCE(name, ''), email, company_name, COALESCE(organization_type, 'Business'),
				       city, gst_number, COALESCE(acrio_segment, 'Active Lead'),
				       COALESCE(lifetime_value_inr, 0), COALESCE(total_orders_count, 0),
				       COALESCE(notes, ''), preferred_staff_id, preferred_staff_name, tags_json
				FROM crm_orders.customers WHERE phone = $1 LIMIT 1
			`, customerPhone).Scan(
				&cID, &phone, &name, &email, &compName, &orgType,
				&city, &gst, &acrioSeg, &ltv, &ordCount,
				&notes, &prefID, &prefNm, &tagsJSON,
			)
			if err == nil && cID != "" {
				if email != nil {
					customerEmail = strings.TrimSpace(*email)
				}
				customerDTO = map[string]any{
					"id":                 cID,
					"phone":              phone,
					"name":               name,
					"email":              email,
					"companyName":        compName,
					"organizationType":   orgType,
					"city":               city,
					"gstNumber":          gst,
					"acrioSegment":       acrioSeg,
					"lifetimeValueInr":   ltv,
					"totalOrdersCount":   ordCount,
					"notes":              notes,
					"preferredStaffId":   prefID,
					"preferredStaffName": prefNm,
					"tags":               parseConvTagsJSON(tagsJSON),
				}
			}

			lookupSFX := phoneSuffix10(customerPhone)
			enqQuery := `
				SELECT id, COALESCE(external_id, ''), COALESCE(brand, 'CLASSIC_CONCEPTS'), COALESCE(brand_label, 'Classic Concepts'),
				       COALESCE(customer_name, ''), COALESCE(customer_email, ''), COALESCE(customer_phone, ''),
				       COALESCE(product_name, ''), COALESCE(source, 'Website Form'), COALESCE(message, ''),
				       COALESCE(status, 'New'), COALESCE(ai_suggested_reply, ''), COALESCE(last_reply_text, ''),
				       COALESCE(last_reply_channel, ''), COALESCE(replied_by_name, ''), replied_at,
				       conversation_id, COALESCE(created_at, ''), COALESCE(updated_at, '')
				FROM crm_orders.ecosystem_enquiries
				WHERE customer_phone = $1
			`
			enqArgs := make([]any, 0, 3)
			enqArgs = append(enqArgs, customerPhone)
			if len(lookupSFX) >= 10 {
				enqQuery += ` OR RIGHT(REGEXP_REPLACE(customer_phone, '[^0-9]', '', 'g'), 10) = $2`
				enqArgs = append(enqArgs, lookupSFX)
			}
			if customerEmail != "" {
				if len(enqArgs) == 2 {
					enqQuery += ` OR LOWER(customer_email) = LOWER($3)`
				} else {
					enqQuery += ` OR LOWER(customer_email) = LOWER($2)`
				}
				enqArgs = append(enqArgs, customerEmail)
			}
			enqQuery += ` ORDER BY created_at DESC LIMIT 30`
			if enqRows, enqErr := a.Pool.Query(gCtx, enqQuery, enqArgs...); enqErr == nil {
				defer enqRows.Close()
				for enqRows.Next() {
					var (
						id, extID, br, brLbl, cName, cEmail, cPhone, prodNm, src, msg, st, aiSug, lastRep, lastCh, repBy, cAt, uAt string
						repAt, cID                                                                                                 *string
					)
					if enqRows.Scan(&id, &extID, &br, &brLbl, &cName, &cEmail, &cPhone, &prodNm, &src, &msg, &st, &aiSug, &lastRep, &lastCh, &repBy, &repAt, &cID, &cAt, &uAt) == nil {
						websiteEnquiries = append(websiteEnquiries, map[string]any{
							"id":               id,
							"externalId":       extID,
							"brand":            br,
							"brandLabel":       brLbl,
							"name":             cName,
							"email":            cEmail,
							"phone":            cPhone,
							"customerName":     cName,
							"customerEmail":    cEmail,
							"customerPhone":    cPhone,
							"productName":      prodNm,
							"source":           src,
							"message":          msg,
							"status":           st,
							"aiSuggestedReply": aiSug,
							"lastReplyText":    lastRep,
							"lastReplyChannel": lastCh,
							"repliedByName":    repBy,
							"repliedAt":        repAt,
							"conversationId":   cID,
							"createdAt":        cAt,
							"updatedAt":        uAt,
						})
					}
				}
			}
			return nil
		})

		g.Go(func() error {
			rows, err := a.Pool.Query(gCtx, `
				SELECT id, COALESCE(order_number, ''), COALESCE(items_summary, ''), COALESCE(quantity, 1),
				       COALESCE(total_amount_inr, 0), COALESCE(payment_status, 'PAID'),
				       COALESCE(fulfillment_status, 'PENDING'), invoice_url, COALESCE(ordered_at, '')
				FROM crm_orders.customer_orders
				WHERE customer_phone = $1
				ORDER BY ordered_at DESC
			`, customerPhone)
			if err != nil {
				return nil
			}
			defer rows.Close()
			for rows.Next() {
				var (
					id, ordNum, items, paySt, fulSt, orderedAt string
					qty                                        int64
					totAmt                                     float64
					invURL                                     *string
				)
				if rows.Scan(&id, &ordNum, &items, &qty, &totAmt, &paySt, &fulSt, &invURL, &orderedAt) == nil {
					orders = append(orders, map[string]any{
						"id":                id,
						"orderNumber":       ordNum,
						"itemsSummary":      items,
						"quantity":          qty,
						"totalAmountInr":    totAmt,
						"paymentStatus":     paySt,
						"fulfillmentStatus": fulSt,
						"invoiceUrl":        invURL,
						"orderedAt":         orderedAt,
					})
				}
			}
			return nil
		})

		g.Go(func() error {
			rows, err := a.Pool.Query(gCtx, `
				SELECT id, COALESCE(relation_type, ''), COALESCE(summary, ''), COALESCE(handled_by, ''), COALESCE(occurred_at, '')
				FROM crm_orders.customer_relations
				WHERE customer_phone = $1
				ORDER BY occurred_at DESC
			`, customerPhone)
			if err != nil {
				return nil
			}
			defer rows.Close()
			for rows.Next() {
				var id, rType, summary, handledBy, occurredAt string
				if rows.Scan(&id, &rType, &summary, &handledBy, &occurredAt) == nil {
					relations = append(relations, map[string]any{
						"id":           id,
						"relationType": rType,
						"summary":      summary,
						"handledBy":    handledBy,
						"occurredAt":   occurredAt,
					})
				}
			}
			return nil
		})

		g.Go(func() error {
			rows, err := a.Pool.Query(gCtx, `
				SELECT `+orderTrackingSelectCols+`
				FROM crm_orders.order_trackings
				WHERE customer_phone = $1
				ORDER BY updated_at DESC
				LIMIT 50
			`, customerPhone)
			if err != nil {
				return nil
			}
			defer rows.Close()
			for rows.Next() {
				rec, scanErr := scanTrackingRow(a, rows.Scan)
				if scanErr == nil {
					orderTrackings = append(orderTrackings, toPublicTrackingMap(rec))
				}
			}
			return nil
		})

		g.Go(func() error {
			customLinks = listCustomLinksSlicePG(a, r)
			return nil
		})

		g.Go(func() error {
			sharedMediaVault = loadSharedMediaVaultPG(gCtx, a, customerPhone, conversationID)
			return nil
		})

		_ = g.Wait()

		out := map[string]any{
			"customer":         customerDTO,
			"orders":           orders,
			"orderTrackings":   orderTrackings,
			"relations":        relations,
			"websiteEnquiries": websiteEnquiries,
			"customLinks":      customLinks,
			"sharedMediaVault": sharedMediaVault,
			"verifiedLocation": map[string]any{
				"placeName":     "Classic Concepts Acrylic Private Limited",
				"address":       "1-6-44/2 Muthyam Reddy Estate, Yadamma Nagar, Kanajiguda, Alwal, Secunderabad, Telangana 500015",
				"businessHours": "Monday - Saturday: 10:00 AM to 7:00 PM (Sunday: Closed)",
				"phone":         "+91 79016 50662",
				"mapsUrl":       "https://maps.google.com/?q=17.4947378,78.496725",
				"latitude":      17.4947378,
				"longitude":     78.496725,
			},
		}
		convDrawerCache.Set(cKey, out, 15*time.Second)
		return out, nil
	})
	if res, ok := v.(map[string]any); ok {
		return res
	}
	return map[string]any{}
}

func HandleConversationDetailGET(a *runtime.App, w http.ResponseWriter, r *http.Request, id string) {
	ctx := r.Context()
	user, ok := requirePermission(a, w, r, "inbox:view")
	if !ok {
		return
	}
	if a == nil || a.Pool == nil {
		runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Conversation not found."})
		return
	}
	ensureStaffConvStateSchemaPG(ctx, a)

	q := r.URL.Query()
	modeParam := q.Get("mode")
	beforeCursor := strings.TrimSpace(q.Get("before"))
	isPrefetch := q.Get("prefetch") == "1"
	preserveUnread := q.Get("preserveUnread") == "1"
	includeDrawer := q.Get("includeDrawer") != "0"

	if modeParam == "older" && beforeCursor != "" {
		rows, err := a.Pool.Query(ctx, `
			SELECT id, COALESCE(direction, 'INBOUND'), COALESCE(sender_type, 'CUSTOMER'), COALESCE(sender_name, ''),
			       COALESCE(message_type, 'TEXT'), COALESCE(billing_category, 'FREE_CHAT'),
			       COALESCE(body, ''), template_name, wa_message_id, COALESCE(delivery_status, 'SENT'),
			       COALESCE(created_at, ''), metadata_json
			FROM (
				SELECT id, direction, sender_type, sender_name, message_type, billing_category,
				       body, template_name, wa_message_id, delivery_status, created_at, metadata_json
				FROM conversations.messages
				WHERE conversation_id = $1 AND created_at < $2
				ORDER BY created_at DESC
				LIMIT 151
			) sub
			ORDER BY created_at ASC
		`, id, beforeCursor)
		if err != nil {
			runtime.WriteJSON(w, http.StatusOK, map[string]any{
				"ok":                  true,
				"messages":            []detailMessageDTO{},
				"hasOlderMessages":    false,
				"oldestMessageCursor": nil,
			})
			return
		}
		msgs := scanDetailMessageRows(rows)
		hydrateTemplatePreviewsForMessagesPG(ctx, a, "", msgs)
		hasOlder := len(msgs) > 150
		if hasOlder {
			msgs = msgs[len(msgs)-150:]
		}
		var oldestCursor *string
		if len(msgs) > 0 {
			c := msgs[0].CreatedAt
			oldestCursor = &c
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":                  true,
			"messages":            msgs,
			"hasOlderMessages":    hasOlder,
			"oldestMessageCursor": oldestCursor,
		})
		return
	}

	var (
		cID, custPhone, custName, status, priority, smartCat, escLevel string
		asgStaffID, asgStaffName, asgTeamID, asgTeamName               *string
		waitingSince, escalatedAt, resSummary, resByName               *string
		winExpiresAt, collabsJSON, pinnedAt                            *string
		lastRespSecs                                                   *int64
		unreadCount                                                    int64
	)
	err := a.Pool.QueryRow(ctx, `
		SELECT c.id, c.customer_phone, c.customer_name, COALESCE(c.status, 'OPEN'), COALESCE(c.priority, 'NORMAL'),
		       COALESCE(c.smart_category, 'General Enquiry'),
		       c.assigned_staff_id, c.assigned_staff_name, c.assigned_team_id, c.assigned_team_name,
		       COALESCE(c.escalation_level, 'P0'), c.waiting_since, c.last_response_seconds, c.escalated_at,
		       c.resolution_summary, c.resolved_by_name, c.window_expires_at, c.collaborators_json,
		       COALESCE(scs.unread_count, c.unread_count, 0), scs.pinned_at
		FROM conversations.conversations c
		LEFT JOIN conversations.staff_conversation_states scs
		  ON scs.conversation_id = c.id AND scs.user_id = $2
		WHERE c.id = $1
		LIMIT 1
	`, id, user.ID).Scan(
		&cID, &custPhone, &custName, &status, &priority, &smartCat,
		&asgStaffID, &asgStaffName, &asgTeamID, &asgTeamName,
		&escLevel, &waitingSince, &lastRespSecs, &escalatedAt,
		&resSummary, &resByName, &winExpiresAt, &collabsJSON,
		&unreadCount, &pinnedAt,
	)
	if err != nil || cID == "" {
		runtime.WriteJSON(w, http.StatusNotFound, map[string]any{
			"ok":    false,
			"error": "Conversation not found.",
		})
		return
	}

	if modeParam == "drawer" {
		drawer := loadConversationDrawerPG(ctx, a, r, custPhone, id)
		resp := map[string]any{
			"ok":             true,
			"drawerHydrated": true,
		}
		for k, v := range drawer {
			resp[k] = v
		}
		runtime.WriteJSON(w, http.StatusOK, resp)
		return
	}

	shouldClearUnread := !isPrefetch && !preserveUnread && unreadCount > 0
	if shouldClearUnread {
		invalidateConversationDetailCachePG(a, id)
		invalidateBadgesCachePG(a)
		bundle, errCode, errMsg := loadConversationDetailBundleByRowPG(
			ctx, a, r,
			cID, custPhone, custName, status, priority, smartCat,
			asgStaffID, asgStaffName, asgTeamID, asgTeamName,
			escLevel, waitingSince, lastRespSecs, escalatedAt,
			resSummary, resByName, winExpiresAt, collabsJSON,
			pinnedAt,
			user.ID,
			includeDrawer, true,
		)
		if errCode != 0 {
			runtime.WriteJSON(w, errCode, map[string]any{"ok": false, "error": errMsg})
			return
		}
		runtime.WriteJSON(w, http.StatusOK, bundle)
		return
	}

	cKey := fmt.Sprintf("convdetail:%s%s|u=%s|d=%v", poolCacheKeyPrefix(a), id, user.ID, includeDrawer)
	var (
		failCode int
		failMsg  string
	)
	if getOrComputeJSONCache(ctx, w, cKey, 3*time.Second, func(bgCtx context.Context) (any, error) {
		bundle, errCode, errMsg := loadConversationDetailBundleByRowPG(
			bgCtx, a, r,
			cID, custPhone, custName, status, priority, smartCat,
			asgStaffID, asgStaffName, asgTeamID, asgTeamName,
			escLevel, waitingSince, lastRespSecs, escalatedAt,
			resSummary, resByName, winExpiresAt, collabsJSON,
			pinnedAt,
			user.ID,
			includeDrawer, false,
		)
		if errCode != 0 {
			failCode = errCode
			failMsg = errMsg
			return nil, fmt.Errorf("detail load failed: %d %s", errCode, errMsg)
		}
		return bundle, nil
	}) {
		return
	}
	if failCode != 0 {
		runtime.WriteJSON(w, failCode, map[string]any{"ok": false, "error": failMsg})
		return
	}
	runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Could not load conversation detail."})
}

func loadConversationDetailBundlePG(
	ctx context.Context,
	a *runtime.App,
	r *http.Request,
	id string,
	viewerUserID string,
	includeDrawer bool,
	shouldClearUnread bool,
) (map[string]any, int, string) {
	if a == nil || a.Pool == nil {
		return nil, http.StatusNotFound, "Conversation not found."
	}
	ensureStaffConvStateSchemaPG(ctx, a)
	var (
		cID, custPhone, custName, status, priority, smartCat, escLevel string
		asgStaffID, asgStaffName, asgTeamID, asgTeamName               *string
		waitingSince, escalatedAt, resSummary, resByName               *string
		winExpiresAt, collabsJSON, pinnedAt                            *string
		lastRespSecs                                                   *int64
		unreadCount                                                    int64
	)
	err := a.Pool.QueryRow(ctx, `
		SELECT c.id, c.customer_phone, c.customer_name, COALESCE(c.status, 'OPEN'), COALESCE(c.priority, 'NORMAL'),
		       COALESCE(c.smart_category, 'General Enquiry'),
		       c.assigned_staff_id, c.assigned_staff_name, c.assigned_team_id, c.assigned_team_name,
		       COALESCE(c.escalation_level, 'P0'), c.waiting_since, c.last_response_seconds, c.escalated_at,
		       c.resolution_summary, c.resolved_by_name, c.window_expires_at, c.collaborators_json,
		       COALESCE(scs.unread_count, c.unread_count, 0), scs.pinned_at
		FROM conversations.conversations c
		LEFT JOIN conversations.staff_conversation_states scs
		  ON scs.conversation_id = c.id AND scs.user_id = $2
		WHERE c.id = $1
		LIMIT 1
	`, id, viewerUserID).Scan(
		&cID, &custPhone, &custName, &status, &priority, &smartCat,
		&asgStaffID, &asgStaffName, &asgTeamID, &asgTeamName,
		&escLevel, &waitingSince, &lastRespSecs, &escalatedAt,
		&resSummary, &resByName, &winExpiresAt, &collabsJSON,
		&unreadCount, &pinnedAt,
	)
	if err != nil || cID == "" {
		return nil, http.StatusNotFound, "Conversation not found."
	}
	return loadConversationDetailBundleByRowPG(
		ctx, a, r,
		cID, custPhone, custName, status, priority, smartCat,
		asgStaffID, asgStaffName, asgTeamID, asgTeamName,
		escLevel, waitingSince, lastRespSecs, escalatedAt,
		resSummary, resByName, winExpiresAt, collabsJSON,
		pinnedAt,
		viewerUserID,
		includeDrawer, shouldClearUnread && unreadCount > 0,
	)
}

func loadConversationDetailBundleByRowPG(
	ctx context.Context,
	a *runtime.App,
	r *http.Request,
	cID, custPhone, custName, status, priority, smartCat string,
	asgStaffID, asgStaffName, asgTeamID, asgTeamName *string,
	escLevel string,
	waitingSince *string,
	lastRespSecs *int64,
	escalatedAt, resSummary, resByName, winExpiresAt, collabsJSON, pinnedAt *string,
	viewerUserID string,
	includeDrawer bool,
	shouldClearUnread bool,
) (map[string]any, int, string) {
	id := cID
	var (
		messages       = make([]detailMessageDTO, 0)
		assignments    = make([]map[string]any, 0)
		teams          = make([]map[string]any, 0)
		drawerData     map[string]any
		fastMediaVault = make([]map[string]any, 0)
	)

	g, gCtx := errgroup.WithContext(ctx)

	g.Go(func() error {
		rows, qErr := a.Pool.Query(gCtx, `
			SELECT id, COALESCE(direction, 'INBOUND'), COALESCE(sender_type, 'CUSTOMER'), COALESCE(sender_name, ''),
			       COALESCE(message_type, 'TEXT'), COALESCE(billing_category, 'FREE_CHAT'),
			       COALESCE(body, ''), template_name, wa_message_id, COALESCE(delivery_status, 'SENT'),
			       COALESCE(created_at, ''), metadata_json
			FROM (
				SELECT id, direction, sender_type, sender_name, message_type, billing_category,
				       body, template_name, wa_message_id, delivery_status, created_at, metadata_json
				FROM conversations.messages
				WHERE conversation_id = $1
				ORDER BY created_at DESC
				LIMIT 251
			) sub
			ORDER BY created_at ASC
		`, id)
		if qErr == nil {
			messages = scanDetailMessageRows(rows)
		}
		return nil
	})

	g.Go(func() error {
		rows, qErr := a.Pool.Query(gCtx, `
			SELECT id, conversation_id, from_staff_id, from_staff_name, from_team_name,
			       to_staff_id, COALESCE(to_staff_name, ''), to_team_id, COALESCE(to_team_name, ''),
			       COALESCE(escalation_level, 'P0'), COALESCE(assignment_source, 'MANUAL_ASSIGN'),
			       COALESCE(assigned_by_name, 'System'), COALESCE(reason, ''), assigned_at,
			       first_response_at, first_response_seconds, first_response_message_id,
			       ended_at, COALESCE(outcome, 'ACTIVE')
			FROM conversations.conversation_assignments
			WHERE conversation_id = $1
			ORDER BY assigned_at DESC
		`, id)
		if qErr != nil {
			return nil
		}
		defer rows.Close()
		for rows.Next() {
			var (
				aID, aConvID, toName, toTeamNm, aEsc, aSrc, aByNm, aReason, aAt, outcome string
				fStaffID, fStaffNm, fTeamNm, tStaffID, tTeamID, frAt, frMsgID, endedAt    *string
				frSecs                                                                   *int64
			)
			if rows.Scan(
				&aID, &aConvID, &fStaffID, &fStaffNm, &fTeamNm,
				&tStaffID, &toName, &tTeamID, &toTeamNm,
				&aEsc, &aSrc, &aByNm, &aReason, &aAt,
				&frAt, &frSecs, &frMsgID, &endedAt, &outcome,
			) == nil {
				assignments = append(assignments, map[string]any{
					"id":                     aID,
					"conversationId":         aConvID,
					"fromStaffId":            fStaffID,
					"fromStaffName":          fStaffNm,
					"fromTeamName":           fTeamNm,
					"toStaffId":              tStaffID,
					"toStaffName":            toName,
					"toTeamId":               tTeamID,
					"toTeamName":             toTeamNm,
					"escalationLevel":        aEsc,
					"assignmentSource":       aSrc,
					"assignedByName":         aByNm,
					"reason":                 aReason,
					"assignedAt":             aAt,
					"firstResponseAt":        frAt,
					"firstResponseSeconds":   frSecs,
					"firstResponseMessageId": frMsgID,
					"endedAt":                endedAt,
					"outcome":                outcome,
				})
			}
		}
		return nil
	})

	g.Go(func() error {
		teams = listCachedTeamsSimplePG(gCtx, a)
		return nil
	})

	g.Go(func() error {
		if includeDrawer {
			drawerData = loadConversationDrawerPG(gCtx, a, r, custPhone, id)
		} else {
			fastMediaVault = loadSharedMediaVaultPG(gCtx, a, custPhone, id)
		}
		return nil
	})

	if shouldClearUnread && strings.TrimSpace(viewerUserID) != "" {
		g.Go(func() error {
			nowReadISO := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
			upsertStaffConvReadPG(gCtx, a, viewerUserID, id, nowReadISO)
			if a.Hub != nil {
				a.Hub.Emit("conversation:updated", map[string]any{
					"conversationId": id,
					"unreadCount":    0,
					"actorUserId":    viewerUserID,
				})
			}
			return nil
		})
	}

	_ = g.Wait()

	hydrateTemplatePreviewsForMessagesPG(ctx, a, custPhone, messages)

	hasOlderMessages := len(messages) > 250
	if hasOlderMessages {
		messages = messages[len(messages)-250:]
	}
	var oldestCursor *string
	if len(messages) > 0 {
		c := messages[0].CreatedAt
		oldestCursor = &c
	}

	var (
		customerVal    any
		ordersVal      any = []map[string]any{}
		trackingsVal   any = []map[string]any{}
		relationsVal   any = []map[string]any{}
		enquiriesVal   any = []map[string]any{}
		customLinksVal any = []map[string]any{}
		sharedVaultVal any = fastMediaVault
		verifiedLocVal any
	)
	if drawerData != nil {
		customerVal = drawerData["customer"]
		ordersVal = drawerData["orders"]
		trackingsVal = drawerData["orderTrackings"]
		relationsVal = drawerData["relations"]
		enquiriesVal = drawerData["websiteEnquiries"]
		customLinksVal = drawerData["customLinks"]
		sharedVaultVal = drawerData["sharedMediaVault"]
		verifiedLocVal = drawerData["verifiedLocation"]
	}

	return map[string]any{
		"ok":             true,
		"drawerHydrated": drawerData != nil,
		"conversation": map[string]any{
			"id":                  cID,
			"customerPhone":       custPhone,
			"customerName":        custName,
			"status":              status,
			"priority":            priority,
			"smartCategory":       smartCat,
			"assignedStaffId":     asgStaffID,
			"assignedStaffName":   asgStaffName,
			"assignedTeamId":      asgTeamID,
			"assignedTeamName":    asgTeamName,
			"escalationLevel":     escLevel,
			"waitingSince":        waitingSince,
			"lastResponseSeconds": lastRespSecs,
			"escalatedAt":         escalatedAt,
			"resolutionSummary":   resSummary,
			"resolvedByName":      resByName,
			"windowExpiresAt":     winExpiresAt,
			"pinnedAt":            pinnedAt,
			"collaborators":       parseConvCollaboratorsJSON(collabsJSON),
		},
		"messages":            messages,
		"hasOlderMessages":    hasOlderMessages,
		"oldestMessageCursor": oldestCursor,
		"assignments":         assignments,
		"teams":               teams,
		"customer":            customerVal,
		"orders":              ordersVal,
		"orderTrackings":      trackingsVal,
		"relations":           relationsVal,
		"websiteEnquiries":    enquiriesVal,
		"acrio":               nil,
		"customLinks":         customLinksVal,
		"sharedMediaVault":    sharedVaultVal,
		"verifiedLocation":    verifiedLocVal,
	}, 0, ""
}
