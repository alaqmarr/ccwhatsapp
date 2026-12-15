package handlers

import (
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"log"
	"net/http"
	"os"
	"strings"
	"time"

	"ccwhatsapp-web/internal/runtime"
)

func verifyMetaSignature(rawBody []byte, sigHeader string, appSecret string) bool {
	if sigHeader == "" || !strings.HasPrefix(sigHeader, "sha256=") {
		return false
	}
	providedHex := strings.TrimPrefix(sigHeader, "sha256=")
	providedBytes, err := hex.DecodeString(providedHex)
	if err != nil {
		return false
	}
	mac := hmac.New(sha256.New, []byte(appSecret))
	mac.Write(rawBody)
	expectedBytes := mac.Sum(nil)
	return subtle.ConstantTimeCompare(providedBytes, expectedBytes) == 1
}

type webhookBody struct {
	Entry []struct {
		Changes []struct {
			Field string `json:"field"`
			Value struct {
				Messages      json.RawMessage `json:"messages"`
				MessageEchoes json.RawMessage `json:"message_echoes"`
				Statuses      json.RawMessage `json:"statuses"`
			} `json:"value"`
		} `json:"changes"`
	} `json:"entry"`
}

func isNonEmptyJSONArray(raw json.RawMessage) bool {
	trimmed := strings.TrimSpace(string(raw))
	return trimmed != "" && trimmed != "null" && trimmed != "[]"
}

// extractStatusOnlyBatches returns status batches when the webhook contains only delivery/read statuses.
func extractStatusOnlyBatches(payload *webhookBody) ([]json.RawMessage, bool) {
	if len(payload.Entry) == 0 {
		return nil, false
	}
	var batches []json.RawMessage
	for _, entry := range payload.Entry {
		for _, ch := range entry.Changes {
			if ch.Field == "message_template_status_update" || ch.Field == "smb_message_echoes" {
				return nil, false
			}
			if isNonEmptyJSONArray(ch.Value.Messages) || isNonEmptyJSONArray(ch.Value.MessageEchoes) {
				return nil, false
			}
			if isNonEmptyJSONArray(ch.Value.Statuses) {
				batches = append(batches, ch.Value.Statuses)
			}
		}
	}
	if len(batches) == 0 {
		return nil, false
	}
	return batches, true
}

func HandleWebhookGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	mode := q.Get("hub.mode")
	token := q.Get("hub.verify_token")
	challenge := q.Get("hub.challenge")

	fbCfg := a.GetFacebookConfig(r.Context())
	if mode == "subscribe" && token != "" && token == fbCfg.WebhookVerifyToken {
		if challenge == "" {
			challenge = "OK"
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(challenge))
		return
	}

	runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
		"ok":    false,
		"error": "Invalid verify token",
	})
}

const pgQueueISOLayout = "2006-01-02T15:04:05.000Z"

func HandleWebhookPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	rawBody, err := runtime.ReadLimitedBody(r, 16<<20)
	if err != nil {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false})
		return
	}

	fbCfg := a.GetFacebookConfig(r.Context())
	requireSig := fbCfg.MetaAppSecret != "" ||
		strings.EqualFold(strings.TrimSpace(os.Getenv("NODE_ENV")), "production") ||
		(fbCfg.SystemUserAccessToken != "" && fbCfg.PhoneNumberID != "" && (a.Cfg == nil || !a.Cfg.WhatsAppForceSandbox))
	if requireSig {
		if fbCfg.MetaAppSecret == "" {
			log.Printf("[whatsapp webhook] rejecting POST: MetaAppSecret is not configured")
			runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{
				"ok":    false,
				"error": "Webhook signature secret not configured",
			})
			return
		}
		sig := r.Header.Get("X-Hub-Signature-256")
		if !verifyMetaSignature(rawBody, sig, fbCfg.MetaAppSecret) {
			runtime.WriteJSON(w, http.StatusUnauthorized, map[string]any{
				"ok":    false,
				"error": "Invalid signature",
			})
			return
		}
	}

	var rawAny map[string]any
	if json.Unmarshal(rawBody, &rawAny) != nil || rawAny == nil {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false})
		return
	}

	var parsed webhookBody
	_ = json.Unmarshal(rawBody, &parsed)

	if len(parsed.Entry) == 0 {
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{
			"ok":    false,
			"error": "Database unavailable",
		})
		return
	}

	nowISO := time.Now().UTC().Format(pgQueueISOLayout)
	enqueued := false

	if batches, statusOnly := extractStatusOnlyBatches(&parsed); statusOnly {
		if a.Pool != nil {
			for _, stBatch := range batches {
				payloadBytes, err := json.Marshal(map[string]json.RawMessage{
					"statuses": stBatch,
				})
				if err != nil {
					continue
				}
				jobID := randomHexID("job_", 5)
				if _, err := a.Pool.Exec(r.Context(), `
					INSERT INTO queue_jobs.jobs (
						id, queue_name, payload_json, status, attempts, max_attempts, run_after, created_at
					) VALUES ($1, 'webhook:status_receipts', $2, 'PENDING', 0, 3, $3, $4)
				`, jobID, string(payloadBytes), nowISO, nowISO); err == nil {
					enqueued = true
				} else {
					log.Printf("[whatsapp webhook] failed to enqueue webhook:status_receipts job: %v", err)
				}
			}
		}
	} else if a.Pool != nil {
		eventPayloadBytes, err := json.Marshal(map[string]any{
			"payload":    json.RawMessage(rawBody),
			"receivedAt": nowISO,
		})
		if err == nil {
			jobID := randomHexID("job_", 5)
			if _, err := a.Pool.Exec(r.Context(), `
				INSERT INTO queue_jobs.jobs (
					id, queue_name, payload_json, status, attempts, max_attempts, run_after, created_at
				) VALUES ($1, 'webhook:events', $2, 'PENDING', 0, 3, $3, $4)
			`, jobID, string(eventPayloadBytes), nowISO, nowISO); err == nil {
				enqueued = true
			} else {
				log.Printf("[whatsapp webhook] failed to enqueue webhook:events job: %v", err)
			}
		}
	}

	if !enqueued {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{
			"ok":    false,
			"error": "Failed to enqueue webhook event",
		})
		return
	}

	if a.Hub != nil {
		a.Hub.Emit("queue:updated", map[string]any{"reason": "queue_wake"})
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}
