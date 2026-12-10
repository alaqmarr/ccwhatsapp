package server

import (
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"sort"
	"strings"
	"time"

	"golang.org/x/sync/errgroup"

	"ccwhatsapp-go-api/internal/auth"
)

type StaffTaskDTO struct {
	ID                   string          `json:"id"`
	ConversationID       *string         `json:"conversationId"`
	CustomerPhone        string          `json:"customerPhone"`
	CustomerName         string          `json:"customerName"`
	Title                string          `json:"title"`
	Description          string          `json:"description"`
	TaskType             string          `json:"taskType"`
	Priority             string          `json:"priority"`
	Status               string          `json:"status"`
	DueAt                *string         `json:"dueAt"`
	DueLabel             string          `json:"dueLabel"`
	AssignedStaffID      *string         `json:"assignedStaffId"`
	AssignedStaffName    string          `json:"assignedStaffName"`
	CreatedByID          *string         `json:"createdById"`
	CreatedByName        string          `json:"createdByName"`
	Source               string          `json:"source"`
	SourceNoteID         *string         `json:"sourceNoteId"`
	ScheduledMessageText string          `json:"scheduledMessageText"`
	ScheduledAttachment  json.RawMessage `json:"scheduledAttachment"`
	ScheduledAction      json.RawMessage `json:"scheduledAction"`
	AutoSendToClient     bool            `json:"autoSendToClient"`
	SentAt               *string         `json:"sentAt"`
	SentMessageID        *string         `json:"sentMessageId"`
	SendError            string          `json:"sendError"`
	ReminderSentAt       *string         `json:"reminderSentAt"`
	CompletedAt          *string         `json:"completedAt"`
	CompletedByName      *string         `json:"completedByName"`
	CreatedAt            string          `json:"createdAt"`
	UpdatedAt            string          `json:"updatedAt"`
}

func formatTaskDueLabelIST(dueAtISO *string, fallback string) string {
	if dueAtISO == nil || strings.TrimSpace(*dueAtISO) == "" {
		return fallback
	}
	t, err := parseISOAny(strings.TrimSpace(*dueAtISO))
	if err != nil {
		return fallback
	}
	nowIST := time.Now().In(istLocation)
	dueIST := t.In(istLocation)
	dueKey := dueIST.Format("2006-01-02")
	todayKey := nowIST.Format("2006-01-02")
	tomorrowKey := nowIST.Add(24 * time.Hour).Format("2006-01-02")
	clock := dueIST.Format("3:04 PM")
	if dueKey == todayKey {
		return "Today, " + clock + " IST"
	}
	if dueKey == tomorrowKey {
		return "Tomorrow, " + clock + " IST"
	}
	return dueIST.Format("02 Jan 2006, 3:04 PM") + " IST"
}

func (a *App) handleStaff(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		a.proxyToNext(w, r)
		return
	}
	user := a.currentUser(r.Context(), r, false)
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "Unauthorized"})
		return
	}

	accounts, err := a.Sessions.ListAllStaffAccounts(r.Context())
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to load staff."})
		return
	}

	if !auth.IsSuperAdminCapable(user.Role) {
		allowDev := auth.CanAssignToDev(user.Role)
		filtered := make([]map[string]any, 0, len(accounts))
		for _, acc := range accounts {
			if acc.Status == "ACTIVE" && acc.Role != "CLIENT" && (acc.Role != "DEV" || allowDev) {
				filtered = append(filtered, map[string]any{
					"id":         acc.ID,
					"name":       acc.Name,
					"email":      acc.Email,
					"role":       acc.Role,
					"department": acc.Department,
				})
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":         true,
			"viewerRole": user.Role,
			"staff":      filtered,
		})
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":         true,
		"viewerRole": user.Role,
		"staff":      accounts,
	})
}

func (a *App) handleTasks(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		a.proxyToNext(w, r)
		return
	}
	user := a.currentUser(r.Context(), r, false)
	if user == nil || !auth.HasPermission(user.Role, "inbox:view", user.Status) {
		writeJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "Active staff access required.",
		})
		return
	}

	if a.Pool == nil {
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "tasks": []StaffTaskDTO{}})
		return
	}

	q := r.URL.Query()
	status := strings.ToUpper(strings.TrimSpace(q.Get("status")))
	if status == "" {
		status = "PENDING"
	}
	mine := q.Get("mine") == "1"
	convID := strings.TrimSpace(q.Get("conversationId"))
	includeStaff := q.Get("includeStaff") == "1"

	clauses := make([]string, 0, 3)
	args := make([]any, 0, 3)
	idx := 1

	if status != "ALL" {
		clauses = append(clauses, fmt.Sprintf("status = $%d", idx))
		args = append(args, status)
		idx++
	}
	if mine {
		clauses = append(clauses, fmt.Sprintf("assigned_staff_id = $%d", idx))
		args = append(args, user.ID)
		idx++
	}
	if convID != "" {
		clauses = append(clauses, fmt.Sprintf("conversation_id = $%d", idx))
		args = append(args, convID)
		idx++
	}

	whereSQL := ""
	if len(clauses) > 0 {
		whereSQL = "WHERE " + strings.Join(clauses, " AND ")
	}

	tasks := make([]StaffTaskDTO, 0)
	var staffList []map[string]any

	g, gCtx := errgroup.WithContext(r.Context())

	g.Go(func() error {
		sqlStr := fmt.Sprintf(`
			SELECT id, conversation_id, COALESCE(customer_phone, ''), COALESCE(customer_name, ''),
			       title, COALESCE(description, ''), COALESCE(task_type, 'FOLLOW_UP'),
			       COALESCE(priority, 'NORMAL'), COALESCE(status, 'PENDING'),
			       due_at, COALESCE(due_label, ''), assigned_staff_id, COALESCE(assigned_staff_name, ''),
			       created_by_id, COALESCE(created_by_name, 'ACRIO'), COALESCE(source, 'ACRIO_NOTE'), source_note_id,
			       COALESCE(scheduled_message_text, ''), COALESCE(scheduled_attachment_json, ''),
			       COALESCE(scheduled_action_json, ''), COALESCE(auto_send_to_client, 0),
			       sent_at, sent_message_id, COALESCE(send_error, ''), reminder_sent_at,
			       completed_at, completed_by_name, COALESCE(created_at, ''), COALESCE(updated_at, '')
			FROM conversations.staff_tasks
			%s
			ORDER BY
				CASE status WHEN 'PENDING' THEN 0 WHEN 'DONE' THEN 1 ELSE 2 END,
				CASE WHEN due_at IS NULL THEN 1 ELSE 0 END,
				due_at ASC,
				created_at DESC
			LIMIT 250
		`, whereSQL)

		rows, err := a.Pool.Query(gCtx, sqlStr, args...)
		if err != nil {
			return err
		}
		defer rows.Close()

		for rows.Next() {
			var t StaffTaskDTO
			var rawAtt, rawAct string
			var autoSendInt int64
			var rawStatus, rawPriority, rawType, rawDueLabel string
			if rows.Scan(
				&t.ID, &t.ConversationID, &t.CustomerPhone, &t.CustomerName,
				&t.Title, &t.Description, &rawType, &rawPriority, &rawStatus,
				&t.DueAt, &rawDueLabel, &t.AssignedStaffID, &t.AssignedStaffName,
				&t.CreatedByID, &t.CreatedByName, &t.Source, &t.SourceNoteID,
				&t.ScheduledMessageText, &rawAtt, &rawAct, &autoSendInt,
				&t.SentAt, &t.SentMessageID, &t.SendError, &t.ReminderSentAt,
				&t.CompletedAt, &t.CompletedByName, &t.CreatedAt, &t.UpdatedAt,
			) == nil {
				st := strings.ToUpper(rawStatus)
				if st != "DONE" && st != "CANCELLED" {
					st = "PENDING"
				}
				t.Status = st

				pri := strings.ToUpper(rawPriority)
				if pri != "URGENT" && pri != "HIGH" {
					pri = "NORMAL"
				}
				t.Priority = pri

				tt := strings.ToUpper(rawType)
				switch tt {
				case "FOLLOW_UP", "CALL", "QUOTE", "SEND_DETAILS", "GENERAL":
				default:
					tt = "FOLLOW_UP"
				}
				t.TaskType = tt

				t.DueLabel = formatTaskDueLabelIST(t.DueAt, rawDueLabel)
				t.AutoSendToClient = autoSendInt == 1

				t.ScheduledAttachment = json.RawMessage("null")
				if strings.TrimSpace(rawAtt) != "" {
					var attObj map[string]any
					if json.Unmarshal([]byte(rawAtt), &attObj) == nil && attObj["url"] != nil {
						t.ScheduledAttachment = json.RawMessage(rawAtt)
					}
				}
				t.ScheduledAction = json.RawMessage("null")
				if strings.TrimSpace(rawAct) != "" {
					var actObj map[string]any
					if json.Unmarshal([]byte(rawAct), &actObj) == nil && actObj["type"] != nil {
						t.ScheduledAction = json.RawMessage(rawAct)
					}
				}
				tasks = append(tasks, t)
			}
		}
		return rows.Err()
	})

	if includeStaff {
		g.Go(func() error {
			rows, err := a.Pool.Query(gCtx, `
				SELECT id, name, role, COALESCE(department, 'Sales & Support')
				FROM core_auth.users
				WHERE status = 'ACTIVE' AND role != 'CLIENT'
				ORDER BY name ASC
			`)
			if err != nil {
				return nil
			}
			defer rows.Close()
			staffList = make([]map[string]any, 0)
			for rows.Next() {
				var id, name, role, dept string
				if rows.Scan(&id, &name, &role, &dept) == nil {
					staffList = append(staffList, map[string]any{
						"id":         id,
						"name":       name,
						"role":       role,
						"department": dept,
					})
				}
			}
			return nil
		})
	}

	if err := g.Wait(); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to load tasks."})
		return
	}

	resp := map[string]any{
		"ok":    true,
		"tasks": tasks,
	}
	if includeStaff {
		if staffList == nil {
			staffList = []map[string]any{}
		}
		resp["staffList"] = staffList
	}
	writeJSON(w, http.StatusOK, resp)
}

func randomAutomationID() string {
	b := make([]byte, 4)
	_, _ = rand.Read(b)
	return "auto_" + hex.EncodeToString(b)
}

func (a *App) handleAutomations(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodGet:
		user := a.currentUser(r.Context(), r, false)
		if user == nil || !auth.HasPermission(user.Role, "inbox:view", user.Status) {
			writeJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Forbidden"})
			return
		}
		if a.Pool == nil {
			writeJSON(w, http.StatusOK, map[string]any{
				"ok":                true,
				"teams":             []any{},
				"approvedTemplates": []any{},
				"automations":       []any{},
			})
			return
		}

		teams := make([]map[string]any, 0)
		templates := make([]map[string]any, 0)
		automations := make([]map[string]any, 0)

		g, gCtx := errgroup.WithContext(r.Context())

		g.Go(func() error {
			rows, err := a.Pool.Query(gCtx, `
				SELECT id, name, description, trigger_type, trigger_condition,
				       action_type, action_payload_json, COALESCE(priority_order, 10),
				       is_enabled, runs_count, last_triggered_at, created_at
				FROM conversations.automations
				ORDER BY COALESCE(priority_order, 10) ASC, created_at DESC
			`)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var (
					id, name, desc, trigType, trigCond, actType, payloadStr, createdAt string
					priOrder, isEnabledInt, runsCount                                  int64
					lastTrig                                                           *string
				)
				if rows.Scan(&id, &name, &desc, &trigType, &trigCond, &actType, &payloadStr, &priOrder, &isEnabledInt, &runsCount, &lastTrig, &createdAt) == nil {
					payload := map[string]any{}
					if strings.TrimSpace(payloadStr) != "" {
						_ = json.Unmarshal([]byte(payloadStr), &payload)
					}
					automations = append(automations, map[string]any{
						"id":               id,
						"name":             name,
						"description":      desc,
						"triggerType":      trigType,
						"triggerCondition": trigCond,
						"actionType":       actType,
						"actionPayload":    payload,
						"priorityOrder":    priOrder,
						"isEnabled":        isEnabledInt == 1,
						"runsCount":        runsCount,
						"lastTriggeredAt":  lastTrig,
						"createdAt":        createdAt,
					})
				}
			}
			return rows.Err()
		})

		g.Go(func() error {
			rows, err := a.Pool.Query(gCtx, `SELECT id, name FROM conversations.teams ORDER BY priority_rank ASC`)
			if err != nil {
				return nil
			}
			defer rows.Close()
			for rows.Next() {
				var id, name string
				if rows.Scan(&id, &name) == nil {
					teams = append(teams, map[string]any{"id": id, "name": name})
				}
			}
			return nil
		})

		g.Go(func() error {
			rows, err := a.Pool.Query(gCtx, `
				SELECT id, name, category
				FROM marketing.templates
				WHERE approval_status = 'APPROVED'
				ORDER BY name ASC
			`)
			if err != nil {
				return nil
			}
			defer rows.Close()
			for rows.Next() {
				var id, name, cat string
				if rows.Scan(&id, &name, &cat) == nil {
					templates = append(templates, map[string]any{"id": id, "name": name, "category": cat})
				}
			}
			return nil
		})

		if err := g.Wait(); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to load automations."})
			return
		}

		writeJSON(w, http.StatusOK, map[string]any{
			"ok":                true,
			"teams":             teams,
			"approvedTemplates": templates,
			"automations":       automations,
		})

	case http.MethodPost:
		user := a.currentUser(r.Context(), r, false)
		if user == nil || !auth.HasPermission(user.Role, "automations:manage", user.Status) {
			writeJSON(w, http.StatusForbidden, map[string]any{
				"ok":    false,
				"error": "Manager or Admin permission required.",
			})
			return
		}

		raw, _ := readLimitedBody(r, 256*1024)
		var body struct {
			Action           string          `json:"action"`
			ID               string          `json:"id"`
			IsEnabled        bool            `json:"isEnabled"`
			Name             string          `json:"name"`
			Description      string          `json:"description"`
			TriggerType      string          `json:"triggerType"`
			TriggerCondition string          `json:"triggerCondition"`
			ActionType       string          `json:"actionType"`
			ActionPayload    json.RawMessage `json:"actionPayload"`
			PriorityOrder    float64         `json:"priorityOrder"`
		}
		_ = json.Unmarshal(raw, &body)

		action := strings.TrimSpace(body.Action)
		if action == "" {
			action = "toggle"
		}

		switch action {
		case "toggle":
			enabledInt := 0
			if body.IsEnabled {
				enabledInt = 1
			}
			if a.Pool != nil {
				_, _ = a.Pool.Exec(r.Context(), `UPDATE conversations.automations SET is_enabled = $1 WHERE id = $2`, enabledInt, body.ID)
			}
			writeJSON(w, http.StatusOK, map[string]any{"ok": true})

		case "create":
			id := randomAutomationID()
			name := strings.TrimSpace(body.Name)
			if name == "" {
				name = "Custom Auto-Reply Rule"
			}
			desc := strings.TrimSpace(body.Description)
			if desc == "" {
				desc = "Automated WhatsApp workflow rule"
			}
			trigType := strings.TrimSpace(body.TriggerType)
			if trigType == "" {
				trigType = "CONTAINS"
			}
			actType := strings.TrimSpace(body.ActionType)
			if actType == "" {
				actType = "AUTO_REPLY"
			}
			payloadStr := "{}"
			if len(body.ActionPayload) > 0 && string(body.ActionPayload) != "null" {
				payloadStr = string(body.ActionPayload)
			}
			priOrder := int64(body.PriorityOrder)
			if priOrder < 1 {
				priOrder = 10
			}
			if a.Pool != nil {
				_, err := a.Pool.Exec(r.Context(), `
					INSERT INTO conversations.automations (
						id, name, description, trigger_type, trigger_condition, action_type,
						action_payload_json, priority_order, is_enabled, runs_count, created_at
					) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 1, 0, $9)
				`, id, name, desc, trigType, strings.TrimSpace(body.TriggerCondition), actType, payloadStr, priOrder, time.Now().UTC().Format(time.RFC3339Nano))
				if err != nil {
					writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to create rule."})
					return
				}
			}
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id})

		case "update":
			id := strings.TrimSpace(body.ID)
			if id == "" {
				writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Missing rule ID."})
				return
			}
			name := strings.TrimSpace(body.Name)
			if name == "" {
				name = "Custom Auto-Reply Rule"
			}
			trigType := strings.TrimSpace(body.TriggerType)
			if trigType == "" {
				trigType = "CONTAINS"
			}
			actType := strings.TrimSpace(body.ActionType)
			if actType == "" {
				actType = "AUTO_REPLY"
			}
			payloadStr := "{}"
			if len(body.ActionPayload) > 0 && string(body.ActionPayload) != "null" {
				payloadStr = string(body.ActionPayload)
			}
			priOrder := int64(body.PriorityOrder)
			if priOrder < 1 {
				priOrder = 10
			}
			if a.Pool != nil {
				_, err := a.Pool.Exec(r.Context(), `
					UPDATE conversations.automations
					SET name = $1, description = $2, trigger_type = $3, trigger_condition = $4,
					    action_type = $5, action_payload_json = $6, priority_order = $7
					WHERE id = $8
				`, name, strings.TrimSpace(body.Description), trigType, strings.TrimSpace(body.TriggerCondition), actType, payloadStr, priOrder, id)
				if err != nil {
					writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to update rule."})
					return
				}
			}
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id})

		case "delete":
			if a.Pool != nil {
				_, _ = a.Pool.Exec(r.Context(), `DELETE FROM conversations.automations WHERE id = $1`, strings.TrimSpace(body.ID))
			}
			writeJSON(w, http.StatusOK, map[string]any{"ok": true})

		default:
			// Delegate dry_run or other Node-only automation actions with restored body
			if a.NextProxy != nil {
				r.Body = io.NopCloser(bytes.NewReader(raw))
				r.ContentLength = int64(len(raw))
				a.proxyToNext(w, r)
				return
			}
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Unsupported automation action."})
		}

	default:
		a.proxyToNext(w, r)
	}
}

type myLeadItemDTO struct {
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

func (a *App) handleLeadsMine(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		a.proxyToNext(w, r)
		return
	}
	user := a.currentUser(r.Context(), r, false)
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "Unauthorized"})
		return
	}
	if !auth.HasPermission(user.Role, "inbox:view", user.Status) {
		writeJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Forbidden"})
		return
	}

	wantAll := r.URL.Query().Get("scope") == "all" &&
		(user.Role == "DEV" || user.Role == "SUPERADMIN" || user.Role == "ADMIN")
	scopeLabel := "mine"
	if wantAll {
		scopeLabel = "all"
	}

	if a.Pool == nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":      true,
			"scope":   scopeLabel,
			"leads":   []myLeadItemDTO{},
			"summary": map[string]any{"total": 0, "pendingCount": 0},
		})
		return
	}

	var myPhoneRaw string
	_ = a.Pool.QueryRow(r.Context(), `SELECT COALESCE(whatsapp_number, '') FROM core_auth.users WHERE id = $1 LIMIT 1`, user.ID).Scan(&myPhoneRaw)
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
		rows, err := a.Pool.Query(gCtx, `
			SELECT id, COALESCE(owner_name, ''), staff_id, staff_name, COALESCE(staff_phone, ''), lead_text,
			       COALESCE(customer_name, ''), COALESCE(customer_phone, ''), call_queue_id,
			       COALESCE(assignment_mode, 'NAMED'), COALESCE(delivery_status, 'PENDING_WINDOW'),
			       COALESCE(delivery_note, ''), COALESCE(media_json, '[]'), created_at
			FROM conversations.lead_forwards
			ORDER BY created_at DESC
			LIMIT 250
		`)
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
		rows, err := a.Pool.Query(gCtx, `
			SELECT id, COALESCE(customer_phone, ''), COALESCE(customer_name, ''), COALESCE(source, 'Call Dispatch Queue'),
			       COALESCE(product_topic, ''), COALESCE(notes, ''), COALESCE(assignment_mode, ''),
			       COALESCE(assignment_reason, ''), assigned_staff_id, COALESCE(assigned_staff_name, ''),
			       COALESCE(status, 'PENDING'), COALESCE(priority, 'NORMAL'), conversation_id,
			       COALESCE(submitted_by_name, 'Desk'), created_at
			FROM conversations.call_dispatch_queue
			ORDER BY created_at DESC
			LIMIT 250
		`)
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
		rows, err := a.Pool.Query(gCtx, `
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
		`)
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

	leads := make([]myLeadItemDTO, 0)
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
		leads = append(leads, myLeadItemDTO{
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
		leads = append(leads, myLeadItemDTO{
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
		leads = append(leads, myLeadItemDTO{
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
		return leads[i].CreatedAt < leads[j].CreatedAt
	})

	pendingCount := 0
	for _, l := range leads {
		if l.Status != "RESOLVED" && l.Status != "DELIVERED" {
			pendingCount++
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":    true,
		"scope": scopeLabel,
		"leads": leads,
		"summary": map[string]any{
			"total":        len(leads),
			"pendingCount": pendingCount,
		},
	})
}
