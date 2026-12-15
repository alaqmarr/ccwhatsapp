package handlers

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"ccwhatsapp-web/internal/ratelimit"
	"ccwhatsapp-web/internal/runtime"
)

var (
	reNonMoneyChars = regexp.MustCompile(`[^\d.-]`)
	reFirstIntDigits = regexp.MustCompile(`\d+`)
	reNonAlnumLow   = regexp.MustCompile(`[^a-z0-9]`)
)

func isValidPositiveWholeFloatID(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0) && v > 0 && v <= 9007199254740991 && math.Floor(v) == v
}

func parseMoneyNumberGo(raw any) float64 {
	if raw == nil {
		return 0
	}
	if f, ok := raw.(float64); ok {
		if !math.IsNaN(f) && !math.IsInf(f, 0) {
			return f
		}
		return 0
	}
	if n, ok := raw.(int64); ok {
		return float64(n)
	}
	s := strings.ReplaceAll(strings.TrimSpace(jdCleanStr(raw, 80)), ",", "")
	s = reNonMoneyChars.ReplaceAllString(s, "")
	if s == "" {
		return 0
	}
	v, err := strconv.ParseFloat(s, 64)
	if err != nil || math.IsNaN(v) || math.IsInf(v, 0) {
		return 0
	}
	return v
}

func parseQtyIntegerGo(raw any) int64 {
	if raw == nil {
		return 1
	}
	if f, ok := raw.(float64); ok {
		if !math.IsNaN(f) && !math.IsInf(f, 0) && f > 0 {
			return int64(math.Round(f))
		}
		return 1
	}
	s := strings.TrimSpace(jdCleanStr(raw, 80))
	m := reFirstIntDigits.FindString(s)
	if m == "" {
		return 1
	}
	n, err := strconv.ParseInt(m, 10, 64)
	if err != nil || n <= 0 {
		return 1
	}
	return n
}

func normalizeOrderStatusStageGo(raw string) string {
	clean := strings.ToLower(strings.TrimSpace(raw))
	clean = strings.ReplaceAll(clean, "_", " ")
	clean = strings.ReplaceAll(clean, "-", " ")
	if clean == "" {
		return "pending"
	}
	if clean == "pending" || strings.Contains(clean, "await") {
		return "pending"
	}
	if clean == "new" || clean == "confirmed" || clean == "order confirmed" {
		return "new"
	}
	if strings.Contains(clean, "cut") || strings.Contains(clean, "production") || strings.Contains(clean, "making") {
		return "under cutting"
	}
	if strings.Contains(clean, "ready") {
		return "ready to ship"
	}
	if strings.Contains(clean, "shipped") || strings.Contains(clean, "dispatch") || strings.Contains(clean, "transit") {
		return "shipped"
	}
	if strings.Contains(clean, "deliver") {
		return "delivered"
	}
	return clean
}

func derivePaymentStatusGo(ordRaw, paidRaw, dueRaw any) string {
	paid := parseMoneyNumberGo(paidRaw)
	due := parseMoneyNumberGo(dueRaw)
	if paid > 0 && due <= 0 {
		return "PAID"
	}
	if paid > 0 && due > 0 {
		return "ADVANCE_PAID"
	}
	return "PENDING"
}

func mapOrderStatusToFulfillmentGo(orderstatus string) string {
	switch normalizeOrderStatusStageGo(orderstatus) {
	case "delivered":
		return "DELIVERED"
	case "shipped":
		return "DISPATCHED"
	case "ready to ship":
		return "READY_TO_SHIP"
	case "under cutting":
		return "UNDER_CUTTING"
	case "new":
		return "NEW"
	default:
		return "PENDING"
	}
}

func matchShippingProviderCodeGo(courierName string) (providerCode string, providerName string) {
	trimmed := strings.TrimSpace(courierName)
	if trimmed == "" {
		return "WORKSHOP", "Workshop Dispatch"
	}
	compact := reNonAlnumLow.ReplaceAllString(strings.ToLower(trimmed), "")
	for _, p := range trackingShippingProviders {
		if p.code == "CUSTOM" {
			continue
		}
		pCode := strings.ToLower(p.code)
		pName := reNonAlnumLow.ReplaceAllString(strings.ToLower(p.name), "")
		if compact != "" && (compact == pCode || strings.Contains(compact, pCode) || strings.Contains(pName, compact) || strings.Contains(compact, pName)) {
			return p.code, p.name
		}
	}
	return "CUSTOM", trimmed
}

const customerOrderSelectCols = `
	id, external_order_id, COALESCE(order_number, ''), COALESCE(orderno, ''),
	COALESCE(customer_id, ''), COALESCE(customer_phone, ''), COALESCE(custname, ''),
	COALESCE(custmobile, ''), COALESCE(items_summary, ''), COALESCE(itemname, ''),
	COALESCE(quantity, 1), COALESCE(qty, '1'), COALESCE(total_amount_inr, 0),
	COALESCE(ordamt, '0'), COALESCE(paidamt, '0'), COALESCE(dueamt, '0'),
	COALESCE(salesperson, ''), COALESCE(dispatchdate, ''), COALESCE(orderstatus, 'pending'),
	COALESCE(msgstatus, 'pending'), COALESCE(courier_name, ''), COALESCE(awb_no, ''),
	COALESCE(payment_status, 'PENDING'), COALESCE(fulfillment_status, 'PENDING'),
	COALESCE(source, 'EXTERNAL_API'), COALESCE(ordered_at, ''), COALESCE(updated_at, '')
`

func scanCustomerOrderDTO(scan func(dest ...any) error, convID *string) (orderRecordDTO, error) {
	var rec orderRecordDTO
	err := scan(
		&rec.ID, &rec.ExternalOrderID, &rec.OrderNumber, &rec.Orderno,
		&rec.CustomerID, &rec.CustomerPhone, &rec.Custname,
		&rec.Custmobile, &rec.ItemsSummary, &rec.Itemname,
		&rec.Quantity, &rec.Qty, &rec.TotalAmountInr,
		&rec.Ordamt, &rec.Paidamt, &rec.Dueamt,
		&rec.Salesperson, &rec.Dispatchdate, &rec.Orderstatus,
		&rec.Msgstatus, &rec.CourierName, &rec.AwbNo,
		&rec.PaymentStatus, &rec.FulfillmentStatus,
		&rec.Source, &rec.OrderedAt, &rec.UpdatedAt,
	)
	if err != nil {
		return orderRecordDTO{}, err
	}
	if rec.Orderno == "" {
		rec.Orderno = rec.OrderNumber
	}
	if rec.Custmobile == "" {
		rec.Custmobile = rec.CustomerPhone
	}
	if rec.Itemname == "" {
		rec.Itemname = rec.ItemsSummary
	}
	if rec.ItemsSummary == "" {
		rec.ItemsSummary = rec.Itemname
	}
	if rec.Qty == "" {
		rec.Qty = strconv.FormatInt(rec.Quantity, 10)
	}
	if rec.UpdatedAt == "" {
		rec.UpdatedAt = rec.OrderedAt
	}
	rec.ConversationID = convID
	return rec, nil
}

func getOrderRecordByIDOrNoPG(ctx context.Context, a *runtime.App, idParam string) (*orderRecordDTO, error) {
	if a == nil || a.Pool == nil {
		return nil, nil
	}
	cleanParam := strings.TrimSpace(idParam)
	if decoded, err := url.PathUnescape(cleanParam); err == nil {
		cleanParam = strings.TrimSpace(decoded)
	}
	if cleanParam == "" {
		return nil, nil
	}
	isDigits := true
	for i := 0; i < len(cleanParam); i++ {
		if cleanParam[i] < '0' || cleanParam[i] > '9' {
			isDigits = false
			break
		}
	}

	var rec orderRecordDTO
	var err error
	if isDigits {
		nVal, _ := strconv.ParseInt(cleanParam, 10, 64)
		row := a.Pool.QueryRow(ctx, `
			SELECT `+customerOrderSelectCols+`
			FROM crm_orders.customer_orders
			WHERE external_order_id = $1 OR LOWER(orderno) = LOWER($2) OR LOWER(order_number) = LOWER($2) OR id = $2
			LIMIT 1
		`, nVal, cleanParam)
		rec, err = scanCustomerOrderDTO(row.Scan, nil)
	} else {
		row := a.Pool.QueryRow(ctx, `
			SELECT `+customerOrderSelectCols+`
			FROM crm_orders.customer_orders
			WHERE LOWER(orderno) = LOWER($1) OR LOWER(order_number) = LOWER($1) OR id = $1
			LIMIT 1
		`, cleanParam)
		rec, err = scanCustomerOrderDTO(row.Scan, nil)
	}
	if err != nil {
		return nil, nil
	}
	if cID, _, _, ok := findConversationByPhoneFlexiblePG(ctx, a, rec.CustomerPhone); ok && cID != "" {
		rec.ConversationID = &cID
	}
	return &rec, nil
}

func syncOrderTrackingForOrderPG(ctx context.Context, a *runtime.App, order orderRecordDTO) {
	hasCourierOrAwb := strings.TrimSpace(order.AwbNo) != "" || strings.TrimSpace(order.CourierName) != ""
	pCode := "WORKSHOP"
	pName := "Workshop Fulfillment"
	if hasCourierOrAwb {
		pCode, pName = matchShippingProviderCodeGo(order.CourierName)
	}
	orderKey := firstNonEmptyStr(order.Orderno, order.OrderNumber)
	brand := inferOrderBrand(orderKey, "", order.Itemname)
	shipStatus := mapOrderStageToShipmentStatusGo(order.Orderstatus)
	rec, ok := upsertOrderTrackingPG(
		ctx, a, orderKey, order.ExternalOrderID, brand,
		order.Custname, firstNonEmptyStr(order.Custmobile, order.CustomerPhone),
		firstNonEmptyStr(order.Itemname, order.ItemsSummary),
		order.Qty, order.Ordamt, order.Paidamt, order.Dueamt,
		order.Salesperson, order.Dispatchdate, order.Orderstatus, order.Msgstatus,
		pCode, pName, order.AwbNo, "", shipStatus, firstNonEmptyStr(order.Salesperson, "Orders API"),
	)
	if ok && order.ConversationID != nil && *order.ConversationID != "" {
		_, _ = a.Pool.Exec(ctx, `
			UPDATE crm_orders.order_trackings
			SET conversation_id = COALESCE($1, conversation_id)
			WHERE id = $2
		`, *order.ConversationID, rec.ID)
	}
}

func authorizeExternalOrdersPostGo(a *runtime.App, w http.ResponseWriter, r *http.Request, bucket string) (map[string]any, bool) {
	ip := ratelimit.ExtractClientIP(r)
	if allowed, retryAfter := a.Limiter.Allow(bucket, ip, 300, time.Minute); !allowed {
		runtime.WriteJSON(w, http.StatusTooManyRequests, map[string]any{
			"ok":         false,
			"error":      "Too many requests. Please slow down and try again.",
			"retryAfter": retryAfter,
		})
		return nil, false
	}

	ctx := r.Context()
	candidateKey := extractExternalAPIKey(r)
	if !verifyExternalOrdersAPIKeyPG(ctx, a, candidateKey) {
		runtime.WriteJSON(w, http.StatusUnauthorized, map[string]any{
			"ok":    false,
			"error": "Unauthorized. Pass a valid API key using 'x-api-key' header or 'Authorization: Bearer <key>'.",
		})
		return nil, false
	}

	rawBytes, err := runtime.ReadLimitedBody(r, 2<<20)
	if err != nil {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Invalid JSON request body. Send Content-Type: application/json.",
		})
		return nil, false
	}
	trimmed := strings.TrimSpace(string(rawBytes))
	if trimmed == "" || !strings.HasPrefix(trimmed, "{") {
		if strings.HasPrefix(trimmed, "[") {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "JSON body must be an object.",
			})
			return nil, false
		}
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Invalid JSON request body. Send Content-Type: application/json.",
		})
		return nil, false
	}
	var rawBody map[string]any
	if err := json.Unmarshal([]byte(trimmed), &rawBody); err != nil || rawBody == nil {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Invalid JSON request body. Send Content-Type: application/json.",
		})
		return nil, false
	}
	return rawBody, true
}

func HandleOrdersInsertPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	rawBody, ok := authorizeExternalOrdersPostGo(a, w, r, "v1_orders_insert")
	if !ok {
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Database unavailable"})
		return
	}
	defer func() {
		invalidateOrdersCachePG(a)
		invalidateAnalyticsCachePG(a)
		invalidateContactsCachePG(a)
		invalidateDashboardCachePG(a)
	}()

	ctx := r.Context()
	nowISO := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")

	var externalOrderID *int64
	if rawID, exists := rawBody["id"]; exists && rawID != nil && strings.TrimSpace(jdCleanStr(rawID, 64)) != "" {
		switch v := rawID.(type) {
		case float64:
			if !isValidPositiveWholeFloatID(v) {
				runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
					"ok":    false,
					"error": "Field 'id' must be a positive whole number (e.g. 1042).",
				})
				return
			}
			n := int64(v)
			externalOrderID = &n
		case string:
			n, pErr := strconv.ParseInt(strings.TrimSpace(v), 10, 64)
			if pErr != nil || n <= 0 {
				runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
					"ok":    false,
					"error": "Field 'id' must be a positive whole number (e.g. 1042).",
				})
				return
			}
			externalOrderID = &n
		default:
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "Field 'id' must be a positive whole number (e.g. 1042).",
			})
			return
		}
	}

	orderno := strings.TrimSpace(jdCleanStr(jdMapGet(rawBody, "orderno", "orderNo", "order_no"), 200))
	custname := strings.TrimSpace(jdCleanStr(jdMapGet(rawBody, "custname", "customerName", "customer_name"), 400))
	rawMobile := strings.TrimSpace(jdCleanStr(jdMapGet(rawBody, "custmobile", "customerPhone", "phone"), 100))
	itemname := strings.TrimSpace(jdCleanStr(jdMapGet(rawBody, "itemname", "itemName", "itemsSummary"), 1000))
	qty := firstNonEmptyStr(jdCleanStr(rawBody["qty"], 80), "1")
	ordamt := firstNonEmptyStr(jdCleanStr(rawBody["ordamt"], 80), "0")
	paidamt := firstNonEmptyStr(jdCleanStr(rawBody["paidamt"], 80), "0")
	dueamt := firstNonEmptyStr(jdCleanStr(rawBody["dueamt"], 80), "0")
	salesperson := strings.TrimSpace(jdCleanStr(rawBody["salesperson"], 200))
	dispatchdate := strings.TrimSpace(jdCleanStr(jdMapGet(rawBody, "dispatchdate", "dispatchDate"), 120))
	orderstatus := firstNonEmptyStr(jdCleanStr(jdMapGet(rawBody, "orderstatus", "orderStatus"), 100), "pending")
	msgstatus := firstNonEmptyStr(jdCleanStr(jdMapGet(rawBody, "msgstatus", "msgStatus"), 100), "pending")
	courierName := strings.TrimSpace(jdCleanStr(jdMapGet(rawBody, "courierName", "couriername", "courier_name"), 200))
	awbNo := strings.TrimSpace(jdCleanStr(jdMapGet(rawBody, "awbNo", "awbno", "awb_no", "awbNumber"), 200))

	if orderno == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Field 'orderno' is required."})
		return
	}
	normalizedPhone := normalizeWhatsAppPhoneGo(rawMobile)
	if normalizedPhone == "" || len(digitsOnlyGo(rawMobile)) < 7 {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Field 'custmobile' must contain a valid customer phone number.",
		})
		return
	}
	if custname == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Field 'custname' is required."})
		return
	}
	if itemname == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Field 'itemname' is required."})
		return
	}

	orderTx, txErr := a.Pool.Begin(ctx)
	if txErr != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Could not start order transaction."})
		return
	}
	defer func() { _ = orderTx.Rollback(ctx) }()
	_, _ = orderTx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext(LOWER($1)))`, orderno)

	var existingID string
	if externalOrderID != nil {
		_ = orderTx.QueryRow(ctx, `SELECT id FROM crm_orders.customer_orders WHERE external_order_id = $1 LIMIT 1`, *externalOrderID).Scan(&existingID)
	}
	if existingID == "" {
		_ = orderTx.QueryRow(ctx, `SELECT id FROM crm_orders.customer_orders WHERE LOWER(orderno) = LOWER($1) OR LOWER(order_number) = LOWER($1) LIMIT 1`, orderno).Scan(&existingID)
	}

	quantity := parseQtyIntegerGo(qty)
	totalAmountInr := parseMoneyNumberGo(ordamt)
	paymentStatus := derivePaymentStatusGo(ordamt, paidamt, dueamt)
	fulfillmentStatus := mapOrderStatusToFulfillmentGo(orderstatus)

	rowID := existingID
	action := "updated"
	statusCode := http.StatusOK
	if rowID == "" {
		action = "inserted"
		statusCode = http.StatusCreated
		if externalOrderID != nil {
			rowID = "ord_ext_" + strconv.FormatInt(*externalOrderID, 10)
		} else {
			rowID = randomHexID("ord_", 4)
		}
		_, err := orderTx.Exec(ctx, `
			INSERT INTO crm_orders.customer_orders (
				id, external_order_id, order_number, orderno, customer_id, customer_phone,
				custname, custmobile, items_summary, itemname, quantity, qty,
				total_amount_inr, ordamt, paidamt, dueamt, salesperson, dispatchdate,
				orderstatus, msgstatus, courier_name, awb_no, payment_status,
				fulfillment_status, source, ordered_at, updated_at
			) VALUES (
				$1, $2, $3, $4, $5, $6,
				$7, $8, $9, $10, $11, $12,
				$13, $14, $15, $16, $17, $18,
				$19, $20, $21, $22, $23,
				$24, 'EXTERNAL_API', $25, $26
			)
		`,
			rowID, externalOrderID, orderno, orderno, "cust_"+phoneSuffix10(normalizedPhone), normalizedPhone,
			custname, rawMobile, itemname, itemname, quantity, qty,
			totalAmountInr, ordamt, paidamt, dueamt, salesperson, dispatchdate,
			orderstatus, msgstatus, courierName, awbNo, paymentStatus,
			fulfillmentStatus, nowISO, nowISO,
		)
		if err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Could not insert order."})
			return
		}
	} else {
		_, err := orderTx.Exec(ctx, `
			UPDATE crm_orders.customer_orders
			SET external_order_id = COALESCE($1, external_order_id),
			    order_number = $2,
			    orderno = $3,
			    customer_phone = $4,
			    custname = $5,
			    custmobile = $6,
			    items_summary = $7,
			    itemname = $8,
			    quantity = $9,
			    qty = $10,
			    total_amount_inr = $11,
			    ordamt = $12,
			    paidamt = $13,
			    dueamt = $14,
			    salesperson = $15,
			    dispatchdate = $16,
			    orderstatus = $17,
			    msgstatus = $18,
			    courier_name = $19,
			    awb_no = $20,
			    payment_status = $21,
			    fulfillment_status = $22,
			    updated_at = $23
			WHERE id = $24
		`,
			externalOrderID, orderno, orderno, normalizedPhone, custname, rawMobile,
			itemname, itemname, quantity, qty, totalAmountInr, ordamt, paidamt, dueamt,
			salesperson, dispatchdate, orderstatus, msgstatus, courierName, awbNo,
			paymentStatus, fulfillmentStatus, nowISO, rowID,
		)
		if err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Could not update existing order."})
			return
		}
	}
	if err := orderTx.Commit(ctx); err != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Could not commit order transaction."})
		return
	}

	customerID, conversationID := syncCustomerAndAggregatesPG(ctx, a, normalizedPhone, custname, nowISO)
	_, _ = a.Pool.Exec(ctx, `UPDATE crm_orders.customer_orders SET customer_id = $1 WHERE id = $2`, customerID, rowID)

	row := a.Pool.QueryRow(ctx, `SELECT `+customerOrderSelectCols+` FROM crm_orders.customer_orders WHERE id = $1 LIMIT 1`, rowID)
	finalOrder, err := scanCustomerOrderDTO(row.Scan, conversationID)
	if err != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Could not load saved order."})
		return
	}
	syncOrderTrackingForOrderPG(ctx, a, finalOrder)

	skipAuto := false
	if b, ok := rawBody["skipAutoTemplate"].(bool); ok && b {
		skipAuto = true
	}

	var whatsappUpdate *dispatchOrderTemplateResult
	if action == "inserted" && !skipAuto {
		waRes := dispatchMappedOrderUpdateTemplatePG(ctx, a, finalOrder, "EXTERNAL_API_INSERT", "Order Updates", false, "")
		whatsappUpdate = &waRes
		if waRes.Sent {
			if refreshed, _ := getOrderRecordByIDOrNoPG(ctx, a, finalOrder.ID); refreshed != nil {
				finalOrder = *refreshed
			}
		}
	}

	if a.Hub != nil {
		a.Hub.Emit("order:updated", map[string]any{"order": finalOrder})
	}

	var respID any = finalOrder.ID
	if finalOrder.ExternalOrderID != nil {
		respID = *finalOrder.ExternalOrderID
	}
	resp := map[string]any{
		"ok":      true,
		"action":  action,
		"id":      respID,
		"orderId": finalOrder.ID,
		"orderno": finalOrder.Orderno,
		"order":   finalOrder,
	}
	if whatsappUpdate != nil {
		resp["whatsappUpdate"] = whatsappUpdate
	}
	runtime.WriteJSON(w, statusCode, resp)
}

func applyOrderUpdateInTxPG(ctx context.Context, a *runtime.App, cleanParam string, rawBody map[string]any, strictMobile bool) (prevOrder *orderRecordDTO, finalOrder *orderRecordDTO, status int, errMsg string) {
	if a == nil || a.Pool == nil {
		return nil, nil, http.StatusInternalServerError, "Database unavailable."
	}
	orderTx, txErr := a.Pool.Begin(ctx)
	if txErr != nil {
		return nil, nil, http.StatusInternalServerError, "Could not start order update transaction."
	}
	defer func() { _ = orderTx.Rollback(ctx) }()
	if cleanParam != "" {
		_, _ = orderTx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext(LOWER($1)))`, cleanParam)
	}

	isDigits := true
	for i := 0; i < len(cleanParam); i++ {
		if cleanParam[i] < '0' || cleanParam[i] > '9' {
			isDigits = false
			break
		}
	}
	var rec orderRecordDTO
	var qErr error
	if isDigits && cleanParam != "" {
		nVal, _ := strconv.ParseInt(cleanParam, 10, 64)
		row := orderTx.QueryRow(ctx, `
			SELECT `+customerOrderSelectCols+`
			FROM crm_orders.customer_orders
			WHERE external_order_id = $1 OR LOWER(orderno) = LOWER($2) OR LOWER(order_number) = LOWER($2) OR id = $2
			LIMIT 1
			FOR UPDATE
		`, nVal, cleanParam)
		rec, qErr = scanCustomerOrderDTO(row.Scan, nil)
	} else {
		row := orderTx.QueryRow(ctx, `
			SELECT `+customerOrderSelectCols+`
			FROM crm_orders.customer_orders
			WHERE LOWER(orderno) = LOWER($1) OR LOWER(order_number) = LOWER($1) OR id = $1
			LIMIT 1
			FOR UPDATE
		`, cleanParam)
		rec, qErr = scanCustomerOrderDTO(row.Scan, nil)
	}
	if qErr != nil || rec.ID == "" {
		if strictMobile {
			return nil, nil, http.StatusNotFound, "Order not found for id '" + cleanParam + "'. Call /v1/orders/insert first."
		}
		return nil, nil, http.StatusNotFound, "Order not found for id '" + cleanParam + "'."
	}
	prevOrder = &rec

	hasField := func(keys ...string) bool {
		for _, k := range keys {
			if _, exists := rawBody[k]; exists {
				return true
			}
		}
		return false
	}
	pickField := func(fallback string, keys ...string) string {
		for _, k := range keys {
			if v, exists := rawBody[k]; exists && v != nil {
				return strings.TrimSpace(jdCleanStr(v, 1000))
			}
		}
		return fallback
	}

	nextOrderNo := pickField(firstNonEmptyStr(prevOrder.Orderno, prevOrder.OrderNumber), "orderno", "orderNo", "order_no")
	nextCustName := pickField(prevOrder.Custname, "custname", "customerName", "customer_name")
	nextRawMobile := pickField(firstNonEmptyStr(prevOrder.Custmobile, prevOrder.CustomerPhone), "custmobile", "customerPhone", "phone")
	nextNormPhone := prevOrder.CustomerPhone
	if hasField("custmobile", "customerPhone", "phone") {
		if strictMobile {
			norm := normalizeWhatsAppPhoneGo(nextRawMobile)
			if norm == "" || len(digitsOnlyGo(nextRawMobile)) < 7 {
				return nil, nil, http.StatusBadRequest, "Field 'custmobile' must contain a valid customer phone number."
			}
			nextNormPhone = norm
			nextRawMobile = norm
		} else if nextRawMobile != "" {
			if norm := normalizeWhatsAppPhoneGo(nextRawMobile); norm != "" {
				nextNormPhone = norm
			}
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
	_, uErr := orderTx.Exec(ctx, `
		UPDATE crm_orders.customer_orders
		SET order_number = $1,
		    orderno = $2,
		    customer_phone = $3,
		    custname = $4,
		    custmobile = $5,
		    items_summary = $6,
		    itemname = $7,
		    quantity = $8,
		    qty = $9,
		    total_amount_inr = $10,
		    ordamt = $11,
		    paidamt = $12,
		    dueamt = $13,
		    salesperson = $14,
		    dispatchdate = $15,
		    orderstatus = $16,
		    msgstatus = $17,
		    courier_name = $18,
		    awb_no = $19,
		    payment_status = $20,
		    fulfillment_status = $21,
		    updated_at = $22
		WHERE id = $23
	`,
		firstNonEmptyStr(nextOrderNo, prevOrder.OrderNumber),
		firstNonEmptyStr(nextOrderNo, prevOrder.Orderno, prevOrder.OrderNumber),
		nextNormPhone, nextCustName, nextRawMobile,
		nextItemName, nextItemName, parseQtyIntegerGo(nextQty), nextQty,
		parseMoneyNumberGo(nextOrdamt), nextOrdamt, nextPaidamt, nextDueamt,
		nextSalesperson, nextDispatchDate, nextOrderStatus, nextMsgStatus,
		nextCourierName, nextAwbNo,
		derivePaymentStatusGo(nextOrdamt, nextPaidamt, nextDueamt),
		mapOrderStatusToFulfillmentGo(nextOrderStatus),
		nowISO, prevOrder.ID,
	)
	if uErr != nil {
		return nil, nil, http.StatusInternalServerError, "Could not update order."
	}
	if cErr := orderTx.Commit(ctx); cErr != nil {
		return nil, nil, http.StatusInternalServerError, "Could not commit order update transaction."
	}

	_, conversationID := syncCustomerAndAggregatesPG(ctx, a, nextNormPhone, nextCustName, nowISO)
	row := a.Pool.QueryRow(ctx, `SELECT `+customerOrderSelectCols+` FROM crm_orders.customer_orders WHERE id = $1 LIMIT 1`, prevOrder.ID)
	loadedOrder, sErr := scanCustomerOrderDTO(row.Scan, conversationID)
	if sErr != nil {
		return nil, nil, http.StatusInternalServerError, "Could not load updated order."
	}
	return prevOrder, &loadedOrder, http.StatusOK, ""
}

func HandleOrdersUpdatePOST(a *runtime.App, w http.ResponseWriter, r *http.Request, idParam string) {
	rawBody, ok := authorizeExternalOrdersPostGo(a, w, r, "v1_orders_update")
	if !ok {
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Database unavailable"})
		return
	}
	defer func() {
		invalidateOrdersCachePG(a)
		invalidateAnalyticsCachePG(a)
		invalidateContactsCachePG(a)
		invalidateDashboardCachePG(a)
	}()

	ctx := r.Context()
	cleanParam := strings.TrimSpace(idParam)
	if decoded, err := url.PathUnescape(cleanParam); err == nil {
		cleanParam = strings.TrimSpace(decoded)
	}
	if cleanParam == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Order ID path parameter is required.",
		})
		return
	}

	prevOrderPtr, finalOrderPtr, status, errMsg := applyOrderUpdateInTxPG(ctx, a, cleanParam, rawBody, true)
	if status != http.StatusOK || prevOrderPtr == nil || finalOrderPtr == nil {
		runtime.WriteJSON(w, status, map[string]any{"ok": false, "error": errMsg})
		return
	}
	prevOrder := *prevOrderPtr
	finalOrder := *finalOrderPtr
	syncOrderTrackingForOrderPG(ctx, a, finalOrder)

	prevStage := normalizeOrderStatusStageGo(prevOrder.Orderstatus)
	nextStage := normalizeOrderStatusStageGo(finalOrder.Orderstatus)
	stageChanged := prevStage != nextStage
	newlyDispatchedWithAwb := nextStage == "shipped" &&
		strings.TrimSpace(prevOrder.AwbNo) == "" &&
		strings.TrimSpace(finalOrder.AwbNo) != ""

	skipAuto := false
	if b, ok := rawBody["skipAutoTemplate"].(bool); ok && b {
		skipAuto = true
	}

	var whatsappUpdate *dispatchOrderTemplateResult
	if !skipAuto && (stageChanged || newlyDispatchedWithAwb) {
		waRes := dispatchMappedOrderUpdateTemplatePG(
			ctx, a, finalOrder, "EXTERNAL_API_UPDATE", "Order Updates",
			newlyDispatchedWithAwb && !stageChanged, "",
		)
		whatsappUpdate = &waRes
		if waRes.Sent {
			if refreshed, _ := getOrderRecordByIDOrNoPG(ctx, a, finalOrder.ID); refreshed != nil {
				finalOrder = *refreshed
			}
		}
	}

	if a.Hub != nil {
		a.Hub.Emit("order:updated", map[string]any{"order": finalOrder})
	}

	var respID any = finalOrder.ID
	if finalOrder.ExternalOrderID != nil {
		respID = *finalOrder.ExternalOrderID
	}
	resp := map[string]any{
		"ok":      true,
		"id":      respID,
		"orderId": finalOrder.ID,
		"orderno": finalOrder.Orderno,
		"order":   finalOrder,
	}
	if whatsappUpdate != nil {
		resp["whatsappUpdate"] = whatsappUpdate
	}
	runtime.WriteJSON(w, http.StatusOK, resp)
}
