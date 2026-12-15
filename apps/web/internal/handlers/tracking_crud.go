package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"ccwhatsapp-web/internal/runtime"
)

type trackingProviderDTO struct {
	Code        string `json:"code"`
	Name        string `json:"name"`
	URLTemplate string `json:"urlTemplate"`
}

type trackingDashboardRecord struct {
	ID                  string  `json:"id"`
	ExternalOrderID     *int64  `json:"externalOrderId"`
	OrderID             string  `json:"orderId"`
	Orderno             string  `json:"orderno"`
	LookupKey           string  `json:"lookupKey"`
	Brand               string  `json:"brand"`
	BrandLabel          string  `json:"brandLabel"`
	CustomerName        string  `json:"customerName"`
	Custname            string  `json:"custname"`
	CustomerPhone       string  `json:"customerPhone"`
	Custmobile          string  `json:"custmobile"`
	ConversationID      *string `json:"conversationId"`
	ItemsSummary        string  `json:"itemsSummary"`
	Itemname            string  `json:"itemname"`
	Qty                 string  `json:"qty"`
	Ordamt              string  `json:"ordamt"`
	Paidamt             string  `json:"paidamt"`
	Dueamt              string  `json:"dueamt"`
	Salesperson         string  `json:"salesperson"`
	Dispatchdate        string  `json:"dispatchdate"`
	Orderstatus         string  `json:"orderstatus"`
	Msgstatus           string  `json:"msgstatus"`
	CourierName         string  `json:"courierName"`
	AwbNo               string  `json:"awbNo"`
	ProviderCode        string  `json:"providerCode"`
	ProviderName        string  `json:"providerName"`
	AwbNumber           string  `json:"awbNumber"`
	ProviderTrackingURL string  `json:"providerTrackingUrl"`
	PublicTrackingURL   string  `json:"publicTrackingUrl"`
	ShipmentStatus      string  `json:"shipmentStatus"`
	EstimatedDelivery   string  `json:"estimatedDelivery"`
	Notes               string  `json:"notes"`
	LookupsCount        int64   `json:"lookupsCount"`
	LastLookedUpAt      *string `json:"lastLookedUpAt"`
	CreatedByName       string  `json:"createdByName"`
	CreatedAt           string  `json:"createdAt"`
	UpdatedAt           string  `json:"updatedAt"`
}

func mapOrderStageToShipmentStatusGo(stage string) string {
	clean := strings.ToLower(strings.TrimSpace(stage))
	clean = strings.ReplaceAll(clean, "_", " ")
	clean = strings.ReplaceAll(clean, "-", " ")
	switch {
	case clean == "delivered" || strings.Contains(clean, "deliver"):
		return "DELIVERED"
	case clean == "shipped" || strings.Contains(clean, "dispatch") || strings.Contains(clean, "transit"):
		return "DISPATCHED"
	case clean == "ready to ship" || strings.Contains(clean, "ready"):
		return "READY_FOR_DISPATCH"
	case clean == "under cutting" || strings.Contains(clean, "cut") || strings.Contains(clean, "production") || strings.Contains(clean, "making"):
		return "IN_PRODUCTION"
	default:
		return "ORDER_CONFIRMED"
	}
}

func scanDashboardTrackingRow(a *runtime.App, scanFn func(dest ...any) error) (trackingDashboardRecord, error) {
	var (
		rec         trackingDashboardRecord
		rawOrderNo  string
		rawCustName string
		rawMobile   string
		rawItemName string
		rawCourier  string
		rawAwbNo    string
		rawDisp     string
	)
	err := scanFn(
		&rec.ID,
		&rec.ExternalOrderID,
		&rawOrderNo,
		&rec.LookupKey,
		&rec.Brand,
		&rawCustName,
		&rawMobile,
		&rec.ConversationID,
		&rawItemName,
		&rec.Qty,
		&rec.Ordamt,
		&rec.Paidamt,
		&rec.Dueamt,
		&rec.Salesperson,
		&rawDisp,
		&rec.Orderstatus,
		&rec.Msgstatus,
		&rec.ProviderCode,
		&rawCourier,
		&rawAwbNo,
		&rec.ProviderTrackingURL,
		&rec.ShipmentStatus,
		&rec.EstimatedDelivery,
		&rec.Notes,
		&rec.LookupsCount,
		&rec.LastLookedUpAt,
		&rec.CreatedByName,
		&rec.CreatedAt,
		&rec.UpdatedAt,
	)
	if err != nil {
		return trackingDashboardRecord{}, err
	}

	rec.OrderID = sanitizeOrderDisplayID(rawOrderNo)
	rec.Orderno = rec.OrderID
	if rec.LookupKey == "" {
		rec.LookupKey = normalizeOrderLookupKey(rec.OrderID)
	}
	if rec.Brand != "CLASSIC_EDGE_53" {
		rec.Brand = "CLASSIC_CONCEPTS"
	}
	if rec.Brand == "CLASSIC_EDGE_53" {
		rec.BrandLabel = "Classic Edge 53"
	} else {
		rec.BrandLabel = "Classic Concepts"
	}

	rec.CustomerName = rawCustName
	rec.Custname = rawCustName
	rec.CustomerPhone = rawMobile
	rec.Custmobile = rawMobile
	rec.ItemsSummary = rawItemName
	rec.Itemname = rawItemName
	if rec.Qty == "" {
		rec.Qty = "1"
	}
	if rec.Ordamt == "" {
		rec.Ordamt = "0"
	}
	if rec.Paidamt == "" {
		rec.Paidamt = "0"
	}
	if rec.Dueamt == "" {
		rec.Dueamt = "0"
	}
	if rec.Msgstatus == "" {
		rec.Msgstatus = "pending"
	}
	if rec.ShipmentStatus == "" {
		rec.ShipmentStatus = "ORDER_CONFIRMED"
	}
	rec.Dispatchdate = firstNonEmptyStr(rawDisp, rec.EstimatedDelivery)
	rec.EstimatedDelivery = rec.Dispatchdate
	rec.Orderstatus = mapShipmentToOrderStage(rec.ShipmentStatus, rec.Orderstatus)
	rec.ProviderName = firstNonEmptyStr(rawCourier, "Workshop Fulfillment")
	rec.CourierName = rec.ProviderName
	rec.AwbNumber = rawAwbNo
	rec.AwbNo = rawAwbNo
	if rec.ProviderCode == "" {
		if rawAwbNo != "" {
			rec.ProviderCode = "DELHIVERY"
		} else {
			rec.ProviderCode = "WORKSHOP"
		}
	}
	rec.PublicTrackingURL = publicOrigin(a) + "/" + url.PathEscape(rec.OrderID)
	if rec.CreatedByName == "" {
		rec.CreatedByName = "System"
	}
	return rec, nil
}

const dashboardTrackingJoinSelect = `
	SELECT t.id,
	       COALESCE(o.external_order_id, t.external_order_id) AS external_order_id,
	       COALESCE(NULLIF(o.orderno, ''), t.order_id) AS orderno,
	       COALESCE(t.lookup_key, ''),
	       COALESCE(t.brand, 'CLASSIC_CONCEPTS'),
	       COALESCE(NULLIF(o.custname, ''), t.customer_name, '') AS custname,
	       COALESCE(NULLIF(o.custmobile, ''), t.customer_phone, '') AS custmobile,
	       t.conversation_id,
	       COALESCE(NULLIF(o.itemname, ''), NULLIF(o.items_summary, ''), t.items_summary, '') AS itemname,
	       COALESCE(NULLIF(o.qty, ''), NULLIF(t.qty, ''), '1') AS qty,
	       COALESCE(NULLIF(o.ordamt, ''), NULLIF(t.ordamt, ''), '0') AS ordamt,
	       COALESCE(NULLIF(o.paidamt, ''), NULLIF(t.paidamt, ''), '0') AS paidamt,
	       COALESCE(NULLIF(o.dueamt, ''), NULLIF(t.dueamt, ''), '0') AS dueamt,
	       COALESCE(NULLIF(o.salesperson, ''), t.salesperson, '') AS salesperson,
	       COALESCE(NULLIF(o.dispatchdate, ''), NULLIF(t.dispatchdate, ''), t.estimated_delivery, '') AS dispatchdate,
	       COALESCE(NULLIF(o.orderstatus, ''), NULLIF(t.orderstatus, ''), '') AS orderstatus,
	       COALESCE(NULLIF(o.msgstatus, ''), NULLIF(t.msgstatus, ''), 'pending') AS msgstatus,
	       COALESCE(t.provider_code, 'WORKSHOP'),
	       COALESCE(NULLIF(o.courier_name, ''), t.provider_name, 'Workshop Fulfillment') AS courier_name,
	       COALESCE(NULLIF(o.awb_no, ''), t.awb_number, '') AS awb_no,
	       COALESCE(t.provider_tracking_url, ''),
	       COALESCE(t.shipment_status, 'ORDER_CONFIRMED'),
	       COALESCE(t.estimated_delivery, ''),
	       COALESCE(t.notes, ''),
	       COALESCE(t.lookups_count, 0),
	       t.last_looked_up_at,
	       COALESCE(t.created_by_name, 'System'),
	       COALESCE(t.created_at, ''),
	       COALESCE(t.updated_at, '')
	FROM crm_orders.order_trackings t
	LEFT JOIN crm_orders.customer_orders o
	  ON LOWER(t.order_id) = LOWER(COALESCE(NULLIF(o.orderno, ''), o.order_number))
`

func HandleTrackingGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	if _, ok := requirePermission(a, w, r, "crm:view_customer_360"); !ok {
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Database unavailable"})
		return
	}

	q := r.URL.Query()
	brand := strings.TrimSpace(q.Get("brand"))
	customerPhone := strings.TrimSpace(q.Get("customerPhone"))
	queryText := strings.TrimSpace(q.Get("q"))

	providers := make([]trackingProviderDTO, 0, len(trackingShippingProviders))
	for _, p := range trackingShippingProviders {
		providers = append(providers, trackingProviderDTO{
			Code:        p.code,
			Name:        p.name,
			URLTemplate: p.urlTemplate,
		})
	}

	where := make([]string, 0, 3)
	args := make([]any, 0, 4)
	addArg := func(v any) string {
		args = append(args, v)
		return "$" + itoa(len(args))
	}

	if brand != "" && brand != "ALL" {
		where = append(where, "t.brand = "+addArg(brand))
	}
	if customerPhone != "" {
		pRef := addArg(customerPhone)
		where = append(where, "(t.customer_phone = "+pRef+" OR o.custmobile = "+pRef+" OR o.customer_phone = "+pRef+")")
	}
	if queryText != "" {
		qRef := addArg("%" + queryText + "%")
		where = append(where, "(t.order_id ILIKE "+qRef+" OR COALESCE(o.orderno, '') ILIKE "+qRef+" OR COALESCE(o.custname, t.customer_name, '') ILIKE "+qRef+" OR COALESCE(o.custmobile, t.customer_phone, '') ILIKE "+qRef+" OR COALESCE(NULLIF(o.awb_no, ''), t.awb_number, '') ILIKE "+qRef+" OR COALESCE(NULLIF(o.courier_name, ''), t.provider_name, '') ILIKE "+qRef+" OR COALESCE(NULLIF(o.itemname, ''), t.items_summary, '') ILIKE "+qRef+" OR COALESCE(o.salesperson, t.salesperson, '') ILIKE "+qRef+")")
	}

	limitVal := 300
	if rawLim := strings.TrimSpace(r.URL.Query().Get("limit")); rawLim != "" {
		if n, pErr := strconv.Atoi(rawLim); pErr == nil && n > 0 {
			if n > 500 {
				n = 500
			}
			limitVal = n
		}
	}

	sqlQuery := dashboardTrackingJoinSelect
	if len(where) > 0 {
		sqlQuery += " WHERE " + strings.Join(where, " AND ")
	}
	sqlQuery += " ORDER BY t.updated_at DESC LIMIT " + itoa(limitVal)

	rows, err := a.Pool.Query(r.Context(), sqlQuery, args...)
	if err != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to list trackings"})
		return
	}
	defer rows.Close()

	trackings := make([]trackingDashboardRecord, 0)
	for rows.Next() {
		rec, sErr := scanDashboardTrackingRow(a, rows.Scan)
		if sErr == nil {
			trackings = append(trackings, rec)
		}
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":             true,
		"trackingOrigin": publicOrigin(a),
		"providers":      providers,
		"trackings":      trackings,
	})
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	neg := false
	if n < 0 {
		neg = true
		n = -n
	}
	var buf [20]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}

func jsonOptionalString(m map[string]any, keys ...string) *string {
	for _, k := range keys {
		if v, ok := m[k]; ok && v != nil {
			s := strings.TrimSpace(jdCleanStr(v, 4000))
			return &s
		}
	}
	return nil
}

func HandleTrackingPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user, ok := requirePermission(a, w, r, "crm:manage_orders_notes")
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
	}()

	rawBytes, _ := runtime.ReadLimitedBody(r, 1<<20)
	var body map[string]any
	if err := json.Unmarshal(rawBytes, &body); err != nil || body == nil {
		body = map[string]any{}
	}

	orderIDInput := strings.TrimSpace(jdCleanStr(jdMapGet(body, "orderno", "orderId"), 200))
	cleanOrderID := sanitizeOrderDisplayID(orderIDInput)
	lookupKey := normalizeOrderLookupKey(cleanOrderID)
	if cleanOrderID == "" || lookupKey == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Please enter a valid Order ID (for example CC-2026-1089 or CE53-2026-401).",
		})
		return
	}

	var extOrderID *int64
	if rawExt := body["externalOrderId"]; rawExt != nil {
		switch n := rawExt.(type) {
		case float64:
			v := int64(n)
			extOrderID = &v
		case int64:
			v := n
			extOrderID = &v
		}
	}

	explicitBrand := strings.TrimSpace(jdCleanStr(body["brand"], 64))
	custNameOpt := jsonOptionalString(body, "custname", "customerName")
	custPhoneOpt := jsonOptionalString(body, "custmobile", "customerPhone")
	convIDOpt := jsonOptionalString(body, "conversationId")
	itemsOpt := jsonOptionalString(body, "itemname", "itemsSummary")
	qtyOpt := jsonOptionalString(body, "qty")
	ordamtOpt := jsonOptionalString(body, "ordamt")
	paidamtOpt := jsonOptionalString(body, "paidamt")
	dueamtOpt := jsonOptionalString(body, "dueamt")
	salespersonOpt := jsonOptionalString(body, "salesperson")
	dispatchOpt := jsonOptionalString(body, "dispatchdate")
	estDeliveryOpt := jsonOptionalString(body, "estimatedDelivery", "dispatchdate")
	orderStatusOpt := jsonOptionalString(body, "orderstatus")
	msgStatusOpt := jsonOptionalString(body, "msgstatus")
	courierNameOpt := jsonOptionalString(body, "courierName")
	providerCodeOpt := jsonOptionalString(body, "providerCode")
	providerNameOpt := jsonOptionalString(body, "providerName")
	awbOpt := jsonOptionalString(body, "awbNo", "awbNumber")
	explicitURLOpt := jsonOptionalString(body, "providerTrackingUrl")
	shipStatusOpt := jsonOptionalString(body, "shipmentStatus")
	notesOpt := jsonOptionalString(body, "notes")

	itemsHint := ""
	if itemsOpt != nil {
		itemsHint = *itemsOpt
	}
	brand := inferOrderBrand(cleanOrderID, explicitBrand, itemsHint)

	awbVal := ""
	if awbOpt != nil {
		awbVal = *awbOpt
	}
	provCodeIn := "WORKSHOP"
	if providerCodeOpt != nil && *providerCodeOpt != "" {
		provCodeIn = *providerCodeOpt
	} else if awbVal != "" {
		provCodeIn = "DELHIVERY"
	}
	explicitURLIn := ""
	if explicitURLOpt != nil {
		explicitURLIn = *explicitURLOpt
	}
	outCode, outName, outURL := buildProviderTracking(provCodeIn, awbVal, explicitURLIn)
	finalProviderName := outName
	if providerNameOpt != nil && *providerNameOpt != "" {
		finalProviderName = *providerNameOpt
	}
	if courierNameOpt != nil && *courierNameOpt != "" {
		finalProviderName = *courierNameOpt
	}

	var normalizedStage *string
	var resolvedShipment *string
	if orderStatusOpt != nil && *orderStatusOpt != "" {
		baseShip := mapOrderStageToShipmentStatusGo(*orderStatusOpt)
		if shipStatusOpt != nil && *shipStatusOpt != "" {
			baseShip = *shipStatusOpt
		}
		st := mapShipmentToOrderStage(baseShip, *orderStatusOpt)
		normalizedStage = &st
		rs := mapOrderStageToShipmentStatusGo(st)
		if shipStatusOpt != nil && *shipStatusOpt != "" {
			rs = *shipStatusOpt
		}
		resolvedShipment = &rs
	} else if shipStatusOpt != nil && *shipStatusOpt != "" {
		st := mapShipmentToOrderStage(*shipStatusOpt, "")
		normalizedStage = &st
		rs := *shipStatusOpt
		resolvedShipment = &rs
	}

	ctx := r.Context()
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)

	tx, txErr := a.Pool.Begin(ctx)
	if txErr != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to save tracking"})
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()
	_, _ = tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext($1))`, lookupKey)

	var (
		prevID, prevCustName, prevCustPhone, prevItems, prevQty       string
		prevOrdamt, prevPaidamt, prevDueamt, prevSalesperson          string
		prevDispatch, prevEstDelivery, prevOrderStatus, prevMsgStatus string
		prevAwb, prevShipStatus, prevNotes                            string
	)
	errPrev := tx.QueryRow(ctx, `
		SELECT id, COALESCE(customer_name, ''), COALESCE(customer_phone, ''), COALESCE(items_summary, ''),
		       COALESCE(qty, '1'), COALESCE(ordamt, '0'), COALESCE(paidamt, '0'), COALESCE(dueamt, '0'),
		       COALESCE(salesperson, ''), COALESCE(dispatchdate, ''), COALESCE(estimated_delivery, ''),
		       COALESCE(orderstatus, ''), COALESCE(msgstatus, 'pending'), COALESCE(awb_number, ''),
		       COALESCE(shipment_status, 'DISPATCHED'), COALESCE(notes, '')
		FROM crm_orders.order_trackings
		WHERE lookup_key = $1
		LIMIT 1
	`, lookupKey).Scan(
		&prevID, &prevCustName, &prevCustPhone, &prevItems,
		&prevQty, &prevOrdamt, &prevPaidamt, &prevDueamt,
		&prevSalesperson, &prevDispatch, &prevEstDelivery,
		&prevOrderStatus, &prevMsgStatus, &prevAwb,
		&prevShipStatus, &prevNotes,
	)

	pickOpt := func(opt *string, fallback string) string {
		if opt != nil {
			return *opt
		}
		return fallback
	}
	pickOptDefault := func(opt *string, fallback, def string) string {
		if opt != nil {
			if *opt == "" {
				return def
			}
			return *opt
		}
		if fallback == "" {
			return def
		}
		return fallback
	}

	var convArg *string
	if convIDOpt != nil && *convIDOpt != "" {
		convArg = convIDOpt
	}

	var err error
	if errPrev == nil && prevID != "" {
		nextStage := prevOrderStatus
		if normalizedStage != nil {
			nextStage = *normalizedStage
		} else if nextStage == "" {
			nextStage = mapShipmentToOrderStage(firstNonEmptyStr(prevShipStatus, "ORDER_CONFIRMED"), "")
		}
		nextDispatch := firstNonEmptyStr(prevDispatch, prevEstDelivery)
		if dispatchOpt != nil {
			nextDispatch = *dispatchOpt
		} else if estDeliveryOpt != nil {
			nextDispatch = *estDeliveryOpt
		}
		nextShip := firstNonEmptyStr(prevShipStatus, "DISPATCHED")
		if resolvedShipment != nil {
			nextShip = *resolvedShipment
		}
		_, err = tx.Exec(ctx, `
			UPDATE crm_orders.order_trackings
			SET order_id = $1,
			    external_order_id = COALESCE($2, external_order_id),
			    brand = $3,
			    customer_name = $4,
			    customer_phone = $5,
			    conversation_id = COALESCE($6, conversation_id),
			    items_summary = $7,
			    qty = $8,
			    ordamt = $9,
			    paidamt = $10,
			    dueamt = $11,
			    salesperson = $12,
			    dispatchdate = $13,
			    orderstatus = $14,
			    msgstatus = $15,
			    provider_code = $16,
			    provider_name = $17,
			    awb_number = $18,
			    provider_tracking_url = $19,
			    shipment_status = $20,
			    estimated_delivery = $21,
			    notes = $22,
			    updated_at = $23
			WHERE id = $24
		`,
			cleanOrderID,
			extOrderID,
			brand,
			pickOpt(custNameOpt, prevCustName),
			pickOpt(custPhoneOpt, prevCustPhone),
			convArg,
			pickOpt(itemsOpt, prevItems),
			pickOptDefault(qtyOpt, prevQty, "1"),
			pickOptDefault(ordamtOpt, prevOrdamt, "0"),
			pickOptDefault(paidamtOpt, prevPaidamt, "0"),
			pickOptDefault(dueamtOpt, prevDueamt, "0"),
			pickOpt(salespersonOpt, prevSalesperson),
			nextDispatch,
			nextStage,
			pickOptDefault(msgStatusOpt, prevMsgStatus, "pending"),
			outCode,
			finalProviderName,
			pickOpt(awbOpt, prevAwb),
			outURL,
			nextShip,
			nextDispatch,
			pickOpt(notesOpt, prevNotes),
			nowISO,
			prevID,
		)
	} else {
		initDispatch := pickOpt(dispatchOpt, pickOpt(estDeliveryOpt, ""))
		initShip := "ORDER_CONFIRMED"
		if resolvedShipment != nil {
			initShip = *resolvedShipment
		}
		initStage := mapShipmentToOrderStage(initShip, "")
		if normalizedStage != nil {
			initStage = *normalizedStage
		}
		id := randomHexID("trk_", 4)
		_, err = tx.Exec(ctx, `
			INSERT INTO crm_orders.order_trackings (
				id, external_order_id, order_id, lookup_key, brand, customer_name, customer_phone, conversation_id,
				items_summary, qty, ordamt, paidamt, dueamt, salesperson, dispatchdate, orderstatus, msgstatus,
				provider_code, provider_name, awb_number, provider_tracking_url,
				shipment_status, estimated_delivery, notes, lookups_count, created_by_name, created_at, updated_at
			) VALUES (
				$1, $2, $3, $4, $5, $6, $7, $8,
				$9, $10, $11, $12, $13, $14, $15, $16, $17,
				$18, $19, $20, $21,
				$22, $23, $24, 0, $25, $26, $27
			)
		`,
			id, extOrderID, cleanOrderID, lookupKey, brand,
			pickOpt(custNameOpt, ""), pickOpt(custPhoneOpt, ""), convArg,
			pickOpt(itemsOpt, ""), pickOptDefault(qtyOpt, "", "1"),
			pickOptDefault(ordamtOpt, "", "0"), pickOptDefault(paidamtOpt, "", "0"), pickOptDefault(dueamtOpt, "", "0"),
			pickOpt(salespersonOpt, ""), initDispatch, initStage, pickOptDefault(msgStatusOpt, "", "pending"),
			outCode, finalProviderName, pickOpt(awbOpt, ""), outURL,
			initShip, initDispatch, pickOpt(notesOpt, ""), firstNonEmptyStr(user.Name, "Staff"), nowISO, nowISO,
		)
	}
	if err == nil {
		err = tx.Commit(ctx)
	}
	if err != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to save tracking"})
		return
	}

	var finalOrderStage *string
	if normalizedStage != nil {
		finalOrderStage = normalizedStage
	} else if resolvedShipment != nil {
		s := mapShipmentToOrderStage(*resolvedShipment, "")
		finalOrderStage = &s
	}
	var mappedFulfillment *string
	if finalOrderStage != nil {
		var mf string
		switch *finalOrderStage {
		case "delivered":
			mf = "DELIVERED"
		case "shipped":
			mf = "DISPATCHED"
		case "ready to ship":
			mf = "READY_TO_SHIP"
		case "under cutting":
			mf = "UNDER_CUTTING"
		case "pending":
			mf = "PENDING"
		default:
			mf = "NEW"
		}
		mappedFulfillment = &mf
	}

	syncedCourier := ""
	if outCode != "WORKSHOP" || (courierNameOpt != nil && *courierNameOpt != "") {
		syncedCourier = finalProviderName
	}

	strArgOrNull := func(p *string) (*string, string) {
		if p == nil {
			return nil, ""
		}
		return p, *p
	}
	msgPtr, msgStr := strArgOrNull(msgStatusOpt)
	dispPtr, dispStr := strArgOrNull(dispatchOpt)
	salesPtr, salesStr := strArgOrNull(salespersonOpt)
	qtyPtr, qtyStr := strArgOrNull(qtyOpt)
	ordPtr, ordStr := strArgOrNull(ordamtOpt)
	paidPtr, paidStr := strArgOrNull(paidamtOpt)
	duePtr, dueStr := strArgOrNull(dueamtOpt)
	cnamePtr, cnameStr := strArgOrNull(custNameOpt)
	itemPtr, itemStr := strArgOrNull(itemsOpt)

	invalidateTrackingMissCache()
	_, _ = a.Pool.Exec(ctx, `
		UPDATE crm_orders.customer_orders
		SET fulfillment_status = COALESCE($1, fulfillment_status),
		    orderstatus = CASE WHEN $2::text IS NOT NULL THEN $2 ELSE orderstatus END,
		    msgstatus = CASE WHEN $3::text IS NOT NULL AND $4 != '' THEN $4 ELSE msgstatus END,
		    courier_name = CASE WHEN $5 != '' THEN $5 ELSE courier_name END,
		    awb_no = CASE WHEN $6 != '' THEN $6 ELSE awb_no END,
		    dispatchdate = CASE WHEN $7::text IS NOT NULL THEN $8 ELSE dispatchdate END,
		    salesperson = CASE WHEN $9::text IS NOT NULL AND $10 != '' THEN $10 ELSE salesperson END,
		    qty = CASE WHEN $11::text IS NOT NULL AND $12 != '' THEN $12 ELSE qty END,
		    ordamt = CASE WHEN $13::text IS NOT NULL AND $14 != '' THEN $14 ELSE ordamt END,
		    paidamt = CASE WHEN $15::text IS NOT NULL AND $16 != '' THEN $16 ELSE paidamt END,
		    dueamt = CASE WHEN $17::text IS NOT NULL AND $18 != '' THEN $18 ELSE dueamt END,
		    custname = CASE WHEN $19::text IS NOT NULL AND $20 != '' THEN $20 ELSE custname END,
		    itemname = CASE WHEN $21::text IS NOT NULL AND $22 != '' THEN $22 ELSE itemname END,
		    items_summary = CASE WHEN $21::text IS NOT NULL AND $22 != '' THEN $22 ELSE items_summary END,
		    updated_at = $23
		WHERE LOWER(order_number) = $24 OR LOWER(orderno) = $24
	`,
		mappedFulfillment, finalOrderStage,
		msgPtr, msgStr,
		syncedCourier, awbVal,
		dispPtr, dispStr,
		salesPtr, salesStr,
		qtyPtr, qtyStr,
		ordPtr, ordStr,
		paidPtr, paidStr,
		duePtr, dueStr,
		cnamePtr, cnameStr,
		itemPtr, itemStr,
		nowISO, strings.ToLower(cleanOrderID),
	)

	row := a.Pool.QueryRow(ctx, dashboardTrackingJoinSelect+` WHERE t.lookup_key = $1 LIMIT 1`, lookupKey)
	savedRec, sErr := scanDashboardTrackingRow(a, row.Scan)
	if sErr != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to reload tracking"})
		return
	}

	if a.Hub != nil {
		a.Hub.Emit("order:updated", map[string]any{
			"orderId": firstNonEmptyStr(savedRec.OrderID, cleanOrderID),
		})
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"tracking": savedRec,
	})
}

func HandleTrackingDELETE(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	if _, ok := requirePermission(a, w, r, "crm:manage_orders_notes"); !ok {
		return
	}
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	if id == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Missing tracking ID."})
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Database unavailable"})
		return
	}
	defer func() {
		invalidateTrackingMissCache()
		invalidateOrdersCachePG(a)
		invalidateAnalyticsCachePG(a)
	}()

	tag, err := a.Pool.Exec(r.Context(), `DELETE FROM crm_orders.order_trackings WHERE id = $1`, id)
	if err != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to delete tracking"})
		return
	}
	deleted := tag.RowsAffected() > 0

	if a.Hub != nil {
		a.Hub.Emit("order:updated", map[string]any{
			"orderId": id,
			"deleted": true,
		})
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"deleted": deleted,
	})
}

var _ = pgx.ErrNoRows
var _ = context.Background
