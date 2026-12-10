package server

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"

	"ccwhatsapp-go-api/internal/auth"
	"ccwhatsapp-go-api/internal/ratelimit"
)

type ShippingProviderDTO struct {
	Code        string `json:"code"`
	Name        string `json:"name"`
	URLTemplate string `json:"urlTemplate"`
}

var shippingProviders = []ShippingProviderDTO{
	{Code: "DELHIVERY", Name: "Delhivery", URLTemplate: "https://www.delhivery.com/track/package/{awb}"},
	{Code: "BLUEDART", Name: "Blue Dart", URLTemplate: "https://www.bluedart.com/tracking?trackFor=0&trackNo={awb}"},
	{Code: "SAFEEXPRESS", Name: "Safexpress", URLTemplate: "https://www.safexpress.com/track?waybill={awb}"},
	{Code: "DTDC", Name: "DTDC", URLTemplate: "https://www.dtdc.in/trace.asp?strCnno={awb}"},
	{Code: "VRL", Name: "VRL Logistics", URLTemplate: "https://www.vrlgroup.in/track_consignment.aspx?lrno={awb}"},
	{Code: "TCIEXPRESS", Name: "TCI Express", URLTemplate: "https://www.tciexpress.in/trackingdocket.asp?docketno={awb}"},
	{Code: "GATI", Name: "Gati KWE", URLTemplate: "https://www.gati.com/track-by-docket/?dktno={awb}"},
	{Code: "TRACKON", Name: "Trackon", URLTemplate: "https://trackon.in/Tracking/TrackConsignment?awb={awb}"},
	{Code: "SHIPROCKET", Name: "Shiprocket", URLTemplate: "https://shiprocket.co/tracking/{awb}"},
	{Code: "DHL", Name: "DHL Express", URLTemplate: "https://www.dhl.com/in-en/home/tracking.html?tracking-id={awb}"},
	{Code: "FEDEX", Name: "FedEx", URLTemplate: "https://www.fedex.com/fedextrack/?trknbr={awb}"},
	{Code: "INDIAPOST", Name: "India Post", URLTemplate: "https://www.indiapost.gov.in/_layouts/15/dop.portal.tracking/trackconsignment.aspx"},
	{Code: "PORTER", Name: "Porter / Local Tempo", URLTemplate: ""},
	{Code: "CUSTOM", Name: "Other Courier / Direct Link", URLTemplate: ""},
}

type OrderTrackingDTO struct {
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

var (
	reLookupNonAlnumDash = regexp.MustCompile(`[^a-z0-9]+`)
	reNonAlnumOnly       = regexp.MustCompile(`[^a-z0-9]`)
)

func normalizeOrderLookupKey(raw string) string {
	s := strings.TrimSpace(raw)
	s = strings.TrimLeft(s, "#")
	s = strings.ToLower(s)
	s = reLookupNonAlnumDash.ReplaceAllString(s, "-")
	return strings.Trim(s, "-")
}

func stripOrderAlnum(raw string) string {
	return reNonAlnumOnly.ReplaceAllString(strings.ToLower(raw), "")
}

func mapShipmentToOrderStage(shipmentStatus string, explicitStage string) string {
	exp := strings.ToLower(strings.TrimSpace(explicitStage))
	exp = strings.ReplaceAll(exp, "_", " ")
	exp = strings.ReplaceAll(exp, "-", " ")
	switch exp {
	case "pending", "new", "under cutting", "ready to ship", "shipped", "delivered":
		return exp
	}
	switch strings.ToUpper(strings.TrimSpace(shipmentStatus)) {
	case "DELIVERED":
		return "delivered"
	case "DISPATCHED", "IN_TRANSIT", "OUT_FOR_DELIVERY":
		return "shipped"
	case "READY_FOR_DISPATCH":
		return "ready to ship"
	case "IN_PRODUCTION":
		return "under cutting"
	default:
		return "new"
	}
}

func trackingRecordToPublic(t OrderTrackingDTO) map[string]any {
	var provURL any
	if t.ProviderTrackingURL != "" {
		provURL = t.ProviderTrackingURL
	}
	var estDel any
	if t.EstimatedDelivery != "" {
		estDel = t.EstimatedDelivery
	}
	return map[string]any{
		"orderId":             t.OrderID,
		"orderno":             t.Orderno,
		"brand":               t.Brand,
		"brandLabel":          t.BrandLabel,
		"itemsSummary":        t.ItemsSummary,
		"itemname":            t.Itemname,
		"qty":                 t.Qty,
		"orderstatus":         t.Orderstatus,
		"dispatchdate":        t.Dispatchdate,
		"salesperson":         t.Salesperson,
		"courierName":         t.CourierName,
		"awbNo":               t.AwbNo,
		"providerCode":        t.ProviderCode,
		"providerName":        t.ProviderName,
		"awbNumber":           t.AwbNumber,
		"providerTrackingUrl": provURL,
		"publicTrackingUrl":   t.PublicTrackingURL,
		"shipmentStatus":      t.ShipmentStatus,
		"estimatedDelivery":   estDel,
		"updatedAt":           t.UpdatedAt,
	}
}

func (a *App) buildOrderTrackingDTO(
	id string, extOrderID *int64, orderID, lookupKey, rawBrand, custName, custPhone string, convID *string,
	itemsSum, qty, ordamt, paidamt, dueamt, salesperson, dispatchdate, orderstatus, msgstatus string,
	providerCode, providerName, awbNumber, providerURL, shipmentStatus, notes string,
	lookupsCount int64, lastLookedUpAt *string, createdBy, createdAt, updatedAt string,
) OrderTrackingDTO {
	brand := "CLASSIC_CONCEPTS"
	brandLabel := "Classic Concepts"
	if rawBrand == "CLASSIC_EDGE_53" {
		brand = "CLASSIC_EDGE_53"
		brandLabel = "Classic Edge 53"
	}
	if lookupKey == "" {
		lookupKey = normalizeOrderLookupKey(orderID)
	}
	if providerName == "" {
		providerName = "Workshop Fulfillment"
	}
	if providerCode == "" {
		if awbNumber != "" {
			providerCode = "DELHIVERY"
		} else {
			providerCode = "WORKSHOP"
		}
	}
	if shipmentStatus == "" {
		shipmentStatus = "ORDER_CONFIRMED"
	}
	if msgstatus == "" {
		msgstatus = "pending"
	}
	if qty == "" {
		qty = "1"
	}
	if ordamt == "" {
		ordamt = "0"
	}
	if paidamt == "" {
		paidamt = "0"
	}
	if dueamt == "" {
		dueamt = "0"
	}
	if createdBy == "" {
		createdBy = "System"
	}
	stage := mapShipmentToOrderStage(shipmentStatus, orderstatus)
	origin := a.Cfg.TrackingPublicOrigin
	if origin == "" {
		origin = "https://track.ccapl.cc"
	}
	return OrderTrackingDTO{
		ID:                  id,
		ExternalOrderID:     extOrderID,
		OrderID:             orderID,
		Orderno:             orderID,
		LookupKey:           lookupKey,
		Brand:               brand,
		BrandLabel:          brandLabel,
		CustomerName:        custName,
		Custname:            custName,
		CustomerPhone:       custPhone,
		Custmobile:          custPhone,
		ConversationID:      convID,
		ItemsSummary:        itemsSum,
		Itemname:            itemsSum,
		Qty:                 qty,
		Ordamt:              ordamt,
		Paidamt:             paidamt,
		Dueamt:              dueamt,
		Salesperson:         salesperson,
		Dispatchdate:        dispatchdate,
		Orderstatus:         stage,
		Msgstatus:           msgstatus,
		CourierName:         providerName,
		AwbNo:               awbNumber,
		ProviderCode:        providerCode,
		ProviderName:        providerName,
		AwbNumber:           awbNumber,
		ProviderTrackingURL: providerURL,
		PublicTrackingURL:   origin + "/" + url.PathEscape(orderID),
		ShipmentStatus:      shipmentStatus,
		EstimatedDelivery:   dispatchdate,
		Notes:               notes,
		LookupsCount:        lookupsCount,
		LastLookedUpAt:      lastLookedUpAt,
		CreatedByName:       createdBy,
		CreatedAt:           createdAt,
		UpdatedAt:           updatedAt,
	}
}

func (a *App) handleTracking(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		a.proxyToNext(w, r)
		return
	}
	user := a.currentUser(r.Context(), r, false)
	if user == nil || !auth.HasPermission(user.Role, "crm:view_customer_360", user.Status) {
		writeJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Forbidden"})
		return
	}

	origin := a.Cfg.TrackingPublicOrigin
	if origin == "" {
		origin = "https://track.ccapl.cc"
	}
	if a.Pool == nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":             true,
			"trackingOrigin": origin,
			"providers":      shippingProviders,
			"trackings":      []OrderTrackingDTO{},
		})
		return
	}

	brandFilter := strings.TrimSpace(r.URL.Query().Get("brand"))
	custPhoneFilter := strings.TrimSpace(r.URL.Query().Get("customerPhone"))
	queryFilter := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q")))

	where := make([]string, 0, 3)
	args := make([]any, 0, 5)
	argIdx := 1

	if brandFilter != "" && brandFilter != "ALL" {
		where = append(where, fmt.Sprintf("t.brand = $%d", argIdx))
		args = append(args, brandFilter)
		argIdx++
	}
	if custPhoneFilter != "" {
		where = append(where, fmt.Sprintf("(t.customer_phone = $%d OR o.custmobile = $%d OR o.customer_phone = $%d)", argIdx, argIdx+1, argIdx+2))
		args = append(args, custPhoneFilter, custPhoneFilter, custPhoneFilter)
		argIdx += 3
	}
	if queryFilter != "" {
		like := "%" + queryFilter + "%"
		where = append(where, fmt.Sprintf(`(
			LOWER(COALESCE(t.order_id, '')) LIKE $%d OR
			LOWER(COALESCE(o.orderno, '')) LIKE $%d OR
			LOWER(COALESCE(o.custname, t.customer_name, '')) LIKE $%d OR
			LOWER(COALESCE(o.custmobile, t.customer_phone, '')) LIKE $%d OR
			LOWER(COALESCE(NULLIF(o.awb_no, ''), t.awb_number, '')) LIKE $%d OR
			LOWER(COALESCE(NULLIF(o.courier_name, ''), t.provider_name, '')) LIKE $%d OR
			LOWER(COALESCE(NULLIF(o.itemname, ''), t.items_summary, '')) LIKE $%d OR
			LOWER(COALESCE(o.salesperson, t.salesperson, '')) LIKE $%d
		)`, argIdx, argIdx, argIdx, argIdx, argIdx, argIdx, argIdx, argIdx))
		args = append(args, like)
		argIdx++
	}

	whereSQL := ""
	if len(where) > 0 {
		whereSQL = "WHERE " + strings.Join(where, " AND ")
	}

	sqlQuery := fmt.Sprintf(`
		SELECT t.id,
		       COALESCE(o.external_order_id, t.external_order_id) AS external_order_id,
		       COALESCE(NULLIF(o.orderno, ''), t.order_id) AS orderno,
		       t.lookup_key,
		       t.brand,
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
		       COALESCE(t.provider_code, '') AS provider_code,
		       COALESCE(NULLIF(o.courier_name, ''), t.provider_name, '') AS courier_name,
		       COALESCE(NULLIF(o.awb_no, ''), t.awb_number, '') AS awb_no,
		       COALESCE(t.provider_tracking_url, '') AS provider_tracking_url,
		       COALESCE(t.shipment_status, 'ORDER_CONFIRMED') AS shipment_status,
		       COALESCE(t.notes, '') AS notes,
		       COALESCE(t.lookups_count, 0) AS lookups_count,
		       t.last_looked_up_at,
		       COALESCE(t.created_by_name, 'System') AS created_by_name,
		       COALESCE(t.created_at, '') AS created_at,
		       COALESCE(t.updated_at, '') AS updated_at
		FROM crm_orders.order_trackings t
		LEFT JOIN crm_orders.customer_orders o
		  ON LOWER(t.order_id) = LOWER(COALESCE(NULLIF(o.orderno, ''), o.order_number))
		%s
		ORDER BY t.updated_at DESC
		LIMIT 300
	`, whereSQL)

	rows, err := a.Pool.Query(r.Context(), sqlQuery, args...)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to load tracking records."})
		return
	}
	defer rows.Close()

	trackings := make([]OrderTrackingDTO, 0)
	for rows.Next() {
		var (
			id, orderID, lookupKey, rawBrand, custName, custPhone                     string
			itemsSum, qty, ordamt, paidamt, dueamt, salesperson, dispatchdate         string
			orderstatus, msgstatus, provCode, provName, awbNo, provURL, shipSt, notes string
			createdBy, createdAt, updatedAt                                           string
			extOrderID                                                                *int64
			convID, lastLookedUpAt                                                    *string
			lookupsCount                                                              int64
		)
		if rows.Scan(
			&id, &extOrderID, &orderID, &lookupKey, &rawBrand, &custName, &custPhone, &convID,
			&itemsSum, &qty, &ordamt, &paidamt, &dueamt, &salesperson, &dispatchdate, &orderstatus, &msgstatus,
			&provCode, &provName, &awbNo, &provURL, &shipSt, &notes, &lookupsCount, &lastLookedUpAt,
			&createdBy, &createdAt, &updatedAt,
		) == nil {
			trackings = append(trackings, a.buildOrderTrackingDTO(
				id, extOrderID, orderID, lookupKey, rawBrand, custName, custPhone, convID,
				itemsSum, qty, ordamt, paidamt, dueamt, salesperson, dispatchdate, orderstatus, msgstatus,
				provCode, provName, awbNo, provURL, shipSt, notes, lookupsCount, lastLookedUpAt,
				createdBy, createdAt, updatedAt,
			))
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":             true,
		"trackingOrigin": origin,
		"providers":      shippingProviders,
		"trackings":      trackings,
	})
}

func (a *App) lookupOrderTrackingLocalPG(r *http.Request, decoded string) *OrderTrackingDTO {
	if a.Pool == nil {
		return nil
	}
	lookupKey := normalizeOrderLookupKey(decoded)
	alnumKey := stripOrderAlnum(decoded)
	if lookupKey == "" && alnumKey == "" {
		return nil
	}

	scanRow := func(scan func(dest ...any) error) (*OrderTrackingDTO, bool) {
		var (
			id, orderID, lk, rawBrand, custName, custPhone                            string
			itemsSum, qty, ordamt, paidamt, dueamt, salesperson, dispatchdate         string
			orderstatus, msgstatus, provCode, provName, awbNo, provURL, shipSt, notes string
			createdBy, createdAt, updatedAt                                           string
			extOrderID                                                                *int64
			convID, lastLookedUpAt                                                    *string
			lookupsCount                                                              int64
		)
		err := scan(
			&id, &extOrderID, &orderID, &lk, &rawBrand, &custName, &custPhone, &convID,
			&itemsSum, &qty, &ordamt, &paidamt, &dueamt, &salesperson, &dispatchdate, &orderstatus, &msgstatus,
			&provCode, &provName, &awbNo, &provURL, &shipSt, &notes, &lookupsCount, &lastLookedUpAt,
			&createdBy, &createdAt, &updatedAt,
		)
		if err != nil {
			return nil, false
		}
		dto := a.buildOrderTrackingDTO(
			id, extOrderID, orderID, lk, rawBrand, custName, custPhone, convID,
			itemsSum, qty, ordamt, paidamt, dueamt, salesperson, dispatchdate, orderstatus, msgstatus,
			provCode, provName, awbNo, provURL, shipSt, notes, lookupsCount, lastLookedUpAt,
			createdBy, createdAt, updatedAt,
		)
		return &dto, true
	}

	var found *OrderTrackingDTO
	row := a.Pool.QueryRow(r.Context(), `
		SELECT id, external_order_id, order_id, lookup_key, brand,
		       COALESCE(customer_name, ''), COALESCE(customer_phone, ''), conversation_id,
		       COALESCE(items_summary, ''), COALESCE(qty, '1'), COALESCE(ordamt, '0'),
		       COALESCE(paidamt, '0'), COALESCE(dueamt, '0'), COALESCE(salesperson, ''),
		       COALESCE(NULLIF(dispatchdate, ''), estimated_delivery, ''), COALESCE(orderstatus, ''),
		       COALESCE(msgstatus, 'pending'), COALESCE(provider_code, ''), COALESCE(provider_name, ''),
		       COALESCE(awb_number, ''), COALESCE(provider_tracking_url, ''),
		       COALESCE(shipment_status, 'ORDER_CONFIRMED'), COALESCE(notes, ''),
		       COALESCE(lookups_count, 0), last_looked_up_at,
		       COALESCE(created_by_name, 'System'), COALESCE(created_at, ''), COALESCE(updated_at, '')
		FROM crm_orders.order_trackings
		WHERE lookup_key = $1 OR LOWER(COALESCE(awb_number, '')) = $2
		LIMIT 1
	`, lookupKey, strings.ToLower(decoded))
	if dto, ok := scanRow(row.Scan); ok {
		found = dto
	}

	if found == nil && len(alnumKey) >= 4 {
		rows, err := a.Pool.Query(r.Context(), `
			SELECT id, external_order_id, order_id, lookup_key, brand,
			       COALESCE(customer_name, ''), COALESCE(customer_phone, ''), conversation_id,
			       COALESCE(items_summary, ''), COALESCE(qty, '1'), COALESCE(ordamt, '0'),
			       COALESCE(paidamt, '0'), COALESCE(dueamt, '0'), COALESCE(salesperson, ''),
			       COALESCE(NULLIF(dispatchdate, ''), estimated_delivery, ''), COALESCE(orderstatus, ''),
			       COALESCE(msgstatus, 'pending'), COALESCE(provider_code, ''), COALESCE(provider_name, ''),
			       COALESCE(awb_number, ''), COALESCE(provider_tracking_url, ''),
			       COALESCE(shipment_status, 'ORDER_CONFIRMED'), COALESCE(notes, ''),
			       COALESCE(lookups_count, 0), last_looked_up_at,
			       COALESCE(created_by_name, 'System'), COALESCE(created_at, ''), COALESCE(updated_at, '')
			FROM crm_orders.order_trackings
			ORDER BY updated_at DESC
			LIMIT 500
		`)
		if err == nil {
			defer rows.Close()
			for rows.Next() {
				if dto, ok := scanRow(rows.Scan); ok {
					rAlnum := stripOrderAlnum(dto.OrderID)
					rAwb := stripOrderAlnum(dto.AwbNumber)
					if rAlnum == alnumKey ||
						"cc"+rAlnum == alnumKey ||
						"ce53"+rAlnum == alnumKey ||
						rAlnum == "cc"+alnumKey ||
						rAlnum == "ce53"+alnumKey ||
						(len(rAwb) >= 5 && rAwb == alnumKey) {
						found = dto
						break
					}
				}
			}
		}
	}

	if found == nil {
		return nil
	}

	nowISO := time.Now().UTC().Format(time.RFC3339Nano)
	_, _ = a.Pool.Exec(r.Context(), `
		UPDATE crm_orders.order_trackings
		SET lookups_count = lookups_count + 1, last_looked_up_at = $1
		WHERE id = $2
	`, nowISO, found.ID)
	found.LookupsCount++
	found.LastLookedUpAt = &nowISO
	return found
}

func (a *App) handleTrackingLookup(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		a.proxyToNext(w, r)
		return
	}

	ip := ratelimit.ExtractClientIP(r)
	if allowed, retryAfter := a.Limiter.Allow("tracking-lookup", ip, 120, time.Minute); !allowed {
		writeJSONWithHeaders(w, http.StatusTooManyRequests, map[string]string{
			"Retry-After": fmt.Sprintf("%d", retryAfter),
		}, map[string]any{
			"ok":    false,
			"error": fmt.Sprintf("Too many requests. Please wait %ds.", retryAfter),
		})
		return
	}

	var orderInput string
	var shouldRedirect bool
	var rawBody []byte

	if r.Method == http.MethodGet {
		q := r.URL.Query()
		orderInput = strings.TrimSpace(q.Get("orderId"))
		if orderInput == "" {
			orderInput = strings.TrimSpace(q.Get("order"))
		}
		shouldRedirect = q.Get("redirect") == "1"
	} else {
		rawBody, _ = readLimitedBody(r, 32*1024)
		var body struct {
			OrderID string `json:"orderId"`
			Order   string `json:"order"`
		}
		_ = json.Unmarshal(rawBody, &body)
		orderInput = strings.TrimSpace(body.OrderID)
		if orderInput == "" {
			orderInput = strings.TrimSpace(body.Order)
		}
	}

	if orderInput == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Please enter your Classic Concepts or Classic Edge 53 Order ID.",
		})
		return
	}

	decoded := orderInput
	if d, err := url.QueryUnescape(orderInput); err == nil && strings.TrimSpace(d) != "" {
		decoded = strings.TrimSpace(d)
	}

	tracking := a.lookupOrderTrackingLocalPG(r, decoded)
	if tracking != nil {
		if r.Method == http.MethodGet && shouldRedirect && tracking.ProviderTrackingURL != "" {
			http.Redirect(w, r, tracking.ProviderTrackingURL, http.StatusTemporaryRedirect)
			return
		}
		lowerURL := strings.ToLower(tracking.ProviderTrackingURL)
		hasRedirect := strings.HasPrefix(lowerURL, "http://") || strings.HasPrefix(lowerURL, "https://")
		action := "STATUS_ONLY"
		var redirectURL any
		if hasRedirect {
			action = "REDIRECT"
			redirectURL = tracking.ProviderTrackingURL
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":          true,
			"found":       true,
			"action":      action,
			"redirectUrl": redirectURL,
			"tracking":    trackingRecordToPublic(*tracking),
		})
		return
	}

	// Miss in local order_trackings -> fallback seamlessly to Next.js so website bridge
	// & customer_orders auto-backfill execute cleanly.
	if a.NextProxy != nil {
		if r.Method == http.MethodPost {
			r.Body = io.NopCloser(bytes.NewReader(rawBody))
			r.ContentLength = int64(len(rawBody))
		}
		a.proxyToNext(w, r)
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":          true,
		"found":       false,
		"action":      "NOT_FOUND",
		"redirectUrl": nil,
		"tracking":    nil,
	})
}
