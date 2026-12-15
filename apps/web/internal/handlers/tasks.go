package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

type staffTaskScheduledAttachmentDTO struct {
	MediaID      string `json:"mediaId,omitempty"`
	WaMediaID    string `json:"waMediaId,omitempty"`
	MediaType    string `json:"mediaType"`
	URL          string `json:"url"`
	FileName     string `json:"fileName,omitempty"`
	MimeType     string `json:"mimeType,omitempty"`
	Title        string `json:"title,omitempty"`
	CompanyDocID string `json:"companyDocId,omitempty"`
}

type staffTaskScheduledActionDTO struct {
	Type      string `json:"type"`
	StaffID   string `json:"staffId,omitempty"`
	StaffName string `json:"staffName,omitempty"`
	Summary   string `json:"summary,omitempty"`
	Priority  string `json:"priority,omitempty"`
	Label     string `json:"label,omitempty"`
}

type staffTaskRecordDTO struct {
	ID                   string                           `json:"id"`
	ConversationID       *string                          `json:"conversationId"`
	CustomerPhone        string                           `json:"customerPhone"`
	CustomerName         string                           `json:"customerName"`
	Title                string                           `json:"title"`
	Description          string                           `json:"description"`
	TaskType             string                           `json:"taskType"`
	Priority             string                           `json:"priority"`
	Status               string                           `json:"status"`
	DueAt                *string                          `json:"dueAt"`
	DueLabel             string                           `json:"dueLabel"`
	AssignedStaffID      *string                          `json:"assignedStaffId"`
	AssignedStaffName    string                           `json:"assignedStaffName"`
	CreatedByID          *string                          `json:"createdById"`
	CreatedByName        string                           `json:"createdByName"`
	Source               string                           `json:"source"`
	SourceNoteID         *string                          `json:"sourceNoteId"`
	ScheduledMessageText string                           `json:"scheduledMessageText"`
	ScheduledAttachment  *staffTaskScheduledAttachmentDTO `json:"scheduledAttachment"`
	ScheduledAction      *staffTaskScheduledActionDTO     `json:"scheduledAction"`
	AutoSendToClient     bool                             `json:"autoSendToClient"`
	SentAt               *string                          `json:"sentAt"`
	SentMessageID        *string                          `json:"sentMessageId"`
	SendError            string                           `json:"sendError"`
	ReminderSentAt       *string                          `json:"reminderSentAt"`
	CompletedAt          *string                          `json:"completedAt"`
	CompletedByName      *string                          `json:"completedByName"`
	CreatedAt            string                           `json:"createdAt"`
	UpdatedAt            string                           `json:"updatedAt"`
}

var (
	taskIstZone      = time.FixedZone("IST", 5*3600+30*60)
	reTaskRelDur     = regexp.MustCompile(`(?i)\b(?:in|after)\s+(\d+(?:\.\d+)?)\s*(min|mins|minute|minutes|hr|hrs|hour|hours|day|days)\b`)
	reTaskWeekday    = regexp.MustCompile(`(?i)\b(next\s+)?(monday|mon|tuesday|tues|tue|wednesday|wed|thursday|thur|thu|friday|fri|saturday|sat|sunday|sun)\b`)
	reTaskAmPm       = regexp.MustCompile(`(?i)\b(\d{1,2})(?::|\.)?(\d{2})?\s*(a\.?m\.?|p\.?m\.?)\b`)
	reTaskMilTime    = regexp.MustCompile(`\b([01]?\d|2[0-3]):([0-5]\d)\b`)
	reTaskTomorrow   = regexp.MustCompile(`(?i)\btomorrow\b|\btmrw\b|\btmr\b`)
	reTaskToday      = regexp.MustCompile(`(?i)\btoday\b`)
	reTaskMorning    = regexp.MustCompile(`(?i)\bmorning\b`)
	reTaskAfternoon  = regexp.MustCompile(`(?i)\bafternoon\b`)
	reTaskEvening    = regexp.MustCompile(`(?i)\bevening\b`)
	reTaskEod        = regexp.MustCompile(`(?i)\b(?:eod|end of day|closing)\b`)
	taskWeekdayIndex = map[string]int{
		"sunday": 0, "sun": 0,
		"monday": 1, "mon": 1,
		"tuesday": 2, "tue": 2, "tues": 2,
		"wednesday": 3, "wed": 3,
		"thursday": 4, "thu": 4, "thur": 4,
		"friday": 5, "fri": 5,
		"saturday": 6, "sat": 6,
	}
)

func formatTaskDueLabelIstGo(dueAtIso string, now time.Time) string {
	if strings.TrimSpace(dueAtIso) == "" {
		return ""
	}
	dt, err := parseISOAny(dueAtIso)
	if err != nil {
		return ""
	}
	dtIst := dt.In(taskIstZone)
	nowIst := now.In(taskIstZone)
	dueKey := dtIst.Format("2006-01-02")
	todayKey := nowIst.Format("2006-01-02")
	tomorrowKey := nowIst.Add(24 * time.Hour).Format("2006-01-02")
	clock := dtIst.Format("3:04 PM")
	if dueKey == todayKey {
		return "Today, " + clock + " IST"
	}
	if dueKey == tomorrowKey {
		return "Tomorrow, " + clock + " IST"
	}
	return dtIst.Format("02 Jan 2006, 3:04 PM") + " IST"
}

func resolveTaskDueAtIstGo(dueAtIso, dueText string, now time.Time) (outIso *string, outLabel string) {
	if clean := strings.TrimSpace(dueAtIso); clean != "" {
		if dt, err := parseISOAny(clean); err == nil {
			iso := dt.UTC().Format("2006-01-02T15:04:05.000Z")
			return &iso, formatTaskDueLabelIstGo(iso, now)
		}
	}

	text := strings.TrimSpace(dueText)
	if text == "" {
		return nil, ""
	}
	lower := strings.ToLower(text)

	if m := reTaskRelDur.FindStringSubmatch(lower); len(m) >= 3 {
		amt, err := strconv.ParseFloat(m[1], 64)
		unit := strings.ToLower(m[2])
		if err == nil && !math.IsNaN(amt) && amt > 0 {
			mult := 60_000.0
			if strings.HasPrefix(unit, "day") {
				mult = 86_400_000.0
			} else if strings.HasPrefix(unit, "h") {
				mult = 3_600_000.0
			}
			target := now.Add(time.Duration(math.Round(amt*mult)) * time.Millisecond)
			iso := target.UTC().Format("2006-01-02T15:04:05.000Z")
			return &iso, formatTaskDueLabelIstGo(iso, now)
		}
	}

	nowIst := now.In(taskIstZone)
	targetDayOffset := 0
	explicitDaySet := false

	switch {
	case reTaskTomorrow.MatchString(lower):
		targetDayOffset = 1
		explicitDaySet = true
	case reTaskToday.MatchString(lower):
		targetDayOffset = 0
		explicitDaySet = true
	default:
		if dm := reTaskWeekday.FindStringSubmatch(lower); len(dm) >= 3 {
			targetDow := taskWeekdayIndex[strings.ToLower(dm[2])]
			curDow := int(nowIst.Weekday())
			delta := (targetDow - curDow + 7) % 7
			if delta == 0 || strings.TrimSpace(dm[1]) != "" {
				if delta == 0 {
					delta = 7
				}
			}
			targetDayOffset = delta
			explicitDaySet = true
		}
	}

	hour24 := -1
	minute := 0
	if am := reTaskAmPm.FindStringSubmatch(lower); len(am) >= 4 {
		rawH, _ := strconv.Atoi(am[1])
		rawM := 0
		if am[2] != "" {
			rawM, _ = strconv.Atoi(am[2])
		}
		isPm := strings.HasPrefix(strings.ToLower(am[3]), "p")
		if rawH >= 1 && rawH <= 12 && rawM >= 0 && rawM <= 59 {
			if rawH == 12 {
				if isPm {
					hour24 = 12
				} else {
					hour24 = 0
				}
			} else if isPm {
				hour24 = rawH + 12
			} else {
				hour24 = rawH
			}
			minute = rawM
		}
	} else if mm := reTaskMilTime.FindStringSubmatch(lower); len(mm) >= 3 {
		hour24, _ = strconv.Atoi(mm[1])
		minute, _ = strconv.Atoi(mm[2])
	}

	if hour24 < 0 {
		switch {
		case reTaskMorning.MatchString(lower):
			hour24, minute = 10, 0
		case reTaskAfternoon.MatchString(lower):
			hour24, minute = 14, 0
		case reTaskEvening.MatchString(lower):
			hour24, minute = 17, 30
		case reTaskEod.MatchString(lower):
			hour24, minute = 18, 0
		case explicitDaySet:
			hour24, minute = 10, 0
		}
	}

	if hour24 < 0 {
		return nil, ""
	}

	zTarget := nowIst.AddDate(0, 0, targetDayOffset)
	cand := time.Date(zTarget.Year(), zTarget.Month(), zTarget.Day(), hour24, minute, 0, 0, taskIstZone)
	if !explicitDaySet && cand.Before(now.Add(-30*time.Minute)) {
		nxt := nowIst.AddDate(0, 0, 1)
		cand = time.Date(nxt.Year(), nxt.Month(), nxt.Day(), hour24, minute, 0, 0, taskIstZone)
	}
	iso := cand.UTC().Format("2006-01-02T15:04:05.000Z")
	return &iso, formatTaskDueLabelIstGo(iso, now)
}

func normalizeTaskPriorityGo(raw string) string {
	u := strings.ToUpper(strings.TrimSpace(raw))
	if u == "URGENT" || u == "HIGH" || u == "NORMAL" {
		return u
	}
	return "NORMAL"
}

func normalizeTaskTypeGo(raw string) string {
	u := strings.ToUpper(strings.TrimSpace(raw))
	switch u {
	case "FOLLOW_UP", "CALL", "QUOTE", "SEND_DETAILS", "GENERAL":
		return u
	default:
		return "FOLLOW_UP"
	}
}

func scanStaffTaskRow(scan func(dest ...any) error) (staffTaskRecordDTO, error) {
	var (
		t          staffTaskRecordDTO
		attJSON    string
		actJSON    string
		autoSend   int64
	)
	err := scan(
		&t.ID, &t.ConversationID, &t.CustomerPhone, &t.CustomerName,
		&t.Title, &t.Description, &t.TaskType, &t.Priority, &t.Status,
		&t.DueAt, &t.DueLabel, &t.AssignedStaffID, &t.AssignedStaffName,
		&t.CreatedByID, &t.CreatedByName, &t.Source, &t.SourceNoteID,
		&t.ScheduledMessageText, &attJSON, &actJSON, &autoSend,
		&t.SentAt, &t.SentMessageID, &t.SendError, &t.ReminderSentAt,
		&t.CompletedAt, &t.CompletedByName, &t.CreatedAt, &t.UpdatedAt,
	)
	if err != nil {
		return t, err
	}
	t.AutoSendToClient = autoSend == 1
	if strings.TrimSpace(attJSON) != "" {
		var att staffTaskScheduledAttachmentDTO
		if json.Unmarshal([]byte(attJSON), &att) == nil && att.URL != "" {
			t.ScheduledAttachment = &att
		}
	}
	if strings.TrimSpace(actJSON) != "" {
		var act staffTaskScheduledActionDTO
		if json.Unmarshal([]byte(actJSON), &act) == nil && act.Type != "" {
			t.ScheduledAction = &act
		}
	}
	return t, nil
}

const selectStaffTaskCols = `
	id, conversation_id, COALESCE(customer_phone, ''), COALESCE(customer_name, ''),
	title, COALESCE(description, ''), COALESCE(task_type, 'FOLLOW_UP'), COALESCE(priority, 'NORMAL'),
	COALESCE(status, 'PENDING'), due_at, COALESCE(due_label, ''), assigned_staff_id,
	COALESCE(assigned_staff_name, ''), created_by_id, COALESCE(created_by_name, 'ACRIO'),
	COALESCE(source, 'ACRIO_NOTE'), source_note_id, COALESCE(scheduled_message_text, ''),
	COALESCE(scheduled_attachment_json, ''), COALESCE(scheduled_action_json, ''),
	COALESCE(auto_send_to_client, 0), sent_at, sent_message_id, COALESCE(send_error, ''),
	reminder_sent_at, completed_at, completed_by_name, created_at, updated_at
`

func getStaffTaskByIDPG(ctx context.Context, a *runtime.App, id string) (*staffTaskRecordDTO, error) {
	if a == nil || a.Pool == nil {
		return nil, pgx.ErrNoRows
	}
	t, err := scanStaffTaskRow(a.Pool.QueryRow(ctx, `SELECT `+selectStaffTaskCols+` FROM conversations.staff_tasks WHERE id = $1 LIMIT 1`, id).Scan)
	if err != nil {
		return nil, err
	}
	return &t, nil
}

func listStaffTasksPG(ctx context.Context, a *runtime.App, status, assignedStaffID, conversationID string, limit int) []staffTaskRecordDTO {
	if a == nil || a.Pool == nil {
		return []staffTaskRecordDTO{}
	}
	var clauses []string
	var args []any
	addArg := func(v any) string {
		args = append(args, v)
		return fmt.Sprintf("$%d", len(args))
	}
	if status != "" && status != "ALL" {
		clauses = append(clauses, "status = "+addArg(strings.ToUpper(status)))
	}
	if assignedStaffID != "" {
		clauses = append(clauses, "assigned_staff_id = "+addArg(assignedStaffID))
	}
	if conversationID != "" {
		clauses = append(clauses, "conversation_id = "+addArg(conversationID))
	}
	whereSQL := ""
	if len(clauses) > 0 {
		whereSQL = "WHERE " + strings.Join(clauses, " AND ")
	}
	if limit <= 0 || limit > 400 {
		limit = 200
	}
	limPH := addArg(limit)
	rows, err := a.Pool.Query(ctx, `
		SELECT `+selectStaffTaskCols+`
		FROM conversations.staff_tasks
		`+whereSQL+`
		ORDER BY
		  CASE status WHEN 'PENDING' THEN 0 WHEN 'DONE' THEN 1 ELSE 2 END,
		  CASE WHEN due_at IS NULL THEN 1 ELSE 0 END,
		  due_at ASC,
		  created_at DESC
		LIMIT `+limPH, args...)
	if err != nil {
		return []staffTaskRecordDTO{}
	}
	defer rows.Close()

	out := make([]staffTaskRecordDTO, 0)
	for rows.Next() {
		if t, err := scanStaffTaskRow(rows.Scan); err == nil {
			out = append(out, t)
		}
	}
	return out
}

func syncScheduledTaskNoteStatePG(ctx context.Context, a *runtime.App, convID, taskID, status, completedByName string, dueAt *string, dueLabel, schedMsg string) {
	if a == nil || a.Pool == nil || convID == "" || taskID == "" {
		return
	}
	rows, err := a.Pool.Query(ctx, `
		SELECT id, COALESCE(metadata_json, '')
		FROM conversations.messages
		WHERE conversation_id = $1 AND message_type = 'INTERNAL_NOTE' AND metadata_json LIKE $2
		ORDER BY created_at DESC LIMIT 8
	`, convID, "%"+taskID+"%")
	if err != nil {
		return
	}
	type noteHit struct {
		id   string
		meta string
	}
	var hits []noteHit
	for rows.Next() {
		var h noteHit
		if rows.Scan(&h.id, &h.meta) == nil {
			hits = append(hits, h)
		}
	}
	rows.Close()

	for _, h := range hits {
		var meta map[string]any
		if json.Unmarshal([]byte(h.meta), &meta) != nil || meta == nil {
			continue
		}
		if fmt.Sprintf("%v", meta["scheduledTaskId"]) != taskID {
			continue
		}
		meta["scheduledTaskStatus"] = status
		if completedByName != "" {
			meta["scheduledTaskCompletedBy"] = completedByName
		}
		if dueAt != nil {
			meta["scheduledTaskDueAt"] = *dueAt
		}
		if dueLabel != "" {
			meta["scheduledTaskDueLabel"] = dueLabel
		}
		if schedMsg != "" {
			meta["scheduledMessageText"] = schedMsg
		}
		b, _ := json.Marshal(meta)
		_, _ = a.Pool.Exec(ctx, `UPDATE conversations.messages SET metadata_json = $1 WHERE id = $2`, string(b), h.id)
	}
}

func executeScheduledStaffTaskPG(ctx context.Context, a *runtime.App, task *staffTaskRecordDTO, actorID, actorName string, isManual bool) (ok bool, windowClosed bool, msgID, summary, errMsg string) {
	nowISO := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
	if actorName == "" {
		actorName = firstNonEmptyStr(task.AssignedStaffName, task.CreatedByName, "ACRIO")
	}
	if actorID == "" {
		actorID = "ACRIO"
	}

	// Branch A: Scheduled CRM action
	if task.ScheduledAction != nil && task.ConversationID != nil && *task.ConversationID != "" {
		claimTag, claimErr := a.Pool.Exec(ctx, `
			UPDATE conversations.staff_tasks
			SET status = 'PROCESSING',
			    reminder_sent_at = COALESCE(NULLIF(reminder_sent_at, ''), $1),
			    updated_at = $1
			WHERE id = $2 AND status = 'PENDING'
		`, nowISO, task.ID)
		if claimErr != nil || claimTag.RowsAffected() == 0 {
			return false, false, "", "", "Task was already sent or is currently processing."
		}
		convID := *task.ConversationID
		act := task.ScheduledAction
		var curStatus, curPriority, custName, custPhone string
		var curStaffID, curStaffName, curTeamName *string
		_ = a.Pool.QueryRow(ctx, `
			SELECT COALESCE(status, 'OPEN'), COALESCE(priority, 'NORMAL'), COALESCE(customer_name, ''),
			       COALESCE(customer_phone, ''), assigned_staff_id, assigned_staff_name, assigned_team_name
			FROM conversations.conversations WHERE id = $1 LIMIT 1
		`, convID).Scan(&curStatus, &curPriority, &custName, &custPhone, &curStaffID, &curStaffName, &curTeamName)

		actionSummary := firstNonEmptyStr(act.Label, task.Title)
		curSID := ""
		if curStaffID != nil {
			curSID = *curStaffID
		}

		switch {
		case act.Type == "ASSIGN_STAFF" && act.StaffID != "":
			targetName := firstNonEmptyStr(act.StaffName, "Staff")
			if curSID == act.StaffID && curStatus != "RESOLVED" {
				actionSummary = fmt.Sprintf("Chat was already assigned to *%s* (no change needed)", targetName)
			} else {
				_, _ = a.Pool.Exec(ctx, `
					UPDATE conversations.conversations
					SET status = 'ASSIGNED', assigned_staff_id = $1, assigned_staff_name = $2,
					    assigned_team_id = COALESCE(assigned_team_id, 'team_sales'),
					    assigned_team_name = CASE
					      WHEN assigned_team_name IS NULL OR assigned_team_name = 'System (ACRIO)' THEN 'Sales Team'
					      ELSE assigned_team_name
					    END
					WHERE id = $3
				`, act.StaffID, targetName, convID)
				logConversationAssignmentPG(ctx, a, logAssignmentInput{
					ConversationID:   convID,
					CustomerPhone:    firstNonEmptyStr(custPhone, task.CustomerPhone),
					CustomerName:     firstNonEmptyStr(custName, task.CustomerName),
					FromStaffID:      curStaffID,
					FromStaffName:    curStaffName,
					FromTeamName:     curTeamName,
					ToStaffID:        &act.StaffID,
					ToStaffName:      targetName,
					ToTeamID:         strPtr("team_sales"),
					ToTeamName:       "Sales Team",
					EscalationLevel:  "P0",
					AssignmentSource: "MANUAL_ASSIGN",
					AssignedByName:   actorName,
					Reason:           "Scheduled task: " + task.Title,
					AssignedAt:       nowISO,
				})
				if a.Hub != nil {
					a.Hub.Emit("conversation:assigned", map[string]any{"conversationId": convID, "staffName": targetName})
				}
				actionSummary = fmt.Sprintf("Assigned chat to *%s*", targetName)
			}
		case act.Type == "RESOLVE_CHAT":
			if curStatus == "RESOLVED" {
				actionSummary = "Chat was already marked as Done (no change needed)"
			} else {
				resSummary := firstNonEmptyStr(act.Summary, task.Title, "Resolved per scheduled task.")
				_, _ = a.Pool.Exec(ctx, `
					UPDATE conversations.conversations
					SET status = 'RESOLVED', waiting_since = NULL, escalation_level = 'P0',
					    resolution_summary = $1, resolved_by_id = $2, resolved_by_name = $3, resolved_at = $4
					WHERE id = $5
				`, resSummary, actorID, actorName, nowISO, convID)
				if a.Hub != nil {
					a.Hub.Emit("conversation:resolved", map[string]any{"conversationId": convID})
				}
				actionSummary = "Marked chat as Done"
			}
		case act.Type == "RETURN_TO_ACRIO":
			if curSID == "ACRIO" && curStatus == "OPEN" {
				actionSummary = "Chat was already with ACRIO (no change needed)"
			} else {
				_, _ = a.Pool.Exec(ctx, `
					UPDATE conversations.conversations
					SET status = 'OPEN', assigned_staff_id = 'ACRIO', assigned_staff_name = 'ACRIO',
					    assigned_team_id = NULL, assigned_team_name = 'System (ACRIO)', escalation_level = 'P0', waiting_since = NULL
					WHERE id = $1
				`, convID)
				if a.Hub != nil {
					a.Hub.Emit("conversation:assigned", map[string]any{"conversationId": convID, "staffName": "ACRIO"})
				}
				actionSummary = "Returned chat to ACRIO"
			}
		case act.Type == "SET_PRIORITY" && act.Priority != "":
			if curPriority == act.Priority {
				actionSummary = fmt.Sprintf("Priority was already *%s* (no change needed)", act.Priority)
			} else {
				_, _ = a.Pool.Exec(ctx, `UPDATE conversations.conversations SET priority = $1 WHERE id = $2`, act.Priority, convID)
				if a.Hub != nil {
					a.Hub.Emit("conversation:updated", map[string]any{"conversationId": convID})
				}
				actionSummary = fmt.Sprintf("Set chat priority to *%s*", act.Priority)
			}
		}

		_, _ = a.Pool.Exec(ctx, `
			UPDATE conversations.staff_tasks
			SET status = 'DONE', completed_at = $1, completed_by_name = $2, updated_at = $3
			WHERE id = $4
		`, nowISO, actorName, nowISO, task.ID)
		syncScheduledTaskNoteStatePG(ctx, a, convID, task.ID, "DONE", actorName, nil, "", "")

		confID := randomHexID("msg_sched_act_", 4)
		mentionPrefix := ""
		if task.AssignedStaffName != "" {
			mentionPrefix = "@" + task.AssignedStaffName + " "
		}
		confBody := fmt.Sprintf("%sScheduled task completed for *%s*: %s.", mentionPrefix, firstNonEmptyStr(task.CustomerName, "client"), actionSummary)
		metaB, _ := json.Marshal(map[string]any{"acrioReply": true, "scheduledTaskSentId": task.ID})
		_, _ = a.Pool.Exec(ctx, `
			INSERT INTO conversations.messages (
				id, conversation_id, direction, sender_type, sender_name, message_type,
				billing_category, body, metadata_json, delivery_status, created_at
			) VALUES ($1, $2, 'INTERNAL', 'ACRIO', 'ACRIO', 'INTERNAL_NOTE', 'INTERNAL', $3, $4, 'SAVED', $5)
		`, confID, convID, confBody, string(metaB), nowISO)

		if a.Hub != nil {
			a.Hub.Emit("note:new", map[string]any{"conversationId": convID, "senderName": "ACRIO", "noteText": confBody})
			a.Hub.Emit("task:updated", map[string]any{
				"conversationId":  convID,
				"taskId":          task.ID,
				"assignedStaffId": ptrStrVal(task.AssignedStaffID),
				"status":          "DONE",
				"sent":            true,
			})
		}
		return true, false, confID, actionSummary, ""
	}

	// Branch B: Scheduled WhatsApp message or attachment
	hasPayload := strings.TrimSpace(task.ScheduledMessageText) != "" || (task.ScheduledAttachment != nil && task.ScheduledAttachment.URL != "")
	if (!task.AutoSendToClient && !isManual) || !hasPayload || task.ConversationID == nil || *task.ConversationID == "" || task.CustomerPhone == "" {
		return false, false, "", "", "Nothing is configured on this task to execute automatically."
	}

	waClaimTag, waClaimErr := a.Pool.Exec(ctx, `
		UPDATE conversations.staff_tasks
		SET status = 'PROCESSING',
		    reminder_sent_at = COALESCE(NULLIF(reminder_sent_at, ''), $1),
		    updated_at = $1
		WHERE id = $2 AND status = 'PENDING'
	`, nowISO, task.ID)
	if waClaimErr != nil || waClaimTag.RowsAffected() == 0 {
		return false, false, "", "", "Task was already sent or is currently processing."
	}

	convID := *task.ConversationID
	var winExp *string
	_ = a.Pool.QueryRow(ctx, `SELECT window_expires_at FROM conversations.conversations WHERE id = $1 LIMIT 1`, convID).Scan(&winExp)
	if !isWhatsAppServiceWindowOpenGo(winExp, time.Now()) {
		_, _ = a.Pool.Exec(ctx, `UPDATE conversations.staff_tasks SET status = 'PENDING', send_error = $1, updated_at = $2 WHERE id = $3`, "24-hour WhatsApp service window is closed.", nowISO, task.ID)
		return false, true, "", "", "24-hour WhatsApp service window is closed."
	}

	msgText := formatWhatsAppOutboundTextGo(task.ScheduledMessageText)
	if msgText == "" && task.ScheduledAttachment != nil {
		msgText = fmt.Sprintf("Please find attached *%s* for your reference.", firstNonEmptyStr(task.ScheduledAttachment.Title, task.ScheduledAttachment.FileName, "document"))
	}
	in := sendWhatsAppCloudMessageInput{
		ToPhone:  task.CustomerPhone,
		BodyText: msgText,
	}
	msgType := "TEXT"
	if task.ScheduledAttachment != nil && task.ScheduledAttachment.URL != "" {
		in.MediaType = task.ScheduledAttachment.MediaType
		in.MediaID = firstNonEmptyStr(task.ScheduledAttachment.WaMediaID, task.ScheduledAttachment.MediaID)
		in.MediaURL = task.ScheduledAttachment.URL
		in.FileName = task.ScheduledAttachment.FileName
		in.MimeType = task.ScheduledAttachment.MimeType
		msgType = firstNonEmptyStr(task.ScheduledAttachment.MediaType, "DOCUMENT")
	}

	waRes := sendWhatsAppCloudMessagePG(ctx, a, in)
	if !waRes.Ok {
		_, _ = a.Pool.Exec(ctx, `UPDATE conversations.staff_tasks SET status = 'PENDING', send_error = $1, updated_at = $2 WHERE id = $3`, waRes.Error, nowISO, task.ID)
		return false, false, "", "", firstNonEmptyStr(waRes.Error, "Failed to send WhatsApp message.")
	}

	outMsgID := randomHexID("msg_sched_", 5)
	var waArg *string
	if waRes.WaMessageID != "" {
		wID := waRes.WaMessageID
		waArg = &wID
	}
	outMsgID = upsertOutboundMessagePG(ctx, a, outboundMsgUpsertInput{
		ID:              outMsgID,
		ConversationID:  convID,
		Direction:       "OUTBOUND",
		SenderType:      "STAFF",
		SenderStaffID:   &actorID,
		SenderName:      actorName,
		MessageType:     msgType,
		BillingCategory: "FREE_CHAT",
		Body:            msgText,
		WaMessageID:     waArg,
		DeliveryStatus:  waRes.DeliveryStatus,
		CreatedAt:       nowISO,
	})

	preview := msgText
	if len(preview) > 140 {
		preview = preview[:140]
	}
	_, _ = a.Pool.Exec(ctx, `
		UPDATE conversations.conversations
		SET last_message_preview = $1,
		    last_message_at = $2,
		    last_message_direction = 'OUTBOUND',
		    last_message_status = $3,
		    waiting_since = NULL,
		    unread_count = 0
		WHERE id = $4
	`, actorName+": "+preview, nowISO, waRes.DeliveryStatus, convID)

	_, _ = a.Pool.Exec(ctx, `
		UPDATE conversations.staff_tasks
		SET status = 'DONE', sent_at = $1, sent_message_id = $2, send_error = '',
		    reminder_sent_at = COALESCE(NULLIF(reminder_sent_at, ''), $1),
		    completed_at = $1, completed_by_name = $3, updated_at = $1
		WHERE id = $4
	`, nowISO, outMsgID, actorName, task.ID)
	syncScheduledTaskNoteStatePG(ctx, a, convID, task.ID, "DONE", actorName, nil, "", "")

	if a.Hub != nil {
		a.Hub.Emit("message:new", map[string]any{"conversationId": convID, "senderName": actorName, "text": msgText})
		a.Hub.Emit("task:updated", map[string]any{"conversationId": convID, "taskId": task.ID, "status": "DONE", "sent": true})
	}
	return true, false, outMsgID, "Sent follow-up message on WhatsApp", ""
}

func ptrStrVal(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

func strPtr(s string) *string {
	return &s
}

func HandleTasksGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, ok := requirePermission(a, w, r, "inbox:view")
	if !ok {
		return
	}
	if a == nil || a.Pool == nil {
		runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "Database unavailable."})
		return
	}

	q := r.URL.Query()
	status := strings.ToUpper(firstNonEmptyStr(q.Get("status"), "PENDING"))
	mine := q.Get("mine") == "1"
	convID := strings.TrimSpace(q.Get("conversationId"))
	includeStaff := q.Get("includeStaff") == "1"

	assignedID := ""
	if mine {
		assignedID = user.ID
	}

	tasks := listStaffTasksPG(ctx, a, status, assignedID, convID, 250)
	resp := map[string]any{
		"ok":    true,
		"tasks": tasks,
	}
	if includeStaff {
		allStaff := listActiveNonClientStaffWithAvailabilityPG(ctx, a)
		staffList := make([]map[string]any, 0, len(allStaff))
		for _, s := range allStaff {
			staffList = append(staffList, map[string]any{
				"id":         s.ID,
				"name":       s.Name,
				"role":       s.Role,
				"department": s.Department,
			})
		}
		resp["staffList"] = staffList
	}
	runtime.WriteJSON(w, http.StatusOK, resp)
}

func HandleTasksPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, ok := requirePermission(a, w, r, "inbox:view")
	if !ok {
		return
	}
	if a == nil || a.Pool == nil {
		runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "Database unavailable."})
		return
	}

	rawBytes, _ := runtime.ReadLimitedBody(r, 2<<20)
	var body map[string]any
	_ = json.Unmarshal(rawBytes, &body)
	if body == nil {
		body = map[string]any{}
	}

	title := strings.TrimSpace(jdCleanStr(body["title"], 220))
	if title == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Task title is required."})
		return
	}

	dueAtIn := strings.TrimSpace(jdCleanStr(body["dueAt"], 80))
	dueTextIn := strings.TrimSpace(jdCleanStr(body["dueText"], 120))
	dueAtPtr, dueLabel := resolveTaskDueAtIstGo(dueAtIn, dueTextIn, time.Now())

	priority := normalizeTaskPriorityGo(jdCleanStr(body["priority"], 30))
	taskType := normalizeTaskTypeGo(jdCleanStr(body["taskType"], 30))

	assigneeID := firstNonEmptyStr(strings.TrimSpace(jdCleanStr(body["assignedStaffId"], 120)), user.ID)
	if assigneeID != user.ID && !auth.HasPermission(user.Role, "inbox:assign_chats", user.Status) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Permission denied to assign tasks to another teammate."})
		return
	}
	assigneeName := user.Name
	if assigneeID != "" {
		var sName, sRole string
		if a.Pool.QueryRow(ctx, `
			SELECT COALESCE(name, ''), COALESCE(role, '')
			FROM core_auth.users
			WHERE id = $1 AND status = 'ACTIVE' AND role != 'CLIENT'
			LIMIT 1
		`, assigneeID).Scan(&sName, &sRole) != nil {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Selected staff account is not active or does not exist."})
			return
		}
		if strings.EqualFold(sRole, "DEV") && assigneeID != user.ID && !auth.CanAssignToDev(user.Role) {
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Only Managers and Superadmins can assign tasks to Dev accounts."})
			return
		}
		assigneeName = sName
	}

	var schedAtt *staffTaskScheduledAttachmentDTO
	attJSON := ""
	if rawAtt, ok := body["scheduledAttachment"].(map[string]any); ok {
		b, _ := json.Marshal(rawAtt)
		var att staffTaskScheduledAttachmentDTO
		if json.Unmarshal(b, &att) == nil && att.URL != "" {
			schedAtt = &att
			attJSON = string(b)
		}
	}

	var schedAct *staffTaskScheduledActionDTO
	actJSON := ""
	if rawAct, ok := body["scheduledAction"].(map[string]any); ok {
		b, _ := json.Marshal(rawAct)
		var act staffTaskScheduledActionDTO
		if json.Unmarshal(b, &act) == nil && act.Type != "" {
			schedAct = &act
			actJSON = string(b)
		}
	}

	reqAuto := false
	if b, ok := body["autoSendToClient"].(bool); ok && b {
		if !auth.HasPermission(user.Role, "inbox:reply", user.Status) {
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Permission denied to schedule customer messages."})
			return
		}
		reqAuto = true
	}

	var convIDPtr *string
	if cid := strings.TrimSpace(jdCleanStr(body["conversationId"], 120)); cid != "" {
		var convOwner string
		if a.Pool.QueryRow(ctx, `SELECT COALESCE(assigned_staff_id, '') FROM conversations.conversations WHERE id = $1 LIMIT 1`, cid).Scan(&convOwner) != nil {
			runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Target conversation was not found."})
			return
		}
		if convOwner != "" && convOwner != "ACRIO" && convOwner != user.ID && !auth.HasPermission(user.Role, "inbox:assign_chats", user.Status) {
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "You can only schedule actions or sends for your own or ACRIO conversations."})
			return
		}
		convIDPtr = &cid
	}
	if schedAct != nil {
		if !auth.HasPermission(user.Role, "inbox:assign_chats", user.Status) {
			if schedAct.Type == "ASSIGN_STAFF" && schedAct.StaffID != "" && schedAct.StaffID != user.ID {
				runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Permission denied to schedule chat assignments to another teammate."})
				return
			}
			if !auth.HasPermission(user.Role, "inbox:reply", user.Status) {
				runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Permission denied to schedule conversation actions."})
				return
			}
		}
	}

	schedMsg := strings.TrimSpace(jdCleanStr(body["scheduledMessageText"], 4000))
	if schedMsg != "" {
		schedMsg = formatWhatsAppOutboundTextGo(schedMsg)
	} else if schedAtt != nil && reqAuto {
		schedMsg = fmt.Sprintf("Please find attached *%s* for your reference. Let us know if you need anything else.", firstNonEmptyStr(schedAtt.Title, schedAtt.FileName, "document"))
	}

	autoSend := reqAuto && dueAtPtr != nil && (schedMsg != "" || (schedAtt != nil && schedAtt.URL != ""))
	autoInt := int64(0)
	if autoSend {
		autoInt = 1
	}

	custName := strings.TrimSpace(jdCleanStr(body["customerName"], 160))
	custPhone := strings.TrimSpace(jdCleanStr(body["customerPhone"], 60))
	desc := strings.TrimSpace(jdCleanStr(body["description"], 2000))
	taskID := randomHexID("tsk_", 5)
	nowISO := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")

	if a != nil && a.Pool != nil {
		_, err := a.Pool.Exec(ctx, `
			INSERT INTO conversations.staff_tasks (
				id, conversation_id, customer_phone, customer_name, title, description, task_type, priority,
				status, due_at, due_label, assigned_staff_id, assigned_staff_name, created_by_id, created_by_name,
				source, scheduled_message_text, scheduled_attachment_json, scheduled_action_json, auto_send_to_client,
				created_at, updated_at
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'PENDING', $9, $10, $11, $12, $13, $14, 'MANUAL', $15, $16, $17, $18, $19, $20)
		`, taskID, convIDPtr, custPhone, custName, title, desc, taskType, priority,
			dueAtPtr, dueLabel, assigneeID, assigneeName, user.ID, user.Name,
			schedMsg, attJSON, actJSON, autoInt, nowISO, nowISO)
		if err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to create task."})
			return
		}
	}

	created, _ := getStaffTaskByIDPG(ctx, a, taskID)
	if created == nil {
		created = &staffTaskRecordDTO{
			ID:                   taskID,
			ConversationID:       convIDPtr,
			CustomerPhone:        custPhone,
			CustomerName:         custName,
			Title:                title,
			Description:          desc,
			TaskType:             taskType,
			Priority:             priority,
			Status:               "PENDING",
			DueAt:                dueAtPtr,
			DueLabel:             dueLabel,
			AssignedStaffID:      &assigneeID,
			AssignedStaffName:    assigneeName,
			CreatedByID:          &user.ID,
			CreatedByName:        user.Name,
			Source:               "MANUAL",
			ScheduledMessageText: schedMsg,
			ScheduledAttachment:  schedAtt,
			ScheduledAction:      schedAct,
			AutoSendToClient:     autoSend,
			CreatedAt:            nowISO,
			UpdatedAt:            nowISO,
		}
	}

	invalidateDashboardCachePG(a)
	if a != nil && a.Hub != nil {
		a.Hub.Emit("task:updated", map[string]any{
			"conversationId":    ptrStrVal(convIDPtr),
			"taskId":            taskID,
			"assignedStaffId":   assigneeID,
			"assignedStaffName": assigneeName,
			"status":            "PENDING",
		})
	}
	if assigneeID != "" && assigneeID != user.ID {
		dueSuffix := ""
		if dueLabel != "" {
			dueSuffix = " (" + dueLabel + ")"
		}
		createStaffNotificationPG(ctx, a, assigneeID, "TASK_ASSIGNED", ptrStrVal(convIDPtr), taskID, user.Name, firstNonEmptyStr(custName, "Team Task"), title+dueSuffix)
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "task": created})
}

func HandleTasksPATCH(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, ok := requirePermission(a, w, r, "inbox:view")
	if !ok {
		return
	}
	if a == nil || a.Pool == nil {
		runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "Database unavailable."})
		return
	}

	rawBytes, _ := runtime.ReadLimitedBody(r, 2<<20)
	var body map[string]any
	_ = json.Unmarshal(rawBytes, &body)
	if body == nil {
		body = map[string]any{}
	}

	id := strings.TrimSpace(jdCleanStr(body["id"], 120))
	if id == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Task id is required."})
		return
	}
	existing, err := getStaffTaskByIDPG(ctx, a, id)
	if err != nil || existing == nil {
		runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Task not found."})
		return
	}
	canManageTask := auth.IsSuperAdminCapable(user.Role) || user.Role == "ADMIN" || user.Role == "MANAGER" ||
		ptrStrVal(existing.AssignedStaffID) == user.ID || ptrStrVal(existing.CreatedByID) == user.ID
	if !canManageTask {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "You can only update your own tasks."})
		return
	}

	action := strings.TrimSpace(jdCleanStr(body["action"], 60))
	nowISO := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")

	if action == "send_now" {
		if existing.Status != "PENDING" {
			runtime.WriteJSON(w, http.StatusConflict, map[string]any{"ok": false, "error": "Task was already sent or is no longer pending."})
			return
		}
		if !auth.HasPermission(user.Role, "inbox:reply", user.Status) {
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Permission denied to execute scheduled send or action."})
			return
		}
		if existing.ScheduledAction != nil {
			actType := existing.ScheduledAction.Type
			if actType == "ASSIGN_STAFF" && existing.ScheduledAction.StaffID != "" && existing.ScheduledAction.StaffID != user.ID && !auth.HasPermission(user.Role, "inbox:assign_chats", user.Status) {
				runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Permission denied to assign chats to another teammate."})
				return
			}
		}
		if existing.ConversationID != nil && *existing.ConversationID != "" {
			var convOwner string
			if a.Pool.QueryRow(ctx, `SELECT COALESCE(assigned_staff_id, '') FROM conversations.conversations WHERE id = $1 LIMIT 1`, *existing.ConversationID).Scan(&convOwner) == nil {
				if convOwner != "" && convOwner != "ACRIO" && convOwner != user.ID && !auth.HasPermission(user.Role, "inbox:assign_chats", user.Status) {
					runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "You can only execute scheduled actions on your own or ACRIO conversations."})
					return
				}
			}
		}
		if rawOver, hasOver := body["scheduledMessageText"].(string); hasOver && strings.TrimSpace(rawOver) != "" {
			formattedOver := formatWhatsAppOutboundTextGo(rawOver)
			if formattedOver != existing.ScheduledMessageText {
				_, _ = a.Pool.Exec(ctx, `UPDATE conversations.staff_tasks SET scheduled_message_text = $1, updated_at = $2 WHERE id = $3`, formattedOver, nowISO, id)
				existing.ScheduledMessageText = formattedOver
			}
		}

		ok, winClosed, msgID, summary, errMsg := executeScheduledStaffTaskPG(ctx, a, existing, user.ID, user.Name, true)
		if !ok {
			st := http.StatusInternalServerError
			if strings.Contains(errMsg, "already sent") || strings.Contains(errMsg, "processing") {
				st = http.StatusConflict
			} else if winClosed || strings.Contains(errMsg, "Nothing is configured") {
				st = http.StatusBadRequest
			}
			runtime.WriteJSON(w, st, map[string]any{"ok": false, "error": errMsg})
			return
		}
		updatedTask, _ := getStaffTaskByIDPG(ctx, a, id)
		invalidateDashboardCachePG(a)
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":        true,
			"task":      updatedTask,
			"messageId": msgID,
			"summary":   summary,
		})
		return
	}

	var sets []string
	var args []any
	addArg := func(v any) string {
		args = append(args, v)
		return fmt.Sprintf("$%d", len(args))
	}
	sets = append(sets, "updated_at = "+addArg(nowISO))

	if rawSt := strings.ToUpper(strings.TrimSpace(jdCleanStr(body["status"], 40))); rawSt != "" {
		if rawSt != "PENDING" && rawSt != "DONE" && rawSt != "CANCELLED" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Invalid status value."})
			return
		}
		sets = append(sets, "status = "+addArg(rawSt))
		if rawSt == "DONE" {
			sets = append(sets, "completed_at = "+addArg(nowISO), "completed_by_name = "+addArg(user.Name))
		} else if rawSt == "PENDING" {
			sets = append(sets, "completed_at = NULL", "completed_by_name = NULL")
		}
	}

	if snzRaw, ok := body["snoozeMinutes"].(float64); ok && snzRaw > 0 {
		baseTime := time.Now()
		if existing.DueAt != nil {
			if parsedDue, err := parseISOAny(*existing.DueAt); err == nil && parsedDue.After(baseTime) {
				baseTime = parsedDue
			}
		}
		nextDue := baseTime.Add(time.Duration(math.Round(snzRaw)) * time.Minute).UTC().Format("2006-01-02T15:04:05.000Z")
		dPtr, dLbl := resolveTaskDueAtIstGo(nextDue, "", time.Now())
		sets = append(sets, "due_at = "+addArg(dPtr), "due_label = "+addArg(dLbl), "reminder_sent_at = NULL", "send_error = ''")
	} else {
		_, hasDueAt := body["dueAt"]
		_, hasDueText := body["dueText"]
		if hasDueAt || hasDueText {
			dPtr, dLbl := resolveTaskDueAtIstGo(jdCleanStr(body["dueAt"], 80), jdCleanStr(body["dueText"], 120), time.Now())
			sets = append(sets, "due_at = "+addArg(dPtr), "due_label = "+addArg(dLbl), "reminder_sent_at = NULL", "send_error = ''")
		}
	}

	if rawTitle, ok := body["title"].(string); ok && strings.TrimSpace(rawTitle) != "" {
		tTrim := strings.TrimSpace(rawTitle)
		if len(tTrim) > 220 {
			tTrim = tTrim[:220]
		}
		sets = append(sets, "title = "+addArg(tTrim))
	}
	if rawDesc, ok := body["description"].(string); ok {
		dTrim := strings.TrimSpace(rawDesc)
		if len(dTrim) > 2000 {
			dTrim = dTrim[:2000]
		}
		sets = append(sets, "description = "+addArg(dTrim))
	}
	if rawMsg, ok := body["scheduledMessageText"].(string); ok {
		sets = append(sets, "scheduled_message_text = "+addArg(formatWhatsAppOutboundTextGo(rawMsg)))
	}
	if rawPri := strings.ToUpper(strings.TrimSpace(jdCleanStr(body["priority"], 30))); rawPri == "URGENT" || rawPri == "HIGH" || rawPri == "NORMAL" {
		sets = append(sets, "priority = "+addArg(rawPri))
	}
	if _, hasAssign := body["assignedStaffId"]; hasAssign {
		newStaffID := strings.TrimSpace(jdCleanStr(body["assignedStaffId"], 120))
		newStaffName := ""
		var staffPtr *string
		if newStaffID != "" {
			if newStaffID != user.ID && !auth.HasPermission(user.Role, "inbox:assign_chats", user.Status) {
				runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Permission denied to reassign tasks to another teammate."})
				return
			}
			var sRole string
			if a.Pool.QueryRow(ctx, `
				SELECT COALESCE(name, ''), COALESCE(role, '')
				FROM core_auth.users
				WHERE id = $1 AND status = 'ACTIVE' AND role != 'CLIENT'
				LIMIT 1
			`, newStaffID).Scan(&newStaffName, &sRole) != nil {
				runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Selected staff account is not active or does not exist."})
				return
			}
			if strings.EqualFold(sRole, "DEV") && newStaffID != user.ID && !auth.CanAssignToDev(user.Role) {
				runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Only Managers and Superadmins can assign tasks to Dev accounts."})
				return
			}
			staffPtr = &newStaffID
		}
		sets = append(sets, "assigned_staff_id = "+addArg(staffPtr), "assigned_staff_name = "+addArg(newStaffName))
	}

	idPH := addArg(id)
	if _, execErr := a.Pool.Exec(ctx, `UPDATE conversations.staff_tasks SET `+strings.Join(sets, ", ")+` WHERE id = `+idPH, args...); execErr != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to update task."})
		return
	}

	updated, _ := getStaffTaskByIDPG(ctx, a, id)
	if updated != nil && updated.ConversationID != nil && *updated.ConversationID != "" {
		compBy := ""
		if updated.CompletedByName != nil {
			compBy = *updated.CompletedByName
		} else if updated.Status != "PENDING" {
			compBy = user.Name
		}
		syncScheduledTaskNoteStatePG(ctx, a, *updated.ConversationID, id, updated.Status, compBy, updated.DueAt, updated.DueLabel, updated.ScheduledMessageText)
	}

	invalidateDashboardCachePG(a)
	if a != nil && a.Hub != nil {
		convOut := ptrStrVal(existing.ConversationID)
		stOut := existing.Status
		assOut := ""
		if updated != nil {
			convOut = firstNonEmptyStr(ptrStrVal(updated.ConversationID), convOut)
			stOut = updated.Status
			assOut = ptrStrVal(updated.AssignedStaffID)
		}
		a.Hub.Emit("task:updated", map[string]any{
			"conversationId":  convOut,
			"taskId":          id,
			"assignedStaffId": assOut,
			"status":          stOut,
		})
	}
	if updated != nil && updated.AssignedStaffID != nil && *updated.AssignedStaffID != "" && *updated.AssignedStaffID != ptrStrVal(existing.AssignedStaffID) && *updated.AssignedStaffID != user.ID {
		dueSuffix := ""
		if updated.DueLabel != "" {
			dueSuffix = " (" + updated.DueLabel + ")"
		}
		createStaffNotificationPG(ctx, a, *updated.AssignedStaffID, "TASK_ASSIGNED", ptrStrVal(updated.ConversationID), updated.ID, user.Name, firstNonEmptyStr(updated.CustomerName, "Team Task"), updated.Title+dueSuffix)
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "task": updated})
}

func HandleTasksDELETE(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, ok := requirePermission(a, w, r, "inbox:view")
	if !ok {
		return
	}
	if a == nil || a.Pool == nil {
		runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "Database unavailable."})
		return
	}

	id := strings.TrimSpace(r.URL.Query().Get("id"))
	if id == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Task id is required."})
		return
	}
	existing, err := getStaffTaskByIDPG(ctx, a, id)
	if err != nil || existing == nil {
		runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Task not found."})
		return
	}
	canManageTask := auth.IsSuperAdminCapable(user.Role) || user.Role == "ADMIN" || user.Role == "MANAGER" ||
		ptrStrVal(existing.AssignedStaffID) == user.ID || ptrStrVal(existing.CreatedByID) == user.ID
	if !canManageTask {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "You can only update your own tasks."})
		return
	}
	canDelete := auth.IsSuperAdminCapable(user.Role) || user.Role == "ADMIN" ||
		ptrStrVal(existing.AssignedStaffID) == user.ID || ptrStrVal(existing.CreatedByID) == user.ID
	if !canDelete {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "You can only remove your own tasks."})
		return
	}

	if _, execErr := a.Pool.Exec(ctx, `DELETE FROM conversations.staff_tasks WHERE id = $1`, id); execErr != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to delete task."})
		return
	}
	if existing.ConversationID != nil && *existing.ConversationID != "" {
		syncScheduledTaskNoteStatePG(ctx, a, *existing.ConversationID, id, "CANCELLED", user.Name, nil, "", "")
	}
	invalidateDashboardCachePG(a)
	if a != nil && a.Hub != nil {
		a.Hub.Emit("task:updated", map[string]any{
			"conversationId": ptrStrVal(existing.ConversationID),
			"taskId":         id,
			"deleted":        true,
		})
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}
