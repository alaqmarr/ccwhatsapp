package server

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"strings"
	"time"
)

func (a *App) getWebhookSecrets(ctx context.Context) (appSecret string, verifyToken string) {
	a.webhookCfgMu.RLock()
	if time.Now().Before(a.webhookCfgExpires) {
		s, v := a.webhookSecret, a.webhookVerifyTok
		a.webhookCfgMu.RUnlock()
		return s, v
	}
	a.webhookCfgMu.RUnlock()

	envSecret := strings.TrimSpace(os.Getenv("META_APP_SECRET"))
	envVerify := strings.TrimSpace(os.Getenv("WHATSAPP_VERIFY_TOKEN"))
	if envVerify == "" {
		envVerify = "classic_concepts_verify_token"
	}

	if a.Pool != nil {
		var rawJSON string
		err := a.Pool.QueryRow(ctx, `SELECT value_json FROM core_auth.setup_state WHERE key = 'facebook_config' LIMIT 1`).Scan(&rawJSON)
		if err == nil && rawJSON != "" {
			var cfg struct {
				MetaAppSecret       string `json:"metaAppSecret"`
				WebhookVerifyToken  string `json:"webhookVerifyToken"`
			}
			if json.Unmarshal([]byte(rawJSON), &cfg) == nil {
				if cfg.MetaAppSecret != "" {
					envSecret = cfg.MetaAppSecret
				}
				if cfg.WebhookVerifyToken != "" {
					envVerify = cfg.WebhookVerifyToken
				}
			}
		}
	}

	a.webhookCfgMu.Lock()
	a.webhookSecret = envSecret
	a.webhookVerifyTok = envVerify
	a.webhookCfgExpires = time.Now().Add(30 * time.Second)
	a.webhookCfgMu.Unlock()
	return envSecret, envVerify
}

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
				Messages     json.RawMessage `json:"messages"`
				MessageEchoes json.RawMessage `json:"message_echoes"`
				Statuses     json.RawMessage `json:"statuses"`
			} `json:"value"`
		} `json:"changes"`
	} `json:"entry"`
}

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
			if len(ch.Value.Messages) > 2 && string(ch.Value.Messages) != "null" && string(ch.Value.Messages) != "[]" {
				return nil, false
			}
			if len(ch.Value.MessageEchoes) > 2 && string(ch.Value.MessageEchoes) != "null" && string(ch.Value.MessageEchoes) != "[]" {
				return nil, false
			}
			trimmedStatuses := strings.TrimSpace(string(ch.Value.Statuses))
			if trimmedStatuses != "" && trimmedStatuses != "null" && trimmedStatuses != "[]" {
				batches = append(batches, ch.Value.Statuses)
			}
		}
	}
	if len(batches) == 0 {
		return nil, false
	}
	return batches, true
}

func (a *App) handleWhatsAppWebhook(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		q := r.URL.Query()
		mode := q.Get("hub.mode")
		token := q.Get("hub.verify_token")
		challenge := q.Get("hub.challenge")
		_, verifyToken := a.getWebhookSecrets(r.Context())
		if mode == "subscribe" && token != "" && token == verifyToken {
			if challenge == "" {
				challenge = "OK"
			}
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(challenge))
			return
		}
		writeJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Invalid verify token"})
		return

	case http.MethodPost:
		rawBody, err := readLimitedBody(r, 2*1024*1024)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false})
			return
		}
		appSecret, _ := a.getWebhookSecrets(r.Context())
		if appSecret != "" && !verifyMetaSignature(rawBody, r.Header.Get("X-Hub-Signature-256"), appSecret) {
			writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "Invalid signature"})
			return
		}

		var parsed webhookBody
		if err := json.Unmarshal(rawBody, &parsed); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false})
			return
		}

		if a.Cfg.WebhookAsyncReceipts && a.Pool != nil {
			if statusBatches, ok := extractStatusOnlyBatches(&parsed); ok {
				nowISO := time.Now().UTC().Format(time.RFC3339Nano)
				allEnqueued := true
				for _, sb := range statusBatches {
					b := make([]byte, 5)
					_, _ = rand.Read(b)
					jobID := "job_" + hex.EncodeToString(b)
					payloadJSON := `{"statuses":` + string(sb) + `}`
					if _, execErr := a.Pool.Exec(r.Context(), `
						INSERT INTO queue_jobs.jobs (
							id, queue_name, payload_json, status, attempts, max_attempts, run_after, created_at
						) VALUES ($1, 'webhook:status_receipts', $2, 'PENDING', 0, 3, $3, $3)
					`, jobID, payloadJSON, nowISO); execErr != nil {
						allEnqueued = false
						break
					}
				}
				if allEnqueued {
					a.Hub.Emit("queue:updated", map[string]any{"reason": "queue_wake"})
					writeJSON(w, http.StatusOK, map[string]any{"ok": true})
					return
				}
			}
		}

		// Inbound messages, echoes, and template status updates delegate to Next.js handler cleanly with intact body
		r.Body = io.NopCloser(bytes.NewReader(rawBody))
		r.ContentLength = int64(len(rawBody))
		a.proxyToNext(w, r)
		return

	default:
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "Method not allowed"})
		return
	}
}
