package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/sync/errgroup"
	"golang.org/x/sync/singleflight"

	"ccwhatsapp-web/internal/ratelimit"
	"ccwhatsapp-web/internal/runtime"
)

var (
	trackingMissMu       sync.RWMutex
	trackingMissCache    = make(map[string]time.Time)
	trackingBridgeCoolMu sync.Mutex
	trackingBridgeCool   = make(map[string]time.Time)
	trackingLookupSF     singleflight.Group
)

const (
	trackingMissTTL          = 10 * time.Second
	trackingBridgeCooldown   = 15 * time.Second
)

func invalidateTrackingMissCache() {
	trackingMissMu.Lock()
	clear(trackingMissCache)
	trackingMissMu.Unlock()
	trackingBridgeCoolMu.Lock()
	clear(trackingBridgeCool)
	trackingBridgeCoolMu.Unlock()
}

var (
	reLookupNonAlnumDash = regexp.MustCompile(`[^a-z0-9]+`)
	reNonAlnumOnly       = regexp.MustCompile(`[^a-z0-9]`)
	reSanitizeOrderDisp  = regexp.MustCompile(`[^A-Za-z0-9_-]+`)
	reEdgeOrderHint      = regexp.MustCompile(`^(?:CE53|CE-|YN-)|CLASSIC\s*EDGE|POLISHER|BENDER|MACHINE`)
)

type trackingRecord struct {
	ID                  string
	OrderID             string
	LookupKey           string
	Brand               string
	BrandLabel          string
	CustomerName        string
	CustomerPhone       string
	ItemsSummary        string
	Qty                 string
	Ordamt              string
	Paidamt             string
	Dueamt              string
	Salesperson         string
	Dispatchdate        string
	Orderstatus         string
	CourierName         string
	AwbNo               string
	ProviderCode        string
	ProviderName        string
	AwbNumber           string
	ProviderTrackingURL string
	PublicTrackingURL   string
	ShipmentStatus      string
	EstimatedDelivery   string
	UpdatedAt           string
}

type shippingProviderDef struct {
	code        string
	name        string
	urlTemplate string
}

var trackingShippingProviders = []shippingProviderDef{
	{code: "DELHIVERY", name: "Delhivery", urlTemplate: "https://www.delhivery.com/track/package/{awb}"},
	{code: "BLUEDART", name: "Blue Dart", urlTemplate: "https://www.bluedart.com/tracking?trackFor=0&trackNo={awb}"},
	{code: "SAFEEXPRESS", name: "Safexpress", urlTemplate: "https://www.safexpress.com/track?waybill={awb}"},
	{code: "DTDC", name: "DTDC", urlTemplate: "https://www.dtdc.in/trace.asp?strCnno={awb}"},
	{code: "VRL", name: "VRL Logistics", urlTemplate: "https://www.vrlgroup.in/track_consignment.aspx?lrno={awb}"},
	{code: "TCIEXPRESS", name: "TCI Express", urlTemplate: "https://www.tciexpress.in/trackingdocket.asp?docketno={awb}"},
	{code: "GATI", name: "Gati KWE", urlTemplate: "https://www.gati.com/track-by-docket/?dktno={awb}"},
	{code: "TRACKON", name: "Trackon", urlTemplate: "https://trackon.in/Tracking/TrackConsignment?awb={awb}"},
	{code: "SHIPROCKET", name: "Shiprocket", urlTemplate: "https://shiprocket.co/tracking/{awb}"},
	{code: "DHL", name: "DHL Express", urlTemplate: "https://www.dhl.com/in-en/home/tracking.html?tracking-id={awb}"},
	{code: "FEDEX", name: "FedEx", urlTemplate: "https://www.fedex.com/fedextrack/?trknbr={awb}"},
	{code: "INDIAPOST", name: "India Post", urlTemplate: "https://www.indiapost.gov.in/_layouts/15/dop.portal.tracking/trackconsignment.aspx"},
	{code: "PORTER", name: "Porter / Local Tempo", urlTemplate: ""},
	{code: "CUSTOM", name: "Other Courier / Direct Link", urlTemplate: ""},
}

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

func sanitizeOrderDisplayID(raw string) string {
	s := strings.TrimSpace(raw)
	s = strings.TrimLeft(s, "#")
	s = strings.ReplaceAll(s, " ", "-")
	return reSanitizeOrderDisp.ReplaceAllString(s, "")
}

func inferOrderBrand(orderID, explicitBrand, itemsHint string) string {
	if explicitBrand == "CLASSIC_EDGE_53" {
		return "CLASSIC_EDGE_53"
	}
	if explicitBrand == "CLASSIC_CONCEPTS" {
		return "CLASSIC_CONCEPTS"
	}
	if reEdgeOrderHint.MatchString(strings.ToUpper(orderID + " " + itemsHint)) {
		return "CLASSIC_EDGE_53"
	}
	return "CLASSIC_CONCEPTS"
}

func mapShipmentToOrderStage(shipmentStatus, explicitStage string) string {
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

func mapBridgeStatusToShipment(raw string) string {
	u := strings.ToUpper(strings.TrimSpace(raw))
	switch {
	case strings.Contains(u, "DELIVER") || strings.Contains(u, "COMPLETE"):
		return "DELIVERED"
	case strings.Contains(u, "OUT_FOR_DELIVERY"):
		return "OUT_FOR_DELIVERY"
	case strings.Contains(u, "IN_TRANSIT"):
		return "IN_TRANSIT"
	case strings.Contains(u, "DISPATCH") || strings.Contains(u, "SHIP"):
		return "DISPATCHED"
	case strings.Contains(u, "READY"):
		return "READY_FOR_DISPATCH"
	case strings.Contains(u, "PROCESS") || strings.Contains(u, "PRODUCTION") || strings.Contains(u, "PAID"):
		return "IN_PRODUCTION"
	default:
		return "ORDER_CONFIRMED"
	}
}

func buildProviderTracking(providerCode, awbNumber, explicitURL string) (string, string, string) {
	code := strings.ToUpper(strings.TrimSpace(providerCode))
	if code == "" {
		code = "DELHIVERY"
	}
	if code == "WORKSHOP" {
		return "WORKSHOP", "Workshop Fulfillment", ""
	}
	var matched *shippingProviderDef
	for i := range trackingShippingProviders {
		if trackingShippingProviders[i].code == code {
			matched = &trackingShippingProviders[i]
			break
		}
	}
	name := code
	if matched != nil {
		name = matched.name
	} else if code == "CUSTOM" {
		name = "Courier Partner"
	}
	cleanCustom := strings.TrimSpace(explicitURL)
	if strings.HasPrefix(strings.ToLower(cleanCustom), "http://") || strings.HasPrefix(strings.ToLower(cleanCustom), "https://") {
		outCode := "CUSTOM"
		if matched != nil {
			outCode = matched.code
		}
		return outCode, name, cleanCustom
	}
	cleanAwb := strings.TrimSpace(awbNumber)
	if matched != nil && matched.urlTemplate != "" {
		if cleanAwb == "" && strings.Contains(matched.urlTemplate, "{awb}") {
			return matched.code, matched.name, ""
		}
		return matched.code, matched.name, strings.ReplaceAll(matched.urlTemplate, "{awb}", url.QueryEscape(cleanAwb))
	}
	outCode := "CUSTOM"
	if matched != nil {
		outCode = matched.code
	}
	return outCode, name, ""
}

func publicOrigin(a *runtime.App) string {
	if a.Cfg != nil && a.Cfg.TrackingPublicOrigin != "" {
		return a.Cfg.TrackingPublicOrigin
	}
	return "https://track.ccapl.cc"
}

func scanTrackingRow(a *runtime.App, scanFn func(dest ...any) error) (trackingRecord, error) {
	var (
		id, orderID, lookupKey, brand, custName, custPhone   string
		items, qty, ordamt, paidamt, dueamt, salesperson     string
		dispatchdate, orderstatus, pCode, pName, awbNumber   string
		providerURL, shipStatus, estDelivery, updatedAt      string
	)
	err := scanFn(
		&id, &orderID, &lookupKey, &brand, &custName, &custPhone,
		&items, &qty, &ordamt, &paidamt, &dueamt, &salesperson,
		&dispatchdate, &orderstatus, &pCode, &pName, &awbNumber,
		&providerURL, &shipStatus, &estDelivery, &updatedAt,
	)
	if err != nil {
		return trackingRecord{}, err
	}
	if brand != "CLASSIC_EDGE_53" {
		brand = "CLASSIC_CONCEPTS"
	}
	brandLabel := "Classic Concepts"
	if brand == "CLASSIC_EDGE_53" {
		brandLabel = "Classic Edge 53"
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
	disp := firstNonEmptyStr(dispatchdate, estDelivery)
	stage := mapShipmentToOrderStage(shipStatus, orderstatus)
	provName := firstNonEmptyStr(pName, "Workshop Fulfillment")
	provCode := pCode
	if provCode == "" {
		if awbNumber != "" {
			provCode = "DELHIVERY"
		} else {
			provCode = "WORKSHOP"
		}
	}
	return trackingRecord{
		ID:                  id,
		OrderID:             orderID,
		LookupKey:           lookupKey,
		Brand:               brand,
		BrandLabel:          brandLabel,
		CustomerName:        custName,
		CustomerPhone:       custPhone,
		ItemsSummary:        items,
		Qty:                 qty,
		Ordamt:              ordamt,
		Paidamt:             paidamt,
		Dueamt:              dueamt,
		Salesperson:         salesperson,
		Dispatchdate:        disp,
		Orderstatus:         stage,
		CourierName:         provName,
		AwbNo:               awbNumber,
		ProviderCode:        provCode,
		ProviderName:        provName,
		AwbNumber:           awbNumber,
		ProviderTrackingURL: providerURL,
		PublicTrackingURL:   publicOrigin(a) + "/" + url.PathEscape(orderID),
		ShipmentStatus:      shipStatus,
		EstimatedDelivery:   disp,
		UpdatedAt:           updatedAt,
	}, nil
}

const orderTrackingSelectCols = `
	id, order_id, lookup_key, brand, COALESCE(customer_name, ''), COALESCE(customer_phone, ''),
	COALESCE(items_summary, ''), COALESCE(qty, '1'), COALESCE(ordamt, '0'), COALESCE(paidamt, '0'), COALESCE(dueamt, '0'), COALESCE(salesperson, ''),
	COALESCE(dispatchdate, ''), COALESCE(orderstatus, ''), COALESCE(provider_code, 'DELHIVERY'), COALESCE(provider_name, 'Workshop Fulfillment'), COALESCE(awb_number, ''),
	COALESCE(provider_tracking_url, ''), COALESCE(shipment_status, 'ORDER_CONFIRMED'), COALESCE(estimated_delivery, ''), updated_at
`

func upsertOrderTrackingPG(
	ctx context.Context,
	a *runtime.App,
	orderID string,
	extID *int64,
	brand string,
	custName, custPhone, items, qty, ordamt, paidamt, dueamt, salesperson, dispatchdate, orderstatus, msgstatus string,
	pCode, pName, awbNo, explicitProviderURL, shipStatus, createdBy string,
) (trackingRecord, bool) {
	cleanID := sanitizeOrderDisplayID(orderID)
	lookupKey := normalizeOrderLookupKey(cleanID)
	if cleanID == "" || lookupKey == "" || a.Pool == nil {
		return trackingRecord{}, false
	}
	outCode, outName, outURL := buildProviderTracking(pCode, awbNo, explicitProviderURL)
	if pName != "" && (outCode == "WORKSHOP" || outCode == "CUSTOM") {
		outName = pName
	}
	stage := mapShipmentToOrderStage(shipStatus, orderstatus)
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)
	recID := randomHexID("trk_", 6)
	_, err := a.Pool.Exec(ctx, `
		INSERT INTO crm_orders.order_trackings (
			id, external_order_id, order_id, lookup_key, brand, customer_name, customer_phone,
			items_summary, qty, ordamt, paidamt, dueamt, salesperson, dispatchdate, orderstatus, msgstatus,
			provider_code, provider_name, awb_number, provider_tracking_url, shipment_status, estimated_delivery,
			created_by_name, created_at, updated_at
		) VALUES (
			$1, $2, $3, $4, $5, $6, $7,
			$8, $9, $10, $11, $12, $13, $14, $15, $16,
			$17, $18, $19, $20, $21, $22,
			$23, $24, $25
		)
		ON CONFLICT (lookup_key) DO UPDATE SET
			external_order_id = COALESCE(EXCLUDED.external_order_id, crm_orders.order_trackings.external_order_id),
			brand = EXCLUDED.brand,
			customer_name = COALESCE(NULLIF(EXCLUDED.customer_name, ''), crm_orders.order_trackings.customer_name),
			customer_phone = COALESCE(NULLIF(EXCLUDED.customer_phone, ''), crm_orders.order_trackings.customer_phone),
			items_summary = COALESCE(NULLIF(EXCLUDED.items_summary, ''), crm_orders.order_trackings.items_summary),
			qty = COALESCE(NULLIF(EXCLUDED.qty, ''), crm_orders.order_trackings.qty),
			ordamt = COALESCE(NULLIF(EXCLUDED.ordamt, ''), crm_orders.order_trackings.ordamt),
			paidamt = COALESCE(NULLIF(EXCLUDED.paidamt, ''), crm_orders.order_trackings.paidamt),
			dueamt = COALESCE(NULLIF(EXCLUDED.dueamt, ''), crm_orders.order_trackings.dueamt),
			salesperson = COALESCE(NULLIF(EXCLUDED.salesperson, ''), crm_orders.order_trackings.salesperson),
			dispatchdate = COALESCE(NULLIF(EXCLUDED.dispatchdate, ''), crm_orders.order_trackings.dispatchdate),
			orderstatus = COALESCE(NULLIF(EXCLUDED.orderstatus, ''), crm_orders.order_trackings.orderstatus),
			msgstatus = COALESCE(NULLIF(EXCLUDED.msgstatus, ''), crm_orders.order_trackings.msgstatus),
			provider_code = EXCLUDED.provider_code,
			provider_name = EXCLUDED.provider_name,
			awb_number = COALESCE(NULLIF(EXCLUDED.awb_number, ''), crm_orders.order_trackings.awb_number),
			provider_tracking_url = COALESCE(NULLIF(EXCLUDED.provider_tracking_url, ''), crm_orders.order_trackings.provider_tracking_url),
			shipment_status = EXCLUDED.shipment_status,
			estimated_delivery = COALESCE(NULLIF(EXCLUDED.estimated_delivery, ''), crm_orders.order_trackings.estimated_delivery),
			updated_at = EXCLUDED.updated_at
	`, recID, extID, cleanID, lookupKey, brand, custName, custPhone,
		items, qty, ordamt, paidamt, dueamt, salesperson, dispatchdate, stage, msgstatus,
		outCode, outName, awbNo, outURL, shipStatus, dispatchdate,
		createdBy, nowISO, nowISO)
	if err != nil {
		return trackingRecord{}, false
	}
	row := a.Pool.QueryRow(ctx, `SELECT `+orderTrackingSelectCols+` FROM crm_orders.order_trackings WHERE lookup_key = $1 LIMIT 1`, lookupKey)
	rec, err := scanTrackingRow(a, row.Scan)
	if err != nil {
		return trackingRecord{}, false
	}
	invalidateTrackingMissCache()
	return rec, true
}

func fetchBridgeOrderPG(ctx context.Context, a *runtime.App, orderInput string) (trackingRecord, bool) {
	if a.Cfg == nil {
		return trackingRecord{}, false
	}
	endpoints := []struct {
		url   string
		brand string
	}{
		{url: a.Cfg.ClassicConceptsInternalURL, brand: "CLASSIC_CONCEPTS"},
		{url: a.Cfg.ClassicEdgeInternalURL, brand: "CLASSIC_EDGE_53"},
	}

	results := make([]trackingRecord, len(endpoints))
	hasRes := make([]bool, len(endpoints))
	g, gCtx := errgroup.WithContext(ctx)

	for idx, ep := range endpoints {
		i, e := idx, ep
		if e.url == "" {
			continue
		}
		g.Go(func() error {
			trackingBridgeCoolMu.Lock()
			coolUntil, cooling := trackingBridgeCool[e.url]
			trackingBridgeCoolMu.Unlock()
			if cooling && time.Now().Before(coolUntil) {
				return nil
			}
			reqURL := e.url + "/api/internal/bridge?action=orders&orderId=" + url.QueryEscape(orderInput)
			reqCtx, cancel := context.WithTimeout(gCtx, 1200*time.Millisecond)
			defer cancel()
			req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, reqURL, nil)
			if err != nil {
				return nil
			}
			req.Header.Set("x-cc-bridge-key", a.Cfg.EcosystemBridgeKey)
			client := sharedHTTPClient(1200 * time.Millisecond)
			resp, err := client.Do(req)
			if err != nil {
				trackingBridgeCoolMu.Lock()
				trackingBridgeCool[e.url] = time.Now().Add(trackingBridgeCooldown)
				trackingBridgeCoolMu.Unlock()
				return nil
			}
			defer resp.Body.Close()
			if resp.StatusCode < 200 || resp.StatusCode >= 300 {
				if resp.StatusCode == http.StatusUnauthorized || resp.StatusCode == http.StatusForbidden || resp.StatusCode >= 500 {
					trackingBridgeCoolMu.Lock()
					trackingBridgeCool[e.url] = time.Now().Add(trackingBridgeCooldown)
					trackingBridgeCoolMu.Unlock()
				}
				return nil
			}
			trackingBridgeCoolMu.Lock()
			delete(trackingBridgeCool, e.url)
			trackingBridgeCoolMu.Unlock()
			var body struct {
				Orders []struct {
					OrderNumber   string `json:"orderNumber"`
					OrderID       string `json:"orderId"`
					ID            string `json:"id"`
					Brand         string `json:"brand"`
					CustomerName  string `json:"customerName"`
					Name          string `json:"name"`
					CustomerPhone string `json:"customerPhone"`
					Phone         string `json:"phone"`
					ItemsSummary  string `json:"itemsSummary"`
					ProviderCode  string `json:"providerCode"`
					ProviderName  string `json:"providerName"`
					AwbNumber     string `json:"awbNumber"`
					TrackingURL   string `json:"trackingUrl"`
					ShipmentSt    string `json:"shipmentStatus"`
					Status        string `json:"status"`
					EstDelivery   string `json:"estimatedDelivery"`
				} `json:"orders"`
			}
			if json.NewDecoder(io.LimitReader(resp.Body, 2<<20)).Decode(&body) != nil || len(body.Orders) == 0 {
				return nil
			}
			o := body.Orders[0]
			dispID := sanitizeOrderDisplayID(firstNonEmptyStr(o.OrderNumber, o.OrderID, o.ID))
			if dispID == "" {
				return nil
			}
			br := e.brand
			if o.Brand == "CLASSIC_EDGE_53" || o.Brand == "CLASSIC_CONCEPTS" {
				br = o.Brand
			}
			pCode := firstNonEmptyStr(o.ProviderCode, "WORKSHOP")
			defaultProvName := "Classic Concepts Dispatch"
			if br == "CLASSIC_EDGE_53" {
				defaultProvName = "Classic Edge 53 Dispatch"
			}
			pName := firstNonEmptyStr(o.ProviderName, defaultProvName)
			ship := mapBridgeStatusToShipment(firstNonEmptyStr(o.ShipmentSt, o.Status, "ORDER_CONFIRMED"))
			rec, ok := upsertOrderTrackingPG(
				gCtx, a, dispID, nil, br,
				firstNonEmptyStr(o.CustomerName, o.Name),
				firstNonEmptyStr(o.CustomerPhone, o.Phone),
				firstNonEmptyStr(o.ItemsSummary, "Website Order"),
				"1", "0", "0", "0", "", o.EstDelivery, "", "pending",
				pCode, pName, o.AwbNumber, o.TrackingURL, ship, "Website Bridge",
			)
			if ok {
				results[i] = rec
				hasRes[i] = true
			}
			return nil
		})
	}
	_ = g.Wait()
	for i := range results {
		if hasRes[i] {
			return results[i], true
		}
	}
	return trackingRecord{}, false
}

func lookupOrderTrackingPG(ctx context.Context, a *runtime.App, orderInput, preferredBrand string) (trackingRecord, bool) {
	if a.Pool == nil {
		return trackingRecord{}, false
	}
	decoded := strings.TrimSpace(orderInput)
	if u, err := url.QueryUnescape(decoded); err == nil {
		decoded = strings.TrimSpace(u)
	}
	lookupKey := normalizeOrderLookupKey(decoded)
	alnumKey := stripOrderAlnum(decoded)
	if lookupKey == "" && alnumKey == "" {
		return trackingRecord{}, false
	}

	missKey := fmt.Sprintf("%p:%s:%s", a.Pool, lookupKey, preferredBrand)
	trackingMissMu.RLock()
	if exp, ok := trackingMissCache[missKey]; ok && time.Now().Before(exp) {
		trackingMissMu.RUnlock()
		return trackingRecord{}, false
	}
	trackingMissMu.RUnlock()

	type sfLookupRes struct {
		rec   trackingRecord
		found bool
	}

	v, _, _ := trackingLookupSF.Do(missKey, func() (any, error) {
		trackingMissMu.RLock()
		if exp, ok := trackingMissCache[missKey]; ok && time.Now().Before(exp) {
			trackingMissMu.RUnlock()
			return sfLookupRes{}, nil
		}
		trackingMissMu.RUnlock()

		bgCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 6*time.Second)
		defer cancel()

		var (
			matched trackingRecord
			found   bool
		)

		row := a.Pool.QueryRow(bgCtx, `
			SELECT `+orderTrackingSelectCols+`
			FROM crm_orders.order_trackings
			WHERE lookup_key = $1 OR LOWER(awb_number) = LOWER($2)
			LIMIT 1
		`, lookupKey, decoded)
		if rec, err := scanTrackingRow(a, row.Scan); err == nil {
			matched = rec
			found = true
		}

		if !found && len(alnumKey) >= 4 {
			alnumVariants := []string{alnumKey, "cc" + alnumKey, "ce53" + alnumKey}
			if strings.HasPrefix(alnumKey, "cc") && len(alnumKey) > 2 {
				alnumVariants = append(alnumVariants, strings.TrimPrefix(alnumKey, "cc"))
			}
			if strings.HasPrefix(alnumKey, "ce53") && len(alnumKey) > 4 {
				alnumVariants = append(alnumVariants, strings.TrimPrefix(alnumKey, "ce53"))
			}
			alnumRow := a.Pool.QueryRow(bgCtx, `
				SELECT `+orderTrackingSelectCols+`
				FROM crm_orders.order_trackings
				WHERE REGEXP_REPLACE(LOWER(order_id), '[^a-z0-9]', '', 'g') = ANY($1)
				   OR ($2 != '' AND LENGTH($2) >= 5 AND REGEXP_REPLACE(LOWER(COALESCE(awb_number, '')), '[^a-z0-9]', '', 'g') = $2)
				ORDER BY updated_at DESC
				LIMIT 1
			`, alnumVariants, alnumKey)
			if rec, scanErr := scanTrackingRow(a, alnumRow.Scan); scanErr == nil {
				matched = rec
				found = true
			}
		}

		if found {
			nowISO := time.Now().UTC().Format(time.RFC3339Nano)
			_, _ = a.Pool.Exec(bgCtx, `
				UPDATE crm_orders.order_trackings
				SET lookups_count = lookups_count + 1,
				    last_looked_up_at = $1
				WHERE id = $2
			`, nowISO, matched.ID)
			return sfLookupRes{rec: matched, found: true}, nil
		}

		if bridgeRec, ok := fetchBridgeOrderPG(bgCtx, a, decoded); ok {
			return sfLookupRes{rec: bridgeRec, found: true}, nil
		}

		crmRows, err := a.Pool.Query(bgCtx, `
			SELECT o.id, o.external_order_id, o.order_number, COALESCE(NULLIF(TRIM(o.custname), ''), NULLIF(TRIM(c.name), ''), ''),
			       COALESCE(NULLIF(TRIM(o.custmobile), ''), NULLIF(TRIM(o.customer_phone), ''), ''), COALESCE(NULLIF(TRIM(o.itemname), ''), NULLIF(TRIM(o.items_summary), ''), ''),
			       COALESCE(NULLIF(TRIM(o.qty), ''), CAST(o.quantity AS TEXT), '1'), COALESCE(NULLIF(TRIM(o.ordamt), ''), CAST(o.total_amount_inr AS TEXT), '0'),
			       COALESCE(NULLIF(TRIM(o.paidamt), ''), '0'), COALESCE(NULLIF(TRIM(o.dueamt), ''), '0'), COALESCE(o.salesperson, ''),
			       COALESCE(o.dispatchdate, ''), COALESCE(NULLIF(TRIM(o.orderstatus), ''), NULLIF(TRIM(o.fulfillment_status), ''), 'IN_PRODUCTION'),
			       COALESCE(NULLIF(TRIM(o.msgstatus), ''), 'pending'), COALESCE(o.courier_name, ''), COALESCE(o.awb_no, ''),
			       COALESCE(o.invoice_url, '')
			FROM crm_orders.customer_orders o
			LEFT JOIN crm_orders.customers c ON c.id = o.customer_id
			WHERE LOWER(o.id) = LOWER($1)
			   OR LOWER(COALESCE(o.order_number, '')) = LOWER($1)
			   OR ($2 != '' AND REGEXP_REPLACE(LOWER(COALESCE(o.order_number, '')), '[^a-z0-9]', '', 'g') = $2)
			ORDER BY o.ordered_at DESC
			LIMIT 20
		`, decoded, alnumKey)
		if err == nil {
			defer crmRows.Close()
			for crmRows.Next() {
				var (
					oid, orderNum, custName, custMobile, itemsSummary, qty, ordamt, paidamt, dueamt string
					salesperson, dispatchdate, orderstatus, msgstatus, courierName, awbNo, invURL  string
					extID                                                                          *int64
				)
				if crmRows.Scan(
					&oid, &extID, &orderNum, &custName,
					&custMobile, &itemsSummary,
					&qty, &ordamt, &paidamt, &dueamt, &salesperson,
					&dispatchdate, &orderstatus, &msgstatus, &courierName, &awbNo, &invURL,
				) != nil {
					continue
				}
				if normalizeOrderLookupKey(orderNum) == lookupKey ||
					stripOrderAlnum(orderNum) == alnumKey ||
					strings.EqualFold(oid, decoded) {
					finalOrdNum := firstNonEmptyStr(orderNum, decoded)
					brand := inferOrderBrand(finalOrdNum, preferredBrand, itemsSummary)
					fStatus := strings.ToUpper(orderstatus)
					shipStatus := "ORDER_CONFIRMED"
					switch fStatus {
					case "DELIVERED":
						shipStatus = "DELIVERED"
					case "DISPATCHED", "SHIPPED":
						shipStatus = "DISPATCHED"
					case "READY_TO_SHIP", "READY TO SHIP":
						shipStatus = "READY_FOR_DISPATCH"
					case "IN_PRODUCTION", "UNDER_CUTTING", "UNDER CUTTING":
						shipStatus = "IN_PRODUCTION"
					}
					lowerURL := strings.ToLower(strings.TrimSpace(invURL))
					explicitURL := ""
					isExtProvURL := (strings.HasPrefix(lowerURL, "http://") || strings.HasPrefix(lowerURL, "https://")) &&
						!strings.Contains(lowerURL, "classicconcepts.in") &&
						!strings.Contains(lowerURL, "classicedge53.com")
					if isExtProvURL {
						explicitURL = strings.TrimSpace(invURL)
					}
					pCode := "WORKSHOP"
					if courierName != "" {
						pCode = "CUSTOM"
						trimmedCourier := strings.TrimSpace(courierName)
						for _, sp := range trackingShippingProviders {
							if strings.EqualFold(sp.code, trimmedCourier) || strings.EqualFold(sp.name, trimmedCourier) {
								pCode = sp.code
								break
							}
						}
					}
					defaultProv := "Workshop Fulfillment"
					if isExtProvURL {
						defaultProv = "Courier Partner"
					}
					pName := firstNonEmptyStr(courierName, defaultProv)
					createdBy := firstNonEmptyStr(salesperson, "CRM Sync")
					if upserted, ok := upsertOrderTrackingPG(
						bgCtx, a, finalOrdNum, extID, brand,
						custName, custMobile, itemsSummary, qty, ordamt, paidamt, dueamt,
						salesperson, dispatchdate, orderstatus, msgstatus,
						pCode, pName, awbNo, explicitURL, shipStatus, createdBy,
					); ok {
						return sfLookupRes{rec: upserted, found: true}, nil
					}
					break
				}
			}
		}

		trackingMissMu.Lock()
		if len(trackingMissCache) >= 1024 {
			clear(trackingMissCache)
		}
		trackingMissCache[missKey] = time.Now().Add(trackingMissTTL)
		trackingMissMu.Unlock()
		return sfLookupRes{}, nil
	})
	if res, ok := v.(sfLookupRes); ok {
		return res.rec, res.found
	}
	return trackingRecord{}, false
}

func toPublicTrackingMap(t trackingRecord) map[string]any {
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
		"orderno":             t.OrderID,
		"brand":               t.Brand,
		"brandLabel":          t.BrandLabel,
		"itemsSummary":        t.ItemsSummary,
		"itemname":            t.ItemsSummary,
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

func writeTrackingLookupResponse(w http.ResponseWriter, r *http.Request, a *runtime.App, orderID, brand string, shouldRedirect bool) {
	if orderID == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Please enter your Classic Concepts or Classic Edge 53 Order ID.",
		})
		return
	}

	rec, found := lookupOrderTrackingPG(r.Context(), a, orderID, brand)
	if shouldRedirect && found && rec.ProviderTrackingURL != "" {
		http.Redirect(w, r, rec.ProviderTrackingURL, http.StatusTemporaryRedirect)
		return
	}
	if !found {
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":          true,
			"found":       false,
			"action":      "NOT_FOUND",
			"redirectUrl": nil,
			"tracking":    nil,
		})
		return
	}

	lowerProvURL := strings.ToLower(rec.ProviderTrackingURL)
	hasRedirect := strings.HasPrefix(lowerProvURL, "http://") || strings.HasPrefix(lowerProvURL, "https://")
	action := "STATUS_ONLY"
	var redirectVal any
	if hasRedirect {
		action = "REDIRECT"
		redirectVal = rec.ProviderTrackingURL
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":          true,
		"found":       true,
		"action":      action,
		"redirectUrl": redirectVal,
		"tracking":    toPublicTrackingMap(rec),
	})
}

func HandleTrackingLookupGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ip := ratelimit.ExtractClientIP(r)
	if allowed, retryAfter := a.Limiter.Allow("tracking-lookup", ip, 120, time.Minute); !allowed {
		runtime.WriteJSONWithHeaders(w, http.StatusTooManyRequests, map[string]string{
			"Retry-After": strconv.Itoa(retryAfter),
		}, map[string]any{
			"ok":    false,
			"error": fmt.Sprintf("Too many lookup attempts. Please wait %d seconds and try again.", retryAfter),
		})
		return
	}
	q := r.URL.Query()
	orderID := firstNonEmptyStr(q.Get("orderId"), q.Get("order"))
	brand := strings.TrimSpace(q.Get("brand"))
	shouldRedirect := q.Get("redirect") == "1"
	writeTrackingLookupResponse(w, r, a, orderID, brand, shouldRedirect)
}

func HandleTrackingLookupPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ip := ratelimit.ExtractClientIP(r)
	if allowed, retryAfter := a.Limiter.Allow("tracking-lookup", ip, 120, time.Minute); !allowed {
		runtime.WriteJSONWithHeaders(w, http.StatusTooManyRequests, map[string]string{
			"Retry-After": strconv.Itoa(retryAfter),
		}, map[string]any{
			"ok":    false,
			"error": fmt.Sprintf("Too many lookup attempts. Please wait %d seconds and try again.", retryAfter),
		})
		return
	}
	raw, _ := runtime.ReadLimitedBody(r, 256*1024)
	var body struct {
		OrderID string `json:"orderId"`
		Order   string `json:"order"`
		Brand   string `json:"brand"`
	}
	_ = json.Unmarshal(raw, &body)
	orderID := firstNonEmptyStr(body.OrderID, body.Order)
	brand := strings.TrimSpace(body.Brand)
	if brand == "AUTO" {
		brand = ""
	}
	writeTrackingLookupResponse(w, r, a, orderID, brand, false)
}
