package handlers

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"math/big"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

type failedMessageItemDTO struct {
	ID                    string  `json:"id"`
	ConversationID        string  `json:"conversationId"`
	CustomerName          string  `json:"customerName"`
	CustomerPhone         string  `json:"customerPhone"`
	AssignedStaffName     *string `json:"assignedStaffName"`
	MessageType           string  `json:"messageType"`
	TemplateName          *string `json:"templateName"`
	Body                  string  `json:"body"`
	MediaType             string  `json:"mediaType,omitempty"`
	MediaURL              string  `json:"mediaUrl,omitempty"`
	FileName              string  `json:"fileName,omitempty"`
	SenderName            string  `json:"senderName"`
	ErrorCode             string  `json:"errorCode"`
	ErrorMessage          string  `json:"errorMessage"`
	ErrorDetails          string  `json:"errorDetails"`
	ReasonCategory        string  `json:"reasonCategory"`
	WindowExpiresAt       *string `json:"windowExpiresAt"`
	WindowOpen            bool    `json:"windowOpen"`
	IsTemplate            bool    `json:"isTemplate"`
	SentOutsidePortal     bool    `json:"sentOutsidePortal"`
	CanRetry              bool    `json:"canRetry"`
	RecommendAsDocument   bool    `json:"recommendAsDocument"`
	RetryBlockedReason    string  `json:"retryBlockedReason,omitempty"`
	CreatedAt             string  `json:"createdAt"`
	CreatedAtIst          string  `json:"createdAtIst"`
}

func classifyFailedReasonCategory(errorCode string, errText string, isTemplate bool, windowOpen bool) string {
	code := strings.TrimSpace(errorCode)
	low := strings.ToLower(errText)
	switch {
	case code == "131047" || (!isTemplate && !windowOpen) || strings.Contains(low, "24-hour") || strings.Contains(low, "24 hour") || strings.Contains(low, "re-engagement"):
		return "WINDOW_CLOSED"
	case code == "131049" || strings.Contains(low, "ecosystem") || strings.Contains(low, "marketing limit") || strings.Contains(low, "healthy ecosystem"):
		return "MARKETING_LIMIT"
	case code == "131052" || code == "131053" || strings.Contains(low, "media") || strings.Contains(low, "audio") || strings.Contains(low, "upload"):
		return "MEDIA_ERROR"
	case strings.HasPrefix(code, "132") || strings.Contains(low, "template"):
		return "TEMPLATE_ERROR"
	default:
		return "OTHER"
	}
}

func canAccessConversationForFailedMsgs(user *auth.AuthenticatedUser, assignedStaffID *string) bool {
	if user == nil {
		return false
	}
	if user.Role == "DEV" || user.Role == "SUPERADMIN" || user.Role == "ADMIN" || user.Role == "MANAGER" || user.ChatFilterEnabled {
		return true
	}
	if assignedStaffID == nil || strings.TrimSpace(*assignedStaffID) == "" || strings.TrimSpace(*assignedStaffID) == "ACRIO" {
		return true
	}
	return strings.TrimSpace(*assignedStaffID) == user.ID
}

func formatIstCompactLabel(rawISO string) string {
	t, err := parseISOAny(strings.TrimSpace(rawISO))
	if err != nil {
		return rawISO
	}
	return t.In(istLocation).Format("02 Jan, 03:04 PM")
}

type bulkRetryJobItemDTO struct {
	MessageID      string  `json:"messageId"`
	ConversationID string  `json:"conversationId"`
	CustomerName   string  `json:"customerName"`
	CustomerPhone  string  `json:"customerPhone"`
	Preview        string  `json:"preview"`
	MessageType    string  `json:"messageType"`
	Stage          string  `json:"stage"` // QUEUED | PREPARING | COOLDOWN | SENDING | SENT | DELIVERED | READ | FAILED | SKIPPED
	SentMessageID  string  `json:"sentMessageId,omitempty"`
	WaMessageID    *string `json:"waMessageId,omitempty"`
	DeliveryStatus string  `json:"deliveryStatus,omitempty"`
	Error          string  `json:"error,omitempty"`
	UpdatedAt      string  `json:"updatedAt"`
}

type bulkRetryJobCountsDTO struct {
	Total     int `json:"total"`
	Queued    int `json:"queued"`
	Preparing int `json:"preparing"`
	Sending   int `json:"sending"`
	Sent      int `json:"sent"`
	Delivered int `json:"delivered"`
	Read      int `json:"read"`
	Failed    int `json:"failed"`
	Skipped   int `json:"skipped"`
}

type bulkRetryJobDTO struct {
	ID                       string                  `json:"id"`
	CreatedByUserID          string                  `json:"createdByUserId"`
	CreatedByName            string                  `json:"createdByName"`
	Status                   string                  `json:"status"` // RUNNING | PAUSED | COMPLETED | CANCELLED | RATE_LIMITED_PAUSED
	StatusNote               string                  `json:"statusNote,omitempty"`
	CreatedAt                string                  `json:"createdAt"`
	UpdatedAt                string                  `json:"updatedAt"`
	CompletedAt              *string                 `json:"completedAt,omitempty"`
	CurrentIndex             int                     `json:"currentIndex"`
	CooldownSeconds          int                     `json:"cooldownSeconds"`
	DelayMinMs               int                     `json:"delayMinMs"`
	DelayMaxMs               int                     `json:"delayMaxMs"`
	AsDocument               bool                    `json:"asDocument"`
	AsDocumentForMediaErrors bool                    `json:"asDocumentForMediaErrors"`
	Counts                   bulkRetryJobCountsDTO   `json:"counts"`
	Items                    []bulkRetryJobItemDTO   `json:"items"`
}

var (
	bulkRetryJobsMu    sync.RWMutex
	bulkRetryJobsByID  = map[string]*bulkRetryJobDTO{}
	bulkRetryJobsOrder []string
)

func computeBulkRetryCounts(items []bulkRetryJobItemDTO) bulkRetryJobCountsDTO {
	c := bulkRetryJobCountsDTO{Total: len(items)}
	for _, it := range items {
		switch it.Stage {
		case "QUEUED", "COOLDOWN":
			c.Queued++
		case "PREPARING":
			c.Preparing++
		case "SENDING":
			c.Sending++
		case "SENT":
			c.Sent++
		case "DELIVERED":
			c.Delivered++
		case "READ":
			c.Read++
		case "FAILED":
			c.Failed++
		case "SKIPPED":
			c.Skipped++
		}
	}
	return c
}

func cloneBulkRetryJobLocked(j *bulkRetryJobDTO) bulkRetryJobDTO {
	out := *j
	out.Counts = computeBulkRetryCounts(j.Items)
	itemsCopy := make([]bulkRetryJobItemDTO, len(j.Items))
	copy(itemsCopy, j.Items)
	out.Items = itemsCopy
	return out
}

func pruneBulkRetryJobsLocked(now time.Time) {
	kept := make([]string, 0, len(bulkRetryJobsOrder))
	for _, jid := range bulkRetryJobsOrder {
		j := bulkRetryJobsByID[jid]
		if j == nil {
			continue
		}
		if t, err := parseISOAny(j.UpdatedAt); err == nil && now.Sub(t) > 2*time.Hour && j.Status != "RUNNING" && j.Status != "PAUSED" {
			delete(bulkRetryJobsByID, jid)
			continue
		}
		kept = append(kept, jid)
	}
	for len(kept) > 50 {
		dropID := kept[0]
		kept = kept[1:]
		delete(bulkRetryJobsByID, dropID)
	}
	bulkRetryJobsOrder = kept
}

func emitBulkRetryJobUpdate(a *runtime.App, job bulkRetryJobDTO) {
	if a == nil || a.Hub == nil {
		return
	}
	a.Hub.Emit("failed_retry:job_update", map[string]any{
		"jobId": job.ID,
		"job":   job,
	})
}

func refreshBulkRetryDeliveryStatusesPG(ctx context.Context, a *runtime.App, jobID string) (bulkRetryJobDTO, bool) {
	bulkRetryJobsMu.RLock()
	j := bulkRetryJobsByID[jobID]
	if j == nil {
		bulkRetryJobsMu.RUnlock()
		return bulkRetryJobDTO{}, false
	}
	snap := cloneBulkRetryJobLocked(j)
	bulkRetryJobsMu.RUnlock()

	if a == nil || a.Pool == nil {
		return snap, true
	}

	sentIDs := make([]string, 0)
	for _, it := range snap.Items {
		if it.SentMessageID != "" && (it.Stage == "SENT" || it.Stage == "DELIVERED") {
			sentIDs = append(sentIDs, it.SentMessageID)
		}
	}
	if len(sentIDs) == 0 {
		return snap, true
	}

	rows, err := a.Pool.Query(ctx, `
		SELECT id, COALESCE(UPPER(delivery_status), '')
		FROM conversations.messages
		WHERE id = ANY($1)
	`, sentIDs)
	if err != nil {
		return snap, true
	}
	defer rows.Close()
	liveStatuses := map[string]string{}
	for rows.Next() {
		var mid, ds string
		if rows.Scan(&mid, &ds) == nil && mid != "" {
			liveStatuses[mid] = ds
		}
	}
	if len(liveStatuses) == 0 {
		return snap, true
	}

	nowISO := time.Now().UTC().Format(time.RFC3339Nano)
	bulkRetryJobsMu.Lock()
	defer bulkRetryJobsMu.Unlock()
	cur := bulkRetryJobsByID[jobID]
	if cur == nil {
		return snap, true
	}
	changed := false
	for idx := range cur.Items {
		sid := cur.Items[idx].SentMessageID
		if sid == "" {
			continue
		}
		ds := liveStatuses[sid]
		if ds == "" || ds == cur.Items[idx].DeliveryStatus {
			continue
		}
		switch ds {
		case "READ":
			cur.Items[idx].Stage = "READ"
			cur.Items[idx].DeliveryStatus = "READ"
			cur.Items[idx].UpdatedAt = nowISO
			changed = true
		case "DELIVERED":
			if cur.Items[idx].Stage != "READ" {
				cur.Items[idx].Stage = "DELIVERED"
				cur.Items[idx].DeliveryStatus = "DELIVERED"
				cur.Items[idx].UpdatedAt = nowISO
				changed = true
			}
		case "FAILED":
			cur.Items[idx].Stage = "FAILED"
			cur.Items[idx].DeliveryStatus = "FAILED"
			cur.Items[idx].UpdatedAt = nowISO
			changed = true
		}
	}
	if changed {
		cur.UpdatedAt = nowISO
	}
	return cloneBulkRetryJobLocked(cur), true
}

func canAccessBulkRetryJob(user *auth.AuthenticatedUser, job *bulkRetryJobDTO) bool {
	if user == nil || job == nil {
		return false
	}
	if user.Role == "DEV" || user.Role == "SUPERADMIN" || user.Role == "ADMIN" || user.Role == "MANAGER" {
		return true
	}
	return job.CreatedByUserID == user.ID
}

func randomPacingDelayMs(minMs, maxMs int) int {
	if maxMs <= minMs {
		return minMs
	}
	nBig, err := rand.Int(rand.Reader, big.NewInt(int64(maxMs-minMs+1)))
	if err != nil {
		return minMs + (maxMs-minMs)/2
	}
	return minMs + int(nBig.Int64())
}

func isMetaRateLimitErrorCode(code string, errText string) bool {
	switch strings.TrimSpace(code) {
	case "130429", "131048", "131056", "131049", "4", "80007":
		return true
	}
	low := strings.ToLower(errText)
	return strings.Contains(low, "rate limit") ||
		strings.Contains(low, "too many") ||
		strings.Contains(low, "spam") ||
		strings.Contains(low, "ecosystem")
}

func runBulkRetryJobWorker(ctx context.Context, cancel context.CancelFunc, a *runtime.App, jobID string, user *auth.AuthenticatedUser) {
	defer cancel()
	consecutiveRateLimits := 0

	sleepWithControl := func(totalMs int, updateCooldownOnJob bool) bool {
		remaining := totalMs
		lastSec := -1
		for remaining > 0 {
			bulkRetryJobsMu.Lock()
			j := bulkRetryJobsByID[jobID]
			if j == nil || j.Status == "CANCELLED" {
				bulkRetryJobsMu.Unlock()
				return false
			}
			if j.Status == "PAUSED" || j.Status == "RATE_LIMITED_PAUSED" {
				if j.CooldownSeconds != 0 {
					j.CooldownSeconds = 0
					j.UpdatedAt = time.Now().UTC().Format(time.RFC3339Nano)
					emitBulkRetryJobUpdate(a, cloneBulkRetryJobLocked(j))
				}
				bulkRetryJobsMu.Unlock()
				select {
				case <-ctx.Done():
					return false
				case <-time.After(250 * time.Millisecond):
				}
				continue
			}
			if updateCooldownOnJob {
				sec := (remaining + 999) / 1000
				if sec != lastSec {
					lastSec = sec
					j.CooldownSeconds = sec
					j.UpdatedAt = time.Now().UTC().Format(time.RFC3339Nano)
					emitBulkRetryJobUpdate(a, cloneBulkRetryJobLocked(j))
				}
			}
			bulkRetryJobsMu.Unlock()

			step := 250
			if remaining < step {
				step = remaining
			}
			select {
			case <-ctx.Done():
				return false
			case <-time.After(time.Duration(step) * time.Millisecond):
			}
			remaining -= step
		}
		if updateCooldownOnJob {
			bulkRetryJobsMu.Lock()
			if j := bulkRetryJobsByID[jobID]; j != nil && j.CooldownSeconds != 0 {
				j.CooldownSeconds = 0
				j.UpdatedAt = time.Now().UTC().Format(time.RFC3339Nano)
			}
			bulkRetryJobsMu.Unlock()
		}
		return true
	}

	bulkRetryJobsMu.RLock()
	j0 := bulkRetryJobsByID[jobID]
	itemCount := 0
	if j0 != nil {
		itemCount = len(j0.Items)
	}
	bulkRetryJobsMu.RUnlock()

	for idx := 0; idx < itemCount; idx++ {
		for {
			bulkRetryJobsMu.RLock()
			j := bulkRetryJobsByID[jobID]
			if j == nil || j.Status == "CANCELLED" {
				bulkRetryJobsMu.RUnlock()
				return
			}
			st := j.Status
			bulkRetryJobsMu.RUnlock()
			if st == "RUNNING" {
				break
			}
			select {
			case <-ctx.Done():
				return
			case <-time.After(250 * time.Millisecond):
			}
		}

		nowISO := time.Now().UTC().Format(time.RFC3339Nano)
		var (
			msgID, convID            string
			useDocOverride, useMedia bool
			custPhone                string
		)
		bulkRetryJobsMu.Lock()
		j := bulkRetryJobsByID[jobID]
		if j == nil || j.Status == "CANCELLED" {
			bulkRetryJobsMu.Unlock()
			return
		}
		if idx >= len(j.Items) {
			bulkRetryJobsMu.Unlock()
			break
		}
		j.CurrentIndex = idx
		j.CooldownSeconds = 0
		j.UpdatedAt = nowISO
		j.Items[idx].Stage = "PREPARING"
		j.Items[idx].UpdatedAt = nowISO
		msgID = j.Items[idx].MessageID
		custPhone = j.Items[idx].CustomerPhone
		useDocOverride = j.AsDocument
		useMedia = j.AsDocumentForMediaErrors
		snap := cloneBulkRetryJobLocked(j)
		bulkRetryJobsMu.Unlock()
		emitBulkRetryJobUpdate(a, snap)

		var (
			dir, deliveryStatus, errCode string
			sentOutsidePortal            bool
			metaRaw                      *string
		)
		err := a.Pool.QueryRow(ctx, `
			SELECT conversation_id, COALESCE(direction, ''), COALESCE(delivery_status, ''), metadata_json
			FROM conversations.messages
			WHERE id = $1
			LIMIT 1
		`, msgID).Scan(&convID, &dir, &deliveryStatus, &metaRaw)
		if err == nil && metaRaw != nil && strings.TrimSpace(*metaRaw) != "" {
			var mm map[string]any
			if json.Unmarshal([]byte(*metaRaw), &mm) == nil && mm != nil {
				errCode = strings.TrimSpace(anyToStr(mm["errorCode"]))
				sentOutsidePortal, _ = mm["externalOutbound"].(bool)
			}
		}

		markTerminal := func(stage, ds, errMsg, sentID string, waID *string) {
			ts := time.Now().UTC().Format(time.RFC3339Nano)
			bulkRetryJobsMu.Lock()
			cur := bulkRetryJobsByID[jobID]
			if cur != nil && idx < len(cur.Items) && cur.Status != "CANCELLED" {
				cur.Items[idx].Stage = stage
				cur.Items[idx].DeliveryStatus = ds
				cur.Items[idx].Error = errMsg
				if sentID != "" {
					cur.Items[idx].SentMessageID = sentID
				}
				if waID != nil {
					cur.Items[idx].WaMessageID = waID
				}
				cur.Items[idx].UpdatedAt = ts
				cur.UpdatedAt = ts
				snapOut := cloneBulkRetryJobLocked(cur)
				bulkRetryJobsMu.Unlock()
				emitBulkRetryJobUpdate(a, snapOut)
				return
			}
			bulkRetryJobsMu.Unlock()
		}

		if err != nil || dir != "OUTBOUND" {
			markTerminal("SKIPPED", "", "Message not found.", "", nil)
		} else if deliveryStatus != "FAILED" {
			markTerminal("SKIPPED", deliveryStatus, "Message already retried or sent.", "", nil)
		} else if sentOutsidePortal {
			markTerminal("SKIPPED", "", "Sent outside this desk.", "", nil)
		} else {
			conv, cOK := loadDetailConvRowPG(ctx, a, convID)
			if !cOK || !canAccessConversationForFailedMsgs(user, conv.AssignedStaffID) {
				markTerminal("SKIPPED", "", "Conversation access unavailable.", "", nil)
			} else {
				tsSend := time.Now().UTC().Format(time.RFC3339Nano)
				bulkRetryJobsMu.Lock()
				if cur := bulkRetryJobsByID[jobID]; cur != nil && idx < len(cur.Items) {
					cur.Items[idx].Stage = "SENDING"
					cur.Items[idx].UpdatedAt = tsSend
					cur.UpdatedAt = tsSend
					snapSend := cloneBulkRetryJobLocked(cur)
					bulkRetryJobsMu.Unlock()
					emitBulkRetryJobUpdate(a, snapSend)
				} else {
					bulkRetryJobsMu.Unlock()
				}

				useDoc := useDocOverride || (useMedia && errCode == "131053")
				res := retryOutboundMessagePG(ctx, a, conv, msgID, useDoc, false)
				if res.WindowClosed {
					markTerminal("SKIPPED", "", res.Error, "", nil)
				} else if res.Ok {
					consecutiveRateLimits = 0
					stageOut := "SENT"
					switch strings.ToUpper(strings.TrimSpace(res.DeliveryStatus)) {
					case "DELIVERED":
						stageOut = "DELIVERED"
					case "READ":
						stageOut = "READ"
					}
					markTerminal(stageOut, res.DeliveryStatus, "", res.MessageID, res.WaMessageID)
				} else {
					resCodeStr := strings.TrimSpace(anyToStr(res.ErrorCode))
					if isMetaRateLimitErrorCode(resCodeStr, res.Error) {
						consecutiveRateLimits++
					} else {
						consecutiveRateLimits = 0
					}
					markTerminal("FAILED", res.DeliveryStatus, res.Error, res.MessageID, res.WaMessageID)

					if consecutiveRateLimits >= 3 && idx < itemCount-1 {
						tsPause := time.Now().UTC().Format(time.RFC3339Nano)
						bulkRetryJobsMu.Lock()
						if cur := bulkRetryJobsByID[jobID]; cur != nil && cur.Status == "RUNNING" {
							cur.Status = "RATE_LIMITED_PAUSED"
							cur.StatusNote = "Paused automatically to protect your WhatsApp number after Meta delivery limit responses. Resume in a few minutes."
							cur.UpdatedAt = tsPause
							snapPause := cloneBulkRetryJobLocked(cur)
							bulkRetryJobsMu.Unlock()
							emitBulkRetryJobUpdate(a, snapPause)
						} else {
							bulkRetryJobsMu.Unlock()
						}
					} else if consecutiveRateLimits > 0 && idx < itemCount-1 {
						tsWait := time.Now().UTC().Format(time.RFC3339Nano)
						bulkRetryJobsMu.Lock()
						if cur := bulkRetryJobsByID[jobID]; cur != nil && cur.Status == "RUNNING" {
							cur.StatusNote = "Meta delivery limit noticed. Cooling down 15 seconds before continuing..."
							cur.UpdatedAt = tsWait
						}
						bulkRetryJobsMu.Unlock()
						if !sleepWithControl(15000, true) {
							return
						}
						bulkRetryJobsMu.Lock()
						if cur := bulkRetryJobsByID[jobID]; cur != nil {
							cur.StatusNote = ""
						}
						bulkRetryJobsMu.Unlock()
					}
				}
			}
		}

		if idx < itemCount-1 {
			nextPhone := ""
			tsNext := time.Now().UTC().Format(time.RFC3339Nano)
			bulkRetryJobsMu.Lock()
			if cur := bulkRetryJobsByID[jobID]; cur != nil && idx+1 < len(cur.Items) && cur.Status == "RUNNING" {
				nextPhone = cur.Items[idx+1].CustomerPhone
				cur.Items[idx+1].Stage = "COOLDOWN"
				cur.Items[idx+1].UpdatedAt = tsNext
			}
			bulkRetryJobsMu.Unlock()

			delayMs := randomPacingDelayMs(2500, 4000)
			if custPhone != "" && nextPhone == custPhone {
				delayMs = 4000
			}
			if !sleepWithControl(delayMs, true) {
				return
			}
		}
	}

	doneISO := time.Now().UTC().Format(time.RFC3339Nano)
	bulkRetryJobsMu.Lock()
	if j := bulkRetryJobsByID[jobID]; j != nil && j.Status != "CANCELLED" {
		j.Status = "COMPLETED"
		j.StatusNote = ""
		j.CooldownSeconds = 0
		j.CompletedAt = &doneISO
		j.UpdatedAt = doneISO
		snapDone := cloneBulkRetryJobLocked(j)
		bulkRetryJobsMu.Unlock()
		emitBulkRetryJobUpdate(a, snapDone)
		return
	}
	bulkRetryJobsMu.Unlock()
}

func HandleFailedMessagesGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, ok := requirePermission(a, w, r, "inbox:view")
	if !ok {
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "Database unavailable."})
		return
	}

	q := r.URL.Query()
	if jobID := strings.TrimSpace(q.Get("jobId")); jobID != "" {
		bulkRetryJobsMu.RLock()
		j := bulkRetryJobsByID[jobID]
		allowed := canAccessBulkRetryJob(user, j)
		bulkRetryJobsMu.RUnlock()
		if j == nil {
			runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Retry job not found."})
			return
		}
		if !allowed {
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Forbidden."})
			return
		}
		refreshed, found := refreshBulkRetryDeliveryStatusesPG(ctx, a, jobID)
		if !found {
			runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Retry job not found."})
			return
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "job": refreshed})
		return
	}

	if q.Get("activeJobs") == "1" {
		now := time.Now().UTC()
		jobsOut := make([]bulkRetryJobDTO, 0)
		bulkRetryJobsMu.RLock()
		for _, jid := range bulkRetryJobsOrder {
			j := bulkRetryJobsByID[jid]
			if j == nil || !canAccessBulkRetryJob(user, j) {
				continue
			}
			isLive := j.Status == "RUNNING" || j.Status == "PAUSED" || j.Status == "RATE_LIMITED_PAUSED"
			isRecent := false
			if t, err := parseISOAny(j.UpdatedAt); err == nil && now.Sub(t) <= 15*time.Minute {
				isRecent = true
			}
			if isLive || isRecent {
				jobsOut = append(jobsOut, cloneBulkRetryJobLocked(j))
			}
		}
		bulkRetryJobsMu.RUnlock()
		sort.Slice(jobsOut, func(i, j int) bool {
			return jobsOut[i].CreatedAt > jobsOut[j].CreatedAt
		})
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "jobs": jobsOut})
		return
	}
	search := strings.ToLower(strings.TrimSpace(q.Get("q")))
	reasonFilter := strings.ToUpper(firstNonEmptyStr(q.Get("reason"), "ALL"))
	typeFilter := strings.ToUpper(firstNonEmptyStr(q.Get("type"), "ALL"))
	rangeFilter := strings.ToLower(firstNonEmptyStr(q.Get("range"), "30d"))
	limit := 150
	if rawLim := strings.TrimSpace(q.Get("limit")); rawLim != "" {
		if n, err := strconv.Atoi(rawLim); err == nil {
			if n < 1 {
				limit = 1
			} else if n > 500 {
				limit = 500
			} else {
				limit = n
			}
		}
	}

	now := time.Now().UTC()
	var cutoffISO string
	switch rangeFilter {
	case "24h":
		cutoffISO = now.Add(-24 * time.Hour).Format("2006-01-02T15:04:05.000Z")
	case "7d":
		cutoffISO = now.Add(-7 * 24 * time.Hour).Format("2006-01-02T15:04:05.000Z")
	case "all":
		cutoffISO = ""
	default:
		rangeFilter = "30d"
		cutoffISO = now.Add(-30 * 24 * time.Hour).Format("2006-01-02T15:04:05.000Z")
	}

	canSeeAll := user.Role == "DEV" || user.Role == "SUPERADMIN" || user.Role == "ADMIN" || user.Role == "MANAGER" || user.ChatFilterEnabled

	var where []string
	var args []any
	addArg := func(v any) string {
		args = append(args, v)
		return fmt.Sprintf("$%d", len(args))
	}
	where = append(where, "m.direction = 'OUTBOUND'", "m.delivery_status = 'FAILED'")
	if cutoffISO != "" {
		where = append(where, "m.created_at >= "+addArg(cutoffISO))
	}
	if !canSeeAll {
		p := addArg(user.ID)
		where = append(where, fmt.Sprintf("(c.assigned_staff_id = %s OR c.assigned_staff_id = 'ACRIO' OR c.assigned_staff_id IS NULL OR c.assigned_staff_id = '')", p))
	}

	sqlQuery := fmt.Sprintf(`
		SELECT m.id, m.conversation_id, COALESCE(c.customer_name, ''), COALESCE(c.customer_phone, ''),
		       c.assigned_staff_name, COALESCE(m.message_type, 'TEXT'), m.template_name,
		       COALESCE(m.body, ''), COALESCE(m.sender_name, 'Staff'), m.metadata_json,
		       c.window_expires_at, COALESCE(m.created_at, '')
		FROM conversations.messages m
		JOIN conversations.conversations c ON c.id = m.conversation_id
		WHERE %s
		ORDER BY m.created_at DESC
		LIMIT 2000
	`, strings.Join(where, " AND "))

	rows, err := a.Pool.Query(ctx, sqlQuery, args...)
	if err != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to load failed messages."})
		return
	}
	defer rows.Close()

	var (
		totalFailed         int
		retryableNow        int
		windowClosedCount   int
		mediaErrorCount     int
		marketingLimitCount int
		templateErrorCount  int
		otherErrorCount     int
		filtered            []failedMessageItemDTO
	)

	for rows.Next() {
		var (
			id, convID, custName, custPhone, msgType, msgBody, senderName, createdAt string
			assignedName, tplName, metaRaw, winExp                                 *string
		)
		if rows.Scan(&id, &convID, &custName, &custPhone, &assignedName, &msgType, &tplName, &msgBody, &senderName, &metaRaw, &winExp, &createdAt) != nil {
			continue
		}

		meta := map[string]any{}
		if metaRaw != nil && strings.TrimSpace(*metaRaw) != "" {
			_ = json.Unmarshal([]byte(*metaRaw), &meta)
		}
		rawMedia, _ := meta["media"].(map[string]any)
		mediaURL := firstNonEmptyStr(strings.TrimSpace(anyToStr(meta["mediaUrl"])), strings.TrimSpace(anyToStr(meta["imageUrl"])), strings.TrimSpace(anyToStr(rawMedia["downloadUrl"])))
		mediaType := strings.ToUpper(strings.TrimSpace(firstNonEmptyStr(anyToStr(meta["mediaType"]), func() string {
			if msgType == "IMAGE" || msgType == "VIDEO" || msgType == "AUDIO" || msgType == "DOCUMENT" {
				return msgType
			}
			return ""
		}())))
		fileName := firstNonEmptyStr(strings.TrimSpace(anyToStr(meta["fileName"])), strings.TrimSpace(anyToStr(meta["filename"])), strings.TrimSpace(anyToStr(rawMedia["filename"])))
		sentOutsidePortal, _ := meta["externalOutbound"].(bool)

		errCode := strings.TrimSpace(anyToStr(meta["errorCode"]))
		errCodeNum, _ := strconv.Atoi(errCode)
		rawErrMsg := firstNonEmptyStr(strings.TrimSpace(anyToStr(meta["errorMessage"])), "Message could not be delivered on WhatsApp.")
		rawErrDetails := strings.TrimSpace(anyToStr(meta["errorDetails"]))
		sumText, sugText := explainMetaWhatsAppErrorGo(errCodeNum, rawErrMsg)
		errMsgOut := firstNonEmptyStr(sumText, rawErrMsg)
		errDetOut := firstNonEmptyStr(rawErrDetails, sugText)

		tplStr := ""
		if tplName != nil {
			tplStr = strings.TrimSpace(*tplName)
		}
		isTemplate := msgType == "TEMPLATE" || tplStr != ""
		windowOpen := isWhatsAppServiceWindowOpenGo(winExp, now)
		reasonCat := classifyFailedReasonCategory(errCode, errMsgOut+" "+errDetOut, isTemplate, windowOpen)

		canRetry := true
		blockedReason := ""
		if sentOutsidePortal {
			canRetry = false
			blockedReason = "Sent outside this desk so original text is not stored here."
		} else if !isTemplate && !windowOpen {
			canRetry = false
			blockedReason = "24-hour customer chat window is closed. Send a template in chat."
		}

		recommendAsDoc := errCode == "131053" && mediaURL != ""

		totalFailed++
		if canRetry {
			retryableNow++
		}
		switch reasonCat {
		case "WINDOW_CLOSED":
			windowClosedCount++
		case "MEDIA_ERROR":
			mediaErrorCount++
		case "MARKETING_LIMIT":
			marketingLimitCount++
		case "TEMPLATE_ERROR":
			templateErrorCount++
		default:
			otherErrorCount++
		}

		if reasonFilter == "READY" {
			if !canRetry {
				continue
			}
		} else if reasonFilter != "ALL" && reasonCat != reasonFilter {
			continue
		}

		switch typeFilter {
		case "TEXT":
			if isTemplate || mediaType != "" {
				continue
			}
		case "TEMPLATE":
			if !isTemplate {
				continue
			}
		case "MEDIA":
			if mediaType == "" && msgType != "IMAGE" && msgType != "VIDEO" && msgType != "AUDIO" && msgType != "DOCUMENT" {
				continue
			}
		}

		if search != "" {
			hay := strings.ToLower(custName + " " + custPhone + " " + msgBody + " " + tplStr + " " + errCode + " " + errMsgOut + " " + errDetOut + " " + fileName)
			if !strings.Contains(hay, search) {
				continue
			}
		}

		if len(filtered) < limit {
			filtered = append(filtered, failedMessageItemDTO{
				ID:                  id,
				ConversationID:      convID,
				CustomerName:        firstNonEmptyStr(custName, custPhone, "Customer"),
				CustomerPhone:       custPhone,
				AssignedStaffName:   assignedName,
				MessageType:         msgType,
				TemplateName:        tplName,
				Body:                msgBody,
				MediaType:           mediaType,
				MediaURL:            mediaURL,
				FileName:            fileName,
				SenderName:          firstNonEmptyStr(senderName, "Staff"),
				ErrorCode:           errCode,
				ErrorMessage:        errMsgOut,
				ErrorDetails:        errDetOut,
				ReasonCategory:      reasonCat,
				WindowExpiresAt:     winExp,
				WindowOpen:          windowOpen,
				IsTemplate:          isTemplate,
				SentOutsidePortal:   sentOutsidePortal,
				CanRetry:            canRetry,
				RecommendAsDocument: recommendAsDoc,
				RetryBlockedReason:  blockedReason,
				CreatedAt:           createdAt,
				CreatedAtIst:        formatIstCompactLabel(createdAt),
			})
		}
	}

	if filtered == nil {
		filtered = []failedMessageItemDTO{}
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":     true,
		"range":  rangeFilter,
		"items":  filtered,
		"canBulkRetry": auth.HasPermission(user.Role, "inbox:reply", user.Status),
		"summary": map[string]any{
			"totalFailed":         totalFailed,
			"retryableNow":        retryableNow,
			"windowClosedCount":   windowClosedCount,
			"mediaErrorCount":     mediaErrorCount,
			"marketingLimitCount": marketingLimitCount,
			"templateErrorCount":  templateErrorCount,
			"otherErrorCount":     otherErrorCount,
		},
	})
}

func HandleFailedMessagesPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, ok := requirePermission(a, w, r, "inbox:reply")
	if !ok {
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "Database unavailable."})
		return
	}

	raw, _ := runtime.ReadLimitedBody(r, 512*1024)
	var body struct {
		Action                   string   `json:"action"`
		JobID                    string   `json:"jobId"`
		MessageID                string   `json:"messageId"`
		MessageIDs               []string `json:"messageIds"`
		AsDocument               bool     `json:"asDocument"`
		AsDocumentForMediaErrors bool     `json:"asDocumentForMediaErrors"`
		ForceSandbox             bool     `json:"forceSandbox"`
	}
	if err := json.Unmarshal(raw, &body); err != nil {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Invalid JSON body."})
		return
	}

	action := strings.TrimSpace(body.Action)
	if action == "" {
		if len(body.MessageIDs) > 0 {
			action = "bulk_retry"
		} else {
			action = "retry_one"
		}
	}

	type lookupRow struct {
		msgID             string
		convID            string
		dir               string
		deliveryStatus    string
		errCode           string
		sentOutsidePortal bool
	}

	loadMsgMeta := func(id string) (lookupRow, bool) {
		var (
			lr      lookupRow
			metaRaw *string
		)
		err := a.Pool.QueryRow(ctx, `
			SELECT id, conversation_id, COALESCE(direction, ''), COALESCE(delivery_status, ''), metadata_json
			FROM conversations.messages
			WHERE id = $1
			LIMIT 1
		`, id).Scan(&lr.msgID, &lr.convID, &lr.dir, &lr.deliveryStatus, &metaRaw)
		if err != nil || lr.msgID == "" {
			return lr, false
		}
		if metaRaw != nil && strings.TrimSpace(*metaRaw) != "" {
			var mm map[string]any
			if json.Unmarshal([]byte(*metaRaw), &mm) == nil && mm != nil {
				lr.errCode = strings.TrimSpace(anyToStr(mm["errorCode"]))
				lr.sentOutsidePortal, _ = mm["externalOutbound"].(bool)
			}
		}
		return lr, true
	}

	if action == "retry_one" {
		msgID := strings.TrimSpace(body.MessageID)
		if msgID == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "messageId is required."})
			return
		}
		lr, found := loadMsgMeta(msgID)
		if !found || lr.dir != "OUTBOUND" {
			runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Failed message not found."})
			return
		}
		conv, cOK := loadDetailConvRowPG(ctx, a, lr.convID)
		if !cOK {
			runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Conversation not found."})
			return
		}
		if !canAccessConversationForFailedMsgs(user, conv.AssignedStaffID) {
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "You do not have access to this conversation."})
			return
		}
		if lr.sentOutsidePortal {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "This message was sent outside the desk, so original text cannot be retried automatically."})
			return
		}
		res := retryOutboundMessagePG(ctx, a, conv, msgID, body.AsDocument, body.ForceSandbox)
		if res.HTTPStatus != http.StatusOK {
			payload := map[string]any{"ok": false, "error": res.Error}
			if res.WindowClosed {
				payload["windowClosed"] = true
			}
			runtime.WriteJSON(w, res.HTTPStatus, payload)
			return
		}
		var errVal any
		if !res.Ok && res.Error != "" {
			errVal = res.Error
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":             res.Ok,
			"messageId":      res.MessageID,
			"conversationId": res.ConversationID,
			"messageType":    res.MessageType,
			"deliveryStatus": res.DeliveryStatus,
			"error":          errVal,
		})
		return
	}

	if action == "start_bulk_retry_job" {
		seen := make(map[string]struct{}, len(body.MessageIDs))
		ids := make([]string, 0, len(body.MessageIDs))
		for _, rawID := range body.MessageIDs {
			clean := strings.TrimSpace(rawID)
			if clean == "" {
				continue
			}
			if _, exists := seen[clean]; exists {
				continue
			}
			seen[clean] = struct{}{}
			ids = append(ids, clean)
			if len(ids) >= 100 {
				break
			}
		}
		if len(ids) == 0 {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Select at least one failed message to retry."})
			return
		}

		rows, qErr := a.Pool.Query(ctx, `
			SELECT m.id, m.conversation_id, COALESCE(c.customer_name, ''), COALESCE(c.customer_phone, ''),
			       COALESCE(m.message_type, 'TEXT'), m.template_name, COALESCE(m.body, ''),
			       c.assigned_staff_id
			FROM conversations.messages m
			JOIN conversations.conversations c ON c.id = m.conversation_id
			WHERE m.id = ANY($1) AND m.direction = 'OUTBOUND'
		`, ids)
		if qErr != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to prepare retry job."})
			return
		}
		type metaRow struct {
			convID, custName, custPhone, msgType, body string
			tplName, assignedStaffID                   *string
		}
		byID := map[string]metaRow{}
		for rows.Next() {
			var mid string
			var mr metaRow
			if rows.Scan(&mid, &mr.convID, &mr.custName, &mr.custPhone, &mr.msgType, &mr.tplName, &mr.body, &mr.assignedStaffID) == nil {
				byID[mid] = mr
			}
		}
		rows.Close()

		nowISO := time.Now().UTC().Format(time.RFC3339Nano)
		items := make([]bulkRetryJobItemDTO, 0, len(ids))
		for _, id := range ids {
			mr, found := byID[id]
			if !found || !canAccessConversationForFailedMsgs(user, mr.assignedStaffID) {
				continue
			}
			preview := strings.TrimSpace(mr.body)
			if preview == "" && mr.tplName != nil && strings.TrimSpace(*mr.tplName) != "" {
				preview = "Template: " + strings.TrimSpace(*mr.tplName)
			}
			if preview == "" {
				preview = mr.msgType + " message"
			}
			if len(preview) > 120 {
				preview = preview[:117] + "..."
			}
			items = append(items, bulkRetryJobItemDTO{
				MessageID:      id,
				ConversationID: mr.convID,
				CustomerName:   firstNonEmptyStr(strings.TrimSpace(mr.custName), mr.custPhone, "Customer"),
				CustomerPhone:  strings.TrimSpace(mr.custPhone),
				Preview:        preview,
				MessageType:    mr.msgType,
				Stage:          "QUEUED",
				UpdatedAt:      nowISO,
			})
		}
		if len(items) == 0 {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "No accessible failed messages found to retry."})
			return
		}

		jobID := randomHexID("rjob_", 6)
		job := &bulkRetryJobDTO{
			ID:                       jobID,
			CreatedByUserID:          user.ID,
			CreatedByName:            user.Name,
			Status:                   "RUNNING",
			CreatedAt:                nowISO,
			UpdatedAt:                nowISO,
			CurrentIndex:             0,
			CooldownSeconds:          0,
			DelayMinMs:               2500,
			DelayMaxMs:               4000,
			AsDocument:               body.AsDocument,
			AsDocumentForMediaErrors: body.AsDocumentForMediaErrors,
			Items:                    items,
		}
		job.Counts = computeBulkRetryCounts(job.Items)

		bulkRetryJobsMu.Lock()
		pruneBulkRetryJobsLocked(time.Now().UTC())
		bulkRetryJobsByID[jobID] = job
		bulkRetryJobsOrder = append(bulkRetryJobsOrder, jobID)
		snap := cloneBulkRetryJobLocked(job)
		bulkRetryJobsMu.Unlock()

		emitBulkRetryJobUpdate(a, snap)
		userCopy := *user
		bgCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Minute)
		go runBulkRetryJobWorker(bgCtx, cancel, a, jobID, &userCopy)

		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "job": snap})
		return
	}

	if action == "pause_bulk_retry_job" || action == "resume_bulk_retry_job" || action == "cancel_bulk_retry_job" {
		jobID := strings.TrimSpace(body.JobID)
		if jobID == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "jobId is required."})
			return
		}
		nowISO := time.Now().UTC().Format(time.RFC3339Nano)
		bulkRetryJobsMu.Lock()
		j := bulkRetryJobsByID[jobID]
		if j == nil {
			bulkRetryJobsMu.Unlock()
			runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Retry job not found."})
			return
		}
		if !canAccessBulkRetryJob(user, j) {
			bulkRetryJobsMu.Unlock()
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Forbidden."})
			return
		}
		switch action {
		case "pause_bulk_retry_job":
			if j.Status == "RUNNING" {
				j.Status = "PAUSED"
				j.CooldownSeconds = 0
				j.StatusNote = "Paused by " + user.Name
				j.UpdatedAt = nowISO
			}
		case "resume_bulk_retry_job":
			if j.Status == "PAUSED" || j.Status == "RATE_LIMITED_PAUSED" {
				j.Status = "RUNNING"
				j.StatusNote = ""
				j.UpdatedAt = nowISO
			}
		case "cancel_bulk_retry_job":
			if j.Status != "COMPLETED" && j.Status != "CANCELLED" {
				j.Status = "CANCELLED"
				j.CooldownSeconds = 0
				j.StatusNote = "Cancelled by " + user.Name
				j.CompletedAt = &nowISO
				j.UpdatedAt = nowISO
				for idx := range j.Items {
					if j.Items[idx].Stage == "QUEUED" || j.Items[idx].Stage == "COOLDOWN" || j.Items[idx].Stage == "PREPARING" {
						j.Items[idx].Stage = "SKIPPED"
						j.Items[idx].Error = "Cancelled by staff"
						j.Items[idx].UpdatedAt = nowISO
					}
				}
			}
		}
		snap := cloneBulkRetryJobLocked(j)
		bulkRetryJobsMu.Unlock()
		emitBulkRetryJobUpdate(a, snap)
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "job": snap})
		return
	}

	if action == "bulk_retry" {
		seen := make(map[string]struct{}, len(body.MessageIDs))
		ids := make([]string, 0, len(body.MessageIDs))
		for _, rawID := range body.MessageIDs {
			clean := strings.TrimSpace(rawID)
			if clean == "" {
				continue
			}
			if _, ok := seen[clean]; ok {
				continue
			}
			seen[clean] = struct{}{}
			ids = append(ids, clean)
			if len(ids) >= 50 {
				break
			}
		}
		if len(ids) == 0 {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Select at least one failed message to retry."})
			return
		}

		type itemResult struct {
			MessageID      string `json:"messageId"`
			ConversationID string `json:"conversationId,omitempty"`
			CustomerName   string `json:"customerName,omitempty"`
			Status         string `json:"status"` // SUCCEEDED | FAILED | SKIPPED
			DeliveryStatus string `json:"deliveryStatus,omitempty"`
			Error          string `json:"error,omitempty"`
		}

		results := make([]itemResult, 0, len(ids))
		succeededCnt, failedCnt, skippedCnt := 0, 0, 0

	bulkLoop:
		for idx, msgID := range ids {
			lr, found := loadMsgMeta(msgID)
			if !found || lr.dir != "OUTBOUND" {
				skippedCnt++
				results = append(results, itemResult{MessageID: msgID, Status: "SKIPPED", Error: "Message not found."})
				continue
			}
			if lr.deliveryStatus != "FAILED" {
				skippedCnt++
				results = append(results, itemResult{MessageID: msgID, ConversationID: lr.convID, Status: "SKIPPED", DeliveryStatus: lr.deliveryStatus, Error: "Message is no longer marked failed."})
				continue
			}
			conv, cOK := loadDetailConvRowPG(ctx, a, lr.convID)
			if !cOK || !canAccessConversationForFailedMsgs(user, conv.AssignedStaffID) {
				skippedCnt++
				results = append(results, itemResult{MessageID: msgID, ConversationID: lr.convID, Status: "SKIPPED", Error: "Conversation access unavailable."})
				continue
			}
			if lr.sentOutsidePortal {
				skippedCnt++
				results = append(results, itemResult{MessageID: msgID, ConversationID: lr.convID, CustomerName: conv.CustomerName, Status: "SKIPPED", Error: "Sent outside this desk."})
				continue
			}
			useDoc := body.AsDocument || (body.AsDocumentForMediaErrors && lr.errCode == "131053")
			res := retryOutboundMessagePG(ctx, a, conv, msgID, useDoc, body.ForceSandbox)
			if res.WindowClosed {
				skippedCnt++
				results = append(results, itemResult{
					MessageID:      msgID,
					ConversationID: lr.convID,
					CustomerName:   conv.CustomerName,
					Status:         "SKIPPED",
					Error:          res.Error,
				})
			} else if res.Ok {
				succeededCnt++
				results = append(results, itemResult{
					MessageID:      msgID,
					ConversationID: lr.convID,
					CustomerName:   conv.CustomerName,
					Status:         "SUCCEEDED",
					DeliveryStatus: res.DeliveryStatus,
				})
			} else {
				failedCnt++
				results = append(results, itemResult{
					MessageID:      msgID,
					ConversationID: lr.convID,
					CustomerName:   conv.CustomerName,
					Status:         "FAILED",
					DeliveryStatus: res.DeliveryStatus,
					Error:          res.Error,
				})
			}

			if idx < len(ids)-1 && !body.ForceSandbox {
				select {
				case <-ctx.Done():
					break bulkLoop
				case <-time.After(120 * time.Millisecond):
				}
			}
		}

		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":             true,
			"totalRequested": len(ids),
			"succeededCount": succeededCnt,
			"failedCount":    failedCnt,
			"skippedCount":   skippedCnt,
			"results":        results,
		})
		return
	}

	runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Unsupported action."})
}
