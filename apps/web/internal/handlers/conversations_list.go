package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"html"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

type convCollaboratorDTO struct {
	StaffID   string  `json:"staffId"`
	StaffName string  `json:"staffName"`
	AddedAt   *string `json:"addedAt,omitempty"`
	AddedBy   *string `json:"addedBy,omitempty"`
}

type convListItemDTO struct {
	ID                   string                `json:"id"`
	CustomerPhone        string                `json:"customerPhone"`
	CustomerName         string                `json:"customerName"`
	CustomerID           *string               `json:"customerId"`
	Status               string                `json:"status"`
	Priority             string                `json:"priority"`
	SmartCategory        string                `json:"smartCategory"`
	AssignedStaffID      *string               `json:"assignedStaffId"`
	AssignedStaffName    *string               `json:"assignedStaffName"`
	AssignedTeamID       *string               `json:"assignedTeamId"`
	AssignedTeamName     *string               `json:"assignedTeamName"`
	EscalationLevel      string                `json:"escalationLevel"`
	WaitingSince         *string               `json:"waitingSince"`
	LastResponseSeconds  *int64                `json:"lastResponseSeconds"`
	EscalatedAt          *string               `json:"escalatedAt"`
	UnreadCount          int64                 `json:"unreadCount"`
	LastMessagePreview   string                `json:"lastMessagePreview"`
	LastMessageAt        string                `json:"lastMessageAt"`
	LastMessageDirection *string               `json:"lastMessageDirection"`
	LastMessageStatus    *string               `json:"lastMessageStatus"`
	WindowExpiresAt      *string               `json:"windowExpiresAt"`
	ResolutionSummary    *string               `json:"resolutionSummary"`
	ResolvedByName       *string               `json:"resolvedByName"`
	Tags                 []string              `json:"tags"`
	PinnedAt             *string               `json:"pinnedAt"`
	Collaborators        []convCollaboratorDTO `json:"collaborators"`
	IsInternalTeamChat   bool                  `json:"isInternalTeamChat"`
	InternalTeamRole     *string               `json:"internalTeamRole"`
}

type convInternalPhoneEntry struct {
	Role  string
	Label string
	Name  string
}

var (
	reConvSpaceNormalize = regexp.MustCompile(`[\s-]+`)
	reConvDynamicButton  = regexp.MustCompile(`\{\{1\}\}`)
	reConvNewlineSplit   = regexp.MustCompile(`\s*\n+\s*`)
)

func parseConvCollaboratorsJSON(raw *string) []convCollaboratorDTO {
	if raw == nil || strings.TrimSpace(*raw) == "" {
		return []convCollaboratorDTO{}
	}
	var parsed []convCollaboratorDTO
	if json.Unmarshal([]byte(*raw), &parsed) != nil || parsed == nil {
		return []convCollaboratorDTO{}
	}
	out := make([]convCollaboratorDTO, 0, len(parsed))
	for _, c := range parsed {
		if strings.TrimSpace(c.StaffID) != "" {
			out = append(out, c)
		}
	}
	return out
}

func parseConvTagsJSON(raw *string) []string {
	if raw == nil || strings.TrimSpace(*raw) == "" {
		return []string{}
	}
	var parsed []any
	if json.Unmarshal([]byte(*raw), &parsed) != nil || parsed == nil {
		return []string{}
	}
	out := make([]string, 0, len(parsed))
	for _, v := range parsed {
		if v != nil {
			s := strings.TrimSpace(fmt.Sprintf("%v", v))
			if s != "" {
				out = append(out, s)
			}
		}
	}
	return out
}

func roleToFriendlyLabelGo(role string) string {
	switch strings.ToUpper(strings.TrimSpace(role)) {
	case "DEV":
		return "Dev"
	case "SUPERADMIN":
		return "Owner / Admin"
	case "ADMIN":
		return "Admin"
	case "MANAGER":
		return "Manager"
	default:
		return "Staff"
	}
}

func loadInternalTeamPhoneMapPG(ctx context.Context, a *runtime.App) map[string]convInternalPhoneEntry {
	out := make(map[string]convInternalPhoneEntry)
	if a == nil {
		return out
	}

	now := time.Now()
	a.TeamMapMu.RLock()
	if a.TeamMapCached != nil && now.Before(a.TeamMapExpires) {
		for k, v := range a.TeamMapCached {
			out[k] = convInternalPhoneEntry{
				Role:  v.Role,
				Label: roleToFriendlyLabelGo(v.Role),
				Name:  v.Name,
			}
		}
		a.TeamMapMu.RUnlock()
		return out
	}
	a.TeamMapMu.RUnlock()

	cachedToStore := make(map[string]runtime.InternalTeamPhoneEntry)
	if a.Pool != nil {
		rows, err := a.Pool.Query(ctx, `
			SELECT name, role, COALESCE(whatsapp_number, '')
			FROM core_auth.users
			WHERE role != 'CLIENT'
			  AND whatsapp_number IS NOT NULL
			  AND BTRIM(whatsapp_number) != ''
		`)
		if err == nil {
			defer rows.Close()
			for rows.Next() {
				var uName, uRole, waNum string
				if rows.Scan(&uName, &uRole, &waNum) == nil {
					sfx := phoneSuffix10(waNum)
					if len(sfx) < 10 {
						continue
					}
					role := strings.ToUpper(strings.TrimSpace(firstNonEmptyStr(uRole, "STAFF")))
					label := roleToFriendlyLabelGo(role)
					name := firstNonEmptyStr(strings.TrimSpace(uName), label)
					out[sfx] = convInternalPhoneEntry{Role: role, Label: label, Name: name}
					cachedToStore[sfx] = runtime.InternalTeamPhoneEntry{Role: role, Name: name, PhoneKey: sfx}
				}
			}
		}
	}
	if a.Cfg != nil && strings.TrimSpace(a.Cfg.OwnerWhatsAppRaw) != "" {
		for _, tok := range strings.FieldsFunc(a.Cfg.OwnerWhatsAppRaw, func(r rune) bool {
			return r == ',' || r == ';' || r == ' ' || r == '\t' || r == '\n'
		}) {
			sfx := phoneSuffix10(tok)
			if len(sfx) >= 10 {
				if _, exists := out[sfx]; !exists {
					out[sfx] = convInternalPhoneEntry{
						Role:  "SUPERADMIN",
						Label: "Owner / Admin",
						Name:  "Owner Desk",
					}
					cachedToStore[sfx] = runtime.InternalTeamPhoneEntry{
						Role:     "SUPERADMIN",
						Name:     "Owner Desk",
						PhoneKey: sfx,
					}
				}
			}
		}
	}

	a.TeamMapMu.Lock()
	a.TeamMapCached = cachedToStore
	a.TeamMapExpires = time.Now().Add(60 * time.Second)
	a.TeamMapMu.Unlock()
	return out
}

func classifyConvAudienceGo(customerPhone string, tags []string, smartCategory string, teamMap map[string]convInternalPhoneEntry) (bool, *string) {
	sfx := phoneSuffix10(customerPhone)
	if len(sfx) >= 10 {
		if matched, ok := teamMap[sfx]; ok {
			lbl := matched.Label
			return true, &lbl
		}
	}
	if strings.EqualFold(strings.TrimSpace(smartCategory), "INTERNAL_STAFF") {
		lbl := "Staff & Admin"
		return true, &lbl
	}
	for _, t := range tags {
		switch strings.ToLower(strings.TrimSpace(t)) {
		case "internal_staff", "owner_desk", "staff_chat":
			lbl := "Staff & Admin"
			return true, &lbl
		}
	}
	return false, nil
}

func normalizeInboxAudienceTabGo(raw string) string {
	norm := reConvSpaceNormalize.ReplaceAllString(strings.ToLower(strings.TrimSpace(raw)), "_")
	switch norm {
	case "staff", "admin", "staff_admin", "team":
		return "STAFF_ADMIN"
	case "customers", "customer":
		return "CUSTOMERS"
	default:
		return ""
	}
}

func closeActiveAssignmentOnResolvePG(ctx context.Context, a *runtime.App, conversationID, nowISO string) {
	if a == nil || a.Pool == nil || conversationID == "" {
		return
	}
	var asgID string
	if a.Pool.QueryRow(ctx, `
		SELECT id FROM conversations.conversation_assignments
		WHERE conversation_id = $1 AND ended_at IS NULL
		ORDER BY assigned_at DESC LIMIT 1
	`, conversationID).Scan(&asgID) == nil && asgID != "" {
		_, _ = a.Pool.Exec(ctx, `
			UPDATE conversations.conversation_assignments
			SET ended_at = $1, outcome = 'RESOLVED'
			WHERE id = $2
		`, nowISO, asgID)
		patchAssignmentEventMessageMetaPG(ctx, a, asgID, map[string]any{
			"endedAt": nowISO,
			"outcome": "RESOLVED",
		})
	}
}

func recordAssignedFirstResponseConvPG(ctx context.Context, a *runtime.App, conversationID, responderID, responderName, responderTeamID, responderTeamName, messageID, respondedAt string, overrideWaitSecs *int64) *int64 {
	if a == nil || a.Pool == nil || conversationID == "" {
		return nil
	}
	var (
		activeID        string
		activeToStaffID *string
		activeToName    *string
		activeToTeamNm  *string
		activeAssigned  string
		activeFirstResp *string
	)
	err := a.Pool.QueryRow(ctx, `
		SELECT id, to_staff_id, to_staff_name, to_team_name, assigned_at, first_response_at
		FROM conversations.conversation_assignments
		WHERE conversation_id = $1 AND ended_at IS NULL
		ORDER BY assigned_at DESC LIMIT 1
	`, conversationID).Scan(&activeID, &activeToStaffID, &activeToName, &activeToTeamNm, &activeAssigned, &activeFirstResp)

	curAssignee := ""
	if activeToStaffID != nil {
		curAssignee = *activeToStaffID
	}
	isHuman := responderID != "" && responderID != "ACRIO"

	if isHuman && (err != nil || activeID == "" || curAssignee == "ACRIO") {
		respTime, pErr := parseISOAny(respondedAt)
		takeoverISO := respondedAt
		if pErr == nil {
			takeoverISO = respTime.Add(-time.Millisecond).UTC().Format(time.RFC3339Nano)
		}
		var fromIDPtr *string
		if curAssignee != "" {
			fromIDPtr = &curAssignee
		}
		teamID := firstNonEmptyStr(responderTeamID, "team_sales")
		teamName := firstNonEmptyStr(responderTeamName, "Sales Team")
		newID := logConversationAssignmentPG(ctx, a, logAssignmentInput{
			ConversationID:   conversationID,
			FromStaffID:      fromIDPtr,
			FromStaffName:    activeToName,
			FromTeamName:     activeToTeamNm,
			ToStaffID:        &responderID,
			ToStaffName:      responderName,
			ToTeamID:         &teamID,
			ToTeamName:       teamName,
			EscalationLevel:  "P0",
			AssignmentSource: "STAFF_TAKEOVER",
			AssignedByName:   responderName,
			Reason:           "Replied directly and took ownership from System (ACRIO)",
			AssignedAt:       takeoverISO,
		})
		secs := int64(1)
		if overrideWaitSecs != nil && *overrideWaitSecs > 0 {
			secs = *overrideWaitSecs
		}
		_, _ = a.Pool.Exec(ctx, `
			UPDATE conversations.conversation_assignments
			SET first_response_at = $1,
			    first_response_seconds = $2,
			    first_response_message_id = $3,
			    outcome = 'RESPONDED'
			WHERE id = $4
		`, respondedAt, secs, messageID, newID)
		patchAssignmentEventMessageMetaPG(ctx, a, newID, map[string]any{
			"firstResponseAt":      respondedAt,
			"firstResponseSeconds": secs,
			"firstResponderName":   responderName,
			"outcome":              "RESPONDED",
		})
		return &secs
	}

	if err != nil || activeID == "" {
		return nil
	}
	if activeFirstResp != nil && strings.TrimSpace(*activeFirstResp) != "" {
		return nil
	}

	secs := int64(1)
	if overrideWaitSecs != nil && *overrideWaitSecs > 0 {
		secs = *overrideWaitSecs
	} else if tAssign, errA := parseISOAny(activeAssigned); errA == nil {
		if tResp, errR := parseISOAny(respondedAt); errR == nil {
			diff := int64(tResp.Sub(tAssign).Seconds())
			if diff > 1 {
				secs = diff
			}
		}
	}
	_, _ = a.Pool.Exec(ctx, `
		UPDATE conversations.conversation_assignments
		SET first_response_at = $1,
		    first_response_seconds = $2,
		    first_response_message_id = $3,
		    outcome = 'RESPONDED'
		WHERE id = $4
	`, respondedAt, secs, messageID, activeID)
	patchAssignmentEventMessageMetaPG(ctx, a, activeID, map[string]any{
		"firstResponseAt":      respondedAt,
		"firstResponseSeconds": secs,
		"firstResponderName":   responderName,
		"outcome":              "RESPONDED",
	})
	return &secs
}

func HandleConversationsGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, ok := requirePermission(a, w, r, "inbox:view")
	if !ok {
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "conversations": []convListItemDTO{}})
		return
	}
	ensureStaffConvStateSchemaPG(ctx, a)

	q := r.URL.Query()
	statusFilter := firstNonEmptyStr(q.Get("status"), "ALL")
	categoryFilter := firstNonEmptyStr(q.Get("category"), "ALL")
	teamFilter := firstNonEmptyStr(q.Get("teamId"), "ALL")
	waitingOnly := q.Get("waiting") == "1"
	acrioOnly := q.Get("acrio") == "1"
	mineOnly := q.Get("mine") == "1"
	staffFilter := firstNonEmptyStr(q.Get("staffId"), "ALL")
	activeOnly := q.Get("activeOnly") == "1"
	audienceTabFilter := normalizeInboxAudienceTabGo(q.Get("audience"))
	searchQuery := strings.TrimSpace(q.Get("q"))
	limit := 400
	if rawLim, err := strconv.Atoi(strings.TrimSpace(q.Get("limit"))); err == nil && rawLim > 0 {
		limit = rawLim
	}
	if limit < 50 {
		limit = 50
	} else if limit > 1000 {
		limit = 1000
	}

	var (
		whereParts []string
		args       []any
	)
	argIdx := 1
	addArg := func(val any) string {
		p := fmt.Sprintf("$%d", argIdx)
		argIdx++
		args = append(args, val)
		return p
	}

	if statusFilter != "ALL" {
		whereParts = append(whereParts, "c.status = "+addArg(statusFilter))
	}
	if activeOnly || waitingOnly || acrioOnly {
		whereParts = append(whereParts, "c.status != 'RESOLVED'")
	}
	if categoryFilter != "ALL" {
		whereParts = append(whereParts, "c.smart_category = "+addArg(categoryFilter))
	}
	if teamFilter != "ALL" {
		whereParts = append(whereParts, "c.assigned_team_id = "+addArg(teamFilter))
	}
	if waitingOnly {
		whereParts = append(whereParts, "c.waiting_since IS NOT NULL")
	}
	if acrioOnly {
		whereParts = append(whereParts, "c.assigned_staff_id = 'ACRIO'")
	}
	if mineOnly {
		mp := addArg(user.ID)
		mcp := addArg("%" + user.ID + "%")
		whereParts = append(whereParts, fmt.Sprintf("(c.assigned_staff_id = %s OR COALESCE(c.collaborators_json, '') LIKE %s)", mp, mcp))
	}
	if staffFilter != "ALL" {
		sp := addArg(staffFilter)
		scp := addArg("%" + staffFilter + "%")
		whereParts = append(whereParts, fmt.Sprintf("(c.assigned_staff_id = %s OR COALESCE(c.collaborators_json, '') LIKE %s)", sp, scp))
	}
	if searchQuery != "" {
		p := addArg("%" + searchQuery + "%")
		whereParts = append(whereParts, fmt.Sprintf("(c.customer_name ILIKE %s OR c.customer_phone ILIKE %s OR c.last_message_preview ILIKE %s)", p, p, p))
	}

	whereSQL := ""
	if len(whereParts) > 0 {
		whereSQL = "WHERE " + strings.Join(whereParts, " AND ")
	}
	userPh := addArg(user.ID)
	sqlLimit := limit
	if mineOnly || staffFilter != "ALL" || audienceTabFilter != "" {
		sqlLimit = limit * 4
		if sqlLimit < 600 {
			sqlLimit = 600
		}
	}
	limitPh := addArg(sqlLimit)

	querySQL := fmt.Sprintf(`
		SELECT c.id, COALESCE(c.customer_phone, ''), COALESCE(c.customer_name, ''), c.customer_id,
		       COALESCE(c.status, 'OPEN'), COALESCE(c.priority, 'NORMAL'),
		       COALESCE(c.smart_category, 'General Enquiry'),
		       c.assigned_staff_id, c.assigned_staff_name,
		       c.assigned_team_id, c.assigned_team_name,
		       COALESCE(c.escalation_level, 'P0'), c.waiting_since,
		       c.last_response_seconds, c.escalated_at,
		       COALESCE(scs.unread_count, c.unread_count, 0),
		       COALESCE(c.last_message_preview, ''), COALESCE(c.last_message_at, ''),
		       c.last_message_direction, c.last_message_status,
		       c.window_expires_at, c.resolution_summary, c.resolved_by_name,
		       c.tags_json, scs.pinned_at, c.collaborators_json
		FROM conversations.conversations c
		LEFT JOIN conversations.staff_conversation_states scs
		  ON scs.conversation_id = c.id AND scs.user_id = %s
		%s
		ORDER BY
		  CASE WHEN scs.pinned_at IS NOT NULL THEN 0 ELSE 1 END,
		  scs.pinned_at DESC NULLS LAST,
		  CASE WHEN COALESCE(scs.unread_count, c.unread_count, 0) > 0 THEN 0 ELSE 1 END,
		  c.last_message_at DESC
		LIMIT %s
	`, userPh, whereSQL, limitPh)

	rows, err := a.Pool.Query(ctx, querySQL, args...)
	if err != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to load conversations."})
		return
	}
	defer rows.Close()

	teamMap := loadInternalTeamPhoneMapPG(ctx, a)

	type rawConvRow struct {
		dto        convListItemDTO
		tagsRaw    *string
		collabsRaw *string
	}
	rawItems := make([]rawConvRow, 0)
	missingIDs := make([]string, 0)

	for rows.Next() {
		var (
			rDTO       convListItemDTO
			tagsRaw    *string
			collabsRaw *string
		)
		if rows.Scan(
			&rDTO.ID, &rDTO.CustomerPhone, &rDTO.CustomerName, &rDTO.CustomerID,
			&rDTO.Status, &rDTO.Priority, &rDTO.SmartCategory,
			&rDTO.AssignedStaffID, &rDTO.AssignedStaffName,
			&rDTO.AssignedTeamID, &rDTO.AssignedTeamName,
			&rDTO.EscalationLevel, &rDTO.WaitingSince,
			&rDTO.LastResponseSeconds, &rDTO.EscalatedAt,
			&rDTO.UnreadCount,
			&rDTO.LastMessagePreview, &rDTO.LastMessageAt,
			&rDTO.LastMessageDirection, &rDTO.LastMessageStatus,
			&rDTO.WindowExpiresAt, &rDTO.ResolutionSummary, &rDTO.ResolvedByName,
			&tagsRaw, &rDTO.PinnedAt, &collabsRaw,
		) != nil {
			continue
		}
		if rDTO.LastMessageDirection == nil || strings.TrimSpace(*rDTO.LastMessageDirection) == "" ||
			rDTO.LastMessageStatus == nil || strings.TrimSpace(*rDTO.LastMessageStatus) == "" {
			missingIDs = append(missingIDs, rDTO.ID)
		}
		rawItems = append(rawItems, rawConvRow{dto: rDTO, tagsRaw: tagsRaw, collabsRaw: collabsRaw})
	}

	fallbackDirStatus := make(map[string]struct {
		dir    string
		status string
	})
	if len(missingIDs) > 0 {
		fbRows, fbErr := a.Pool.Query(ctx, `
			SELECT conversation_id, direction, delivery_status
			FROM (
				SELECT conversation_id, direction, delivery_status,
				       ROW_NUMBER() OVER (PARTITION BY conversation_id ORDER BY created_at DESC, id DESC) AS rn
				FROM conversations.messages
				WHERE conversation_id = ANY($1)
				  AND direction IN ('INBOUND', 'OUTBOUND')
			) sub
			WHERE rn = 1
		`, missingIDs)
		if fbErr == nil {
			defer fbRows.Close()
			for fbRows.Next() {
				var cid, dir, st string
				if fbRows.Scan(&cid, &dir, &st) == nil {
					fallbackDirStatus[cid] = struct {
						dir    string
						status string
					}{dir: dir, status: st}
				}
			}
		}
	}

	items := make([]convListItemDTO, 0, len(rawItems))
	for _, entry := range rawItems {
		c := entry.dto
		if fb, ok := fallbackDirStatus[c.ID]; ok {
			if c.LastMessageDirection == nil || strings.TrimSpace(*c.LastMessageDirection) == "" {
				d := fb.dir
				c.LastMessageDirection = &d
			}
			if c.LastMessageStatus == nil || strings.TrimSpace(*c.LastMessageStatus) == "" {
				s := fb.status
				c.LastMessageStatus = &s
			}
		}
		c.Tags = parseConvTagsJSON(entry.tagsRaw)
		c.Collaborators = parseConvCollaboratorsJSON(entry.collabsRaw)
		c.IsInternalTeamChat, c.InternalTeamRole = classifyConvAudienceGo(c.CustomerPhone, c.Tags, c.SmartCategory, teamMap)

		if statusFilter != "ALL" && c.Status != statusFilter {
			continue
		}
		if activeOnly && c.Status == "RESOLVED" {
			continue
		}
		if categoryFilter != "ALL" && c.SmartCategory != categoryFilter {
			continue
		}
		if teamFilter != "ALL" && (c.AssignedTeamID == nil || *c.AssignedTeamID != teamFilter) {
			continue
		}
		if waitingOnly && (c.Status == "RESOLVED" || c.WaitingSince == nil || strings.TrimSpace(*c.WaitingSince) == "") {
			continue
		}
		if acrioOnly && (c.Status == "RESOLVED" || c.AssignedStaffID == nil || *c.AssignedStaffID != "ACRIO") {
			continue
		}
		if mineOnly {
			mine := (c.AssignedStaffID != nil && *c.AssignedStaffID == user.ID)
			if !mine {
				for _, cb := range c.Collaborators {
					if cb.StaffID == user.ID {
						mine = true
						break
					}
				}
			}
			if !mine {
				continue
			}
		}
		if staffFilter != "ALL" {
			match := (c.AssignedStaffID != nil && *c.AssignedStaffID == staffFilter)
			if !match {
				for _, cb := range c.Collaborators {
					if cb.StaffID == staffFilter {
						match = true
						break
					}
				}
			}
			if !match {
				continue
			}
		}
		if audienceTabFilter == "STAFF_ADMIN" && !c.IsInternalTeamChat {
			continue
		}
		if audienceTabFilter == "CUSTOMERS" && c.IsInternalTeamChat {
			continue
		}
		items = append(items, c)
		if len(items) >= limit {
			break
		}
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"conversations": items,
	})
}

func HandleConversationsPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, ok := requirePermission(a, w, r, "inbox:reply")
	if !ok {
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Database unavailable"})
		return
	}
	defer func() {
		invalidateOperationalReadCachesPG(a)
		invalidateConversationDrawerCachePG(a)
		invalidateBadgesCachePG(a)
	}()

	rawBytes, err := runtime.ReadLimitedBody(r, 2<<20)
	if err != nil {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Invalid request body"})
		return
	}
	var body map[string]any
	if json.Unmarshal(rawBytes, &body) != nil || body == nil {
		body = map[string]any{}
	}

	nowISO := time.Now().UTC().Format(time.RFC3339Nano)
	action := anyToStr(body["action"])

	switch action {
	case "bulk_resolve":
		handleConversationsBulkResolvePG(ctx, a, w, user, body, nowISO)
		return
	case "bulk_assign":
		handleConversationsBulkAssignPG(ctx, a, w, user, body)
		return
	default:
		handleConversationsCreateOrSendPG(ctx, a, w, user, body, nowISO)
		return
	}
}

func handleConversationsBulkResolvePG(ctx context.Context, a *runtime.App, w http.ResponseWriter, user *auth.AuthenticatedUser, body map[string]any, nowISO string) {
	ids := anyToStrSlice(body["conversationIds"])
	if len(ids) == 0 {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Select at least one conversation.",
		})
		return
	}

	summary := strings.TrimSpace(anyToStr(body["resolutionSummary"]))
	if summary == "" {
		summary = fmt.Sprintf("Resolved by %s.", user.Name)
	}

	var updatedCount, skippedCount int
	for _, cid := range ids {
		var curStatus string
		if a.Pool.QueryRow(ctx, `SELECT COALESCE(status, '') FROM conversations.conversations WHERE id = $1 LIMIT 1`, cid).Scan(&curStatus) != nil || curStatus == "RESOLVED" {
			skippedCount++
			continue
		}
		_, err := a.Pool.Exec(ctx, `
			UPDATE conversations.conversations
			SET status = 'RESOLVED',
			    waiting_since = NULL,
			    escalation_level = 'P0',
			    resolution_summary = $1,
			    resolved_by_id = $2,
			    resolved_by_name = $3,
			    resolved_at = $4
			WHERE id = $5
		`, summary, user.ID, user.Name, nowISO, cid)
		if err == nil {
			closeActiveAssignmentOnResolvePG(ctx, a, cid, nowISO)
			updatedCount++
		} else {
			skippedCount++
		}
	}

	if updatedCount > 0 && a.Hub != nil {
		a.Hub.Emit("conversation:resolved", map[string]any{
			"conversationIds": ids,
			"resolvedBy":      user.Name,
		})
	}

	msg := fmt.Sprintf("Resolved %d chat(s).", updatedCount)
	if updatedCount == 0 && skippedCount > 0 {
		msg = "Selected chats are already marked Resolved."
	} else if skippedCount > 0 {
		msg = fmt.Sprintf("Resolved %d chat(s) (%d already resolved).", updatedCount, skippedCount)
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":           true,
		"updatedCount": updatedCount,
		"skippedCount": skippedCount,
		"message":      msg,
	})
}

func handleConversationsBulkAssignPG(ctx context.Context, a *runtime.App, w http.ResponseWriter, user *auth.AuthenticatedUser, body map[string]any) {
	ids := anyToStrSlice(body["conversationIds"])
	if len(ids) == 0 {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Select at least one conversation.",
		})
		return
	}

	targetStaffID := firstNonEmptyStr(strings.TrimSpace(anyToStr(body["staffId"])), user.ID)
	targetStaffName := firstNonEmptyStr(strings.TrimSpace(anyToStr(body["staffName"])), user.Name)
	targetEmail := ""
	hasAssignAll := auth.HasPermission(user.Role, "inbox:assign_chats", user.Status)
	if !hasAssignAll && targetStaffID != user.ID && targetStaffID != "ACRIO" {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "You do not have permission to assign chats to other teammates.",
		})
		return
	}

	if targetStaffID != "ACRIO" {
		var uName, uEmail, uRole, uStatus string
		uErr := a.Pool.QueryRow(ctx, `SELECT name, email, role, status FROM core_auth.users WHERE id = $1 LIMIT 1`, targetStaffID).Scan(&uName, &uEmail, &uRole, &uStatus)
		if uErr != nil || !strings.EqualFold(strings.TrimSpace(uStatus), "ACTIVE") || strings.EqualFold(strings.TrimSpace(uRole), "CLIENT") {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "Select an active teammate or ACRIO to assign these chats.",
			})
			return
		}
		targetStaffName = firstNonEmptyStr(strings.TrimSpace(uName), targetStaffName)
		targetEmail = strings.TrimSpace(uEmail)
		if strings.EqualFold(uRole, "DEV") && targetStaffID != user.ID && !auth.CanAssignToDev(user.Role) {
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
				"ok":    false,
				"error": "Only Managers and Superadmins can assign Dev accounts.",
			})
			return
		}
	}

	nowISO := time.Now().UTC().Format(time.RFC3339Nano)
	var updatedCount, skippedCount int
	for _, cid := range ids {
		var curStaff, curStaffName, curTeamName, curStatus, custPhone, custName, smartCat, priority, preview, lastDir string
		if a.Pool.QueryRow(ctx, `
			SELECT COALESCE(assigned_staff_id, ''), COALESCE(assigned_staff_name, ''), COALESCE(assigned_team_name, ''),
			       COALESCE(status, ''), COALESCE(customer_phone, ''), COALESCE(customer_name, ''),
			       COALESCE(smart_category, 'General Enquiry'), COALESCE(priority, 'NORMAL'),
			       COALESCE(last_message_preview, ''), COALESCE(last_message_direction, 'INBOUND')
			FROM conversations.conversations WHERE id = $1 LIMIT 1
		`, cid).Scan(&curStaff, &curStaffName, &curTeamName, &curStatus, &custPhone, &custName, &smartCat, &priority, &preview, &lastDir) != nil {
			skippedCount++
			continue
		}
		if !hasAssignAll && curStaff != "" && curStaff != "ACRIO" && curStaff != user.ID {
			skippedCount++
			continue
		}

		if targetStaffID == "ACRIO" {
			if curStaff == "ACRIO" && curStatus == "OPEN" {
				skippedCount++
				continue
			}
			if _, err := a.Pool.Exec(ctx, `
				UPDATE conversations.conversations
				SET status = 'OPEN',
				    assigned_staff_id = 'ACRIO',
				    assigned_staff_name = 'ACRIO',
				    assigned_team_id = NULL,
				    assigned_team_name = 'System (ACRIO)',
				    escalation_level = 'P0',
				    waiting_since = NULL
				WHERE id = $1
			`, cid); err == nil {
				updatedCount++
				logConversationAssignmentPG(ctx, a, logAssignmentInput{
					ConversationID:   cid,
					CustomerPhone:    custPhone,
					CustomerName:     custName,
					FromStaffID:      optStrPtr(curStaff),
					FromStaffName:    optStrPtr(curStaffName),
					FromTeamName:     optStrPtr(curTeamName),
					ToStaffID:        strPtr("ACRIO"),
					ToStaffName:      "ACRIO",
					ToTeamName:       "System (ACRIO)",
					EscalationLevel:  "P0",
					AssignmentSource: "RETURN_TO_SYSTEM",
					AssignedByName:   user.Name,
					Reason:           "Bulk returned to ACRIO",
					AssignedAt:       nowISO,
				})
			}
		} else {
			if curStaff == targetStaffID && curStatus != "RESOLVED" {
				skippedCount++
				continue
			}
			waitArg := any(nil)
			if lastDir == "INBOUND" {
				waitArg = nowISO
			}
			if _, err := a.Pool.Exec(ctx, `
				UPDATE conversations.conversations
				SET status = 'ASSIGNED',
				    assigned_staff_id = $1,
				    assigned_staff_name = $2,
				    assigned_team_id = COALESCE(assigned_team_id, 'team_sales'),
				    assigned_team_name = COALESCE(NULLIF(assigned_team_name, 'System (ACRIO)'), 'Sales Team'),
				    escalation_level = 'P0',
				    waiting_since = CASE WHEN $3::TEXT IS NOT NULL THEN COALESCE(waiting_since, $3::TEXT) ELSE waiting_since END
				WHERE id = $4
			`, targetStaffID, targetStaffName, waitArg, cid); err == nil {
				updatedCount++
				teamSales := "team_sales"
				logConversationAssignmentPG(ctx, a, logAssignmentInput{
					ConversationID:   cid,
					CustomerPhone:    custPhone,
					CustomerName:     custName,
					FromStaffID:      optStrPtr(curStaff),
					FromStaffName:    optStrPtr(curStaffName),
					FromTeamName:     optStrPtr(curTeamName),
					ToStaffID:        &targetStaffID,
					ToStaffName:      targetStaffName,
					ToTeamID:         &teamSales,
					ToTeamName:       "Sales Team",
					EscalationLevel:  "P0",
					AssignmentSource: "MANUAL_ASSIGN",
					AssignedByName:   user.Name,
					Reason:           "Bulk assigned from Inbox",
					AssignedAt:       nowISO,
				})
				if targetStaffID != user.ID && targetEmail != "" {
					subj := fmt.Sprintf("Assigned WhatsApp Chat: %s", firstNonEmptyStr(custName, custPhone))
					textBody := fmt.Sprintf("Hello %s,\n\n%s assigned you a chat (%s, %s, %s).\nLatest: %s\n", targetStaffName, user.Name, custName, custPhone, smartCat, preview)
					go func(em, nm, s, tb, convID string) {
						_ = dispatchSystemEmailPG(context.Background(), a, systemEmailInput{
							To:             em,
							RecipientName:  nm,
							Subject:        s,
							Text:           tb,
							HTML:           "<p>" + strings.ReplaceAll(html.EscapeString(tb), "\n", "<br/>") + "</p>",
							DispatchType:   "STAFF_ASSIGNMENT",
							ConversationID: convID,
						})
					}(targetEmail, targetStaffName, subj, textBody, cid)
				}
			}
		}
	}

	if updatedCount > 0 && a.Hub != nil {
		a.Hub.Emit("conversation:assigned", map[string]any{
			"conversationIds": ids,
			"staffName":       targetStaffName,
		})
	}

	msg := fmt.Sprintf("Assigned %d chat(s) to %s.", updatedCount, targetStaffName)
	if updatedCount == 0 && skippedCount > 0 {
		msg = fmt.Sprintf("Selected chats are already assigned to %s.", targetStaffName)
	} else if skippedCount > 0 {
		msg = fmt.Sprintf("Assigned %d chat(s) to %s (%d already assigned).", updatedCount, targetStaffName, skippedCount)
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":           true,
		"updatedCount": updatedCount,
		"skippedCount": skippedCount,
		"message":      msg,
	})
}

func handleConversationsCreateOrSendPG(ctx context.Context, a *runtime.App, w http.ResponseWriter, user *auth.AuthenticatedUser, body map[string]any, nowISO string) {
	validPhone, e164Phone, _, phoneErr := auth.NormalizeWhatsAppNumber(anyToStr(body["customerPhone"]))
	if !validPhone {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": phoneErr})
		return
	}

	customerName := firstNonEmptyStr(strings.TrimSpace(anyToStr(body["customerName"])), e164Phone)
	text := firstNonEmptyStr(strings.TrimSpace(anyToStr(body["messageText"])), "Hello Classic Concepts, I have a product enquiry.")
	direction := "INBOUND"
	if anyToStr(body["direction"]) == "OUTBOUND" {
		direction = "OUTBOUND"
	}
	allowDevSandbox := auth.IsDevRole(user.Role) || (a != nil && a.Cfg != nil && a.Cfg.WhatsAppForceSandbox)
	if direction == "INBOUND" && !allowDevSandbox {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "Synthetic inbound simulation is restricted to Dev/Sandbox mode.",
		})
		return
	}
	templateName := strings.TrimSpace(anyToStr(body["templateName"]))
	isTemplate := direction == "OUTBOUND" && (templateName != "" || anyToStr(body["messageType"]) == "TEMPLATE")
	if direction == "OUTBOUND" && anyToStr(body["messageType"]) == "TEMPLATE" && templateName == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Select an approved WhatsApp template.",
		})
		return
	}

	var tplLang, tplHdrType, tplHdrMedia, tplHdrLocJSON, tplButtonsJSON, tplCategory string
	hasTplRecord := false
	if isTemplate && templateName != "" {
		var appStatus, bodyTxt string
		var hdrTxt *string
		if a.Pool.QueryRow(ctx, `
			SELECT COALESCE(approval_status, 'APPROVED'), COALESCE(language, 'en'),
			       COALESCE(header_type, 'NONE'), COALESCE(header_media_url, ''),
			       COALESCE(header_location_json, ''), COALESCE(buttons_json, '[]'),
			       COALESCE(body_text, ''), header_text, COALESCE(category, 'UTILITY')
			FROM marketing.templates
			WHERE name = $1
			LIMIT 1
		`, templateName).Scan(&appStatus, &tplLang, &tplHdrType, &tplHdrMedia, &tplHdrLocJSON, &tplButtonsJSON, &bodyTxt, &hdrTxt, &tplCategory) == nil {
			hasTplRecord = true
			if appStatus != "APPROVED" {
				runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
					"ok":    false,
					"error": fmt.Sprintf(`Only Meta-approved templates can be sent (template "%s" is %s).`, templateName, appStatus),
				})
				return
			}
		} else {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": fmt.Sprintf(`Approved WhatsApp template "%s" was not found.`, templateName),
			})
			return
		}
		if isFirstContactGreetingTemplateGo(templateName) {
			if hasExistingChatOrCustomerHistoryPG(ctx, a, "", e164Phone) {
				runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
					"ok":    false,
					"error": "Intro and Greeting templates can only be sent to first-time contacts. Choose an ongoing follow-up or update template for an existing customer or chat.",
				})
				return
			}
		}
	}

	var existingConvID, prevStatus, prevStaffID, prevStaffName, prevTeamName string
	var existingWindow *string
	err := a.Pool.QueryRow(ctx, `
		SELECT id, COALESCE(status, 'OPEN'), COALESCE(assigned_staff_id, ''),
		       COALESCE(assigned_staff_name, ''), COALESCE(assigned_team_name, ''), window_expires_at
		FROM conversations.conversations WHERE customer_phone = $1 LIMIT 1
	`, e164Phone).Scan(&existingConvID, &prevStatus, &prevStaffID, &prevStaffName, &prevTeamName, &existingWindow)
	if err != nil || existingConvID == "" {
		sfx := phoneSuffix10(e164Phone)
		if len(sfx) >= 10 {
			_ = a.Pool.QueryRow(ctx, `
				SELECT id, COALESCE(status, 'OPEN'), COALESCE(assigned_staff_id, ''),
				       COALESCE(assigned_staff_name, ''), COALESCE(assigned_team_name, ''), window_expires_at
				FROM conversations.conversations
				WHERE REPLACE(REPLACE(REPLACE(REPLACE(customer_phone, '+', ''), ' ', ''), '-', ''), '(', '') LIKE $1
				LIMIT 1
			`, "%"+sfx).Scan(&existingConvID, &prevStatus, &prevStaffID, &prevStaffName, &prevTeamName, &existingWindow)
		}
	}

	isNew := existingConvID == ""
	if direction == "OUTBOUND" && !isTemplate && (isNew || !isWhatsAppServiceWindowOpenGo(existingWindow, time.Now().UTC())) {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":           false,
			"windowClosed": true,
			"error":        "24-hour customer service window is closed or this is a new chat. Choose an approved WhatsApp template instead.",
		})
		return
	}

	orgType := firstNonEmptyStr(strings.TrimSpace(anyToStr(body["organizationType"])), "Business")
	customerID, _ := findOrCreateCustomerForPhonePG(ctx, a, e164Phone, customerName, nowISO, "New WhatsApp Lead")
	if customerID != "" && orgType != "" {
		_, _ = a.Pool.Exec(ctx, `
			UPDATE crm_orders.customers
			SET organization_type = COALESCE(NULLIF(organization_type, ''), $1)
			WHERE id = $2
		`, orgType, customerID)
	}

	contactSrc := "MANUAL"
	if direction == "INBOUND" {
		contactSrc = "WHATSAPP_INBOUND"
	}
	upsertSyncedContactPG(ctx, a, syncedContactInput{
		Phone:            e164Phone,
		Name:             customerName,
		OrganizationType: optStrPtr(anyToStr(body["organizationType"])),
		Source:           contactSrc,
		LastContactedAt:  nowISO,
	})

	convID := existingConvID
	if isNew {
		convID = randomHexID("conv_", 4)
	}
	windowExp := time.Now().UTC().Add(24 * time.Hour).Format(time.RFC3339Nano)
	preview := text
	if len(preview) > 140 {
		preview = preview[:140]
	}

	if isNew {
		st, asgID, asgName := "OPEN", "ACRIO", "ACRIO"
		var teamIDArg *string
		teamName := "System (ACRIO)"
		unread := int64(1)
		delStatus := "DELIVERED"
		var winExpArg *string
		winExpArg = &windowExp
		if direction == "OUTBOUND" {
			st, asgID, asgName = "ASSIGNED", user.ID, user.Name
			t := "team_sales"
			teamIDArg = &t
			teamName = "Sales Team"
			unread = 0
			delStatus = "SENT"
			winExpArg = nil
		}
		_, _ = a.Pool.Exec(ctx, `
			INSERT INTO conversations.conversations (
				id, customer_phone, customer_name, customer_id, status, priority, smart_category,
				assigned_staff_id, assigned_staff_name, assigned_team_id, assigned_team_name,
				escalation_level, waiting_since, unread_count, last_message_preview, last_message_at,
				last_message_direction, last_message_status, window_expires_at, created_at
			) VALUES ($1, $2, $3, $4, $5, 'NORMAL', 'General Enquiry', $6, $7, $8, $9, 'P0', NULL, $10, $11, $12, $13, $14, $15, $16)
		`, convID, e164Phone, customerName, customerID, st, asgID, asgName, teamIDArg, teamName, unread, preview, nowISO, direction, delStatus, winExpArg, nowISO)
	} else if direction == "INBOUND" {
		resetToAcrio := prevStatus == "RESOLVED"
		isHumanOwned := !resetToAcrio && prevStaffID != "ACRIO"
		resetInt := 0
		if resetToAcrio {
			resetInt = 1
		}
		humanInt := 0
		if isHumanOwned {
			humanInt = 1
		}
		_, _ = a.Pool.Exec(ctx, `
			UPDATE conversations.conversations
			SET status = CASE WHEN status = 'RESOLVED' THEN 'OPEN' ELSE status END,
			    assigned_staff_id = CASE WHEN $1 = 1 THEN 'ACRIO' ELSE assigned_staff_id END,
			    assigned_staff_name = CASE WHEN $2 = 1 THEN 'ACRIO' ELSE assigned_staff_name END,
			    assigned_team_id = CASE WHEN $3 = 1 THEN NULL ELSE assigned_team_id END,
			    assigned_team_name = CASE WHEN $4 = 1 THEN 'System (ACRIO)' ELSE assigned_team_name END,
			    escalation_level = CASE WHEN $5 = 1 THEN 'P0' ELSE escalation_level END,
			    waiting_since = CASE WHEN $6 = 1 THEN COALESCE(waiting_since, $7) ELSE waiting_since END,
			    unread_count = unread_count + 1,
			    last_message_preview = $8,
			    last_message_at = $9,
			    last_message_direction = 'INBOUND',
			    last_message_status = 'DELIVERED',
			    window_expires_at = $10
			WHERE id = $11
		`, resetInt, resetInt, resetInt, resetInt, resetInt, humanInt, nowISO, preview, nowISO, windowExp, convID)
		incrementStaffConvUnreadPG(ctx, a, convID, nowISO)
	}

	resetToAcrio := !isNew && direction == "INBOUND" && prevStatus == "RESOLVED"
	if direction == "INBOUND" && (isNew || resetToAcrio) {
		reason := "Customer started a new WhatsApp chat"
		if !isNew {
			reason = "Customer messaged after previous resolution"
		}
		logConversationAssignmentPG(ctx, a, logAssignmentInput{
			ConversationID:   convID,
			CustomerPhone:    e164Phone,
			CustomerName:     customerName,
			ToStaffID:        strPtr("ACRIO"),
			ToStaffName:      "ACRIO",
			ToTeamName:       "System (ACRIO)",
			EscalationLevel:  "P0",
			AssignmentSource: "INITIAL_SYSTEM",
			AssignedByName:   "System",
			Reason:           reason,
			AssignedAt:       nowISO,
		})
	} else if direction == "OUTBOUND" && isNew {
		logConversationAssignmentPG(ctx, a, logAssignmentInput{
			ConversationID:   convID,
			CustomerPhone:    e164Phone,
			CustomerName:     customerName,
			ToStaffID:        strPtr(user.ID),
			ToStaffName:      user.Name,
			ToTeamID:         strPtr("team_sales"),
			ToTeamName:       "Sales Team",
			EscalationLevel:  "P0",
			AssignmentSource: "OUTBOUND_START",
			AssignedByName:   user.Name,
			Reason:           "Staff initiated outbound WhatsApp chat",
			AssignedAt:       nowISO,
		})
	}

	deliveryStatus := "DELIVERED"
	var waMessageID *string
	sandboxMode := false
	sendSucceeded := true
	var sendErrText string
	var sendErrDetails string
	var sendMetaCode int
	rawSandboxFlag, _ := body["forceSandbox"].(bool)
	forceSandbox := rawSandboxFlag && (auth.IsDevRole(user.Role) || (a != nil && a.Cfg != nil && a.Cfg.WhatsAppForceSandbox))
	var savedTplComponents []map[string]any

	if direction == "OUTBOUND" {
		if templateName != "" {
			var templateComponents []map[string]any
			if rawComps, ok := body["templateComponents"].([]any); ok {
				var rawMaps []map[string]any
				for _, item := range rawComps {
					if m, ok := item.(map[string]any); ok {
						rawMaps = append(rawMaps, m)
					}
				}
				templateComponents = sanitizeTemplateComponentsGo(rawMaps)
			}
			if len(templateComponents) == 0 {
				var rawVars []any
				if tv, ok := body["templateVariables"].([]any); ok {
					rawVars = tv
				} else if v, ok := body["variables"].([]any); ok {
					rawVars = v
				}
				if len(rawVars) > 0 {
					params := make([]map[string]any, 0, len(rawVars))
					for _, rv := range rawVars {
						params = append(params, map[string]any{"type": "text", "text": cleanDetailTemplateParamText(rv)})
					}
					templateComponents = append(templateComponents, map[string]any{
						"type":       "body",
						"parameters": params,
					})
				}
			}

			headerType := strings.ToUpper(strings.TrimSpace(tplHdrType))
			headerMediaURL := firstNonEmptyStr(strings.TrimSpace(anyToStr(body["headerMediaUrl"])), strings.TrimSpace(tplHdrMedia))
			lowHdr := strings.ToLower(headerMediaURL)
			validHdrURL := (strings.HasPrefix(lowHdr, "http://") || strings.HasPrefix(lowHdr, "https://")) &&
				!strings.Contains(lowHdr, "localhost") && !strings.Contains(lowHdr, "127.0.0.1")
			if headerType == "IMAGE" || headerType == "VIDEO" || headerType == "DOCUMENT" {
				hasHeader := false
				for _, c := range templateComponents {
					if strings.EqualFold(anyToStr(c["type"]), "header") {
						hasHeader = true
						break
					}
				}
				if !hasHeader {
					if !validHdrURL {
						runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
							"ok":    false,
							"error": "This template needs a public HTTPS header media link before it can be sent.",
						})
						return
					}
					mk := strings.ToLower(headerType)
					templateComponents = append([]map[string]any{{
						"type":       "header",
						"parameters": []map[string]any{{"type": mk, mk: map[string]any{"link": headerMediaURL}}},
					}}, templateComponents...)
				}
			} else if headerType == "LOCATION" {
				hasHeader := false
				for _, c := range templateComponents {
					if strings.EqualFold(anyToStr(c["type"]), "header") {
						hasHeader = true
						break
					}
				}
				if !hasHeader {
					locMap := map[string]any{}
					if strings.TrimSpace(tplHdrLocJSON) != "" {
						_ = json.Unmarshal([]byte(tplHdrLocJSON), &locMap)
					}
					templateComponents = append([]map[string]any{{
						"type": "header",
						"parameters": []map[string]any{{
							"type": "location",
							"location": map[string]any{
								"name":      firstNonEmptyStr(anyToStr(locMap["name"]), "Classic Concepts"),
								"address":   firstNonEmptyStr(anyToStr(locMap["address"]), "1-6-44/2 Muthyam Reddy Estate, Kanajiguda, Alwal, Secunderabad 500015"),
								"latitude":  firstNonEmptyStr(anyToStr(locMap["latitude"]), "17.4947378"),
								"longitude": firstNonEmptyStr(anyToStr(locMap["longitude"]), "78.496725"),
							},
						}},
					}}, templateComponents...)
				}
			}

			if hasTplRecord && tplButtonsJSON != "" {
				var btns []map[string]any
				if json.Unmarshal([]byte(tplButtonsJSON), &btns) == nil {
					for idx, btn := range btns {
						btnType := strings.ToUpper(strings.TrimSpace(anyToStr(btn["type"])))
						idxStr := strconv.Itoa(idx)
						hasBtn := false
						for _, c := range templateComponents {
							if strings.EqualFold(anyToStr(c["type"]), "button") && anyToStr(c["index"]) == idxStr {
								hasBtn = true
								break
							}
						}
						if hasBtn {
							continue
						}
						if btnType == "COPY_CODE" {
							templateComponents = append(templateComponents, map[string]any{
								"type":       "button",
								"sub_type":   "copy_code",
								"index":      idxStr,
								"parameters": []map[string]any{{"type": "coupon_code", "coupon_code": firstNonEmptyStr(strings.TrimSpace(anyToStr(btn["exampleCode"])), "CLASSIC10")}},
							})
						} else if btnType == "URL" && (anyToStr(btn["urlType"]) == "DYNAMIC" || reConvDynamicButton.MatchString(anyToStr(btn["url"]))) {
							suffix := firstNonEmptyStr(
								strings.TrimSpace(anyToStr(body["buttonUrlSuffix"])),
								strings.TrimSpace(anyToStr(body["orderno"])),
								strings.TrimSpace(anyToStr(body["orderNumber"])),
								strings.TrimSpace(anyToStr(btn["exampleSuffix"])),
								"CC-2026",
							)
							templateComponents = append(templateComponents, map[string]any{
								"type":       "button",
								"sub_type":   "url",
								"index":      idxStr,
								"parameters": []map[string]any{{"type": "text", "text": cleanDetailTemplateParamText(suffix)}},
							})
						}
					}
				}
			}

			savedTplComponents = templateComponents
			langCode := firstNonEmptyStr(strings.TrimSpace(anyToStr(body["languageCode"])), strings.TrimSpace(tplLang), "en")
			sendRes := sendWhatsAppCloudTemplatePG(ctx, a, sendWhatsAppTemplateInput{
				ToPhone:            e164Phone,
				BodyText:           text,
				TemplateName:       templateName,
				LanguageCode:       langCode,
				TemplateComponents: templateComponents,
				ForceSandbox:       forceSandbox,
				SkipAutoChatRecord: true,
			})
			sendSucceeded = sendRes.Ok
			sendErrText = sendRes.Error
			sendMetaCode = sendRes.MetaErrorCode
			deliveryStatus = firstNonEmptyStr(sendRes.DeliveryStatus, "SENT")
			if sendRes.WaMessageID != "" {
				wID := sendRes.WaMessageID
				waMessageID = &wID
			}
			sandboxMode = sendRes.Ok && sendRes.Mode == "SANDBOX_SIMULATOR"
		} else {
			sendRes := sendWhatsAppCloudMessagePG(ctx, a, sendWhatsAppCloudMessageInput{
				ToPhone:      e164Phone,
				BodyText:     text,
				ForceSandbox: forceSandbox,
			})
			sendSucceeded = sendRes.Ok
			sendErrText = sendRes.Error
			sendMetaCode = sendRes.MetaErrorCode
			deliveryStatus = firstNonEmptyStr(sendRes.DeliveryStatus, "SENT")
			if sendRes.WaMessageID != "" {
				wID := sendRes.WaMessageID
				waMessageID = &wID
			}
			sandboxMode = sendRes.Ok && sendRes.Mode == "SANDBOX_SIMULATOR"
		}

		if !isNew && sendSucceeded {
			shouldAutoAssign := prevStaffID == "" || prevStaffID == "ACRIO" || (auth.IsDevRole(user.Role) && prevStaffID != user.ID)
			if shouldAutoAssign {
				preserveAssignedStaffUnreadBeforeAnswerPG(ctx, a, convID, user.ID, nowISO)
			}
			asgFlag := 0
			if shouldAutoAssign {
				asgFlag = 1
			}
			_, _ = a.Pool.Exec(ctx, `
				UPDATE conversations.conversations
				SET status = CASE WHEN $1 = 1 THEN 'ASSIGNED' ELSE status END,
				    assigned_staff_id = CASE WHEN $1 = 1 THEN $2 ELSE assigned_staff_id END,
				    assigned_staff_name = CASE WHEN $1 = 1 THEN $3 ELSE assigned_staff_name END,
				    assigned_team_id = CASE WHEN $1 = 1 THEN COALESCE(assigned_team_id, 'team_sales') ELSE assigned_team_id END,
				    assigned_team_name = CASE
				      WHEN $1 = 1 THEN COALESCE(NULLIF(assigned_team_name, 'System (ACRIO)'), 'Sales Team')
				      ELSE assigned_team_name
				    END,
				    waiting_since = NULL,
				    unread_count = CASE WHEN $1 = 1 THEN 0 ELSE unread_count END,
				    last_message_preview = $4,
				    last_message_at = $5,
				    last_message_direction = 'OUTBOUND',
				    last_message_status = $6
				WHERE id = $7
			`, asgFlag, user.ID, user.Name, preview, nowISO, deliveryStatus, convID)
			if shouldAutoAssign && prevStaffID != "" && prevStaffID != "ACRIO" {
				fromID := prevStaffID
				teamID := "team_sales"
				logConversationAssignmentPG(ctx, a, logAssignmentInput{
					ConversationID:   convID,
					CustomerPhone:    e164Phone,
					CustomerName:     customerName,
					FromStaffID:      &fromID,
					FromStaffName:    optStrPtr(prevStaffName),
					FromTeamName:     optStrPtr(prevTeamName),
					ToStaffID:        &user.ID,
					ToStaffName:      user.Name,
					ToTeamID:         &teamID,
					ToTeamName:       "Sales Team",
					EscalationLevel:  "P0",
					AssignmentSource: "STAFF_TAKEOVER",
					AssignedByName:   user.Name,
					Reason:           "Replied directly from Inbox",
					AssignedAt:       nowISO,
				})
			}
		} else {
			_, _ = a.Pool.Exec(ctx, `
				UPDATE conversations.conversations
				SET last_message_status = $1
				WHERE id = $2
			`, deliveryStatus, convID)
		}
	} else {
		_, _ = a.Pool.Exec(ctx, `
			UPDATE conversations.messages
			SET delivery_status = 'READ'
			WHERE conversation_id = $1 AND direction = 'OUTBOUND' AND delivery_status != 'FAILED' AND delivery_status != 'READ'
		`, convID)
	}

	templateCategory := "UTILITY"
	switch strings.ToUpper(strings.TrimSpace(tplCategory)) {
	case "MARKETING":
		templateCategory = "MARKETING"
	case "AUTHENTICATION":
		templateCategory = "AUTHENTICATION"
	}

	orderNoRef := firstNonEmptyStr(strings.TrimSpace(anyToStr(body["orderno"])), strings.TrimSpace(anyToStr(body["orderNumber"])))
	metadataObj := map[string]any{}
	if isTemplate {
		metadataObj["languageCode"] = firstNonEmptyStr(strings.TrimSpace(anyToStr(body["languageCode"])), strings.TrimSpace(tplLang), "en")
		if len(savedTplComponents) > 0 {
			metadataObj["templateComponents"] = savedTplComponents
		}
		if orderNoRef != "" {
			metadataObj["orderno"] = orderNoRef
			metadataObj["orderUpdateKey"] = strings.ToUpper(orderNoRef) + ":" + templateName
			metadataObj["triggerSource"] = "MANUAL_TEMPLATE_DIALOG"
		}
		if tp := loadTemplatePreviewMetaPG(ctx, a, templateName); len(tp) > 0 {
			metadataObj["templatePreview"] = tp
		}
	}
	if !sendSucceeded {
		errSum, errSug := explainMetaWhatsAppErrorGo(sendMetaCode, sendErrText)
		if sendMetaCode > 0 {
			metadataObj["errorCode"] = strconv.Itoa(sendMetaCode)
		}
		sendErrText = firstNonEmptyStr(errSum, sendErrText, "Message failed to send on WhatsApp.")
		sendErrDetails = errSug
		metadataObj["errorMessage"] = sendErrText
		if errSug != "" {
			metadataObj["errorDetails"] = errSug
		}
	}
	var metadataJSON *string
	if len(metadataObj) > 0 {
		if b, err := json.Marshal(metadataObj); err == nil {
			s := string(b)
			metadataJSON = &s
		}
	}

	msgID := randomHexID("msg_", 4)
	upgradedPlaceholder := false
	msgType := "TEXT"
	billCat := "FREE_CHAT"
	if isTemplate {
		msgType = "TEMPLATE"
		billCat = templateCategory
	}
	var tplNameArg *string
	if templateName != "" {
		tplNameArg = &templateName
	}

	if direction == "OUTBOUND" && waMessageID != nil {
		var exID string
		var exMeta *string
		if a.Pool.QueryRow(ctx, `SELECT id, metadata_json FROM conversations.messages WHERE wa_message_id = $1 LIMIT 1`, *waMessageID).Scan(&exID, &exMeta) == nil && exID != "" {
			msgID = exID
			merged := map[string]any{}
			if exMeta != nil && strings.TrimSpace(*exMeta) != "" {
				_ = json.Unmarshal([]byte(*exMeta), &merged)
			}
			for k, v := range metadataObj {
				merged[k] = v
			}
			merged["syncedFromMetaStatus"] = false
			merged["externalOutbound"] = false
			mergedBytes, _ := json.Marshal(merged)
			_, _ = a.Pool.Exec(ctx, `
				UPDATE conversations.messages
				SET sender_type = 'STAFF',
				    sender_staff_id = $1,
				    sender_name = $2,
				    message_type = $3,
				    billing_category = $4,
				    body = $5,
				    template_name = $6,
				    metadata_json = $7
				WHERE id = $8
			`, user.ID, user.Name, msgType, billCat, text, tplNameArg, string(mergedBytes), msgID)
			upgradedPlaceholder = true
		}
	}

	if !upgradedPlaceholder {
		senderType := "CUSTOMER"
		var senderStaffArg *string
		senderName := customerName
		if direction == "OUTBOUND" {
			senderType = "STAFF"
			senderStaffArg = &user.ID
			senderName = user.Name
		}
		_, _ = a.Pool.Exec(ctx, `
			INSERT INTO conversations.messages (
				id, conversation_id, direction, sender_type, sender_staff_id, sender_name, message_type,
				billing_category, body, template_name, metadata_json, wa_message_id, delivery_status, created_at
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
		`, msgID, convID, direction, senderType, senderStaffArg, senderName, msgType, billCat, text, tplNameArg, metadataJSON, waMessageID, deliveryStatus, nowISO)
	}

	if direction == "OUTBOUND" && sendSucceeded {
		recordAssignedFirstResponseConvPG(ctx, a, convID, user.ID, user.Name, "team_sales", "Sales Team", msgID, nowISO, nil)
	}

	if isTemplate && sendSucceeded {
		modeStr := "LIVE_META_CLOUD"
		if sandboxMode {
			modeStr = "SANDBOX_SIMULATOR"
		}
		recordDualPricingLedgerEntryPG(ctx, a, billingLedgerInput{
			MessageID:      msgID,
			ConversationID: convID,
			CustomerPhone:  e164Phone,
			Category:       templateCategory,
			StaffName:      user.Name,
			DeliveryMode:   modeStr,
		})
		if templateName != "" {
			_, _ = a.Pool.Exec(ctx, `UPDATE marketing.templates SET sent_count = COALESCE(sent_count, 0) + 1 WHERE name = $1`, templateName)
		}
		if orderNoRef != "" {
			relSummary := fmt.Sprintf("Sent WhatsApp order update for order %s using %s", orderNoRef, firstNonEmptyStr(templateName, "template"))
			_, _ = a.Pool.Exec(ctx, `
				INSERT INTO crm_orders.customer_relations (
					id, customer_id, customer_phone, relation_type, summary, handled_by, occurred_at
				) VALUES ($1, $2, $3, 'ORDER_UPDATE', $4, $5, $6)
			`, randomHexID("rel_", 5), customerID, e164Phone, relSummary, user.Name, nowISO)
		}
	}

	if direction == "INBOUND" && a.Pool != nil {
		isBtnClick, _ := body["isButtonClick"].(bool)
		turnPayload := map[string]any{
			"conversationId":    convID,
			"customerPhone":     e164Phone,
			"inboundText":       text,
			"isNewConversation": isNew || prevStatus == "RESOLVED",
			"isButtonClick":     isBtnClick,
		}
		if bp := strings.TrimSpace(anyToStr(body["buttonPayload"])); bp != "" {
			turnPayload["buttonPayload"] = bp
		}
		if bt := strings.TrimSpace(anyToStr(body["buttonText"])); bt != "" {
			turnPayload["buttonText"] = bt
		}
		if payloadBytes, err := json.Marshal(turnPayload); err == nil {
			nowQueueISO := time.Now().UTC().Format(pgQueueISOLayout)
			if _, err := a.Pool.Exec(ctx, `
				INSERT INTO queue_jobs.jobs (
					id, queue_name, payload_json, status, attempts, max_attempts, run_after, created_at
				) VALUES ($1, 'acrio:inbound_turn', $2, 'PENDING', 0, 3, $3, $4)
			`, randomHexID("job_", 5), string(payloadBytes), nowQueueISO, nowQueueISO); err == nil && a.Hub != nil {
				a.Hub.Emit("queue:updated", map[string]any{"reason": "queue_wake"})
			}
		}
	}

	if a.Hub != nil {
		senderNm := customerName
		if direction == "OUTBOUND" {
			senderNm = user.Name
		}
		a.Hub.Emit("message:new", map[string]any{
			"conversationId": convID,
			"messageId":      msgID,
			"waMessageId":    waMessageID,
			"deliveryStatus": deliveryStatus,
			"senderName":     senderNm,
			"customerName":   customerName,
			"text":           text,
		})
		a.Hub.Emit("conversation:updated", map[string]any{"conversationId": convID})
	}

	if direction == "OUTBOUND" && !sendSucceeded {
		var metaCodeVal any
		if sendMetaCode > 0 {
			metaCodeVal = sendMetaCode
		}
		runtime.WriteJSON(w, http.StatusBadGateway, map[string]any{
			"ok":             false,
			"error":          firstNonEmptyStr(sendErrText, "Message failed to send on WhatsApp."),
			"errorDetails":   sendErrDetails,
			"metaErrorCode":  metaCodeVal,
			"conversationId": convID,
			"messageId":      msgID,
			"deliveryStatus": deliveryStatus,
		})
		return
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":             true,
		"conversationId": convID,
		"messageId":      msgID,
		"waMessageId":    waMessageID,
		"deliveryStatus": deliveryStatus,
	})
}
