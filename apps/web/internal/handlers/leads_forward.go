package handlers

import (
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

var (
	reLeadPhoneScan = regexp.MustCompile(`(?:\+?91[\s.\x{2013}]*)?([6-9]\d{4}[\s.]*\d{5}|[6-9]\d{9})|\+\d[\d\s.\-]{8,16}\d`)
	reLeadCustLine  = regexp.MustCompile(`(?im)^\s*(?:customer(?:\s*name)?|name|client)\s*:\s*([^\n]+)$`)
)

func HandleLeadsForwardPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, ok := requirePermission(a, w, r, "inbox:view")
	if !ok {
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "Database unavailable."})
		return
	}

	rawBytes, _ := runtime.ReadLimitedBody(r, 2<<20)
	var body map[string]any
	_ = json.Unmarshal(rawBytes, &body)
	if body == nil {
		body = map[string]any{}
	}

	leadID := strings.TrimSpace(jdCleanStr(body["leadId"], 120))
	targetStaffID := strings.TrimSpace(jdCleanStr(body["targetStaffId"], 120))
	noteText := strings.TrimSpace(jdCleanStr(body["note"], 1200))
	sourceConvID := strings.TrimSpace(jdCleanStr(body["conversationId"], 120))

	hasAssignPerm := auth.HasPermission(user.Role, "inbox:assign_chats", user.Status)
	if !hasAssignPerm {
		allowedOwn := false
		if strings.HasPrefix(leadID, "fw_") {
			rawFwID := strings.TrimPrefix(leadID, "fw_")
			var fwStaffID string
			if a.Pool.QueryRow(ctx, `SELECT COALESCE(staff_id, '') FROM conversations.lead_forwards WHERE id = $1 LIMIT 1`, rawFwID).Scan(&fwStaffID) == nil && fwStaffID == user.ID {
				allowedOwn = true
			}
		} else if sourceConvID != "" {
			var convStaffID string
			if a.Pool.QueryRow(ctx, `SELECT COALESCE(assigned_staff_id, '') FROM conversations.conversations WHERE id = $1 LIMIT 1`, sourceConvID).Scan(&convStaffID) == nil && (convStaffID == user.ID || convStaffID == "" || convStaffID == "ACRIO") {
				allowedOwn = true
			}
		} else if leadID != "" {
			var cqStaffID string
			if a.Pool.QueryRow(ctx, `SELECT COALESCE(assigned_staff_id, '') FROM conversations.call_dispatch_queue WHERE id = $1 LIMIT 1`, leadID).Scan(&cqStaffID) == nil && (cqStaffID == user.ID || cqStaffID == "") {
				allowedOwn = true
			}
		} else {
			allowedOwn = true
		}
		if !allowedOwn {
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "You can only forward leads assigned to you."})
			return
		}
	}

	type fwdItem struct {
		Kind      string `json:"kind"`
		Text      string `json:"text,omitempty"`
		MediaID   string `json:"mediaId,omitempty"`
		FileName  string `json:"fileName,omitempty"`
		MimeType  string `json:"mimeType,omitempty"`
		At        int64  `json:"at"`
	}
	var items []fwdItem

	if strings.HasPrefix(leadID, "fw_") {
		rawFwID := strings.TrimPrefix(leadID, "fw_")
		var fwCustName, fwCustPhone, fwLeadText, fwMediaJSON string
		if a.Pool.QueryRow(ctx, `
			SELECT COALESCE(customer_name, ''), COALESCE(customer_phone, ''), COALESCE(lead_text, ''), COALESCE(media_json, '[]')
			FROM conversations.lead_forwards WHERE id = $1 LIMIT 1
		`, rawFwID).Scan(&fwCustName, &fwCustPhone, &fwLeadText, &fwMediaJSON) != nil {
			runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Lead not found."})
			return
		}
		var parts []string
		if fwCustName != "" {
			parts = append(parts, "Customer: "+fwCustName)
		}
		if fwCustPhone != "" {
			parts = append(parts, "Phone: "+fwCustPhone)
		}
		if fwLeadText != "" && fwLeadText != "(attachments only)" {
			parts = append(parts, fwLeadText)
		}
		if noteText != "" {
			parts = append(parts, fmt.Sprintf("Note from %s: %s", user.Name, noteText))
		}
		if len(parts) > 0 {
			items = append(items, fwdItem{Kind: "TEXT", Text: strings.Join(parts, "\n"), At: time.Now().UnixMilli()})
		}
		var parsedMedia []fwdItem
		if json.Unmarshal([]byte(fwMediaJSON), &parsedMedia) == nil {
			for _, m := range parsedMedia {
				if m.Kind != "" {
					items = append(items, m)
				}
			}
		}
	} else {
		var parts []string
		if cName := strings.TrimSpace(jdCleanStr(body["customerName"], 160)); cName != "" {
			parts = append(parts, "Customer: "+cName)
		}
		if cPhone := strings.TrimSpace(jdCleanStr(body["customerPhone"], 60)); cPhone != "" {
			parts = append(parts, "Phone: "+cPhone)
		}
		if title := strings.TrimSpace(jdCleanStr(body["title"], 240)); title != "" {
			parts = append(parts, "Topic: "+title)
		}
		if bTxt := strings.TrimSpace(jdCleanStr(body["body"], 3000)); bTxt != "" {
			parts = append(parts, bTxt)
		}
		if noteText != "" {
			parts = append(parts, fmt.Sprintf("Note from %s: %s", user.Name, noteText))
		}
		if len(parts) > 0 {
			items = append(items, fwdItem{Kind: "TEXT", Text: strings.Join(parts, "\n"), At: time.Now().UnixMilli()})
		}
	}

	if len(items) == 0 {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Lead has no details or attachments to forward."})
		return
	}

	var callerRawPhone string
	_ = a.Pool.QueryRow(ctx, `SELECT COALESCE(whatsapp_number, '') FROM core_auth.users WHERE id = $1 LIMIT 1`, user.ID).Scan(&callerRawPhone)
	callerPhone := firstNonEmptyStr(normalizeWhatsAppPhoneGo(callerRawPhone), user.ID)
	callerSuffix := ""
	if d := digitsOnlyGo(callerPhone); len(d) >= 10 {
		callerSuffix = d[len(d)-10:]
	}

	// Load active staff with whatsapp numbers
	type deskStaff struct {
		ID, Name, Role, Department, Phone, Suffix string
		AssignmentsEnabled                        bool
	}
	var allStaff []deskStaff
	uRows, uErr := a.Pool.Query(ctx, `
		SELECT id, name, role, COALESCE(department, ''), COALESCE(whatsapp_number, ''), COALESCE(assignments_enabled, 1)
		FROM core_auth.users
		WHERE status = 'ACTIVE' AND role != 'CLIENT'
		ORDER BY name ASC
	`)
	if uErr == nil {
		for uRows.Next() {
			var s deskStaff
			var enInt int64
			if uRows.Scan(&s.ID, &s.Name, &s.Role, &s.Department, &s.Phone, &enInt) == nil {
				s.Phone = normalizeWhatsAppPhoneGo(s.Phone)
				if d := digitsOnlyGo(s.Phone); len(d) >= 10 {
					s.Suffix = d[len(d)-10:]
				}
				s.AssignmentsEnabled = enInt == 1
				allStaff = append(allStaff, s)
			}
		}
		uRows.Close()
	}

	leadText := ""
	for _, it := range items {
		if it.Kind == "TEXT" && it.Text != "" {
			if leadText != "" {
				leadText += "\n"
			}
			leadText += it.Text
		}
	}

	var chosen *deskStaff
	mode := "NAMED"
	if targetStaffID != "" {
		for i := range allStaff {
			if allStaff[i].ID == targetStaffID {
				chosen = &allStaff[i]
				break
			}
		}
		if chosen == nil {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Could not find that staff account in active team members."})
			return
		}
	} else {
		// Check hint phone / past handler first
		hintPhoneRaw := firstNonEmptyStr(jdCleanStr(body["customerPhone"], 60))
		if hintPhoneRaw == "" {
			for _, m := range reLeadPhoneScan.FindAllString(leadText, 4) {
				np := normalizeWhatsAppPhoneGo(m)
				if np != "" && (callerSuffix == "" || !strings.HasSuffix(digitsOnlyGo(np), callerSuffix)) {
					hintPhoneRaw = np
					break
				}
			}
		}
		hintPhoneNorm := normalizeWhatsAppPhoneGo(hintPhoneRaw)
		if hintPhoneNorm != "" {
			if prefID, _, _, _, ok := resolvePreferredOrPastStaffForCallPG(ctx, a, hintPhoneNorm, leadText); ok {
				for i := range allStaff {
					if allStaff[i].ID == prefID && allStaff[i].Role != "DEV" && (callerSuffix == "" || allStaff[i].Suffix != callerSuffix) {
						chosen = &allStaff[i]
						break
					}
				}
			}
		}
		if chosen == nil {
			mode = "AUTO_SALES"
			salesIDs := map[string]bool{}
			tmRows, tmErr := a.Pool.Query(ctx, `
				SELECT DISTINCT staff_id FROM conversations.team_members
				WHERE is_available = 1
				  AND (team_id = 'team_sales' OR team_id IN (SELECT id FROM conversations.teams WHERE LOWER(name) LIKE '%sales%'))
			`)
			if tmErr == nil {
				for tmRows.Next() {
					var sid string
					if tmRows.Scan(&sid) == nil {
						salesIDs[sid] = true
					}
				}
				tmRows.Close()
			}
			var cands []sequentialCandidate
			for _, s := range allStaff {
				if s.Role != "DEV" && s.AssignmentsEnabled && s.Phone != "" && (callerSuffix == "" || s.Suffix != callerSuffix) && salesIDs[s.ID] {
					cands = append(cands, sequentialCandidate{ID: s.ID, Name: s.Name, Role: s.Role})
				}
			}
			if len(cands) == 0 {
				for _, s := range allStaff {
					if s.Role != "DEV" && s.AssignmentsEnabled && s.Phone != "" && (callerSuffix == "" || s.Suffix != callerSuffix) {
						cands = append(cands, sequentialCandidate{ID: s.ID, Name: s.Name, Role: s.Role})
					}
				}
			}
			if pick := pickNextSequentialStaffAtoZPG(ctx, a, cands, "owner_lead_assign"); pick != nil {
				for i := range allStaff {
					if allStaff[i].ID == pick.Chosen.ID {
						chosen = &allStaff[i]
						break
					}
				}
			}
		}
	}

	if chosen == nil {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Could not find any active staff member with assignments turned on and a WhatsApp number saved.",
		})
		return
	}
	if strings.EqualFold(chosen.Role, "DEV") && chosen.ID != user.ID && !auth.CanAssignToDev(user.Role) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "Only Managers and Superadmins can forward leads to Dev accounts.",
		})
		return
	}

	// Extract customer name and phone hints
	custPhone := normalizeWhatsAppPhoneGo(jdCleanStr(body["customerPhone"], 60))
	if custPhone == "" {
		for _, m := range reLeadPhoneScan.FindAllString(leadText, 6) {
			np := normalizeWhatsAppPhoneGo(m)
			d := digitsOnlyGo(np)
			if np != "" && (callerSuffix == "" || !strings.HasSuffix(d, callerSuffix)) && (chosen.Suffix == "" || !strings.HasSuffix(d, chosen.Suffix)) {
				custPhone = np
				break
			}
		}
	}
	custName := strings.TrimSpace(jdCleanStr(body["customerName"], 160))
	if custName == "" {
		if cm := reLeadCustLine.FindStringSubmatch(leadText); len(cm) >= 2 {
			custName = strings.TrimSpace(cm[1])
		}
	}

	var preExID, preExStatus, preExStaffID, preExStaffName, preExTeamName string
	if custPhone != "" {
		_ = a.Pool.QueryRow(ctx, `
			SELECT id, COALESCE(status, 'OPEN'), COALESCE(assigned_staff_id, ''),
			       COALESCE(assigned_staff_name, ''), COALESCE(assigned_team_name, '')
			FROM conversations.conversations WHERE customer_phone = $1 LIMIT 1
		`, custPhone).Scan(&preExID, &preExStatus, &preExStaffID, &preExStaffName, &preExTeamName)
		if !hasAssignPerm && preExID != "" && preExStatus != "RESOLVED" && preExStaffID != "" && preExStaffID != "ACRIO" && preExStaffID != user.ID && preExStaffID != chosen.ID {
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
				"ok":    false,
				"error": "You can only forward leads for chats assigned to you.",
			})
			return
		}
	}

	nowISO := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
	newLeadID := randomHexID("lead_", 5)

	// 1. Insert into call_dispatch_queue
	cqID := randomHexID("cq_", 5)
	topic := strings.TrimSpace(leadText)
	if len(topic) > 80 {
		topic = topic[:80]
	}
	_, _ = a.Pool.Exec(ctx, `
		INSERT INTO conversations.call_dispatch_queue (
			id, customer_phone, customer_name, source, product_topic, notes,
			assignment_mode, assignment_reason, assigned_staff_id, assigned_staff_name,
			status, priority, conversation_id, submitted_by_id, submitted_by_name,
			created_at, updated_at
		) VALUES ($1, $2, $3, $4, $5, $6, 'MANUAL', 'Forwarded from Hub', $7, $8, 'PENDING', 'HIGH', NULLIF($9, ''), $10, $11, $12, $12)
	`, cqID, custPhone, custName, "Owner WhatsApp ("+user.Name+")", firstNonEmptyStr(topic, "Forwarded lead"), leadText,
		chosen.ID, chosen.Name, sourceConvID, callerPhone, user.Name, nowISO)

	clientConvID := sourceConvID
	if custPhone != "" {
		upsertSyncedContactPG(ctx, a, syncedContactInput{
			Phone:              custPhone,
			Name:               custName,
			Source:             "MANUAL",
			PreferredStaffID:   optStrPtr(chosen.ID),
			PreferredStaffName: optStrPtr(chosen.Name),
			LastContactedAt:    nowISO,
		})

		var exID, exStatus, exStaffID, exStaffName, exTeamName string
		_ = a.Pool.QueryRow(ctx, `
			SELECT id, COALESCE(status, 'OPEN'), COALESCE(assigned_staff_id, ''),
			       COALESCE(assigned_staff_name, ''), COALESCE(assigned_team_name, '')
			FROM conversations.conversations WHERE customer_phone = $1 LIMIT 1
		`, custPhone).Scan(&exID, &exStatus, &exStaffID, &exStaffName, &exTeamName)

		if exID == "" {
			clientConvID = randomHexID("conv_", 4)
			var custIDPtr *string
			var cidStr string
			if a.Pool.QueryRow(ctx, `SELECT id FROM crm_orders.customers WHERE phone = $1 LIMIT 1`, custPhone).Scan(&cidStr) == nil && cidStr != "" {
				custIDPtr = &cidStr
			}
			prev := firstNonEmptyStr(leadText, "Lead forwarded by "+user.Name)
			if len(prev) > 140 {
				prev = prev[:140]
			}
			_, _ = a.Pool.Exec(ctx, `
				INSERT INTO conversations.conversations (
					id, customer_phone, customer_name, customer_id, status, priority, smart_category,
					assigned_staff_id, assigned_staff_name, assigned_team_id, assigned_team_name,
					escalation_level, waiting_since, unread_count, last_message_preview, last_message_at, created_at
				) VALUES ($1, $2, $3, $4, 'ASSIGNED', 'HIGH', 'General Enquiry', $5, $6, 'team_sales', 'Sales Team', 'P0', NULL, 0, $7, $8, $8)
			`, clientConvID, custPhone, firstNonEmptyStr(custName, custPhone), custIDPtr, chosen.ID, chosen.Name, prev, nowISO)
			logConversationAssignmentPG(ctx, a, logAssignmentInput{
				ConversationID:   clientConvID,
				CustomerPhone:    custPhone,
				CustomerName:     firstNonEmptyStr(custName, custPhone),
				ToStaffID:        &chosen.ID,
				ToStaffName:      chosen.Name,
				ToTeamID:         strPtr("team_sales"),
				ToTeamName:       "Sales Team",
				EscalationLevel:  "P0",
				AssignmentSource: "MANUAL_ASSIGN",
				AssignedByName:   user.Name,
				Reason:           "Lead forwarded by " + user.Name,
				AssignedAt:       nowISO,
			})
		} else {
			clientConvID = exID
			if exStatus != "RESOLVED" && exStaffID != chosen.ID {
				_, _ = a.Pool.Exec(ctx, `
					UPDATE conversations.conversations
					SET status = 'ASSIGNED', assigned_staff_id = $1, assigned_staff_name = $2,
					    assigned_team_id = COALESCE(assigned_team_id, 'team_sales'),
					    assigned_team_name = CASE
					      WHEN assigned_team_name IS NULL OR TRIM(assigned_team_name) = '' OR assigned_team_name LIKE 'System (ACRIO)%'
					      THEN 'Sales Team' ELSE assigned_team_name END,
					    escalation_level = 'P0', waiting_since = NULL
					WHERE id = $3
				`, chosen.ID, chosen.Name, clientConvID)
				logConversationAssignmentPG(ctx, a, logAssignmentInput{
					ConversationID:   clientConvID,
					CustomerPhone:    custPhone,
					CustomerName:     firstNonEmptyStr(custName, custPhone),
					FromStaffID:      strPtrNonEmpty(exStaffID),
					FromStaffName:    strPtrNonEmpty(exStaffName),
					FromTeamName:     strPtrNonEmpty(exTeamName),
					ToStaffID:        &chosen.ID,
					ToStaffName:      chosen.Name,
					ToTeamID:         strPtr("team_sales"),
					ToTeamName:       "Sales Team",
					EscalationLevel:  "P0",
					AssignmentSource: "MANUAL_ASSIGN",
					AssignedByName:   user.Name,
					Reason:           "Assigned by " + user.Name + " (lead forwarding)",
					AssignedAt:       nowISO,
				})
			}
		}

		_, _ = a.Pool.Exec(ctx, `UPDATE conversations.call_dispatch_queue SET conversation_id = COALESCE(conversation_id, $1) WHERE id = $2`, clientConvID, cqID)
		noteMetaB, _ := json.Marshal(map[string]any{"isLeadIntakeNote": true, "leadId": newLeadID, "callQueueId": cqID})
		_, _ = a.Pool.Exec(ctx, `
			INSERT INTO conversations.messages (
				id, conversation_id, direction, sender_type, sender_name, message_type,
				billing_category, body, metadata_json, delivery_status, created_at
			) VALUES ($1, $2, 'INTERNAL', 'STAFF_NOTE', $3, 'INTERNAL_NOTE', 'INTERNAL', $4, $5, 'SAVED', $6)
		`, randomHexID("msg_lead_", 4), clientConvID, user.Name, fmt.Sprintf("%s assigned this lead to %s.\n%s", user.Name, chosen.Name, leadText), string(noteMetaB), nowISO)
	}

	var mediaItems []fwdItem
	for _, it := range items {
		if it.Kind != "" && it.Kind != "TEXT" {
			mediaItems = append(mediaItems, it)
		}
	}
	if mediaItems == nil {
		mediaItems = []fwdItem{}
	}

	delivStatus := "NO_WHATSAPP"
	delivNote := "Staff member has no WhatsApp number saved"
	if chosen.Phone != "" {
		var staffWin *string
		_ = a.Pool.QueryRow(ctx, `SELECT window_expires_at FROM conversations.conversations WHERE customer_phone = $1 LIMIT 1`, chosen.Phone).Scan(&staffWin)
		if isWhatsAppServiceWindowOpenGo(staffWin, time.Now()) {
			out := sendWhatsAppCloudMessagePG(ctx, a, sendWhatsAppCloudMessageInput{
				ToPhone:  chosen.Phone,
				BodyText: fmt.Sprintf("*Lead from %s*\n%s", user.Name, leadText),
			})
			if out.Ok {
				for _, mi := range mediaItems {
					if mi.MediaID != "" && (mi.Kind == "IMAGE" || mi.Kind == "VIDEO" || mi.Kind == "DOCUMENT" || mi.Kind == "AUDIO") {
						_ = sendWhatsAppCloudMessagePG(ctx, a, sendWhatsAppCloudMessageInput{
							ToPhone:   chosen.Phone,
							MediaType: mi.Kind,
							MediaID:   mi.MediaID,
							FileName:  mi.FileName,
							MimeType:  mi.MimeType,
						})
					}
				}
				delivStatus = "DELIVERED"
				delivNote = "Sent as chat text (chat was unlocked)"
			} else {
				delivStatus = "PENDING_WINDOW"
				delivNote = "Chat send failed: " + out.Error
			}
		} else {
			delivStatus = "PENDING_WINDOW"
			delivNote = "Chat was locked; alert template sent"
			_ = sendStaffClientAssignmentTemplatePG(ctx, a, chosen.Phone, chosen.Name, firstNonEmptyStr(custName, "New enquiry"), firstNonEmptyStr(custPhone, "Open Hub"))
		}
	}

	mediaJSONB, _ := json.Marshal(mediaItems)
	var delivAtPtr *string
	if delivStatus == "DELIVERED" {
		delivAtPtr = &nowISO
	}
	_, _ = a.Pool.Exec(ctx, `
		INSERT INTO conversations.lead_forwards (
			id, owner_phone, owner_name, staff_id, staff_name, staff_phone, lead_text,
			customer_name, customer_phone, call_queue_id, assignment_mode, delivery_status,
			delivery_note, delivered_at, created_at, media_json
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
	`, newLeadID, callerPhone, user.Name, chosen.ID, chosen.Name, chosen.Phone, firstNonEmptyStr(leadText, "(attachments only)"),
		custName, custPhone, cqID, mode, delivStatus, delivNote, delivAtPtr, nowISO, string(mediaJSONB))

	notifConv := firstNonEmptyStr(clientConvID, "/dashboard/call-queue")
	createStaffNotificationPG(ctx, a, chosen.ID, "CALLBACK", notifConv, newLeadID, user.Name, firstNonEmptyStr(custName, custPhone, "New lead"), fmt.Sprintf("Lead from %s: %s", user.Name, firstNonEmptyStr(topic, "Forwarded lead")))
	invalidateDashboardCachePG(a)

	if a != nil && a.Hub != nil {
		a.Hub.Emit("call_queue:updated", map[string]any{"id": cqID, "action": "created"})
		if clientConvID != "" {
			a.Hub.Emit("conversation:assigned", map[string]any{
				"conversationId": clientConvID,
				"staffId":        chosen.ID,
				"staffName":      chosen.Name,
			})
		}
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":                true,
		"assignedStaffId":   chosen.ID,
		"assignedStaffName": chosen.Name,
		"message":           fmt.Sprintf("Lead forwarded to %s.", chosen.Name),
	})
}
