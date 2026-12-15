package handlers

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"time"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/ratelimit"
	"ccwhatsapp-web/internal/runtime"
)

const (
	defaultExternalOrdersAPIKey = "cc_orders_live_8f42a9c1e7b04d65"
	externalOrdersSetupKey      = "external_orders_api_config"
)

type quotationRecord struct {
	ID                  string  `json:"id"`
	ExternalQuotationID string  `json:"externalQuotationId"`
	QuotationNo         string  `json:"quotationNo"`
	QuotationLink       string  `json:"quotationLink"`
	Custname            string  `json:"custname"`
	Custmobile          string  `json:"custmobile"`
	CustomerPhone       string  `json:"customerPhone"`
	CustomerID          *string `json:"customerId"`
	ConversationID      *string `json:"conversationId"`
	Amount              string  `json:"amount"`
	Salesperson         string  `json:"salesperson"`
	Notes               string  `json:"notes"`
	Msgstatus           string  `json:"msgstatus"`
	LastSentAt          *string `json:"lastSentAt"`
	LastSentBy          *string `json:"lastSentBy"`
	Source              string  `json:"source"`
	CreatedAt           string  `json:"createdAt"`
	UpdatedAt           string  `json:"updatedAt"`
}

func extractExternalAPIKey(r *http.Request) string {
	if v := strings.TrimSpace(r.Header.Get("x-api-key")); v != "" {
		return v
	}
	if v := strings.TrimSpace(r.Header.Get("x-cc-api-key")); v != "" {
		return v
	}
	authHdr := strings.TrimSpace(r.Header.Get("authorization"))
	if len(authHdr) > 7 && strings.EqualFold(authHdr[:7], "bearer ") {
		return strings.TrimSpace(authHdr[7:])
	}
	return ""
}

func resolveExternalOrdersAPIKeyPG(ctx context.Context, a *runtime.App) string {
	var dbKey string
	var isExplicitlyRotated bool
	if a != nil && a.Pool != nil {
		var valueJSON string
		err := a.Pool.QueryRow(ctx, `SELECT value_json FROM core_auth.setup_state WHERE key = $1 LIMIT 1`, externalOrdersSetupKey).Scan(&valueJSON)
		if err == nil && strings.TrimSpace(valueJSON) != "" {
			var parsed struct {
				APIKey    string `json:"apiKey"`
				UpdatedBy string `json:"updatedBy"`
			}
			if json.Unmarshal([]byte(valueJSON), &parsed) == nil && strings.TrimSpace(parsed.APIKey) != "" {
				dbKey = strings.TrimSpace(parsed.APIKey)
				updBy := strings.TrimSpace(parsed.UpdatedBy)
				isExplicitlyRotated = dbKey != defaultExternalOrdersAPIKey || (updBy != "" && updBy != "System Default")
			}
		}
		if isExplicitlyRotated && dbKey != "" {
			return dbKey
		}
		if a.Cfg != nil && strings.TrimSpace(a.Cfg.ExternalOrdersAPIKey) != "" {
			return strings.TrimSpace(a.Cfg.ExternalOrdersAPIKey)
		}
		if dbKey != "" {
			return dbKey
		}

		nowISO := time.Now().UTC().Format(time.RFC3339Nano)
		seedBytes, _ := json.Marshal(map[string]any{
			"apiKey":    defaultExternalOrdersAPIKey,
			"updatedBy": "System Default",
			"updatedAt": nowISO,
		})
		_, _ = a.Pool.Exec(ctx, `
			INSERT INTO core_auth.setup_state (key, value_json, updated_at)
			VALUES ($1, $2, $3)
			ON CONFLICT (key) DO NOTHING
		`, externalOrdersSetupKey, string(seedBytes), nowISO)
		return defaultExternalOrdersAPIKey
	}
	if a != nil && a.Cfg != nil && strings.TrimSpace(a.Cfg.ExternalOrdersAPIKey) != "" {
		return strings.TrimSpace(a.Cfg.ExternalOrdersAPIKey)
	}
	return defaultExternalOrdersAPIKey
}

func verifyExternalOrdersAPIKeyPG(ctx context.Context, a *runtime.App, candidate string) bool {
	clean := strings.TrimSpace(candidate)
	if clean == "" {
		return false
	}
	expected := resolveExternalOrdersAPIKeyPG(ctx, a)
	if len(clean) != len(expected) {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(clean), []byte(expected)) == 1
}

func countDigits(s string) int {
	n := 0
	for i := 0; i < len(s); i++ {
		if s[i] >= '0' && s[i] <= '9' {
			n++
		}
	}
	return n
}

func HandleQuotationsInsertPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ip := ratelimit.ExtractClientIP(r)
	if allowed, retryAfter := a.Limiter.Allow("v1_quotations_insert", ip, 300, time.Minute); !allowed {
		runtime.WriteJSON(w, http.StatusTooManyRequests, map[string]any{
			"ok":         false,
			"error":      "Too many requests. Please slow down and try again.",
			"retryAfter": retryAfter,
		})
		return
	}

	ctx := r.Context()
	candidateKey := extractExternalAPIKey(r)
	if !verifyExternalOrdersAPIKeyPG(ctx, a, candidateKey) {
		runtime.WriteJSON(w, http.StatusUnauthorized, map[string]any{
			"ok":    false,
			"error": "Unauthorized. Pass a valid API key using 'x-api-key' header or 'Authorization: Bearer <key>'.",
		})
		return
	}

	rawBytes, err := runtime.ReadLimitedBody(r, 2<<20)
	if err != nil {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Invalid JSON request body. Send Content-Type: application/json.",
		})
		return
	}
	trimmed := strings.TrimSpace(string(rawBytes))
	if trimmed == "" || !strings.HasPrefix(trimmed, "{") {
		if strings.HasPrefix(trimmed, "[") {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "JSON body must be an object.",
			})
			return
		}
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Invalid JSON request body. Send Content-Type: application/json.",
		})
		return
	}
	var rawBody map[string]any
	if err := json.Unmarshal([]byte(trimmed), &rawBody); err != nil || rawBody == nil {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Invalid JSON request body. Send Content-Type: application/json.",
		})
		return
	}

	quotationLink := strings.TrimSpace(jdCleanStr(jdMapGet(rawBody, "quotationLink", "quotation_link", "link", "url", "pdfUrl", "pdf_url"), 2000))
	custname := strings.TrimSpace(jdCleanStr(jdMapGet(rawBody, "custname", "customerName", "customer_name", "name"), 500))
	rawMobile := strings.TrimSpace(jdCleanStr(jdMapGet(rawBody, "custmobile", "customerPhone", "customer_phone", "phone", "mobile"), 100))

	if quotationLink == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Field 'quotationLink' is required.",
		})
		return
	}
	parsedURL, urlErr := url.Parse(quotationLink)
	if urlErr != nil || parsedURL.Host == "" || (parsedURL.Scheme != "http" && parsedURL.Scheme != "https") {
		if urlErr == nil && parsedURL.Scheme != "" && parsedURL.Scheme != "http" && parsedURL.Scheme != "https" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "Field 'quotationLink' must start with http:// or https://.",
			})
			return
		}
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Field 'quotationLink' must be a valid URL.",
		})
		return
	}

	validPhone, normalizedPhone, _, _ := auth.NormalizeWhatsAppNumber(rawMobile)
	if !validPhone || normalizedPhone == "" || countDigits(rawMobile) < 7 {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Field 'custmobile' must contain a valid customer phone number.",
		})
		return
	}
	if custname == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Field 'custname' is required.",
		})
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

	externalQuotationID := strings.TrimSpace(jdCleanStr(jdMapGet(rawBody, "id", "externalQuotationId", "external_quotation_id"), 255))
	quotationNo := strings.TrimSpace(jdCleanStr(jdMapGet(rawBody, "quotationno", "quotationNo", "quotation_no", "ref"), 255))
	amount := strings.TrimSpace(jdCleanStr(jdMapGet(rawBody, "ordamt", "amount"), 100))
	salesperson := strings.TrimSpace(jdCleanStr(jdMapGet(rawBody, "salesperson"), 255))
	notes := strings.TrimSpace(jdCleanStr(jdMapGet(rawBody, "notes", "remarks", "itemname"), 2000))
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)

	customerID, conversationID := syncCustomerAndAggregatesPG(ctx, a, normalizedPhone, custname, nowISO)
	var custIDPtr *string
	if customerID != "" {
		custIDPtr = &customerID
	}

	id := randomHexID("qt_", 4)
	_, err = a.Pool.Exec(ctx, `
		INSERT INTO crm_orders.quotations (
			id, external_quotation_id, quotation_no, quotation_link, custname, custmobile,
			customer_phone, customer_id, conversation_id, amount, salesperson, notes,
			msgstatus, source, created_at, updated_at
		) VALUES (
			$1, $2, $3, $4, $5, $6,
			$7, $8, $9, $10, $11, $12,
			'pending', 'EXTERNAL_API', $13, $14
		)
	`,
		id, externalQuotationID, quotationNo, quotationLink, custname, rawMobile,
		normalizedPhone, custIDPtr, conversationID, amount, salesperson, notes,
		nowISO, nowISO,
	)
	if err != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Could not insert quotation."})
		return
	}

	var rec quotationRecord
	err = a.Pool.QueryRow(ctx, `
		SELECT id, COALESCE(external_quotation_id, ''), COALESCE(quotation_no, ''), COALESCE(quotation_link, ''),
		       COALESCE(custname, ''), COALESCE(custmobile, ''), COALESCE(customer_phone, ''),
		       customer_id, conversation_id, COALESCE(amount, ''), COALESCE(salesperson, ''),
		       COALESCE(notes, ''), COALESCE(msgstatus, 'pending'), last_sent_at, last_sent_by,
		       COALESCE(source, 'EXTERNAL_API'), COALESCE(created_at, ''), COALESCE(updated_at, '')
		FROM crm_orders.quotations
		WHERE id = $1
		LIMIT 1
	`, id).Scan(
		&rec.ID, &rec.ExternalQuotationID, &rec.QuotationNo, &rec.QuotationLink,
		&rec.Custname, &rec.Custmobile, &rec.CustomerPhone,
		&rec.CustomerID, &rec.ConversationID, &rec.Amount, &rec.Salesperson,
		&rec.Notes, &rec.Msgstatus, &rec.LastSentAt, &rec.LastSentBy,
		&rec.Source, &rec.CreatedAt, &rec.UpdatedAt,
	)
	if err != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Could not load inserted quotation."})
		return
	}

	if a.Hub != nil {
		a.Hub.Emit("quotation:updated", map[string]any{"quotation": rec})
	}

	runtime.WriteJSON(w, http.StatusCreated, map[string]any{
		"ok":        true,
		"id":        rec.ID,
		"quotation": rec,
	})
}

func HandleExternalPostOnlyMethodNotAllowed(w http.ResponseWriter) {
	runtime.WriteJSONWithHeaders(w, http.StatusMethodNotAllowed, map[string]string{"Allow": "POST"}, map[string]any{
		"ok":    false,
		"error": "Method Not Allowed. This endpoint only accepts POST requests.",
	})
}
