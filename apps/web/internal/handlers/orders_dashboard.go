package handlers

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"golang.org/x/sync/errgroup"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

func maskOrdersAPIKeyGo(key string) string {
	if len(key) <= 10 {
		return "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022"
	}
	return key[:8] + "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022" + key[len(key)-4:]
}

func resolveExternalOrdersAPIKeyMetaPG(ctx context.Context, a *runtime.App) (apiKey, source, updatedAt string) {
	apiKey = resolveExternalOrdersAPIKeyPG(ctx, a)
	source = "default"
	if a != nil && a.Pool != nil {
		var raw, upd string
		if a.Pool.QueryRow(ctx, `SELECT COALESCE(value_json, ''), COALESCE(updated_at, '') FROM core_auth.setup_state WHERE key = $1 LIMIT 1`, externalOrdersSetupKey).Scan(&raw, &upd) == nil && raw != "" {
			var parsed struct {
				APIKey    string `json:"apiKey"`
				UpdatedBy string `json:"updatedBy"`
				UpdatedAt string `json:"updatedAt"`
			}
			_ = json.Unmarshal([]byte(raw), &parsed)
			dbKey := strings.TrimSpace(parsed.APIKey)
			updBy := strings.TrimSpace(parsed.UpdatedBy)
			isRotated := dbKey != "" && (dbKey != defaultExternalOrdersAPIKey || (updBy != "" && updBy != "System Default"))
			if isRotated && apiKey == dbKey {
				return apiKey, "database", firstNonEmptyStr(upd, parsed.UpdatedAt)
			}
			if a.Cfg != nil && strings.TrimSpace(a.Cfg.ExternalOrdersAPIKey) != "" {
				return apiKey, "env", time.Now().UTC().Format(time.RFC3339Nano)
			}
			source = "database"
			updatedAt = firstNonEmptyStr(upd, parsed.UpdatedAt)
			return apiKey, source, updatedAt
		}
	}
	if a != nil && a.Cfg != nil && strings.TrimSpace(a.Cfg.ExternalOrdersAPIKey) != "" {
		return apiKey, "env", time.Now().UTC().Format(time.RFC3339Nano)
	}
	return apiKey, source, updatedAt
}

func HandleOrdersDashboardGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, ok := requirePermission(a, w, r, "crm:view_customer_360")
	if !ok {
		return
	}

	uQuery := r.URL.Query()
	statusFilter := strings.ToLower(strings.TrimSpace(firstNonEmptyStr(uQuery.Get("status"), "ALL")))
	qFilter := strings.ToLower(strings.TrimSpace(uQuery.Get("q")))
	limit := 300
	if rawLim := strings.TrimSpace(uQuery.Get("limit")); rawLim != "" {
		if n, pErr := strconv.Atoi(rawLim); pErr == nil {
			if n < 1 {
				limit = 1
			} else if n > 500 {
				limit = 500
			} else {
				limit = n
			}
		}
	}

	canManageKey := user.Role == "DEV" || user.Role == "SUPERADMIN" || user.Role == "MANAGER" || user.Role == "ADMIN"
	canRotateKey := auth.IsSuperAdminCapable(user.Role)
	cacheKey := ""
	if statusFilter == "all" && qFilter == "" {
		mgrFlag := "0"
		if canManageKey {
			mgrFlag = "1"
		}
		rotFlag := "0"
		if canRotateKey {
			rotFlag = "1"
		}
		cacheKey = fmt.Sprintf("orders:%s%s:%s:%d", poolCacheKeyPrefix(a), mgrFlag, rotFlag, limit)
	}

	_ = getOrComputeJSONCache(ctx, w, cacheKey, 10*time.Second, func(ctx context.Context) (any, error) {
		allOrders := make([]orderRecordDTO, 0)
	allQuotations := make([]quotationRecord, 0)
	convMap := make(map[string]string)
	approvedTemplates := make([]map[string]any, 0)
	mktRate, otherRate := 0.95, 0.30
	salespersonPhones := make(map[string]string)
	var apiKey, keySource, updatedAt string
	var fullStageRows map[string]int

	if a != nil && a.Pool != nil {
		eg, egCtx := errgroup.WithContext(ctx)

		eg.Go(func() error {
			orderWhere := make([]string, 0, 2)
			orderArgs := make([]any, 0, 4)
			addOrdArg := func(v any) string {
				orderArgs = append(orderArgs, v)
				return "$" + strconv.Itoa(len(orderArgs))
			}
			normCol := `LOWER(REPLACE(REPLACE(BTRIM(COALESCE(orderstatus, 'pending')), '_', ' '), '-', ' '))`
			switch statusFilter {
			case "", "all":
			case "pending":
				orderWhere = append(orderWhere, `(`+normCol+` = '' OR `+normCol+` = 'pending' OR `+normCol+` LIKE '%await%')`)
			case "new":
				orderWhere = append(orderWhere, `(`+normCol+` IN ('new', 'confirmed', 'order confirmed'))`)
			case "under cutting":
				orderWhere = append(orderWhere, `(`+normCol+` LIKE '%cut%' OR `+normCol+` LIKE '%production%' OR `+normCol+` LIKE '%making%')`)
			case "ready to ship":
				orderWhere = append(orderWhere, `(`+normCol+` LIKE '%ready%')`)
			case "shipped":
				orderWhere = append(orderWhere, `(`+normCol+` LIKE '%shipped%' OR `+normCol+` LIKE '%dispatch%' OR `+normCol+` LIKE '%transit%')`)
			case "delivered":
				orderWhere = append(orderWhere, `(`+normCol+` LIKE '%deliver%')`)
			default:
				orderWhere = append(orderWhere, normCol+` = `+addOrdArg(statusFilter))
			}
			if qFilter != "" {
				qRef := addOrdArg("%" + qFilter + "%")
				orderWhere = append(orderWhere, `(orderno ILIKE `+qRef+` OR CAST(COALESCE(external_order_id, 0) AS TEXT) ILIKE `+qRef+` OR custname ILIKE `+qRef+` OR custmobile ILIKE `+qRef+` OR customer_phone ILIKE `+qRef+` OR itemname ILIKE `+qRef+` OR salesperson ILIKE `+qRef+` OR COALESCE(courier_name, '') ILIKE `+qRef+` OR COALESCE(awb_no, '') ILIKE `+qRef+`)`)
			}
			ordSQL := `SELECT ` + customerOrderSelectCols + ` FROM crm_orders.customer_orders`
			if len(orderWhere) > 0 {
				ordSQL += ` WHERE ` + strings.Join(orderWhere, " AND ")
			}
			ordSQL += ` ORDER BY ordered_at DESC LIMIT ` + addOrdArg(limit)
			oRows, err := a.Pool.Query(egCtx, ordSQL, orderArgs...)
			if err == nil {
				defer oRows.Close()
				for oRows.Next() {
					if rec, sErr := scanCustomerOrderDTO(oRows.Scan, nil); sErr == nil {
						allOrders = append(allOrders, rec)
					}
				}
			}
			return nil
		})

		eg.Go(func() error {
			scRows, scErr := a.Pool.Query(egCtx, `SELECT COALESCE(orderstatus, 'pending'), COUNT(*) FROM crm_orders.customer_orders GROUP BY COALESCE(orderstatus, 'pending')`)
			if scErr == nil {
				defer scRows.Close()
				counts := map[string]int{
					"ALL":           0,
					"pending":       0,
					"new":           0,
					"under cutting": 0,
					"ready to ship": 0,
					"shipped":       0,
					"delivered":     0,
				}
				for scRows.Next() {
					var rawSt string
					var cnt int
					if scRows.Scan(&rawSt, &cnt) == nil && cnt > 0 {
						st := normalizeOrderStatusStageGo(rawSt)
						counts[st] = counts[st] + cnt
						counts["ALL"] = counts["ALL"] + cnt
					}
				}
				fullStageRows = counts
			}
			return nil
		})

		eg.Go(func() error {
			qArgs := make([]any, 0, 2)
			qWhere := ""
			if qFilter != "" {
				qArgs = append(qArgs, "%"+qFilter+"%")
				qWhere = ` WHERE (COALESCE(custname, '') ILIKE $1 OR COALESCE(custmobile, '') ILIKE $1 OR COALESCE(customer_phone, '') ILIKE $1 OR COALESCE(quotation_link, '') ILIKE $1 OR COALESCE(quotation_no, '') ILIKE $1 OR COALESCE(salesperson, '') ILIKE $1 OR COALESCE(notes, '') ILIKE $1)`
			}
			limPH := "$" + strconv.Itoa(len(qArgs)+1)
			qArgs = append(qArgs, limit)
			qRows, err := a.Pool.Query(egCtx, `
				SELECT id, COALESCE(external_quotation_id, ''), COALESCE(quotation_no, ''),
				       COALESCE(quotation_link, ''), COALESCE(custname, ''), COALESCE(custmobile, ''),
				       COALESCE(customer_phone, ''), customer_id, conversation_id,
				       COALESCE(amount, ''), COALESCE(salesperson, ''), COALESCE(notes, ''),
				       COALESCE(msgstatus, 'pending'), last_sent_at, last_sent_by,
				       COALESCE(source, 'EXTERNAL_API'), COALESCE(created_at, ''), COALESCE(updated_at, '')
				FROM crm_orders.quotations`+qWhere+`
				ORDER BY created_at DESC
				LIMIT `+limPH, qArgs...)
			if err == nil {
				defer qRows.Close()
				for qRows.Next() {
					var q quotationRecord
					if qRows.Scan(
						&q.ID, &q.ExternalQuotationID, &q.QuotationNo, &q.QuotationLink, &q.Custname, &q.Custmobile,
						&q.CustomerPhone, &q.CustomerID, &q.ConversationID, &q.Amount, &q.Salesperson, &q.Notes,
						&q.Msgstatus, &q.LastSentAt, &q.LastSentBy, &q.Source, &q.CreatedAt, &q.UpdatedAt,
					) == nil {
						allQuotations = append(allQuotations, q)
					}
				}
			}
			return nil
		})

		eg.Go(func() error {
			tRows, err := a.Pool.Query(egCtx, `
				SELECT id, name, category, language, header_text, COALESCE(header_type, 'NONE'),
				       header_media_url, COALESCE(body_text, ''), footer_text, cta_url,
				       COALESCE(buttons_json, '[]'), COALESCE(variables_schema_json, '[]')
				FROM marketing.templates
				WHERE approval_status = 'APPROVED'
				ORDER BY name ASC
			`)
			if err == nil {
				defer tRows.Close()
				for tRows.Next() {
					var id, name, cat, lang, hType, bodyText, btnsJSON, varsJSON string
					var hText, hMedia, fText, cURL *string
					if tRows.Scan(&id, &name, &cat, &lang, &hText, &hType, &hMedia, &bodyText, &fText, &cURL, &btnsJSON, &varsJSON) == nil {
						var btns []map[string]any
						_ = json.Unmarshal([]byte(btnsJSON), &btns)
						if btns == nil {
							btns = []map[string]any{}
						}
						var vSpecs []waTemplateVarSpecDTO
						_ = json.Unmarshal([]byte(varsJSON), &vSpecs)
						if vSpecs == nil {
							vSpecs = []waTemplateVarSpecDTO{}
						}
						approvedTemplates = append(approvedTemplates, map[string]any{
							"id":              id,
							"name":            name,
							"category":        cat,
							"language":        lang,
							"headerText":      hText,
							"headerType":      hType,
							"headerMediaUrl":  hMedia,
							"bodyText":        bodyText,
							"footerText":      fText,
							"ctaUrl":          cURL,
							"buttons":         btns,
							"variablesSchema": vSpecs,
						})
					}
				}
			}
			var mR, oR *float64
			if a.Pool.QueryRow(egCtx, `SELECT client_marketing_rate_inr, client_other_rate_inr FROM billing_ops.pricing_config LIMIT 1`).Scan(&mR, &oR) == nil {
				if mR != nil {
					mktRate = *mR
				}
				if oR != nil {
					otherRate = *oR
				}
			}
			return nil
		})

		eg.Go(func() error {
			for _, st := range listActiveNonClientStaffPG(egCtx, a) {
				if strings.TrimSpace(st.WhatsAppNumber) != "" {
					fullLow := strings.ToLower(strings.TrimSpace(st.Name))
					salespersonPhones[fullLow] = st.WhatsAppNumber
					if parts := strings.Fields(fullLow); len(parts) > 0 && salespersonPhones[parts[0]] == "" {
						salespersonPhones[parts[0]] = st.WhatsAppNumber
					}
				}
			}
			apiKey, keySource, updatedAt = resolveExternalOrdersAPIKeyMetaPG(egCtx, a)
			return nil
		})

		_ = eg.Wait()

		phoneSeen := make(map[string]bool)
		sfxSeen := make(map[string]bool)
		lookupPhones := make([]string, 0, len(allOrders)+len(allQuotations))
		lookupSuffixes := make([]string, 0, len(allOrders)+len(allQuotations))
		addPhoneKey := func(raw string) {
			raw = strings.TrimSpace(raw)
			if raw != "" && !phoneSeen[raw] {
				phoneSeen[raw] = true
				lookupPhones = append(lookupPhones, raw)
			}
			if norm := normalizeWhatsAppPhoneGo(raw); norm != "" && !phoneSeen[norm] {
				phoneSeen[norm] = true
				lookupPhones = append(lookupPhones, norm)
			}
			if sfx := phoneSuffix10(raw); len(sfx) == 10 && !sfxSeen[sfx] {
				sfxSeen[sfx] = true
				lookupSuffixes = append(lookupSuffixes, sfx)
			}
		}
		for _, o := range allOrders {
			addPhoneKey(o.CustomerPhone)
			addPhoneKey(o.Custmobile)
		}
		for _, qt := range allQuotations {
			if qt.ConversationID == nil || *qt.ConversationID == "" {
				addPhoneKey(firstNonEmptyStr(qt.CustomerPhone, qt.Custmobile))
			}
		}

		if len(lookupPhones) > 0 || len(lookupSuffixes) > 0 {
			cRows, err := a.Pool.Query(ctx, `
				SELECT id, customer_phone
				FROM conversations.conversations
				WHERE customer_phone = ANY($1)
				   OR RIGHT(REGEXP_REPLACE(customer_phone, '[^0-9]', '', 'g'), 10) = ANY($2)
			`, lookupPhones, lookupSuffixes)
			if err == nil {
				for cRows.Next() {
					var cid, ph string
					if cRows.Scan(&cid, &ph) == nil && cid != "" && ph != "" {
						convMap[ph] = cid
						if norm := normalizeWhatsAppPhoneGo(ph); norm != "" && convMap[norm] == "" {
							convMap[norm] = cid
						}
						if sfx := phoneSuffix10(ph); len(sfx) == 10 && convMap["suffix:"+sfx] == "" {
							convMap["suffix:"+sfx] = cid
						}
					}
				}
				cRows.Close()
			}
		}

		for i := range allOrders {
			rec := &allOrders[i]
			norm := normalizeWhatsAppPhoneGo(rec.CustomerPhone)
			sfx := phoneSuffix10(rec.CustomerPhone)
			if cid := firstNonEmptyStr(convMap[rec.CustomerPhone], convMap[norm], convMap["suffix:"+sfx]); cid != "" {
				rec.ConversationID = &cid
			}
		}
		for i := range allQuotations {
			qt := &allQuotations[i]
			if qt.ConversationID == nil || *qt.ConversationID == "" {
				rawP := firstNonEmptyStr(qt.CustomerPhone, qt.Custmobile)
				norm := normalizeWhatsAppPhoneGo(rawP)
				sfx := phoneSuffix10(rawP)
				if cid := firstNonEmptyStr(convMap[qt.CustomerPhone], convMap[norm], convMap["suffix:"+sfx]); cid != "" {
					qt.ConversationID = &cid
				}
			}
		}
	}

	stageCounts := map[string]int{
		"ALL":           len(allOrders),
		"pending":       0,
		"new":           0,
		"under cutting": 0,
		"ready to ship": 0,
		"shipped":       0,
		"delivered":     0,
	}
	if fullStageRows != nil {
		stageCounts = fullStageRows
	} else {
		for _, o := range allOrders {
			st := normalizeOrderStatusStageGo(o.Orderstatus)
			stageCounts[st] = stageCounts[st] + 1
		}
	}
	filteredOrders := make([]orderRecordDTO, 0, len(allOrders))
	for _, o := range allOrders {
		st := normalizeOrderStatusStageGo(o.Orderstatus)
		if statusFilter != "all" && st != statusFilter {
			continue
		}
		if qFilter != "" {
			extStr := ""
			if o.ExternalOrderID != nil {
				extStr = strconv.FormatInt(*o.ExternalOrderID, 10)
			}
			hay := strings.ToLower(strings.Join([]string{
				o.Orderno, extStr, o.Custname, o.Custmobile, o.CustomerPhone, o.Itemname, o.Salesperson, o.CourierName, o.AwbNo,
			}, " "))
			if !strings.Contains(hay, qFilter) {
				continue
			}
		}
		filteredOrders = append(filteredOrders, o)
	}

	filteredQuotations := make([]quotationRecord, 0, len(allQuotations))
	for _, qt := range allQuotations {
		if qFilter != "" {
			hay := strings.ToLower(strings.Join([]string{
				qt.Custname, qt.Custmobile, qt.CustomerPhone, qt.QuotationLink, qt.QuotationNo, qt.Salesperson, qt.Notes,
			}, " "))
			if !strings.Contains(hay, qFilter) {
				continue
			}
		}
		filteredQuotations = append(filteredQuotations, qt)
	}

	providers := make([]trackingProviderDTO, 0, len(trackingShippingProviders))
	for _, p := range trackingShippingProviders {
		providers = append(providers, trackingProviderDTO{
			Code:        p.code,
			Name:        p.name,
			URLTemplate: p.urlTemplate,
		})
	}

	if apiKey == "" {
		apiKey, keySource, updatedAt = resolveExternalOrdersAPIKeyMetaPG(ctx, a)
	}
	shownKey := maskOrdersAPIKeyGo(apiKey)
	if canManageKey {
		shownKey = apiKey
	}

		return map[string]any{
			"ok":                true,
			"orders":            filteredOrders,
			"quotations":        filteredQuotations,
			"stageCounts":       stageCounts,
			"approvedTemplates": approvedTemplates,
			"salespersonPhones": salespersonPhones,
			"rates": map[string]any{
				"marketingRateInr": mktRate,
				"otherRateInr":     otherRate,
			},
			"providers": providers,
			"apiIntegration": map[string]any{
				"baseUrl":         "https://api.ccapl.cc/v1",
				"apiKey":          shownKey,
				"keySource":       keySource,
				"updatedAt":       updatedAt,
				"canViewFullKey":  canManageKey,
				"canRotateApiKey": canRotateKey,
			},
		}, nil
	})
}

func updateOrderFieldsDashboardPG(ctx context.Context, a *runtime.App, idParam string, rawBody map[string]any) (order *orderRecordDTO, status int, errMsg string) {
	if a == nil || a.Pool == nil {
		return nil, http.StatusInternalServerError, "Database unavailable"
	}
	cleanParam := strings.TrimSpace(idParam)
	if decoded, err := url.PathUnescape(cleanParam); err == nil {
		cleanParam = strings.TrimSpace(decoded)
	}
	prevOrder, _ := getOrderRecordByIDOrNoPG(ctx, a, cleanParam)
	if prevOrder == nil {
		return nil, http.StatusNotFound, "Order not found for id '" + cleanParam + "'."
	}

	pickField := func(fallback string, keys ...string) string {
		for _, k := range keys {
			if v, exists := rawBody[k]; exists && v != nil {
				return strings.TrimSpace(jdCleanStr(v, 1000))
			}
		}
		return fallback
	}
	hasField := func(keys ...string) bool {
		for _, k := range keys {
			if _, exists := rawBody[k]; exists {
				return true
			}
		}
		return false
	}

	nextOrderNo := pickField(firstNonEmptyStr(prevOrder.Orderno, prevOrder.OrderNumber), "orderno", "orderNo", "order_no")
	nextCustName := pickField(prevOrder.Custname, "custname", "customerName", "customer_name")
	nextRawMobile := pickField(firstNonEmptyStr(prevOrder.Custmobile, prevOrder.CustomerPhone), "custmobile", "customerPhone", "phone")
	nextNormPhone := prevOrder.CustomerPhone
	if hasField("custmobile", "customerPhone", "phone") && nextRawMobile != "" {
		if norm := normalizeWhatsAppPhoneGo(nextRawMobile); norm != "" {
			nextNormPhone = norm
		}
	}
	nextItemName := pickField(firstNonEmptyStr(prevOrder.Itemname, prevOrder.ItemsSummary), "itemname", "itemName", "itemsSummary")
	nextQty := pickField(firstNonEmptyStr(prevOrder.Qty, strconv.FormatInt(prevOrder.Quantity, 10), "1"), "qty")
	nextOrdamt := pickField(firstNonEmptyStr(prevOrder.Ordamt, strconv.FormatFloat(prevOrder.TotalAmountInr, 'f', -1, 64), "0"), "ordamt")
	nextPaidamt := pickField(firstNonEmptyStr(prevOrder.Paidamt, "0"), "paidamt")
	nextDueamt := pickField(firstNonEmptyStr(prevOrder.Dueamt, "0"), "dueamt")
	nextSalesperson := pickField(prevOrder.Salesperson, "salesperson")
	nextDispatchDate := pickField(prevOrder.Dispatchdate, "dispatchdate", "dispatchDate")
	nextOrderStatus := pickField(firstNonEmptyStr(prevOrder.Orderstatus, "pending"), "orderstatus", "orderStatus")
	nextMsgStatus := pickField(firstNonEmptyStr(prevOrder.Msgstatus, "pending"), "msgstatus", "msgStatus")
	nextCourierName := pickField(prevOrder.CourierName, "courierName", "couriername", "courier_name")
	nextAwbNo := pickField(prevOrder.AwbNo, "awbNo", "awbno", "awb_no", "awbNumber")

	nowISO := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
	_, err := a.Pool.Exec(ctx, `
		UPDATE crm_orders.customer_orders
		SET order_number = $1, orderno = $2, customer_phone = $3, custname = $4, custmobile = $5,
		    items_summary = $6, itemname = $7, quantity = $8, qty = $9, total_amount_inr = $10,
		    ordamt = $11, paidamt = $12, dueamt = $13, salesperson = $14, dispatchdate = $15,
		    orderstatus = $16, msgstatus = $17, courier_name = $18, awb_no = $19,
		    payment_status = $20, fulfillment_status = $21, updated_at = $22
		WHERE id = $23
	`,
		firstNonEmptyStr(nextOrderNo, prevOrder.OrderNumber),
		firstNonEmptyStr(nextOrderNo, prevOrder.Orderno, prevOrder.OrderNumber),
		nextNormPhone, nextCustName, nextRawMobile,
		nextItemName, nextItemName, parseQtyIntegerGo(nextQty), nextQty, parseMoneyNumberGo(nextOrdamt),
		nextOrdamt, nextPaidamt, nextDueamt, nextSalesperson, nextDispatchDate,
		nextOrderStatus, nextMsgStatus, nextCourierName, nextAwbNo,
		derivePaymentStatusGo(nextOrdamt, nextPaidamt, nextDueamt),
		mapOrderStatusToFulfillmentGo(nextOrderStatus),
		nowISO, prevOrder.ID,
	)
	if err != nil {
		return nil, http.StatusInternalServerError, "Could not update order."
	}

	_, convID := syncCustomerAndAggregatesPG(ctx, a, nextNormPhone, nextCustName, nowISO)
	row := a.Pool.QueryRow(ctx, `SELECT `+customerOrderSelectCols+` FROM crm_orders.customer_orders WHERE id = $1 LIMIT 1`, prevOrder.ID)
	finalOrder, err := scanCustomerOrderDTO(row.Scan, convID)
	if err != nil {
		return nil, http.StatusInternalServerError, "Could not load updated order."
	}
	syncOrderTrackingForOrderPG(ctx, a, finalOrder)
	return &finalOrder, http.StatusOK, ""
}

func HandleOrdersDashboardPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, ok := requirePermission(a, w, r, "crm:manage_orders_notes")
	if !ok {
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "Database unavailable."})
		return
	}
	defer func() {
		invalidateOrdersCachePG(a)
		invalidateContactsCachePG(a)
		invalidateDashboardCachePG(a)
	}()

	rawBytes, _ := runtime.ReadLimitedBody(r, 2<<20)
	var body map[string]any
	_ = json.Unmarshal(rawBytes, &body)
	if body == nil {
		body = map[string]any{}
	}
	action := strings.TrimSpace(jdCleanStr(body["action"], 80))

	switch action {
	case "create_order":
		nowISO := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
		var externalOrderID *int64
		if rawID, exists := body["id"]; exists && rawID != nil && strings.TrimSpace(jdCleanStr(rawID, 64)) != "" {
			switch v := rawID.(type) {
			case float64:
				if !isValidPositiveWholeFloatID(v) {
					runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Billing Software Order ID must be a positive whole number."})
					return
				}
				n := int64(v)
				externalOrderID = &n
			case string:
				n, pErr := strconv.ParseInt(strings.TrimSpace(v), 10, 64)
				if pErr != nil || n <= 0 {
					runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Billing Software Order ID must be a positive whole number."})
					return
				}
				externalOrderID = &n
			default:
				runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Billing Software Order ID must be a positive whole number."})
				return
			}
		}
		orderno := strings.TrimSpace(jdCleanStr(jdMapGet(body, "orderno", "orderNo", "order_no"), 200))
		custname := strings.TrimSpace(jdCleanStr(jdMapGet(body, "custname", "customerName", "customer_name"), 400))
		rawMobile := strings.TrimSpace(jdCleanStr(jdMapGet(body, "custmobile", "customerPhone", "phone"), 100))
		itemname := strings.TrimSpace(jdCleanStr(jdMapGet(body, "itemname", "itemName", "itemsSummary"), 1000))
		normPhone := normalizeWhatsAppPhoneGo(rawMobile)
		if orderno == "" || custname == "" || itemname == "" || normPhone == "" || len(digitsOnlyGo(rawMobile)) < 7 {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Fields orderno, custname, custmobile, and itemname are required."})
			return
		}
		qty := firstNonEmptyStr(jdCleanStr(body["qty"], 80), "1")
		ordamt := firstNonEmptyStr(jdCleanStr(jdMapGet(body, "ordamt", "orderamt", "totalAmountInr"), 80), "0")
		paidamt := firstNonEmptyStr(jdCleanStr(body["paidamt"], 80), "0")
		dueamt := firstNonEmptyStr(jdCleanStr(body["dueamt"], 80), "0")
		salesperson := strings.TrimSpace(jdCleanStr(body["salesperson"], 200))
		dispatchdate := strings.TrimSpace(jdCleanStr(jdMapGet(body, "dispatchdate", "dispatchDate"), 120))
		orderstatus := firstNonEmptyStr(jdCleanStr(jdMapGet(body, "orderstatus", "orderStatus"), 100), "pending")
		msgstatus := firstNonEmptyStr(jdCleanStr(jdMapGet(body, "msgstatus", "msgStatus"), 100), "pending")
		courierName := strings.TrimSpace(jdCleanStr(jdMapGet(body, "courierName", "couriername", "courier_name"), 200))
		awbNo := strings.TrimSpace(jdCleanStr(jdMapGet(body, "awbNo", "awbno", "awb_no", "awbNumber"), 200))
		rowID := randomHexID("ord_", 4)
		_, err := a.Pool.Exec(ctx, `
			INSERT INTO crm_orders.customer_orders (
				id, external_order_id, order_number, orderno, customer_id, customer_phone, custname, custmobile,
				items_summary, itemname, quantity, qty, total_amount_inr, ordamt, paidamt, dueamt,
				salesperson, dispatchdate, orderstatus, msgstatus, courier_name, awb_no,
				payment_status, fulfillment_status, source, ordered_at, updated_at
			) VALUES (
				$1, $2, $3, $4, $5, $6, $7, $8,
				$9, $10, $11, $12, $13, $14, $15, $16,
				$17, $18, $19, $20, $21, $22,
				$23, $24, 'MANUAL', $25, $26
			)
		`,
			rowID, externalOrderID, orderno, orderno, "cust_"+phoneSuffix10(normPhone), normPhone, custname, normPhone,
			itemname, itemname, parseQtyIntegerGo(qty), qty, parseMoneyNumberGo(ordamt), ordamt, paidamt, dueamt,
			salesperson, dispatchdate, orderstatus, msgstatus, courierName, awbNo,
			derivePaymentStatusGo(ordamt, paidamt, dueamt), mapOrderStatusToFulfillmentGo(orderstatus),
			nowISO, nowISO,
		)
		if err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Could not create order."})
			return
		}
		custID, convID := syncCustomerAndAggregatesPG(ctx, a, normPhone, custname, nowISO)
		_, _ = a.Pool.Exec(ctx, `UPDATE crm_orders.customer_orders SET customer_id = $1 WHERE id = $2`, custID, rowID)
		row := a.Pool.QueryRow(ctx, `SELECT `+customerOrderSelectCols+` FROM crm_orders.customer_orders WHERE id = $1 LIMIT 1`, rowID)
		finalOrder, _ := scanCustomerOrderDTO(row.Scan, convID)
		syncOrderTrackingForOrderPG(ctx, a, finalOrder)
		if a.Hub != nil {
			a.Hub.Emit("order:updated", map[string]any{"order": finalOrder})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "order": finalOrder})

	case "update_order":
		idTarget := firstNonEmptyStr(jdCleanStr(body["orderId"], 120), jdCleanStr(body["id"], 120), jdCleanStr(body["orderno"], 120))
		if idTarget == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Order ID is required."})
			return
		}
		ord, st, eMsg := updateOrderFieldsDashboardPG(ctx, a, idTarget, body)
		if ord == nil {
			runtime.WriteJSON(w, st, map[string]any{"ok": false, "error": eMsg})
			return
		}
		finalOrder := *ord
		var whatsappUpdate *dispatchOrderTemplateResult
		if smt, ok := body["sendMappedTemplate"].(bool); ok && smt {
			forceResend, _ := body["forceResend"].(bool)
			waRes := dispatchMappedOrderUpdateTemplatePG(ctx, a, finalOrder, "MANUAL_ORDER_UPDATE", user.Name, forceResend, "")
			whatsappUpdate = &waRes
			if waRes.Sent {
				if ref, _ := getOrderRecordByIDOrNoPG(ctx, a, finalOrder.ID); ref != nil {
					finalOrder = *ref
				}
			}
		}
		if a.Hub != nil {
			a.Hub.Emit("order:updated", map[string]any{"order": finalOrder})
		}
		resp := map[string]any{"ok": true, "order": finalOrder}
		if whatsappUpdate != nil {
			resp["whatsappUpdate"] = whatsappUpdate
		}
		runtime.WriteJSON(w, http.StatusOK, resp)

	case "send_mapped_order_template":
		idTarget := firstNonEmptyStr(jdCleanStr(body["orderId"], 120), jdCleanStr(body["id"], 120), jdCleanStr(body["orderno"], 120))
		if idTarget == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Order ID is required."})
			return
		}
		foundOrder, _ := getOrderRecordByIDOrNoPG(ctx, a, idTarget)
		if foundOrder == nil {
			runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Order not found."})
			return
		}
		forceResend, _ := body["forceResend"].(bool)
		ovrTpl := strings.TrimSpace(jdCleanStr(body["templateName"], 120))
		waRes := dispatchMappedOrderUpdateTemplatePG(ctx, a, *foundOrder, "MANUAL_ONE_CLICK", user.Name, forceResend, ovrTpl)
		refreshed := *foundOrder
		if waRes.Sent {
			if ref, _ := getOrderRecordByIDOrNoPG(ctx, a, foundOrder.ID); ref != nil {
				refreshed = *ref
			}
		}
		resp := map[string]any{
			"ok":             waRes.Ok && waRes.Sent,
			"whatsappUpdate": waRes,
			"order":          refreshed,
		}
		if !waRes.Sent {
			errMsg := waRes.Error
			if errMsg == "" {
				if waRes.SkippedReason == "template_not_approved" {
					errMsg = fmt.Sprintf(`Template "%s" is not Meta-approved yet.`, waRes.TemplateName)
				} else if waRes.SkippedReason == "already_sent_for_stage" {
					errMsg = fmt.Sprintf(`Template "%s" was already sent for this order.`, waRes.TemplateName)
				} else {
					errMsg = "Could not send WhatsApp order update."
				}
			}
			resp["error"] = errMsg
		}
		runtime.WriteJSON(w, http.StatusOK, resp)

	case "mark_order_message_sent":
		idTarget := firstNonEmptyStr(jdCleanStr(body["orderId"], 120), jdCleanStr(body["id"], 120), jdCleanStr(body["orderno"], 120))
		curStatus := normalizeOrderStatusStageGo(firstNonEmptyStr(jdCleanStr(body["currentOrderStatus"], 80), "pending"))
		nextStatus := strings.TrimSpace(jdCleanStr(body["nextOrderStatus"], 80))
		if nextStatus == "" {
			if curStatus == "pending" {
				nextStatus = "new"
			} else {
				nextStatus = firstNonEmptyStr(jdCleanStr(body["currentOrderStatus"], 80), "new")
			}
		}
		ord, st, eMsg := updateOrderFieldsDashboardPG(ctx, a, idTarget, map[string]any{
			"orderstatus": nextStatus,
			"msgstatus":   "sent",
		})
		if ord == nil {
			runtime.WriteJSON(w, st, map[string]any{"ok": false, "error": eMsg})
			return
		}
		if a.Hub != nil {
			a.Hub.Emit("order:updated", map[string]any{"order": *ord})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "order": *ord})

	case "mark_quotation_message_sent":
		qID := strings.TrimSpace(jdCleanStr(body["quotationId"], 120))
		if qID == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "quotationId is required."})
			return
		}
		nowISO := time.Now().UTC().Format(time.RFC3339Nano)
		var convArg *string
		if c := strings.TrimSpace(jdCleanStr(body["conversationId"], 120)); c != "" {
			convArg = &c
		}
		if _, execErr := a.Pool.Exec(ctx, `
			UPDATE crm_orders.quotations
			SET msgstatus = 'sent', last_sent_at = $1, last_sent_by = $2,
			    conversation_id = COALESCE($3, conversation_id), updated_at = $4
			WHERE id = $5
		`, nowISO, firstNonEmptyStr(user.Name, "Staff"), convArg, nowISO, qID); execErr != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to update quotation status."})
			return
		}

		var qt quotationRecord
		err := a.Pool.QueryRow(ctx, `
			SELECT id, COALESCE(external_quotation_id, ''), COALESCE(quotation_no, ''),
			       COALESCE(quotation_link, ''), COALESCE(custname, ''), COALESCE(custmobile, ''),
			       COALESCE(customer_phone, ''), customer_id, conversation_id,
			       COALESCE(amount, ''), COALESCE(salesperson, ''), COALESCE(notes, ''),
			       COALESCE(msgstatus, 'pending'), last_sent_at, last_sent_by,
			       COALESCE(source, 'EXTERNAL_API'), COALESCE(created_at, ''), COALESCE(updated_at, '')
			FROM crm_orders.quotations
			WHERE id = $1
			LIMIT 1
		`, qID).Scan(
			&qt.ID, &qt.ExternalQuotationID, &qt.QuotationNo, &qt.QuotationLink, &qt.Custname, &qt.Custmobile,
			&qt.CustomerPhone, &qt.CustomerID, &qt.ConversationID, &qt.Amount, &qt.Salesperson, &qt.Notes,
			&qt.Msgstatus, &qt.LastSentAt, &qt.LastSentBy, &qt.Source, &qt.CreatedAt, &qt.UpdatedAt,
		)
		if err != nil {
			runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Quotation not found."})
			return
		}
		if a.Hub != nil {
			a.Hub.Emit("quotation:updated", map[string]any{"quotation": qt})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "quotation": qt})

	case "rotate_api_key":
		if !auth.IsSuperAdminCapable(user.Role) && !auth.IsDevRole(user.Role) {
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Only Superadmin or Dev can rotate the API key."})
			return
		}
		b := make([]byte, 18)
		_, _ = rand.Read(b)
		newKey := "cc_ord_" + hex.EncodeToString(b)
		nowISO := time.Now().UTC().Format(time.RFC3339Nano)
		valBytes, _ := json.Marshal(map[string]any{
			"apiKey":    newKey,
			"updatedBy": firstNonEmptyStr(user.Name, "Admin"),
			"updatedAt": nowISO,
		})
		if _, execErr := a.Pool.Exec(ctx, `
			INSERT INTO core_auth.setup_state (key, value_json, updated_at)
			VALUES ($1, $2, $3)
			ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at
		`, externalOrdersSetupKey, string(valBytes), nowISO); execErr != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to save rotated API key."})
			return
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":        true,
			"apiKey":    newKey,
			"updatedAt": nowISO,
		})

	default:
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Unsupported orders action."})
	}
}
