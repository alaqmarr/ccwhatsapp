package server

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"ccwhatsapp-go-api/internal/sse"
)

const (
	presenceTTL            = 25 * time.Second
	presenceRedisTTL       = 35 * time.Second
	presenceRedisKeyPrefix = "ccwa:presence:"
)

type ChatPresenceViewer struct {
	UserID    string `json:"userId"`
	UserName  string `json:"userName"`
	State     string `json:"state"`
	UpdatedAt int64  `json:"updatedAt"`
}

func (a *App) handleHealthz(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "Method not allowed"})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()

	pgOK := false
	if a.Pool != nil {
		pgOK = a.Pool.Ping(ctx) == nil
	}
	redisOK := false
	if a.Redis != nil {
		redisOK = a.Redis.Ping(ctx).Err() == nil
	}
	status := http.StatusOK
	if a.Pool != nil && !pgOK {
		status = http.StatusServiceUnavailable
	}
	writeJSON(w, status, map[string]any{
		"ok":               pgOK || a.Pool == nil,
		"postgresOk":       pgOK,
		"redisOk":          redisOK,
		"connectedClients": a.Hub.ConnectedCount(),
		"buildId":          a.BuildResolver.GetBuildID(),
		"checkedAt":        time.Now().UTC().Format(time.RFC3339Nano),
	})
}

func (a *App) handleVersion(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "Method not allowed"})
		return
	}
	w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
	w.Header().Set("Pragma", "no-cache")
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"buildId":   a.BuildResolver.GetBuildID(),
		"checkedAt": time.Now().UTC().Format(time.RFC3339Nano),
	})
}

func (a *App) handleRealtimeStream(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "Method not allowed"})
		return
	}
	user := a.currentUser(r.Context(), r, true)
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "Unauthorized"})
		return
	}
	if user.Status != "ACTIVE" {
		writeJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Forbidden"})
		return
	}

	flusher, ok := w.(http.Flusher)
	if !ok {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Streaming unsupported"})
		return
	}

	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache, no-transform")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	client := a.Hub.Subscribe(user.ID)
	defer a.Hub.Unsubscribe(client)

	connectedPayload := map[string]any{
		"type":             "connected",
		"timestamp":        time.Now().UTC().Format(time.RFC3339Nano),
		"buildId":          a.BuildResolver.GetBuildID(),
		"connectedClients": a.Hub.ConnectedCount(),
	}
	if b, err := json.Marshal(connectedPayload); err == nil {
		_, _ = w.Write([]byte("event: connected\ndata: " + string(b) + "\n\n"))
		flusher.Flush()
	}

	keepAlive := time.NewTicker(20 * time.Second)
	defer keepAlive.Stop()

	ctx := r.Context()
	for {
		select {
		case <-ctx.Done():
			return
		case frame := <-client.Ch:
			if len(frame) == 0 {
				continue
			}
			if _, err := w.Write(frame); err != nil {
				return
			}
			flusher.Flush()
		case <-keepAlive.C:
			if _, err := w.Write([]byte(": ping\n\n")); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}

func (a *App) handlePresence(w http.ResponseWriter, r *http.Request) {
	user := a.currentUser(r.Context(), r, false)
	if user == nil || user.Status != "ACTIVE" || user.Role == "CLIENT" {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "Unauthorized"})
		return
	}

	switch r.Method {
	case http.MethodGet:
		conversationID := strings.TrimSpace(r.URL.Query().Get("conversationId"))
		if conversationID == "" {
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "viewers": []ChatPresenceViewer{}})
			return
		}
		viewers := a.getActiveViewers(r.Context(), conversationID, time.Now().UnixMilli())
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "viewers": viewers})
		return

	case http.MethodPost:
		var body struct {
			ConversationID string `json:"conversationId"`
			State          string `json:"state"`
		}
		raw, err := readLimitedBody(r, 32*1024)
		if err == nil && len(raw) > 0 {
			_ = json.Unmarshal(raw, &body)
		}
		conversationID := strings.TrimSpace(body.ConversationID)
		state := strings.ToUpper(strings.TrimSpace(body.State))
		if state == "" {
			state = "VIEWING"
		}
		if conversationID == "" {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "conversationId required"})
			return
		}

		nowMs := time.Now().UnixMilli()
		normalizedState := "VIEWING"
		if state == "TYPING" {
			normalizedState = "TYPING"
		}
		entry := ChatPresenceViewer{
			UserID:    user.ID,
			UserName:  user.Name,
			State:     normalizedState,
			UpdatedAt: nowMs,
		}

		a.presenceMu.Lock()
		convMap := a.localPresence[conversationID]
		if state == "LEFT" {
			if convMap != nil {
				delete(convMap, user.ID)
				if len(convMap) == 0 {
					delete(a.localPresence, conversationID)
				}
			}
		} else {
			if convMap == nil {
				convMap = make(map[string]ChatPresenceViewer)
				a.localPresence[conversationID] = convMap
			}
			convMap[user.ID] = entry
		}
		a.presenceMu.Unlock()

		if a.Redis != nil {
			key := presenceRedisKeyPrefix + conversationID
			rctx, cancel := context.WithTimeout(r.Context(), 800*time.Millisecond)
			if state == "LEFT" {
				_ = a.Redis.HDel(rctx, key, user.ID).Err()
			} else if encoded, err := json.Marshal(entry); err == nil {
				pipe := a.Redis.TxPipeline()
				pipe.HSet(rctx, key, user.ID, string(encoded))
				pipe.Expire(rctx, key, presenceRedisTTL)
				_, _ = pipe.Exec(rctx)
			}
			cancel()
		}

		viewers := a.getActiveViewers(r.Context(), conversationID, nowMs)
		a.Hub.Emit("chat:presence", map[string]any{
			"conversationId": conversationID,
			"viewers":        viewers,
		})
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "viewers": viewers})
		return

	default:
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "Method not allowed"})
		return
	}
}

func (a *App) getActiveViewers(ctx context.Context, conversationID string, nowMs int64) []ChatPresenceViewer {
	ttlMs := presenceTTL.Milliseconds()
	if a.Redis != nil {
		key := presenceRedisKeyPrefix + conversationID
		rctx, cancel := context.WithTimeout(ctx, 800*time.Millisecond)
		rawMap, err := a.Redis.HGetAll(rctx, key).Result()
		cancel()
		if err == nil {
			active := make([]ChatPresenceViewer, 0, len(rawMap))
			expired := make([]string, 0)
			for uid, rawJSON := range rawMap {
				var parsed ChatPresenceViewer
				if uErr := json.Unmarshal([]byte(rawJSON), &parsed); uErr != nil ||
					parsed.UserID == "" ||
					parsed.UserName == "" ||
					parsed.UpdatedAt <= 0 ||
					nowMs-parsed.UpdatedAt > ttlMs {
					expired = append(expired, uid)
					continue
				}
				if parsed.State != "TYPING" {
					parsed.State = "VIEWING"
				}
				active = append(active, parsed)
			}
			if len(expired) > 0 {
				go func(k string, fields []string) {
					dctx, dcancel := context.WithTimeout(context.Background(), 800*time.Millisecond)
					defer dcancel()
					_ = a.Redis.HDel(dctx, k, fields...).Err()
				}(key, expired)
			}
			a.syncLocalPresence(conversationID, active)
			return active
		}
	}

	a.presenceMu.Lock()
	defer a.presenceMu.Unlock()
	m := a.localPresence[conversationID]
	if len(m) == 0 {
		return []ChatPresenceViewer{}
	}
	active := make([]ChatPresenceViewer, 0, len(m))
	for uid, entry := range m {
		if nowMs-entry.UpdatedAt > ttlMs {
			delete(m, uid)
			continue
		}
		active = append(active, entry)
	}
	if len(m) == 0 {
		delete(a.localPresence, conversationID)
	}
	return active
}

func (a *App) syncLocalPresence(conversationID string, viewers []ChatPresenceViewer) {
	a.presenceMu.Lock()
	defer a.presenceMu.Unlock()
	if len(viewers) == 0 {
		delete(a.localPresence, conversationID)
		return
	}
	m := make(map[string]ChatPresenceViewer, len(viewers))
	for _, v := range viewers {
		m[v.UserID] = v
	}
	a.localPresence[conversationID] = m
}

// Unused import guard for sse package
var _ = sse.SocketPubSubChannel
