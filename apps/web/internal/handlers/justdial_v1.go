package handlers

import (
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/ratelimit"
	"ccwhatsapp-web/internal/runtime"
)

type justdialLeadPayload struct {
	LeadID         string
	LeadType       string
	Prefix         string
	Name           string
	Mobile         string
	Phone          string
	Email          string
	LeadDate       string
	Category       string
	City           string
	Area           string
	BranchArea     string
	DncMobile      int64
	DncPhone       int64
	Company        string
	Pincode        string
	LeadTime       string
	BranchPin      string
	ParentID       string
	RawPayloadJSON string
}

type justdialLeadRecord struct {
	ID                string  `json:"id"`
	LeadID            string  `json:"leadid"`
	LeadType          string  `json:"leadtype"`
	Prefix            string  `json:"prefix"`
	Name              string  `json:"name"`
	Mobile            string  `json:"mobile"`
	Phone             string  `json:"phone"`
	NormalizedPhone   string  `json:"normalizedPhone"`
	Email             string  `json:"email"`
	LeadDate          string  `json:"leadDate"`
	LeadTime          string  `json:"leadTime"`
	Category          string  `json:"category"`
	City              string  `json:"city"`
	Area              string  `json:"area"`
	BranchArea        string  `json:"brancharea"`
	DncMobile         int64   `json:"dncmobile"`
	DncPhone          int64   `json:"dncphone"`
	Company           string  `json:"company"`
	Pincode           string  `json:"pincode"`
	BranchPin         string  `json:"branchpin"`
	ParentID          string  `json:"parentid"`
	Status            string  `json:"status"`
	AssignedStaffID   *string `json:"assignedStaffId"`
	AssignedStaffName string  `json:"assignedStaffName"`
	ClaimedByID       string  `json:"claimedById"`
	ClaimedByName     string  `json:"claimedByName"`
	ClaimedAt         *string `json:"claimedAt"`
	Notes             string  `json:"notes"`
	ConversationID    *string `json:"conversationId"`
	RequestMethod     string  `json:"requestMethod"`
	ReceivedAt        string  `json:"receivedAt"`
	UpdatedAt         string  `json:"updatedAt"`
}

func writeJustdialPlainText(w http.ResponseWriter, body string, status int, headers map[string]string) {
	for k, v := range headers {
		w.Header().Set(k, v)
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write([]byte(body))
}

func jdCleanStr(val any, maxLen int) string {
	if val == nil {
		return ""
	}
	var s string
	switch v := val.(type) {
	case string:
		s = v
	case float64:
		if v == float64(int64(v)) {
			s = fmt.Sprintf("%d", int64(v))
		} else {
			s = fmt.Sprintf("%v", v)
		}
	case bool:
		if v {
			s = "true"
		} else {
			s = "false"
		}
	default:
		s = fmt.Sprintf("%v", v)
	}
	s = strings.TrimSpace(s)
	if len(s) > maxLen {
		s = s[:maxLen]
	}
	return s
}

func jdParseDncFlag(val any) int64 {
	if val == nil {
		return 0
	}
	switch v := val.(type) {
	case bool:
		if v {
			return 1
		}
		return 0
	case float64:
		if int64(v) == 1 {
			return 1
		}
		return 0
	case int64:
		if v == 1 {
			return 1
		}
		return 0
	case int:
		if v == 1 {
			return 1
		}
		return 0
	case string:
		s := strings.ToLower(strings.TrimSpace(v))
		if s == "1" || s == "true" {
			return 1
		}
		return 0
	default:
		s := strings.ToLower(strings.TrimSpace(fmt.Sprintf("%v", v)))
		if s == "1" || s == "true" {
			return 1
		}
		return 0
	}
}

func jdMapGet(m map[string]any, keys ...string) any {
	for _, k := range keys {
		if v, exists := m[k]; exists && v != nil {
			return v
		}
	}
	return nil
}

func parseJustdialLeadPayload(raw map[string]any) (justdialLeadPayload, bool) {
	leadIDRaw := jdCleanStr(jdMapGet(raw, "leadid", "leadId"), 255)
	leadType := jdCleanStr(jdMapGet(raw, "leadtype", "leadType"), 255)
	prefix := jdCleanStr(jdMapGet(raw, "prefix"), 10)
	name := jdCleanStr(jdMapGet(raw, "name"), 255)
	mobile := jdCleanStr(jdMapGet(raw, "mobile"), 50)
	phone := jdCleanStr(jdMapGet(raw, "phone"), 50)
	email := jdCleanStr(jdMapGet(raw, "email"), 255)
	leadDate := jdCleanStr(jdMapGet(raw, "date", "leadDate"), 40)
	category := jdCleanStr(jdMapGet(raw, "category"), 255)
	city := jdCleanStr(jdMapGet(raw, "city"), 255)
	area := jdCleanStr(jdMapGet(raw, "area"), 255)
	branchArea := jdCleanStr(jdMapGet(raw, "brancharea", "branchArea"), 255)
	dncMobile := jdParseDncFlag(jdMapGet(raw, "dncmobile"))
	dncPhone := jdParseDncFlag(jdMapGet(raw, "dncphone"))
	company := jdCleanStr(jdMapGet(raw, "company"), 255)
	pincode := jdCleanStr(jdMapGet(raw, "pincode"), 50)
	leadTime := jdCleanStr(jdMapGet(raw, "time", "leadTime"), 40)
	branchPin := jdCleanStr(jdMapGet(raw, "branchpin", "branchPin"), 50)
	parentID := jdCleanStr(jdMapGet(raw, "parentid", "parentId"), 255)

	if leadIDRaw == "" && mobile == "" && phone == "" && name == "" {
		return justdialLeadPayload{}, false
	}

	finalLeadID := leadIDRaw
	if finalLeadID == "" {
		sum := sha1.Sum([]byte(mobile + "|" + phone + "|" + name + "|" + leadDate + "|" + leadTime + "|" + category))
		finalLeadID = "JD_AUTO_" + strings.ToUpper(hex.EncodeToString(sum[:]))[:14]
	}

	rawBytes, err := json.Marshal(raw)
	rawJSON := "{}"
	if err == nil {
		rawJSON = string(rawBytes)
		if len(rawJSON) > 4000 {
			rawJSON = rawJSON[:4000]
		}
	}

	return justdialLeadPayload{
		LeadID:         finalLeadID,
		LeadType:       leadType,
		Prefix:         prefix,
		Name:           name,
		Mobile:         mobile,
		Phone:          phone,
		Email:          email,
		LeadDate:       leadDate,
		Category:       category,
		City:           city,
		Area:           area,
		BranchArea:     branchArea,
		DncMobile:      dncMobile,
		DncPhone:       dncPhone,
		Company:        company,
		Pincode:        pincode,
		LeadTime:       leadTime,
		BranchPin:      branchPin,
		ParentID:       parentID,
		RawPayloadJSON: rawJSON,
	}, true
}

func isAllowedJustdialParentID(a *runtime.App, parentID string) bool {
	if a == nil || a.Cfg == nil {
		return true
	}
	raw := strings.TrimSpace(a.Cfg.JustdialAllowedParentIDs)
	if raw == "" {
		return true
	}
	allow := make(map[string]struct{})
	for _, part := range strings.Split(raw, ",") {
		c := strings.TrimSpace(part)
		if c != "" {
			allow[c] = struct{}{}
		}
	}
	if len(allow) == 0 {
		return true
	}
	_, ok := allow[parentID]
	return parentID != "" && ok
}

func valuesToJustdialMap(vals url.Values) map[string]any {
	out := make(map[string]any, len(vals))
	for k, arr := range vals {
		if len(arr) > 0 {
			out[k] = arr[len(arr)-1]
		}
	}
	return out
}

func ingestJustdialLeadPG(a *runtime.App, w http.ResponseWriter, r *http.Request, raw map[string]any, requestMethod string) {
	payload, ok := parseJustdialLeadPayload(raw)
	if !ok {
		writeJustdialPlainText(w, "INVALID", http.StatusBadRequest, nil)
		return
	}
	if !isAllowedJustdialParentID(a, payload.ParentID) {
		writeJustdialPlainText(w, "UNAUTHORIZED", http.StatusForbidden, nil)
		return
	}
	if a.Pool == nil {
		writeJustdialPlainText(w, "INVALID", http.StatusInternalServerError, nil)
		return
	}

	ctx := r.Context()
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)

	normalizedPhone := ""
	if valid, e164, _, _ := auth.NormalizeWhatsAppNumber(payload.Mobile); valid {
		normalizedPhone = e164
	} else if valid, e164, _, _ := auth.NormalizeWhatsAppNumber(payload.Phone); valid {
		normalizedPhone = e164
	}

	newID := randomHexID("jd_", 6)
	var recordID string
	var updatedTS, receivedTS string
	err := a.Pool.QueryRow(ctx, `
		INSERT INTO crm_orders.justdial_leads (
			id, leadid, leadtype, prefix, name, mobile, phone, normalized_phone,
			email, lead_date, category, city, area, brancharea, dncmobile, dncphone,
			company, pincode, lead_time, branchpin, parentid, status,
			raw_payload_json, request_method, received_at, updated_at
		) VALUES (
			$1, $2, $3, $4, $5, $6, $7, $8,
			$9, $10, $11, $12, $13, $14, $15, $16,
			$17, $18, $19, $20, $21, 'New',
			$22, $23, $24, $25
		)
		ON CONFLICT (leadid) DO UPDATE SET
			leadtype = CASE WHEN EXCLUDED.leadtype != '' THEN EXCLUDED.leadtype ELSE crm_orders.justdial_leads.leadtype END,
			prefix = CASE WHEN EXCLUDED.prefix != '' THEN EXCLUDED.prefix ELSE crm_orders.justdial_leads.prefix END,
			name = CASE WHEN EXCLUDED.name != '' THEN EXCLUDED.name ELSE crm_orders.justdial_leads.name END,
			mobile = CASE WHEN EXCLUDED.mobile != '' THEN EXCLUDED.mobile ELSE crm_orders.justdial_leads.mobile END,
			phone = CASE WHEN EXCLUDED.phone != '' THEN EXCLUDED.phone ELSE crm_orders.justdial_leads.phone END,
			normalized_phone = CASE WHEN EXCLUDED.normalized_phone != '' THEN EXCLUDED.normalized_phone ELSE crm_orders.justdial_leads.normalized_phone END,
			email = CASE WHEN EXCLUDED.email != '' THEN EXCLUDED.email ELSE crm_orders.justdial_leads.email END,
			lead_date = CASE WHEN EXCLUDED.lead_date != '' THEN EXCLUDED.lead_date ELSE crm_orders.justdial_leads.lead_date END,
			category = CASE WHEN EXCLUDED.category != '' THEN EXCLUDED.category ELSE crm_orders.justdial_leads.category END,
			city = CASE WHEN EXCLUDED.city != '' THEN EXCLUDED.city ELSE crm_orders.justdial_leads.city END,
			area = CASE WHEN EXCLUDED.area != '' THEN EXCLUDED.area ELSE crm_orders.justdial_leads.area END,
			brancharea = CASE WHEN EXCLUDED.brancharea != '' THEN EXCLUDED.brancharea ELSE crm_orders.justdial_leads.brancharea END,
			dncmobile = EXCLUDED.dncmobile,
			dncphone = EXCLUDED.dncphone,
			company = CASE WHEN EXCLUDED.company != '' THEN EXCLUDED.company ELSE crm_orders.justdial_leads.company END,
			pincode = CASE WHEN EXCLUDED.pincode != '' THEN EXCLUDED.pincode ELSE crm_orders.justdial_leads.pincode END,
			lead_time = CASE WHEN EXCLUDED.lead_time != '' THEN EXCLUDED.lead_time ELSE crm_orders.justdial_leads.lead_time END,
			branchpin = CASE WHEN EXCLUDED.branchpin != '' THEN EXCLUDED.branchpin ELSE crm_orders.justdial_leads.branchpin END,
			parentid = CASE WHEN EXCLUDED.parentid != '' THEN EXCLUDED.parentid ELSE crm_orders.justdial_leads.parentid END,
			raw_payload_json = EXCLUDED.raw_payload_json,
			request_method = EXCLUDED.request_method,
			updated_at = EXCLUDED.updated_at
		RETURNING id, received_at, updated_at
	`,
		newID, payload.LeadID, payload.LeadType, payload.Prefix, payload.Name,
		payload.Mobile, payload.Phone, normalizedPhone,
		payload.Email, payload.LeadDate, payload.Category, payload.City,
		payload.Area, payload.BranchArea, payload.DncMobile, payload.DncPhone,
		payload.Company, payload.Pincode, payload.LeadTime, payload.BranchPin,
		payload.ParentID, payload.RawPayloadJSON, requestMethod, nowISO, nowISO,
	).Scan(&recordID, &receivedTS, &updatedTS)
	if err != nil {
		writeJustdialPlainText(w, "INVALID", http.StatusInternalServerError, nil)
		return
	}
	action := "inserted"
	if recordID != newID {
		action = "updated"
	}

	if normalizedPhone != "" {
		fullName := strings.TrimSpace(strings.TrimSpace(payload.Prefix + " " + payload.Name))
		displayName := firstNonEmptyStr(fullName, payload.Company, normalizedPhone)
		tags := []string{"Justdial"}
		if payload.Category != "" {
			tags = []string{"Justdial: " + payload.Category}
		}
		var optIn *bool
		var optReason *string
		jdAllowConfigured := a != nil && a.Cfg != nil && strings.TrimSpace(a.Cfg.JustdialAllowedParentIDs) != ""
		if payload.DncMobile == 1 {
			var existingContactID string
			contactExists := a.Pool.QueryRow(ctx, `SELECT id FROM contacts.contacts WHERE phone = $1 LIMIT 1`, normalizedPhone).Scan(&existingContactID) == nil && existingContactID != ""
			if jdAllowConfigured || !contactExists {
				f := false
				reason := "Justdial DND flag (dncmobile=1)"
				optIn = &f
				optReason = &reason
			}
		}
		upsertSyncedContactPG(ctx, a, syncedContactInput{
			Phone:          normalizedPhone,
			Name:           displayName,
			Email:          payload.Email,
			CompanyName:    payload.Company,
			City:           payload.City,
			Source:         "JUSTDIAL",
			OptInMarketing: optIn,
			OptOutReason:   optReason,
			Tags:           tags,
		})
	}

	var status string
	if err := a.Pool.QueryRow(ctx, `SELECT COALESCE(status, 'New') FROM crm_orders.justdial_leads WHERE id = $1 LIMIT 1`, recordID).Scan(&status); err != nil {
		status = "New"
	}
	switch status {
	case "New", "Contacted", "Quoted", "Converted", "Closed":
	default:
		status = "New"
	}

	invalidateJustdialCachePG(a)
	if a.Hub != nil {
		a.Hub.Emit("justdial:updated", map[string]any{
			"action": action,
			"id":     recordID,
			"leadid": payload.LeadID,
			"status": status,
		})
	}

	writeJustdialPlainText(w, "RECEIVED", http.StatusOK, nil)
}

func HandleJustdialLeadsGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ip := ratelimit.ExtractClientIP(r)
	if allowed, _ := a.Limiter.Allow("v1_justdial_leads", ip, 300, time.Minute); !allowed {
		writeJustdialPlainText(w, "RATE_LIMITED", http.StatusTooManyRequests, nil)
		return
	}
	raw := valuesToJustdialMap(r.URL.Query())
	ingestJustdialLeadPG(a, w, r, raw, "GET")
}

func HandleJustdialLeadsPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ip := ratelimit.ExtractClientIP(r)
	if allowed, _ := a.Limiter.Allow("v1_justdial_leads", ip, 300, time.Minute); !allowed {
		writeJustdialPlainText(w, "RATE_LIMITED", http.StatusTooManyRequests, nil)
		return
	}

	ct := strings.ToLower(strings.TrimSpace(r.Header.Get("content-type")))
	raw := map[string]any{}

	if strings.Contains(ct, "application/json") {
		rawBytes, err := runtime.ReadLimitedBody(r, 2<<20)
		if err == nil {
			var obj map[string]any
			if jErr := json.Unmarshal(rawBytes, &obj); jErr == nil && obj != nil {
				raw = obj
			}
		}
	} else if strings.Contains(ct, "multipart/form-data") {
		r.Body = http.MaxBytesReader(w, r.Body, 4<<20)
		if err := r.ParseMultipartForm(4 << 20); err != nil {
			writeJustdialPlainText(w, "PAYLOAD_TOO_LARGE", http.StatusRequestEntityTooLarge, nil)
			return
		}
		if r.MultipartForm != nil {
			for k, vals := range r.MultipartForm.Value {
				if len(vals) > 0 {
					raw[k] = vals[len(vals)-1]
				}
			}
		}
	} else {
		rawBytes, err := runtime.ReadLimitedBody(r, 2<<20)
		if err == nil {
			trimmed := strings.TrimSpace(string(rawBytes))
			if strings.HasPrefix(trimmed, "{") {
				var obj map[string]any
				if jErr := json.Unmarshal([]byte(trimmed), &obj); jErr == nil && obj != nil {
					raw = obj
				} else if parsed, pErr := url.ParseQuery(trimmed); pErr == nil {
					raw = valuesToJustdialMap(parsed)
				}
			} else if trimmed != "" {
				if parsed, pErr := url.ParseQuery(trimmed); pErr == nil {
					raw = valuesToJustdialMap(parsed)
				}
			}
		}
	}

	if len(raw) == 0 {
		raw = valuesToJustdialMap(r.URL.Query())
	}

	methodLabel := "POST"
	if strings.Contains(ct, "application/json") {
		methodLabel = "POST (JSON)"
	}
	defer invalidateJustdialCachePG(a)
	ingestJustdialLeadPG(a, w, r, raw, methodLabel)
}

func HandleJustdialLeadsMethodNotAllowed(w http.ResponseWriter) {
	writeJustdialPlainText(w, "METHOD_NOT_ALLOWED", http.StatusMethodNotAllowed, map[string]string{"Allow": "GET, POST"})
}
