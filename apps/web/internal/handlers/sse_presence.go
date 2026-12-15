package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"ccwhatsapp-web/internal/runtime"
)

const (
	presenceTTL            = 25 * time.Second
	presenceRedisTTL       = 35 * time.Second
	presenceRedisKeyPrefix = "ccwa:presence:"
)

var (
	presencePruneMu   sync.Mutex
	presenceLastPrune time.Time
)

func sortPresenceViewersGo(viewers []runtime.ChatPresenceViewer) {
	sort.Slice(viewers, func(i, j int) bool {
		ti := viewers[i].State == "TYPING"
		tj := viewers[j].State == "TYPING"
		if ti != tj {
			return ti
		}
		if viewers[i].UserName != viewers[j].UserName {
			return viewers[i].UserName < viewers[j].UserName
		}
		return viewers[i].UserID < viewers[j].UserID
	})
}

func pruneExpiredLocalPresence(a *runtime.App, nowMs, ttlMs int64) {
	presencePruneMu.Lock()
	due := time.Since(presenceLastPrune) >= 30*time.Second
	if due {
		presenceLastPrune = time.Now()
	}
	presencePruneMu.Unlock()
	if !due {
		return
	}
	a.PresenceMu.Lock()
	for cid, convMap := range a.LocalPresence {
		for uid, entry := range convMap {
			if nowMs-entry.UpdatedAt > ttlMs {
				delete(convMap, uid)
			}
		}
		if len(convMap) == 0 {
			delete(a.LocalPresence, cid)
		}
	}
	a.PresenceMu.Unlock()
}

func HandleRealtimeStreamGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user, ok := requireAuthUserWithOptions(a, w, r, true)
	if !ok {
		return
	}
	isStaffRole := user.Role == "DEV" || user.Role == "SUPERADMIN" || user.Role == "MANAGER" || user.Role == "ADMIN" || user.Role == "STAFF"
	if user.Status != "ACTIVE" || !isStaffRole {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Forbidden"})
		return
	}

	flusher, ok := w.(http.Flusher)
	if !ok {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Streaming unsupported"})
		return
	}

	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache, no-transform")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	client := a.Hub.SubscribeWithRole(user.ID, user.Role)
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

func HandlePresenceGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	if _, ok := requirePermission(a, w, r, "inbox:view"); !ok {
		return
	}
	conversationID := strings.TrimSpace(r.URL.Query().Get("conversationId"))
	if conversationID == "" {
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "viewers": []runtime.ChatPresenceViewer{}})
		return
	}
	viewers := getActiveViewers(a, r.Context(), conversationID, time.Now().UnixMilli())
	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "viewers": viewers})
}

func HandlePresencePOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user, ok := requirePermission(a, w, r, "inbox:view")
	if !ok {
		return
	}

	var body struct {
		ConversationID string `json:"conversationId"`
		State          string `json:"state"`
	}
	raw, err := runtime.ReadLimitedBody(r, 32*1024)
	if err == nil && len(raw) > 0 {
		_ = json.Unmarshal(raw, &body)
	}
	conversationID := strings.TrimSpace(body.ConversationID)
	state := strings.ToUpper(strings.TrimSpace(body.State))
	if state == "" {
		state = "VIEWING"
	}
	if conversationID == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "conversationId required"})
		return
	}

	nowMs := time.Now().UnixMilli()
	normalizedState := "VIEWING"
	if state == "TYPING" {
		normalizedState = "TYPING"
	}
	entry := runtime.ChatPresenceViewer{
		UserID:    user.ID,
		UserName:  user.Name,
		State:     normalizedState,
		UpdatedAt: nowMs,
	}

	a.PresenceMu.Lock()
	convMap := a.LocalPresence[conversationID]
	if state == "LEFT" {
		if convMap != nil {
			delete(convMap, user.ID)
			if len(convMap) == 0 {
				delete(a.LocalPresence, conversationID)
			}
		}
	} else {
		if convMap == nil {
			convMap = make(map[string]runtime.ChatPresenceViewer)
			a.LocalPresence[conversationID] = convMap
		}
		convMap[user.ID] = entry
	}
	a.PresenceMu.Unlock()

	redisSynced := false
	if a.Redis != nil {
		key := presenceRedisKeyPrefix + conversationID
		rctx, cancel := context.WithTimeout(r.Context(), 800*time.Millisecond)
		if state == "LEFT" {
			redisSynced = a.Redis.HDel(rctx, key, user.ID).Err() == nil
		} else if encoded, err := json.Marshal(entry); err == nil {
			pipe := a.Redis.TxPipeline()
			pipe.HSet(rctx, key, user.ID, string(encoded))
			pipe.Expire(rctx, key, presenceRedisTTL)
			_, execErr := pipe.Exec(rctx)
			redisSynced = execErr == nil
		}
		cancel()
	}
	_ = redisSynced
	pruneExpiredLocalPresence(a, nowMs, presenceTTL.Milliseconds())

	viewers := getActiveViewers(a, r.Context(), conversationID, nowMs)
	a.Hub.Emit("chat:presence", map[string]any{
		"conversationId": conversationID,
		"viewers":        viewers,
	})
	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "viewers": viewers})
}

func getActiveViewers(a *runtime.App, ctx context.Context, conversationID string, nowMs int64) []runtime.ChatPresenceViewer {
	ttlMs := presenceTTL.Milliseconds()
	if a.Redis != nil {
		key := presenceRedisKeyPrefix + conversationID
		rctx, cancel := context.WithTimeout(ctx, 800*time.Millisecond)
		rawMap, err := a.Redis.HGetAll(rctx, key).Result()
		cancel()
		if err == nil {
			active := make([]runtime.ChatPresenceViewer, 0, len(rawMap))
			expired := make([]string, 0)
			for uid, rawJSON := range rawMap {
				var parsed runtime.ChatPresenceViewer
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
			sortPresenceViewersGo(active)
			syncLocalPresence(a, conversationID, active)
			return active
		}
	}

	a.PresenceMu.Lock()
	defer a.PresenceMu.Unlock()
	m := a.LocalPresence[conversationID]
	if len(m) == 0 {
		return []runtime.ChatPresenceViewer{}
	}
	active := make([]runtime.ChatPresenceViewer, 0, len(m))
	for uid, entry := range m {
		if nowMs-entry.UpdatedAt > ttlMs {
			delete(m, uid)
			continue
		}
		active = append(active, entry)
	}
	if len(m) == 0 {
		delete(a.LocalPresence, conversationID)
	}
	sortPresenceViewersGo(active)
	return active
}

func syncLocalPresence(a *runtime.App, conversationID string, viewers []runtime.ChatPresenceViewer) {
	a.PresenceMu.Lock()
	defer a.PresenceMu.Unlock()
	if len(viewers) == 0 {
		delete(a.LocalPresence, conversationID)
		return
	}
	m := make(map[string]runtime.ChatPresenceViewer, len(viewers))
	for _, v := range viewers {
		m[v.UserID] = v
	}
	a.LocalPresence[conversationID] = m
}
