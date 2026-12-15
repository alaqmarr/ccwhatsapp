package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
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
