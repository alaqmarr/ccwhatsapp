package handlers

import (
	"encoding/json"
	"net/http"
	"sort"
	"strings"

	"golang.org/x/sync/errgroup"

	"ccwhatsapp-web/internal/runtime"
)

type MyLeadItemDTO struct {
	ID                  string  `json:"id"`
	SourceType          string  `json:"sourceType"`
	CustomerName        string  `json:"customerName"`
	CustomerPhone       string  `json:"customerPhone"`
	SourceLabel         string  `json:"sourceLabel"`
	OwnerOrAssignerName string  `json:"ownerOrAssignerName"`
	StaffID             string  `json:"staffId"`
	StaffName           string  `json:"staffName"`
	Title               string  `json:"title"`
	Body                string  `json:"body"`
	Status              string  `json:"status"`
	Priority            string  `json:"priority"`
	DeliveryNote        string  `json:"deliveryNote"`
	AttachmentCount     int     `json:"attachmentCount"`
	ConversationID      *string `json:"conversationId"`
	CallQueueID         *string `json:"callQueueId"`
	CreatedAt           string  `json:"createdAt"`
}

func HandleLeadsMineGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user, ok := requirePermission(a, w, r, "inbox:view")
	if !ok {
		return
	}

	wantAll := r.URL.Query().Get("scope") == "all" &&
		(user.Role == "DEV" || user.Role == "SUPERADMIN" || user.Role == "ADMIN" || user.Role == "MANAGER")
	scopeLabel := "mine"
	if wantAll {
		scopeLabel = "all"
	}

	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":      true,
			"scope":   scopeLabel,
			"leads":   []MyLeadItemDTO{},
			"summary": map[string]any{"total": 0, "pendingCount": 0},
		})
		return
	}

	var myPhoneRaw string
	for _, st := range listActiveNonClientStaffPG(r.Context(), a) {
		if st.ID == user.ID {
			myPhoneRaw = st.WhatsAppNumber
			break
		}
	}
	if myPhoneRaw == "" {
		_ = a.Pool.QueryRow(r.Context(), `SELECT COALESCE(whatsapp_number, '') FROM core_auth.users WHERE id = $1 LIMIT 1`, user.ID).Scan(&myPhoneRaw)
	}
	myPhoneSuffix := phoneSuffix10(myPhoneRaw)

	type fwRow struct {
		id, ownerName, staffID, staffName, staffPhone, leadText, custName, custPhone string
		cqID                                                                         *string
		assignMode, delStatus, delNote, mediaJSON, createdAt                         string
	}
	type cqRow struct {
		id, custPhone, custName, source, topic, notes, assignMode, assignReason string
		staffID, convID                                                         *string
		staffName, status, priority, subByName, createdAt                       string
	}
	type convRow struct {
		id, custPhone, custName, smartCat, priority, assignTeam, status, preview, lastMsgAt, collabsJSON, createdAt string
		assignStaffID                                                                                               *string
		assignStaffName                                                                                             string
	}

	var fwRows []fwRow
	var cqRows []cqRow
	var convRows []convRow

	g, gCtx := errgroup.WithContext(r.Context())

	g.Go(func() error {
		query := `
			SELECT id, COALESCE(owner_name, ''), staff_id, staff_name, COALESCE(staff_phone, ''), lead_text,
			       COALESCE(customer_name, ''), COALESCE(customer_phone, ''), call_queue_id,
			       COALESCE(assignment_mode, 'NAMED'), COALESCE(delivery_status, 'PENDING_WINDOW'),
			       COALESCE(delivery_note, ''), COALESCE(media_json, '[]'), created_at
			FROM conversations.lead_forwards
			ORDER BY created_at DESC
			LIMIT 250
		`
		args := []any{}
		if !wantAll {
			query = `
				SELECT id, COALESCE(owner_name, ''), staff_id, staff_name, COALESCE(staff_phone, ''), lead_text,
				       COALESCE(customer_name, ''), COALESCE(customer_phone, ''), call_queue_id,
				       COALESCE(assignment_mode, 'NAMED'), COALESCE(delivery_status, 'PENDING_WINDOW'),
				       COALESCE(delivery_note, ''), COALESCE(media_json, '[]'), created_at
				FROM conversations.lead_forwards
				WHERE staff_id = $1
				   OR ($2 != '' AND RIGHT(REGEXP_REPLACE(COALESCE(staff_phone, ''), '[^0-9]', '', 'g'), 10) = $2)
				ORDER BY created_at DESC
				LIMIT 250
			`
			args = []any{user.ID, myPhoneSuffix}
		}
		rows, err := a.Pool.Query(gCtx, query, args...)
		if err != nil {
			return nil
		}
		defer rows.Close()
		for rows.Next() {
			var x fwRow
			if rows.Scan(&x.id, &x.ownerName, &x.staffID, &x.staffName, &x.staffPhone, &x.leadText, &x.custName, &x.custPhone, &x.cqID, &x.assignMode, &x.delStatus, &x.delNote, &x.mediaJSON, &x.createdAt) == nil {
				fwRows = append(fwRows, x)
			}
		}
		return nil
	})

	g.Go(func() error {
		query := `
			SELECT id, COALESCE(customer_phone, ''), COALESCE(customer_name, ''), COALESCE(source, 'Call Dispatch Queue'),
			       COALESCE(product_topic, ''), COALESCE(notes, ''), COALESCE(assignment_mode, ''),
			       COALESCE(assignment_reason, ''), assigned_staff_id, COALESCE(assigned_staff_name, ''),
			       COALESCE(status, 'PENDING'), COALESCE(priority, 'NORMAL'), conversation_id,
			       COALESCE(submitted_by_name, 'Desk'), created_at
			FROM conversations.call_dispatch_queue
			ORDER BY created_at DESC
			LIMIT 250
		`
		args := []any{}
		if !wantAll {
			query = `
				SELECT id, COALESCE(customer_phone, ''), COALESCE(customer_name, ''), COALESCE(source, 'Call Dispatch Queue'),
				       COALESCE(product_topic, ''), COALESCE(notes, ''), COALESCE(assignment_mode, ''),
				       COALESCE(assignment_reason, ''), assigned_staff_id, COALESCE(assigned_staff_name, ''),
				       COALESCE(status, 'PENDING'), COALESCE(priority, 'NORMAL'), conversation_id,
				       COALESCE(submitted_by_name, 'Desk'), created_at
				FROM conversations.call_dispatch_queue
				WHERE assigned_staff_id = $1
				   OR id IN (
				     SELECT call_queue_id FROM conversations.lead_forwards
				     WHERE call_queue_id IS NOT NULL
				       AND (staff_id = $1 OR ($2 != '' AND RIGHT(REGEXP_REPLACE(COALESCE(staff_phone, ''), '[^0-9]', '', 'g'), 10) = $2))
				   )
				ORDER BY created_at DESC
				LIMIT 250
			`
			args = []any{user.ID, myPhoneSuffix}
		}
		rows, err := a.Pool.Query(gCtx, query, args...)
		if err != nil {
			return nil
		}
		defer rows.Close()
		for rows.Next() {
			var x cqRow
			if rows.Scan(&x.id, &x.custPhone, &x.custName, &x.source, &x.topic, &x.notes, &x.assignMode, &x.assignReason, &x.staffID, &x.staffName, &x.status, &x.priority, &x.convID, &x.subByName, &x.createdAt) == nil {
				cqRows = append(cqRows, x)
			}
		}
		return nil
	})

	g.Go(func() error {
		query := `
			SELECT id, COALESCE(customer_phone, ''), COALESCE(customer_name, ''), COALESCE(smart_category, ''),
			       COALESCE(priority, 'NORMAL'), assigned_staff_id, COALESCE(assigned_staff_name, ''),
			       COALESCE(assigned_team_name, ''), COALESCE(status, 'ASSIGNED'),
			       COALESCE(last_message_preview, ''), COALESCE(last_message_at, ''),
			       COALESCE(collaborators_json, '[]'), created_at
			FROM conversations.conversations
			WHERE status != 'RESOLVED'
			  AND assigned_staff_id IS NOT NULL
			  AND assigned_staff_id != 'ACRIO'
			ORDER BY last_message_at DESC
			LIMIT 250
		`
		args := []any{}
		if !wantAll {
			query = `
				SELECT id, COALESCE(customer_phone, ''), COALESCE(customer_name, ''), COALESCE(smart_category, ''),
				       COALESCE(priority, 'NORMAL'), assigned_staff_id, COALESCE(assigned_staff_name, ''),
				       COALESCE(assigned_team_name, ''), COALESCE(status, 'ASSIGNED'),
				       COALESCE(last_message_preview, ''), COALESCE(last_message_at, ''),
				       COALESCE(collaborators_json, '[]'), created_at
				FROM conversations.conversations
				WHERE status != 'RESOLVED'
				  AND assigned_staff_id IS NOT NULL
				  AND assigned_staff_id != 'ACRIO'
				  AND (assigned_staff_id = $1 OR COALESCE(collaborators_json, '[]') LIKE $2)
				ORDER BY last_message_at DESC
				LIMIT 250
			`
			args = []any{user.ID, "%" + user.ID + "%"}
		}
		rows, err := a.Pool.Query(gCtx, query, args...)
		if err != nil {
			return nil
		}
		defer rows.Close()
		for rows.Next() {
			var x convRow
			if rows.Scan(&x.id, &x.custPhone, &x.custName, &x.smartCat, &x.priority, &x.assignStaffID, &x.assignStaffName, &x.assignTeam, &x.status, &x.preview, &x.lastMsgAt, &x.collabsJSON, &x.createdAt) == nil {
				convRows = append(convRows, x)
			}
		}
		return nil
	})

	_ = g.Wait()

	convByPhone := make(map[string]string)
	for _, c := range convRows {
		s := phoneSuffix10(c.custPhone)
		if s != "" {
			if _, ok := convByPhone[s]; !ok {
				convByPhone[s] = c.id
			}
		}
	}

	cqByID := make(map[string]cqRow, len(cqRows))
	for _, q := range cqRows {
		cqByID[q.id] = q
	}

	matchesUser := func(sid string, sphone string) bool {
		if wantAll {
			return true
		}
		if sid != "" && sid == user.ID {
			return true
		}
		sfx := phoneSuffix10(sphone)
		return myPhoneSuffix != "" && sfx != "" && myPhoneSuffix == sfx
	}

	leads := make([]MyLeadItemDTO, 0)
	linkedCQ := make(map[string]bool)
	linkedConv := make(map[string]bool)

	for _, fw := range fwRows {
		if !matchesUser(fw.staffID, fw.staffPhone) {
			continue
		}
		var cqPtr *cqRow
		if fw.cqID != nil && *fw.cqID != "" {
			linkedCQ[*fw.cqID] = true
			if q, ok := cqByID[*fw.cqID]; ok {
				qCopy := q
				cqPtr = &qCopy
			}
		}
		var matchedConv *string
		if cqPtr != nil && cqPtr.convID != nil && *cqPtr.convID != "" {
			v := *cqPtr.convID
			matchedConv = &v
		} else if cid, ok := convByPhone[phoneSuffix10(fw.custPhone)]; ok && cid != "" {
			v := cid
			matchedConv = &v
		}
		if matchedConv != nil {
			linkedConv[*matchedConv] = true
		}

		attCount := 0
		var parsedMedia []any
		if json.Unmarshal([]byte(fw.mediaJSON), &parsedMedia) == nil {
			attCount = len(parsedMedia)
		}

		srcLabel := "Owner WhatsApp"
		if fw.assignMode == "AUTO_SALES" {
			srcLabel = "Owner WhatsApp (A-Z Sequence)"
		}
		title := "Forwarded WhatsApp Lead"
		st := fw.delStatus
		pri := "HIGH"
		if cqPtr != nil {
			if strings.TrimSpace(cqPtr.topic) != "" {
				title = cqPtr.topic
			}
			if strings.TrimSpace(cqPtr.status) != "" {
				st = cqPtr.status
			}
			if strings.TrimSpace(cqPtr.priority) != "" {
				pri = cqPtr.priority
			}
		}
		leads = append(leads, MyLeadItemDTO{
			ID:                  "fw_" + fw.id,
			SourceType:          "OWNER_FORWARD",
			CustomerName:        firstNonEmptyStr(fw.custName, fw.custPhone, "Lead from Owner"),
			CustomerPhone:       fw.custPhone,
			SourceLabel:         srcLabel,
			OwnerOrAssignerName: firstNonEmptyStr(fw.ownerName, "Owner"),
			StaffID:             fw.staffID,
			StaffName:           fw.staffName,
			Title:               title,
			Body:                fw.leadText,
			Status:              firstNonEmptyStr(st, "ASSIGNED"),
			Priority:            firstNonEmptyStr(pri, "HIGH"),
			DeliveryNote:        fw.delNote,
			AttachmentCount:     attCount,
			ConversationID:      matchedConv,
			CallQueueID:         fw.cqID,
			CreatedAt:           fw.createdAt,
		})
	}

	for _, q := range cqRows {
		if linkedCQ[q.id] {
			continue
		}
		sid := ""
		if q.staffID != nil {
			sid = *q.staffID
		}
		if !matchesUser(sid, "") {
			continue
		}
		var matchedConv *string
		if q.convID != nil && *q.convID != "" {
			v := *q.convID
			matchedConv = &v
		} else if cid, ok := convByPhone[phoneSuffix10(q.custPhone)]; ok && cid != "" {
			v := cid
			matchedConv = &v
		}
		if matchedConv != nil {
			linkedConv[*matchedConv] = true
		}
		qID := q.id
		leads = append(leads, MyLeadItemDTO{
			ID:                  "cq_" + q.id,
			SourceType:          "CALL_QUEUE",
			CustomerName:        firstNonEmptyStr(q.custName, q.custPhone, "Call Lead"),
			CustomerPhone:       q.custPhone,
			SourceLabel:         firstNonEmptyStr(q.source, "Call Dispatch Queue"),
			OwnerOrAssignerName: firstNonEmptyStr(q.subByName, "Desk"),
			StaffID:             sid,
			StaffName:           q.staffName,
			Title:               firstNonEmptyStr(q.topic, "Call / Direct Lead"),
			Body:                firstNonEmptyStr(q.notes, q.topic, "Assigned lead details"),
			Status:              firstNonEmptyStr(q.status, "PENDING"),
			Priority:            firstNonEmptyStr(q.priority, "NORMAL"),
			DeliveryNote:        q.assignReason,
			AttachmentCount:     0,
			ConversationID:      matchedConv,
			CallQueueID:         &qID,
			CreatedAt:           q.createdAt,
		})
	}

	type collabEntry struct {
		StaffID string `json:"staffId"`
	}
	for _, c := range convRows {
		if linkedConv[c.id] {
			continue
		}
		sid := ""
		if c.assignStaffID != nil {
			sid = *c.assignStaffID
		}
		isCollab := false
		if !wantAll && c.collabsJSON != "" && c.collabsJSON != "[]" {
			var collabs []collabEntry
			if json.Unmarshal([]byte(c.collabsJSON), &collabs) == nil {
				for _, cb := range collabs {
					if cb.StaffID == user.ID {
						isCollab = true
						break
					}
				}
			}
		}
		if !matchesUser(sid, "") && !isCollab {
			continue
		}
		cid := c.id
		leads = append(leads, MyLeadItemDTO{
			ID:                  "conv_" + c.id,
			SourceType:          "ASSIGNED_CHAT",
			CustomerName:        firstNonEmptyStr(c.custName, c.custPhone, "Customer"),
			CustomerPhone:       c.custPhone,
			SourceLabel:         firstNonEmptyStr(c.assignTeam, "Assigned Chat"),
			OwnerOrAssignerName: "Inbox Assignment",
			StaffID:             sid,
			StaffName:           c.assignStaffName,
			Title:               firstNonEmptyStr(c.smartCat, "WhatsApp Enquiry"),
			Body:                firstNonEmptyStr(c.preview, "Assigned WhatsApp conversation"),
			Status:              firstNonEmptyStr(c.status, "ASSIGNED"),
			Priority:            firstNonEmptyStr(c.priority, "NORMAL"),
			DeliveryNote:        "",
			AttachmentCount:     0,
			ConversationID:      &cid,
			CallQueueID:         nil,
			CreatedAt:           firstNonEmptyStr(c.lastMsgAt, c.createdAt),
		})
	}

	sort.SliceStable(leads, func(i, j int) bool {
		return leads[i].CreatedAt > leads[j].CreatedAt
	})

	pendingCount := 0
	for _, l := range leads {
		if l.Status != "RESOLVED" && l.Status != "DELIVERED" {
			pendingCount++
		}
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":    true,
		"scope": scopeLabel,
		"leads": leads,
		"summary": map[string]any{
			"total":        len(leads),
			"pendingCount": pendingCount,
		},
	})
}
