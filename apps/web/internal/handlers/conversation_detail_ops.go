package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"math/rand"
	"net/http"
	"regexp"
	"strings"
	"time"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

var (
	reOpsGSTUpper   = regexp.MustCompile(`\s+`)
	reOpsMention    = regexp.MustCompile(`@([A-Za-z][A-Za-z0-9._-]{1,40}(?:\s+[A-Za-z][A-Za-z0-9._-]{1,30})?)`)
	reOpsStripAcrio = regexp.MustCompile(`(?i)(^|[\s(])@acrio\b[:,]?`)
)

func extractAcrioStaffNoteQuestion(noteText string) string {
	q := strings.TrimSpace(reOpsStripAcrio.ReplaceAllString(noteText, "$1"))
	if q == "" {
		return noteText
	}
	return q
}

func handleConvClaimOrTakeOverPG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx, action string) {
	cRow := ac.Conv
	prevStaffID := "ACRIO"
	if cRow.AssignedStaffID != nil && *cRow.AssignedStaffID != "" {
		prevStaffID = *cRow.AssignedStaffID
	}
	prevStaffName := "ACRIO"
	if cRow.AssignedStaffName != nil && *cRow.AssignedStaffName != "" {
		prevStaffName = *cRow.AssignedStaffName
	}
	expectedStaffID := strings.TrimSpace(anyToStr(ac.Body["expectedCurrentStaffId"]))
	isFirstCome := action == "claim_assignment" || expectedStaffID == "ACRIO" || expectedStaffID == ""

	curTeamID := "team_sales"
	if cRow.AssignedTeamID != nil && strings.TrimSpace(*cRow.AssignedTeamID) != "" {
		curTeamID = strings.TrimSpace(*cRow.AssignedTeamID)
	}
	rawPrevTeam := ""
	if cRow.AssignedTeamName != nil {
		rawPrevTeam = strings.TrimSpace(*cRow.AssignedTeamName)
	}
	resolvedTeamName := rawPrevTeam
	if resolvedTeamName == "" || strings.HasPrefix(resolvedTeamName, "System (ACRIO)") || resolvedTeamName == "ACRIO Assistant" || resolvedTeamName == "Internal Team Desk" {
		resolvedTeamName = "Sales Team"
	}

	if prevStaffID == ac.User.ID && cRow.Status != "RESOLVED" {
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":             true,
			"alreadyAssigned": true,
			"alreadyInState": true,
			"message":        "This chat is already assigned to you.",
			"conversation": map[string]any{
				"id":                ac.ID,
				"status":            firstNonEmptyStr(cRow.Status, "ASSIGNED"),
				"assignedStaffId":   prevStaffID,
				"assignedStaffName": prevStaffName,
				"assignedTeamId":    curTeamID,
				"assignedTeamName":  resolvedTeamName,
				"escalationLevel":   firstNonEmptyStr(cRow.EscalationLevel, "P0"),
				"waitingSince":      cRow.WaitingSince,
			},
		})
		return
	}

	if isFirstCome && prevStaffID != "" && prevStaffID != "ACRIO" && prevStaffID != ac.User.ID {
		runtime.WriteJSON(w, http.StatusConflict, map[string]any{
			"ok":                 false,
			"alreadyClaimed":     true,
			"claimedByStaffId":   prevStaffID,
			"claimedByStaffName": prevStaffName,
			"error":              fmt.Sprintf("Already accepted by %s (first-come, first-serve).", prevStaffName),
		})
		return
	}

	var tailDir string
	_ = a.Pool.QueryRow(ctx, `
		SELECT direction FROM conversations.messages
		WHERE conversation_id = $1 AND direction IN ('INBOUND', 'OUTBOUND')
		ORDER BY created_at DESC LIMIT 1
	`, ac.ID).Scan(&tailDir)
	var nextWaiting *string
	if tailDir == "INBOUND" {
		if cRow.WaitingSince != nil && strings.TrimSpace(*cRow.WaitingSince) != "" {
			nextWaiting = cRow.WaitingSince
		} else {
			nw := ac.NowISO
			nextWaiting = &nw
		}
	}

	if isFirstCome {
		tag, err := a.Pool.Exec(ctx, `
			UPDATE conversations.conversations
			SET status = 'ASSIGNED',
			    assigned_staff_id = $1,
			    assigned_staff_name = $2,
			    assigned_team_id = $3,
			    assigned_team_name = $4,
			    escalation_level = 'P0',
			    waiting_since = $5
			WHERE id = $6
			  AND (
			    assigned_staff_id IS NULL
			    OR BTRIM(assigned_staff_id) = ''
			    OR assigned_staff_id = 'ACRIO'
			    OR assigned_staff_id = $7
			  )
		`, ac.User.ID, ac.User.Name, curTeamID, resolvedTeamName, nextWaiting, ac.ID, ac.User.ID)
		if err != nil || tag.RowsAffected() == 0 {
			var winner string
			_ = a.Pool.QueryRow(ctx, `SELECT COALESCE(assigned_staff_name, 'another team member') FROM conversations.conversations WHERE id = $1 LIMIT 1`, ac.ID).Scan(&winner)
			winner = firstNonEmptyStr(winner, "another team member")
			runtime.WriteJSON(w, http.StatusConflict, map[string]any{
				"ok":                 false,
				"alreadyClaimed":     true,
				"claimedByStaffName": winner,
				"error":              fmt.Sprintf("Already accepted by %s (first-come, first-serve).", winner),
			})
			return
		}
	} else {
		_, _ = a.Pool.Exec(ctx, `
			UPDATE conversations.conversations
			SET status = 'ASSIGNED',
			    assigned_staff_id = $1,
			    assigned_staff_name = $2,
			    assigned_team_id = $3,
			    assigned_team_name = $4,
			    escalation_level = 'P0',
			    waiting_since = $5
			WHERE id = $6
		`, ac.User.ID, ac.User.Name, curTeamID, resolvedTeamName, nextWaiting, ac.ID)
	}

	fromTeam := firstNonEmptyStr(rawPrevTeam, "System (ACRIO)")
	reason := fmt.Sprintf("%s took over chat from %s", ac.User.Name, prevStaffName)
	if prevStaffID == "ACRIO" {
		reason = fmt.Sprintf("%s took over chat from System (ACRIO)", ac.User.Name)
	}
	logConversationAssignmentPG(ctx, a, logAssignmentInput{
		ConversationID:   ac.ID,
		CustomerPhone:    cRow.CustomerPhone,
		CustomerName:     cRow.CustomerName,
		FromStaffID:      &prevStaffID,
		FromStaffName:    &prevStaffName,
		FromTeamName:     &fromTeam,
		ToStaffID:        &ac.User.ID,
		ToStaffName:      ac.User.Name,
		ToTeamID:         &curTeamID,
		ToTeamName:       resolvedTeamName,
		EscalationLevel:  "P0",
		AssignmentSource: "STAFF_TAKEOVER",
		AssignedByName:   ac.User.Name,
		Reason:           reason,
		AssignedAt:       ac.NowISO,
	})

	if a.Hub != nil {
		a.Hub.Emit("conversation:assigned", map[string]any{
			"conversationId":  ac.ID,
			"staffId":         ac.User.ID,
			"staffName":       ac.User.Name,
			"teamName":        resolvedTeamName,
			"escalationLevel": "P0",
		})
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok": true,
		"conversation": map[string]any{
			"id":                ac.ID,
			"status":            "ASSIGNED",
			"assignedStaffId":   ac.User.ID,
			"assignedStaffName": ac.User.Name,
			"assignedTeamId":    curTeamID,
			"assignedTeamName":  resolvedTeamName,
			"escalationLevel":   "P0",
			"waitingSince":      nextWaiting,
		},
	})
}

func saveConvCollaboratorsPG(ctx context.Context, a *runtime.App, convID string, members []convCollaboratorDTO, addedBy string, addNew bool) []convCollaboratorDTO {
	var existingRaw *string
	_ = a.Pool.QueryRow(ctx, `SELECT collaborators_json FROM conversations.conversations WHERE id = $1 LIMIT 1`, convID).Scan(&existingRaw)
	existing := parseConvCollaboratorsJSON(existingRaw)

	nowISO := time.Now().UTC().Format(time.RFC3339Nano)
	byIdx := make(map[string]int, len(existing))
	for i, c := range existing {
		byIdx[c.StaffID] = i
	}
	if addNew {
		for _, m := range members {
			if m.StaffID == "" || m.StaffID == "ACRIO" {
				continue
			}
			if _, ok := byIdx[m.StaffID]; !ok {
				byIdx[m.StaffID] = len(existing)
				existing = append(existing, convCollaboratorDTO{
					StaffID:   m.StaffID,
					StaffName: m.StaffName,
					AddedAt:   &nowISO,
					AddedBy:   &addedBy,
				})
			}
		}
	}
	b, _ := json.Marshal(existing)
	_, _ = a.Pool.Exec(ctx, `UPDATE conversations.conversations SET collaborators_json = $1 WHERE id = $2`, string(b), convID)
	return existing
}

func handleConvAddCollaboratorPG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx) {
	staffID := strings.TrimSpace(anyToStr(ac.Body["staffId"]))
	staffName := strings.TrimSpace(anyToStr(ac.Body["staffName"]))
	if staffID == "" || staffID == "ACRIO" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Select a valid staff member."})
		return
	}
	if staffName == "" {
		var uName string
		if a.Pool.QueryRow(ctx, `SELECT name FROM core_auth.users WHERE id = $1 LIMIT 1`, staffID).Scan(&uName) == nil && uName != "" {
			staffName = strings.TrimSpace(uName)
		} else {
			staffName = staffID
		}
	}
	existing := parseConvCollaboratorsJSON(ac.Conv.CollaboratorsJSON)
	if ac.Conv.AssignedStaffID != nil && *ac.Conv.AssignedStaffID == staffID && ac.Conv.Status != "RESOLVED" {
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":             true,
			"alreadyOwner":   true,
			"alreadyInState": true,
			"message":        fmt.Sprintf("%s is already the primary owner of this chat.", staffName),
			"collaborators":  existing,
		})
		return
	}
	for _, cb := range existing {
		if cb.StaffID == staffID {
			runtime.WriteJSON(w, http.StatusOK, map[string]any{
				"ok":                  true,
				"alreadyCollaborator": true,
				"alreadyInState":      true,
				"message":             fmt.Sprintf("%s already has access to this chat.", staffName),
				"collaborators":       existing,
			})
			return
		}
	}
	updated := saveConvCollaboratorsPG(ctx, a, ac.ID, []convCollaboratorDTO{{StaffID: staffID, StaffName: staffName}}, ac.User.Name, true)
	if a.Hub != nil {
		a.Hub.Emit("conversation:assigned", map[string]any{
			"conversationId": ac.ID,
			"collaborators":  updated,
		})
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "collaborators": updated})
}

func handleConvRemoveCollaboratorPG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx) {
	staffID := strings.TrimSpace(anyToStr(ac.Body["staffId"]))
	existing := parseConvCollaboratorsJSON(ac.Conv.CollaboratorsJSON)
	filtered := make([]convCollaboratorDTO, 0, len(existing))
	for _, cb := range existing {
		if cb.StaffID != staffID {
			filtered = append(filtered, cb)
		}
	}
	b, _ := json.Marshal(filtered)
	_, _ = a.Pool.Exec(ctx, `UPDATE conversations.conversations SET collaborators_json = $1 WHERE id = $2`, string(b), ac.ID)
	if a.Hub != nil {
		a.Hub.Emit("conversation:updated", map[string]any{
			"conversationId": ac.ID,
			"collaborators":  filtered,
		})
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "collaborators": filtered})
}

func handleConvReturnToAcrioPG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx) {
	if ac.Conv.AssignedStaffID != nil && *ac.Conv.AssignedStaffID == "ACRIO" && ac.Conv.Status == "OPEN" {
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":              true,
			"alreadyAssigned": true,
			"alreadyInState":  true,
			"message":         "Chat is already with Auto-reply (ACRIO).",
		})
		return
	}
	_, _ = a.Pool.Exec(ctx, `
		UPDATE conversations.conversations
		SET status = 'OPEN',
		    assigned_staff_id = 'ACRIO',
		    assigned_staff_name = 'ACRIO',
		    assigned_team_id = NULL,
		    assigned_team_name = 'System (ACRIO)',
		    escalation_level = 'P0',
		    waiting_since = NULL
		WHERE id = $1
	`, ac.ID)

	logConversationAssignmentPG(ctx, a, logAssignmentInput{
		ConversationID:   ac.ID,
		CustomerPhone:    ac.Conv.CustomerPhone,
		CustomerName:     ac.Conv.CustomerName,
		FromStaffID:      ac.Conv.AssignedStaffID,
		FromStaffName:    ac.Conv.AssignedStaffName,
		FromTeamName:     ac.Conv.AssignedTeamName,
		ToStaffID:        strPtr("ACRIO"),
		ToStaffName:      "ACRIO",
		ToTeamName:       "System (ACRIO)",
		EscalationLevel:  "P0",
		AssignmentSource: "RETURN_TO_SYSTEM",
		AssignedByName:   ac.User.Name,
		Reason:           fmt.Sprintf("%s assigned chat to System (ACRIO)", ac.User.Name),
		AssignedAt:       ac.NowISO,
	})

	if a.Hub != nil {
		a.Hub.Emit("conversation:assigned", map[string]any{
			"conversationId":  ac.ID,
			"staffName":       "ACRIO",
			"teamName":        "System (ACRIO)",
			"escalationLevel": "P0",
		})
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func handleConvSmartAssignPG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx) {
	teamID := firstNonEmptyStr(strings.TrimSpace(anyToStr(ac.Body["teamId"])), "team_sales")
	tier := "P0"
	if t := anyToStr(ac.Body["tier"]); t == "P1" || t == "P2" {
		tier = t
	}
	var teamName string
	_ = a.Pool.QueryRow(ctx, `SELECT name FROM conversations.teams WHERE id = $1 LIMIT 1`, teamID).Scan(&teamName)
	teamName = firstNonEmptyStr(teamName, "Sales Team")

	staffAvail := listActiveNonClientStaffWithAvailabilityPG(ctx, a)
	cands := make([]sequentialCandidate, 0, len(staffAvail))
	for _, s := range staffAvail {
		if s.AssignmentsEnabled && s.IsAvailableNow && s.Role != "DEV" {
			cands = append(cands, sequentialCandidate{ID: s.ID, Name: s.Name, Role: s.Role})
		}
	}
	if len(cands) == 0 {
		for _, s := range staffAvail {
			if s.AssignmentsEnabled && s.Role != "DEV" {
				cands = append(cands, sequentialCandidate{ID: s.ID, Name: s.Name, Role: s.Role})
			}
		}
	}
	pick := pickNextSequentialStaffAtoZPG(ctx, a, cands, "team:"+teamID+":"+tier)
	if pick == nil {
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":         true,
			"assignment": map[string]any{"assigned": false, "reason": "No active sales staff available."},
		})
		return
	}

	_, _ = a.Pool.Exec(ctx, `
		UPDATE conversations.conversations
		SET status = 'ASSIGNED',
		    assigned_staff_id = $1,
		    assigned_staff_name = $2,
		    assigned_team_id = $3,
		    assigned_team_name = $4,
		    escalation_level = $5
		WHERE id = $6
	`, pick.Chosen.ID, pick.Chosen.Name, teamID, teamName, tier, ac.ID)

	reason := fmt.Sprintf("Sequential A-Z smart assignment (#%d of %d)", pick.Position, pick.Total)
	logConversationAssignmentPG(ctx, a, logAssignmentInput{
		ConversationID:   ac.ID,
		CustomerPhone:    ac.Conv.CustomerPhone,
		CustomerName:     ac.Conv.CustomerName,
		FromStaffID:      ac.Conv.AssignedStaffID,
		FromStaffName:    ac.Conv.AssignedStaffName,
		FromTeamName:     ac.Conv.AssignedTeamName,
		ToStaffID:        &pick.Chosen.ID,
		ToStaffName:      pick.Chosen.Name,
		ToTeamID:         &teamID,
		ToTeamName:       teamName,
		EscalationLevel:  tier,
		AssignmentSource: "SMART_ASSIGN",
		AssignedByName:   ac.User.Name,
		Reason:           reason,
		AssignedAt:       ac.NowISO,
	})
	if a.Hub != nil {
		a.Hub.Emit("conversation:assigned", map[string]any{
			"conversationId":  ac.ID,
			"staffName":       pick.Chosen.Name,
			"teamName":        teamName,
			"escalationLevel": tier,
		})
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok": true,
		"assignment": map[string]any{
			"assigned":        true,
			"staffId":         pick.Chosen.ID,
			"staffName":       pick.Chosen.Name,
			"teamId":          teamID,
			"teamName":        teamName,
			"escalationLevel": tier,
			"reason":          reason,
		},
	})
}

func handleConvAssignStaffPG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx) {
	body := ac.Body
	cRow := ac.Conv
	staffID := firstNonEmptyStr(strings.TrimSpace(anyToStr(body["staffId"])), ac.User.ID)
	staffName := firstNonEmptyStr(strings.TrimSpace(anyToStr(body["staffName"])), ac.User.Name)
	targetEmail := ""

	if staffID != "" && staffID != "ACRIO" {
		var uName, uRole, uEmail string
		if a.Pool.QueryRow(ctx, `SELECT name, role, COALESCE(email, '') FROM core_auth.users WHERE id = $1 LIMIT 1`, staffID).Scan(&uName, &uRole, &uEmail) == nil {
			staffName = firstNonEmptyStr(strings.TrimSpace(uName), staffName)
			targetEmail = strings.TrimSpace(uEmail)
			if strings.EqualFold(uRole, "DEV") && staffID != ac.User.ID && !auth.CanAssignToDev(ac.User.Role) {
				runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
					"ok":    false,
					"error": "Only Managers and Superadmins can assign a chat to a Dev account.",
				})
				return
			}
		}
	}

	var teamIDArg *string
	if _, hasKey := body["teamId"]; hasKey {
		if t := strings.TrimSpace(anyToStr(body["teamId"])); t != "" {
			teamIDArg = &t
		}
	} else if cRow.AssignedTeamID != nil && strings.TrimSpace(*cRow.AssignedTeamID) != "" {
		teamIDArg = cRow.AssignedTeamID
	} else {
		defTeam := "team_sales"
		teamIDArg = &defTeam
	}

	var teamNameArg *string
	if _, hasKey := body["teamName"]; hasKey {
		if tn := strings.TrimSpace(anyToStr(body["teamName"])); tn != "" {
			teamNameArg = &tn
		}
	} else if cRow.AssignedTeamName != nil && *cRow.AssignedTeamName != "" && *cRow.AssignedTeamName != "ACRIO Assistant" && *cRow.AssignedTeamName != "System (ACRIO)" {
		teamNameArg = cRow.AssignedTeamName
	} else {
		defName := "Sales Team"
		teamNameArg = &defName
	}

	escLevel := "P0"
	if el := anyToStr(body["escalationLevel"]); el == "P1" || el == "P2" {
		escLevel = el
	}

	curTeamCmp := "team_sales"
	if cRow.AssignedTeamID != nil && *cRow.AssignedTeamID != "" {
		curTeamCmp = *cRow.AssignedTeamID
	}
	nextTeamCmp := "team_sales"
	if teamIDArg != nil {
		nextTeamCmp = *teamIDArg
	}
	curStaffCmp := ""
	if cRow.AssignedStaffID != nil {
		curStaffCmp = *cRow.AssignedStaffID
	}
	if cRow.Status != "RESOLVED" && curStaffCmp == staffID && curTeamCmp == nextTeamCmp && cRow.EscalationLevel == escLevel {
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":              true,
			"alreadyAssigned": true,
			"alreadyInState":  true,
			"message":         fmt.Sprintf("Chat is already assigned to %s.", staffName),
		})
		return
	}

	var tailDir string
	_ = a.Pool.QueryRow(ctx, `
		SELECT direction FROM conversations.messages
		WHERE conversation_id = $1 AND direction IN ('INBOUND', 'OUTBOUND')
		ORDER BY created_at DESC LIMIT 1
	`, ac.ID).Scan(&tailDir)
	awaitInt := 0
	if tailDir == "INBOUND" {
		awaitInt = 1
	}

	_, _ = a.Pool.Exec(ctx, `
		UPDATE conversations.conversations
		SET assigned_staff_id = $1,
		    assigned_staff_name = $2,
		    assigned_team_id = $3,
		    assigned_team_name = $4,
		    escalation_level = $5,
		    waiting_since = CASE WHEN $6 = 1 THEN COALESCE(waiting_since, $7) ELSE waiting_since END,
		    status = 'ASSIGNED'
		WHERE id = $8
	`, staffID, staffName, teamIDArg, teamNameArg, escLevel, awaitInt, ac.NowISO, ac.ID)

	toTeamNm := "Sales Team"
	if teamNameArg != nil && *teamNameArg != "" {
		toTeamNm = *teamNameArg
	}
	logConversationAssignmentPG(ctx, a, logAssignmentInput{
		ConversationID:   ac.ID,
		CustomerPhone:    cRow.CustomerPhone,
		CustomerName:     cRow.CustomerName,
		FromStaffID:      cRow.AssignedStaffID,
		FromStaffName:    cRow.AssignedStaffName,
		FromTeamName:     cRow.AssignedTeamName,
		ToStaffID:        &staffID,
		ToStaffName:      staffName,
		ToTeamID:         teamIDArg,
		ToTeamName:       toTeamNm,
		EscalationLevel:  escLevel,
		AssignmentSource: "MANUAL_ASSIGN",
		AssignedByName:   ac.User.Name,
		Reason:           "Assigned by " + ac.User.Name,
		AssignedAt:       ac.NowISO,
	})

	if staffID != "" && staffID != "ACRIO" && staffID != ac.User.ID && staffID != curStaffCmp && targetEmail != "" {
		subj := fmt.Sprintf("Assigned WhatsApp Chat: %s", firstNonEmptyStr(cRow.CustomerName, cRow.CustomerPhone))
		tb := fmt.Sprintf("Hello %s,\n\nAssigned to you by %s.\nCustomer: %s (%s)\nLatest: %s\n", staffName, ac.User.Name, cRow.CustomerName, cRow.CustomerPhone, cRow.LastMessagePreview)
		go func(em, nm, s, txt string) {
			_ = dispatchSystemEmailPG(context.Background(), a, systemEmailInput{
				To:             em,
				RecipientName:  nm,
				Subject:        s,
				Text:           txt,
				HTML:           "<p>" + strings.ReplaceAll(txt, "\n", "<br/>") + "</p>",
				DispatchType:   "STAFF_ASSIGNMENT",
				ConversationID: ac.ID,
			})
		}(targetEmail, staffName, subj, tb)
	}

	if a.Hub != nil {
		a.Hub.Emit("conversation:assigned", map[string]any{
			"conversationId":  ac.ID,
			"staffName":       staffName,
			"teamName":        teamNameArg,
			"escalationLevel": escLevel,
		})
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func handleConvSmartResolvePG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx) {
	if ac.Conv.Status == "RESOLVED" {
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":              true,
			"alreadyResolved": true,
			"alreadyInState":  true,
			"message":         "Chat is already marked Resolved.",
		})
		return
	}
	summary := firstNonEmptyStr(strings.TrimSpace(anyToStr(ac.Body["resolutionSummary"])), "Resolved customer enquiry.")
	nextCategory := firstNonEmptyStr(strings.TrimSpace(anyToStr(ac.Body["smartCategory"])), ac.Conv.SmartCategory)

	_, _ = a.Pool.Exec(ctx, `
		UPDATE conversations.conversations
		SET status = 'RESOLVED',
		    waiting_since = NULL,
		    escalation_level = 'P0',
		    smart_category = $1,
		    resolution_summary = $2,
		    resolved_by_id = $3,
		    resolved_by_name = $4,
		    resolved_at = $5
		WHERE id = $6
	`, nextCategory, summary, ac.User.ID, ac.User.Name, ac.NowISO, ac.ID)

	closeActiveAssignmentOnResolvePG(ctx, a, ac.ID, ac.NowISO)

	if ac.Conv.CustomerID != nil && *ac.Conv.CustomerID != "" {
		_, _ = a.Pool.Exec(ctx, `
			INSERT INTO crm_orders.customer_relations (
				id, customer_id, customer_phone, relation_type, summary, handled_by, occurred_at
			) VALUES ($1, $2, $3, 'WHATSAPP_RESOLVED', $4, $5, $6)
		`, randomHexID("rel_", 4), *ac.Conv.CustomerID, ac.Conv.CustomerPhone, summary, ac.User.Name, ac.NowISO)
	}
	invalidateConversationDrawerCachePG(a)
	invalidateDashboardCachePG(a)

	if a.Hub != nil {
		a.Hub.Emit("conversation:resolved", map[string]any{
			"conversationId": ac.ID,
			"resolvedBy":     ac.User.Name,
		})
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func handleConvReopenPG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx) {
	if ac.Conv.Status != "RESOLVED" {
		ownerName := ""
		if ac.Conv.AssignedStaffName != nil {
			ownerName = *ac.Conv.AssignedStaffName
		}
		curStaff := ""
		if ac.Conv.AssignedStaffID != nil {
			curStaff = *ac.Conv.AssignedStaffID
		}
		msg := "Chat is already open."
		if ownerName != "" && curStaff != "ACRIO" {
			msg = fmt.Sprintf("Chat is already open with %s.", ownerName)
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":             true,
			"alreadyOpen":    true,
			"alreadyInState": true,
			"message":        msg,
		})
		return
	}

	_, _ = a.Pool.Exec(ctx, `
		UPDATE conversations.conversations
		SET status = 'ASSIGNED',
		    assigned_staff_id = $1,
		    assigned_staff_name = $2,
		    assigned_team_id = 'team_sales',
		    assigned_team_name = 'Sales Team',
		    escalation_level = 'P0',
		    waiting_since = NULL
		WHERE id = $3
	`, ac.User.ID, ac.User.Name, ac.ID)

	logConversationAssignmentPG(ctx, a, logAssignmentInput{
		ConversationID:   ac.ID,
		CustomerPhone:    ac.Conv.CustomerPhone,
		CustomerName:     ac.Conv.CustomerName,
		FromStaffID:      ac.Conv.AssignedStaffID,
		FromStaffName:    ac.Conv.AssignedStaffName,
		FromTeamName:     ac.Conv.AssignedTeamName,
		ToStaffID:        &ac.User.ID,
		ToStaffName:      ac.User.Name,
		ToTeamID:         strPtr("team_sales"),
		ToTeamName:       "Sales Team",
		EscalationLevel:  "P0",
		AssignmentSource: "REOPEN",
		AssignedByName:   ac.User.Name,
		Reason:           fmt.Sprintf("%s reopened resolved chat", ac.User.Name),
		AssignedAt:       ac.NowISO,
	})
	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func handleConvTogglePinPG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx, pin bool) {
	var pinnedAt *string
	if pin {
		v := ac.NowISO
		pinnedAt = &v
	}
	_, _ = a.Pool.Exec(ctx, `UPDATE conversations.conversations SET pinned_at = $1 WHERE id = $2`, pinnedAt, ac.ID)
	if a.Hub != nil {
		a.Hub.Emit("conversation:updated", map[string]any{
			"conversationId": ac.ID,
			"pinnedAt":       pinnedAt,
		})
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "pinnedAt": pinnedAt})
}

func handleConvSetUnreadPG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx, unread bool) {
	nextUnread := int64(0)
	if unread {
		nextUnread = 1
	}
	_, _ = a.Pool.Exec(ctx, `
		UPDATE conversations.conversations
		SET unread_count = CASE WHEN $1 = 1 THEN CASE WHEN unread_count > 0 THEN unread_count ELSE 1 END ELSE 0 END
		WHERE id = $2
	`, nextUnread, ac.ID)
	var updatedCount int64
	if a.Pool.QueryRow(ctx, `SELECT COALESCE(unread_count, 0) FROM conversations.conversations WHERE id = $1 LIMIT 1`, ac.ID).Scan(&updatedCount) != nil {
		updatedCount = nextUnread
	}
	if a.Hub != nil {
		a.Hub.Emit("conversation:updated", map[string]any{
			"conversationId": ac.ID,
			"unreadCount":    updatedCount,
		})
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "unreadCount": updatedCount})
}

func handleConvUpdateCustomerProfilePG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx) {
	body := ac.Body
	cPhone := ac.Conv.CustomerPhone

	prefStaffRaw, hasPrefStaff := body["preferredStaffId"]
	var prefStaffID *string
	setPrefStaff := 0
	if hasPrefStaff {
		setPrefStaff = 1
		if s := strings.TrimSpace(anyToStr(prefStaffRaw)); s != "" {
			prefStaffID = &s
		}
	}
	_, hasPrefName := body["preferredStaffName"]
	prefStaffName := strings.TrimSpace(anyToStr(body["preferredStaffName"]))
	setPrefName := 0
	if hasPrefStaff || hasPrefName {
		setPrefName = 1
	}
	if prefStaffID != nil && prefStaffName == "" {
		var uName string
		if a.Pool.QueryRow(ctx, `SELECT name FROM core_auth.users WHERE id = $1 LIMIT 1`, *prefStaffID).Scan(&uName) == nil {
			prefStaffName = strings.TrimSpace(uName)
		}
	}

	var (
		tagsArr []string
		hasTags int
		tagsStr = "[]"
	)
	if rawTags, ok := body["tags"].([]any); ok {
		hasTags = 1
		for _, item := range rawTags {
			if t := strings.TrimSpace(anyToStr(item)); t != "" {
				tagsArr = append(tagsArr, t)
			}
		}
		if tagsArr == nil {
			tagsArr = []string{}
		}
		b, _ := json.Marshal(tagsArr)
		tagsStr = string(b)
	}

	var (
		nameArg, emailArg, compArg, orgArg, cityArg, gstArg, segArg, notesArg *string
	)
	if _, ok := body["name"]; ok {
		v := strings.TrimSpace(anyToStr(body["name"]))
		nameArg = &v
	}
	if vRaw, ok := body["email"]; ok && vRaw != nil {
		v := strings.TrimSpace(anyToStr(vRaw))
		if v != "" {
			emailArg = &v
		}
	}
	if vRaw, ok := body["companyName"]; ok && vRaw != nil {
		v := anyToStr(vRaw)
		compArg = &v
	}
	if vRaw, ok := body["organizationType"]; ok && vRaw != nil {
		v := anyToStr(vRaw)
		orgArg = &v
	}
	if vRaw, ok := body["city"]; ok && vRaw != nil {
		v := anyToStr(vRaw)
		cityArg = &v
	}
	if _, ok := body["gstNumber"]; ok {
		v := strings.ToUpper(strings.TrimSpace(anyToStr(body["gstNumber"])))
		gstArg = &v
	}
	if vRaw, ok := body["acrioSegment"]; ok && vRaw != nil {
		v := anyToStr(vRaw)
		segArg = &v
	}
	if vRaw, ok := body["notes"]; ok && vRaw != nil {
		v := anyToStr(vRaw)
		notesArg = &v
	}

	_, _ = a.Pool.Exec(ctx, `
		UPDATE crm_orders.customers
		SET name = COALESCE(NULLIF($1, ''), name),
		    email = COALESCE($2, email),
		    company_name = COALESCE($3, company_name),
		    organization_type = COALESCE($4, organization_type),
		    city = COALESCE($5, city),
		    gst_number = COALESCE($6, gst_number),
		    acrio_segment = COALESCE($7, acrio_segment),
		    notes = COALESCE($8, notes),
		    preferred_staff_id = CASE WHEN $9 = 1 THEN $10 ELSE preferred_staff_id END,
		    preferred_staff_name = CASE WHEN $11 = 1 THEN $12 ELSE preferred_staff_name END,
		    tags_json = CASE WHEN $13 = 1 THEN $14 ELSE tags_json END,
		    last_interaction_at = $15
		WHERE phone = $16
	`, nameArg, emailArg, compArg, orgArg, cityArg, gstArg, segArg, notesArg,
		setPrefStaff, prefStaffID, setPrefName, prefStaffName, hasTags, tagsStr, ac.NowISO, cPhone)

	syncIn := syncedContactInput{
		Phone:              cPhone,
		PreferredStaffID:   prefStaffID,
		LastContactedAt:    ac.NowISO,
	}
	invalidateContactsCachePG(a)
	if nameArg != nil {
		syncIn.Name = *nameArg
	}
	if emailArg != nil {
		syncIn.Email = *emailArg
		syncIn.EmailOpt = emailArg
	}
	if compArg != nil {
		syncIn.CompanyName = *compArg
		syncIn.CompanyNameOpt = compArg
	}
	if orgArg != nil {
		syncIn.OrganizationType = orgArg
	}
	if cityArg != nil {
		syncIn.City = *cityArg
		syncIn.CityOpt = cityArg
	}
	if gstArg != nil {
		syncIn.GstNumber = gstArg
	}
	if segArg != nil {
		syncIn.AcrioSegment = *segArg
	}
	if notesArg != nil {
		syncIn.Notes = notesArg
	}
	if setPrefName == 1 {
		syncIn.PreferredStaffName = &prefStaffName
	}
	if hasTags == 1 {
		syncIn.Tags = tagsArr
		syncIn.SetTags = true
	}
	upsertSyncedContactPG(ctx, a, syncIn)

	if a.Hub != nil {
		a.Hub.Emit("conversation:updated", map[string]any{"conversationId": ac.ID})
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func handleConvAddOrderPG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx) {
	body := ac.Body
	cPhone := ac.Conv.CustomerPhone
	var (
		custID   string
		custName string
		prevLTV  float64
		prevOrds int64
	)
	if a.Pool.QueryRow(ctx, `SELECT id, COALESCE(name, ''), COALESCE(lifetime_value_inr, 0), COALESCE(total_orders_count, 0) FROM crm_orders.customers WHERE phone = $1 LIMIT 1`, cPhone).Scan(&custID, &custName, &prevLTV, &prevOrds) != nil || custID == "" {
		custID = randomHexID("cust_", 3)
		custName = firstNonEmptyStr(ac.Conv.CustomerName, cPhone)
	}
	amount, _ := anyToFloat64(body["totalAmountInr"])
	qtyNum := int64(1)
	if qf, ok := anyToFloat64(body["quantity"]); ok && qf > 0 {
		qtyNum = int64(qf)
	}
	itemsSummary := firstNonEmptyStr(strings.TrimSpace(anyToStr(body["itemsSummary"])), "Custom Acrylic Order")
	orderNumber := strings.TrimSpace(anyToStr(body["orderNumber"]))
	if orderNumber == "" {
		orderNumber = fmt.Sprintf("CC-2026-%d", 1100+rand.Intn(8900))
	}
	payStatus := firstNonEmptyStr(strings.TrimSpace(anyToStr(body["paymentStatus"])), "ADVANCE_PAID")
	fulStatus := firstNonEmptyStr(strings.TrimSpace(anyToStr(body["fulfillmentStatus"])), "UNDER_CUTTING")
	amtStr := fmt.Sprintf("%g", amount)

	_, _ = a.Pool.Exec(ctx, `
		INSERT INTO crm_orders.customer_orders (
			id, order_number, orderno, customer_id, customer_phone, custname, custmobile,
			items_summary, itemname, quantity, qty, total_amount_inr, ordamt, paidamt, dueamt,
			orderstatus, msgstatus, payment_status, fulfillment_status, source, ordered_at, updated_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, '0', 'new', 'pending', $15, $16, 'MANUAL', $17, $18)
	`, randomHexID("ord_", 4), orderNumber, orderNumber, custID, cPhone, custName, cPhone,
		itemsSummary, itemsSummary, qtyNum, fmt.Sprintf("%d", qtyNum), amount, amtStr, amtStr,
		payStatus, fulStatus, ac.NowISO, ac.NowISO)

	_, _ = a.Pool.Exec(ctx, `
		UPDATE crm_orders.customers
		SET lifetime_value_inr = COALESCE(lifetime_value_inr, 0) + $1,
		    total_orders_count = COALESCE(total_orders_count, 0) + 1,
		    last_interaction_at = $2
		WHERE phone = $3
	`, amount, ac.NowISO, cPhone)

	nextOrds := prevOrds + 1
	nextLTV := prevLTV + amount
	stage := "CUSTOMER"
	if nextLTV >= 50000 || nextOrds >= 3 {
		stage = "VIP"
	} else if nextOrds >= 2 {
		stage = "REPEAT_BUYER"
	}
	upsertSyncedContactPG(ctx, a, syncedContactInput{
		Phone:            cPhone,
		LifetimeValueInr: &nextLTV,
		TotalOrdersCount: &nextOrds,
		Stage:            stage,
		LastContactedAt:  ac.NowISO,
	})
	invalidateOrdersCachePG(a)
	invalidateContactsCachePG(a)

	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "orderNumber": orderNumber})
}

func handleConvAddInternalNotePG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx) {
	body := ac.Body
	rawAtt, _ := body["attachment"].(map[string]any)
	var noteAtt map[string]any
	if rawAtt != nil && strings.TrimSpace(anyToStr(rawAtt["url"])) != "" {
		mt := strings.ToUpper(strings.TrimSpace(anyToStr(rawAtt["mediaType"])))
		if mt != "IMAGE" && mt != "VIDEO" && mt != "DOCUMENT" && mt != "AUDIO" {
			mt = "DOCUMENT"
		}
		noteAtt = map[string]any{
			"mediaId":   strings.TrimSpace(anyToStr(rawAtt["mediaId"])),
			"waMediaId": strings.TrimSpace(anyToStr(rawAtt["waMediaId"])),
			"mediaType": mt,
			"url":       strings.TrimSpace(anyToStr(rawAtt["url"])),
			"fileName":  strings.TrimSpace(anyToStr(rawAtt["fileName"])),
			"mimeType":  strings.TrimSpace(anyToStr(rawAtt["mimeType"])),
		}
	}

	noteText := firstNonEmptyStr(strings.TrimSpace(anyToStr(body["noteText"])), strings.TrimSpace(anyToStr(body["text"])))
	if noteText == "" && noteAtt != nil && anyToStr(noteAtt["fileName"]) != "" {
		noteText = "Attached " + anyToStr(noteAtt["fileName"])
	}
	if noteText == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Internal note cannot be empty."})
		return
	}

	replyMeta := resolveQuotedReplyPG(ctx, a, ac.ID, body)
	noteMeta := map[string]any{}
	if replyMeta != nil {
		noteMeta["replyTo"] = replyMeta
	}
	if noteAtt != nil {
		mt := anyToStr(noteAtt["mediaType"])
		mURL := anyToStr(noteAtt["url"])
		noteMeta["mediaType"] = mt
		noteMeta["mediaUrl"] = mURL
		if mt == "IMAGE" {
			noteMeta["imageUrl"] = mURL
		}
		if s := anyToStr(noteAtt["mediaId"]); s != "" {
			noteMeta["mediaId"] = s
		}
		if s := anyToStr(noteAtt["waMediaId"]); s != "" {
			noteMeta["waMediaId"] = s
		}
		if s := anyToStr(noteAtt["fileName"]); s != "" {
			noteMeta["fileName"] = s
			noteMeta["filename"] = s
		}
		if s := anyToStr(noteAtt["mimeType"]); s != "" {
			noteMeta["mimeType"] = s
		}
		noteMeta["media"] = map[string]any{
			"mediaId":     firstNonEmptyStr(anyToStr(noteAtt["mediaId"]), anyToStr(noteAtt["waMediaId"])),
			"mimeType":    anyToStr(noteAtt["mimeType"]),
			"filename":    anyToStr(noteAtt["fileName"]),
			"downloadUrl": mURL,
		}
	}

	noteID := randomHexID("msg_note_", 4)
	metaBytes, _ := json.Marshal(noteMeta)
	_, _ = a.Pool.Exec(ctx, `
		INSERT INTO conversations.messages (
			id, conversation_id, direction, sender_type, sender_name, message_type,
			billing_category, body, metadata_json, delivery_status, created_at
		) VALUES ($1, $2, 'INTERNAL', 'STAFF_NOTE', $3, 'INTERNAL_NOTE', 'INTERNAL', $4, $5, 'SAVED', $6)
	`, noteID, ac.ID, ac.User.Name, noteText, string(metaBytes), ac.NowISO)

	if a.Hub != nil {
		a.Hub.Emit("note:new", map[string]any{
			"conversationId": ac.ID,
			"senderName":     ac.User.Name,
			"noteText":       noteText,
		})
	}

	mentioned := make([]map[string]any, 0)
	askedAcrio := false
	if strings.Contains(noteText, "@") {
		if strings.Contains(strings.ToLower(noteText), "@acrio") {
			askedAcrio = true
			noteMeta["askedAcrio"] = true
		}
		staffList := listActiveNonClientStaffPG(ctx, a)
		seenMention := map[string]bool{}
		var collabToAdd []convCollaboratorDTO
		for _, m := range reOpsMention.FindAllStringSubmatch(noteText, -1) {
			if len(m) < 2 {
				continue
			}
			q := strings.TrimSpace(m[1])
			if strings.EqualFold(q, "acrio") {
				continue
			}
			matched := resolveStaffMemberByQueryGo(q, staffList)
			if matched != nil && !seenMention[matched.ID] {
				seenMention[matched.ID] = true
				mentioned = append(mentioned, map[string]any{"id": matched.ID, "name": matched.Name})
				collabToAdd = append(collabToAdd, convCollaboratorDTO{StaffID: matched.ID, StaffName: matched.Name})
				if matched.ID != ac.User.ID {
					createStaffNotificationPG(ctx, a, matched.ID, "MENTION", ac.ID, noteID, ac.User.Name, ac.Conv.CustomerName, noteText)
				}
			}
		}
		if len(collabToAdd) > 0 {
			updatedCollabs := saveConvCollaboratorsPG(ctx, a, ac.ID, collabToAdd, ac.User.Name, true)
			if a.Hub != nil {
				a.Hub.Emit("conversation:assigned", map[string]any{
					"conversationId": ac.ID,
					"collaborators":  updatedCollabs,
				})
			}
		}
		if len(mentioned) > 0 || askedAcrio {
			noteMeta["mentions"] = mentioned
			updBytes, _ := json.Marshal(noteMeta)
			_, _ = a.Pool.Exec(ctx, `UPDATE conversations.messages SET metadata_json = $1 WHERE id = $2`, string(updBytes), noteID)
		}
		if askedAcrio && a.Pool != nil {
			var attVal any = nil
			if noteAtt != nil {
				attVal = noteAtt
			}
			jobPayload, err := json.Marshal(map[string]any{
				"conversationId": ac.ID,
				"noteId":         noteID,
				"question":       extractAcrioStaffNoteQuestion(noteText),
				"author": map[string]any{
					"id":   ac.User.ID,
					"name": ac.User.Name,
				},
				"customerName":   firstNonEmptyStr(ac.Conv.CustomerName, "a customer"),
				"customerPhone":  ac.Conv.CustomerPhone,
				"noteAttachment": attVal,
			})
			if err == nil {
				_, _ = a.Pool.Exec(ctx, `
					INSERT INTO queue_jobs.jobs (
						id, queue_name, payload_json, status, attempts, max_attempts, run_after, created_at
					) VALUES ($1, 'acrio:staff_note_answer', $2, 'PENDING', 0, 3, $3, $4)
				`, randomHexID("job_", 5), string(jobPayload), ac.NowISO, ac.NowISO)
				if a.Hub != nil {
					a.Hub.Emit("queue:updated", map[string]any{"reason": "queue_wake"})
				}
			}
		}
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":                      true,
		"noteId":                  noteID,
		"replyTo":                 replyMeta,
		"mentioned":               mentioned,
		"askedAcrio":              askedAcrio,
		"accidentalReplyDetected": false,
	})
}

func handleConvSendNoteInChatPG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx) {
	noteMsgID := strings.TrimSpace(anyToStr(ac.Body["noteMessageId"]))
	customText := strings.TrimSpace(anyToStr(ac.Body["customText"]))
	dismissOnly, _ := ac.Body["dismissOnly"].(bool)
	if noteMsgID == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "noteMessageId is required."})
		return
	}
	var noteBody string
	var metaRaw *string
	if a.Pool.QueryRow(ctx, `SELECT COALESCE(body, ''), metadata_json FROM conversations.messages WHERE id = $1 AND conversation_id = $2 LIMIT 1`, noteMsgID, ac.ID).Scan(&noteBody, &metaRaw) != nil {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Internal note or conversation not found."})
		return
	}
	meta := map[string]any{}
	if metaRaw != nil && strings.TrimSpace(*metaRaw) != "" {
		_ = json.Unmarshal([]byte(*metaRaw), &meta)
	}
	if dismissOnly {
		acc, _ := meta["accidentalCustomerReply"].(map[string]any)
		if acc == nil {
			acc = map[string]any{"detected": true, "exactMessageText": noteBody}
		}
		acc["status"] = "DISMISSED"
		meta["accidentalCustomerReply"] = acc
		mb, _ := json.Marshal(meta)
		_, _ = a.Pool.Exec(ctx, `UPDATE conversations.messages SET metadata_json = $1 WHERE id = $2`, string(mb), noteMsgID)
		if a.Hub != nil {
			a.Hub.Emit("conversation:updated", map[string]any{
				"conversationId": ac.ID,
				"updatedNotes":   []map[string]any{{"id": noteMsgID, "metadata": meta}},
			})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "status": "DISMISSED"})
		return
	}

	textToSend := firstNonEmptyStr(customText, strings.TrimSpace(noteBody))
	if textToSend == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Note text is empty."})
		return
	}
	sendRes := sendWhatsAppCloudMessagePG(ctx, a, sendWhatsAppCloudMessageInput{
		ToPhone:  ac.Conv.CustomerPhone,
		BodyText: formatWhatsAppOutboundTextGo(textToSend),
	})
	if !sendRes.Ok {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": firstNonEmptyStr(sendRes.Error, "Could not send note in chat.")})
		return
	}
	outMsgID := randomHexID("msg_", 4)
	_, _ = a.Pool.Exec(ctx, `
		INSERT INTO conversations.messages (
			id, conversation_id, direction, sender_type, sender_staff_id, sender_name, message_type,
			billing_category, body, wa_message_id, delivery_status, created_at
		) VALUES ($1, $2, 'OUTBOUND', 'STAFF', $3, $4, 'TEXT', 'FREE_CHAT', $5, $6, $7, $8)
	`, outMsgID, ac.ID, ac.User.ID, ac.User.Name, formatWhatsAppOutboundTextGo(textToSend), sendRes.WaMessageID, sendRes.DeliveryStatus, ac.NowISO)

	acc, _ := meta["accidentalCustomerReply"].(map[string]any)
	if acc == nil {
		acc = map[string]any{"detected": true, "reason": "Converted from Internal Note to WhatsApp Chat", "exactMessageText": noteBody}
	}
	acc["status"] = "SENT"
	acc["sentMessageId"] = outMsgID
	acc["sentByStaffName"] = ac.User.Name
	acc["sentAt"] = ac.NowISO
	meta["accidentalCustomerReply"] = acc
	mb, _ := json.Marshal(meta)
	_, _ = a.Pool.Exec(ctx, `UPDATE conversations.messages SET metadata_json = $1 WHERE id = $2`, string(mb), noteMsgID)

	if a.Hub != nil {
		a.Hub.Emit("message:new", map[string]any{
			"conversationId": ac.ID,
			"messageId":      outMsgID,
			"waMessageId":    sendRes.WaMessageID,
			"deliveryStatus": sendRes.DeliveryStatus,
			"senderName":     ac.User.Name,
			"text":           textToSend,
		})
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "messageId": outMsgID, "status": "SENT"})
}

func handleConvConfirmAcrioNoteActionPG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx) {
	noteMsgID := strings.TrimSpace(anyToStr(ac.Body["noteMessageId"]))
	if noteMsgID == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "noteMessageId is required."})
		return
	}
	decision := "CONFIRM"
	if strings.EqualFold(anyToStr(ac.Body["decision"]), "CANCEL") {
		decision = "CANCEL"
	}
	var metaRaw *string
	if a.Pool.QueryRow(ctx, `SELECT metadata_json FROM conversations.messages WHERE id = $1 AND conversation_id = $2 LIMIT 1`, noteMsgID, ac.ID).Scan(&metaRaw) != nil {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Pending action note or conversation was not found."})
		return
	}
	meta := map[string]any{}
	if metaRaw != nil && strings.TrimSpace(*metaRaw) != "" {
		_ = json.Unmarshal([]byte(*metaRaw), &meta)
	}
	pending, _ := meta["pendingAction"].(map[string]any)
	curSt := anyToStr(pending["status"])
	if pending == nil || (curSt != "PENDING_CONFIRMATION" && curSt != "FAILED") {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "This ACRIO action has already been confirmed or cancelled."})
		return
	}

	if decision == "CANCEL" {
		pending["status"] = "CANCELLED"
		pending["decidedByStaffName"] = ac.User.Name
		pending["decidedAt"] = ac.NowISO
		meta["pendingAction"] = pending
		mb, _ := json.Marshal(meta)
		_, _ = a.Pool.Exec(ctx, `UPDATE conversations.messages SET metadata_json = $1 WHERE id = $2`, string(mb), noteMsgID)
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "actionStatus": "CANCELLED"})
		return
	}

	selectedID := strings.TrimSpace(anyToStr(ac.Body["selectedOptionId"]))
	msgText := strings.TrimSpace(anyToStr(pending["messageText"]))
	mediaURL := strings.TrimSpace(anyToStr(pending["mediaUrl"]))
	mediaType := strings.ToUpper(strings.TrimSpace(anyToStr(pending["mediaType"])))
	fileName := strings.TrimSpace(anyToStr(pending["fileName"]))
	mimeType := strings.TrimSpace(anyToStr(pending["mimeType"]))

	if opts, ok := pending["candidateOptions"].([]any); ok && selectedID != "" {
		for _, item := range opts {
			if om, ok := item.(map[string]any); ok && anyToStr(om["id"]) == selectedID {
				msgText = firstNonEmptyStr(strings.TrimSpace(anyToStr(om["messageText"])), msgText)
				if u := strings.TrimSpace(anyToStr(om["mediaUrl"])); u != "" {
					mediaURL = u
					mediaType = strings.ToUpper(firstNonEmptyStr(anyToStr(om["mediaType"]), mediaType))
					fileName = firstNonEmptyStr(anyToStr(om["fileName"]), fileName)
					mimeType = firstNonEmptyStr(anyToStr(om["mimeType"]), mimeType)
				}
				break
			}
		}
	}

	sendRes := sendWhatsAppCloudMessagePG(ctx, a, sendWhatsAppCloudMessageInput{
		ToPhone:   ac.Conv.CustomerPhone,
		BodyText:  firstNonEmptyStr(formatWhatsAppOutboundTextGo(msgText), "Shared update"),
		MediaType: mediaType,
		MediaURL:  mediaURL,
		FileName:  fileName,
		MimeType:  mimeType,
	})
	if !sendRes.Ok {
		pending["status"] = "FAILED"
		meta["pendingAction"] = pending
		mb, _ := json.Marshal(meta)
		_, _ = a.Pool.Exec(ctx, `UPDATE conversations.messages SET metadata_json = $1 WHERE id = $2`, string(mb), noteMsgID)
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": firstNonEmptyStr(sendRes.Error, "Action failed.")})
		return
	}

	outMsgID := randomHexID("msg_", 4)
	outMsgType := "TEXT"
	if mediaURL != "" && (mediaType == "IMAGE" || mediaType == "VIDEO" || mediaType == "DOCUMENT" || mediaType == "AUDIO") {
		outMsgType = mediaType
	}
	_, _ = a.Pool.Exec(ctx, `
		INSERT INTO conversations.messages (
			id, conversation_id, direction, sender_type, sender_staff_id, sender_name, message_type,
			billing_category, body, wa_message_id, delivery_status, created_at
		) VALUES ($1, $2, 'OUTBOUND', 'STAFF', $3, $4, $5, 'FREE_CHAT', $6, $7, $8, $9)
	`, outMsgID, ac.ID, ac.User.ID, ac.User.Name, outMsgType, msgText, sendRes.WaMessageID, sendRes.DeliveryStatus, ac.NowISO)

	pending["status"] = "CONFIRMED"
	pending["decidedByStaffName"] = ac.User.Name
	pending["decidedAt"] = ac.NowISO
	pending["sentMessageId"] = outMsgID
	meta["pendingAction"] = pending
	mb, _ := json.Marshal(meta)
	_, _ = a.Pool.Exec(ctx, `UPDATE conversations.messages SET metadata_json = $1 WHERE id = $2`, string(mb), noteMsgID)

	if a.Hub != nil {
		a.Hub.Emit("message:new", map[string]any{
			"conversationId": ac.ID,
			"messageId":      outMsgID,
			"waMessageId":    sendRes.WaMessageID,
			"deliveryStatus": sendRes.DeliveryStatus,
			"senderName":     ac.User.Name,
			"text":           msgText,
		})
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":           true,
		"actionStatus": "CONFIRMED",
		"messageId":    outMsgID,
	})
}

func handleConvAttachCompanyDocToNotePG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx) {
	body := ac.Body
	noteMsgID := strings.TrimSpace(anyToStr(body["noteMessageId"]))
	if noteMsgID == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "noteMessageId is required."})
		return
	}

	var matched *companyDocumentRecord
	if docID := strings.TrimSpace(anyToStr(body["companyDocId"])); docID != "" {
		docs := listCompanyDocumentsPG(ctx, a)
		for i := range docs {
			if docs[i].ID == docID {
				matched = &docs[i]
				break
			}
		}
	} else if mURL, title := strings.TrimSpace(anyToStr(body["mediaUrl"])), strings.TrimSpace(anyToStr(body["title"])); mURL != "" && title != "" {
		newID := randomHexID("cdoc_", 5)
		slug := strings.ToLower(reOpsGSTUpper.ReplaceAllString(title, "-"))
		mt := strings.ToUpper(firstNonEmptyStr(anyToStr(body["mediaType"]), "DOCUMENT"))
		_, _ = a.Pool.Exec(ctx, `
			INSERT INTO conversations.company_documents (
				id, slug, title, category, doc_number, media_id, wa_media_id, media_url,
				media_type, file_name, mime_type, keywords, is_enabled, uploaded_by, created_at, updated_at
			) VALUES ($1, $2, $3, 'COMPLIANCE', $4, $5, $6, $7, $8, $9, $10, $11, 1, $12, $13, $14)
		`, newID, slug, title, anyToStr(body["docNumber"]), anyToStr(body["mediaId"]), anyToStr(body["waMediaId"]),
			mURL, mt, anyToStr(body["fileName"]), firstNonEmptyStr(anyToStr(body["mimeType"]), "application/pdf"),
			anyToStr(body["keywords"]), ac.User.Name, ac.NowISO, ac.NowISO)
		matched = &companyDocumentRecord{
			ID:        newID,
			Slug:      slug,
			Title:     title,
			Category:  "COMPLIANCE",
			MediaURL:  mURL,
			MediaType: mt,
			FileName:  anyToStr(body["fileName"]),
			MimeType:  firstNonEmptyStr(anyToStr(body["mimeType"]), "application/pdf"),
		}
	}

	if matched == nil {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Company document file and title are required."})
		return
	}

	var metaRaw *string
	if a.Pool.QueryRow(ctx, `SELECT metadata_json FROM conversations.messages WHERE id = $1 AND conversation_id = $2 LIMIT 1`, noteMsgID, ac.ID).Scan(&metaRaw) != nil {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Could not prepare share."})
		return
	}
	meta := map[string]any{}
	if metaRaw != nil && strings.TrimSpace(*metaRaw) != "" {
		_ = json.Unmarshal([]byte(*metaRaw), &meta)
	}
	pending := map[string]any{
		"id":                 randomHexID("pact_doc_", 4),
		"status":             "PENDING_CONFIRMATION",
		"type":               "send_company_document",
		"title":              "Share " + matched.Title,
		"mediaUrl":           matched.MediaURL,
		"mediaType":          matched.MediaType,
		"fileName":           matched.FileName,
		"mimeType":           matched.MimeType,
		"messageText":        "Please find attached our " + matched.Title + ".",
		"requestedByStaffId": ac.User.ID,
		"requestedByStaffName": ac.User.Name,
		"createdAt":          ac.NowISO,
	}
	meta["pendingAction"] = pending
	mb, _ := json.Marshal(meta)
	_, _ = a.Pool.Exec(ctx, `UPDATE conversations.messages SET metadata_json = $1 WHERE id = $2`, string(mb), noteMsgID)

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"document":      matched,
		"pendingAction": pending,
	})
}

func handleConvGenerateSummaryPG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx) {
	rows, err := a.Pool.Query(ctx, `
		SELECT direction, sender_name, message_type, COALESCE(body, ''), created_at
		FROM conversations.messages
		WHERE conversation_id = $1
		ORDER BY created_at ASC
		LIMIT 60
	`, ac.ID)
	var lines []string
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var dir, sNm, mTyp, body, cAt string
			if rows.Scan(&dir, &sNm, &mTyp, &body, &cAt) == nil {
				tag := dir
				if mTyp == "INTERNAL_NOTE" {
					tag = "NOTE"
				}
				lines = append(lines, fmt.Sprintf("[%s | %s]: %s", tag, sNm, strings.TrimSpace(body)))
			}
		}
	}

	apiKey, _ := resolveSharedAnthropicAPIKeyPG(ctx, a, "client")
	summaryText := "Quick summary unavailable without AI key; please review recent messages above."
	modelUsed := "FALLBACK"
	if apiKey != "" && len(lines) > 0 {
		sysPrompt := "Summarize this WhatsApp conversation clearly in 2 to 4 short bullet points using simple everyday English. Highlight customer product needs, quoted prices, and pending next actions. Never use em-dashes or corporate buzzwords."
		userMsg := fmt.Sprintf("Customer: %s (%s)\nRequested by: %s\n\nMessages:\n%s", ac.Conv.CustomerName, ac.Conv.CustomerPhone, ac.User.Name, strings.Join(lines, "\n"))
		res := callClaudeHaikuMessagesGo(ctx, claudeCallParams{
			APIKey:          apiKey,
			System:          sysPrompt,
			Messages:        []claudeMessageInput{{Role: "user", Content: userMsg}},
			MaxTokens:       512,
			DisableThinking: true,
			TimeoutMs:       18000,
		})
		if res.Ok && strings.TrimSpace(res.Text) != "" {
			summaryText = formatWhatsAppOutboundTextGo(sanitizePlainEnglishGo(res.Text))
			modelUsed = lockedClaudeModel
		}
		recordAndBroadcastAiLogPG(ctx, a, aiTraceLogEntry{
			Feature:       "Conversation Summary",
			Actor:         ac.User.Name,
			Question:      "Conversation quick summary for " + ac.ID,
			Model:         modelUsed,
			OutcomeSource: modelUsed,
			Response:      summaryText,
			DurationMs:    res.DurationMs,
			TokenUsage:    res.Usage,
		})
	} else if len(lines) > 0 {
		start := 0
		if len(lines) > 3 {
			start = len(lines) - 3
		}
		summaryText = "Recent activity:\n" + strings.Join(lines[start:], "\n")
	}

	sumNoteID := randomHexID("msg_note_sum_", 4)
	noteBody := fmt.Sprintf("*Quick Chat Summary* (requested by @%s)\n\n%s", ac.User.Name, summaryText)
	metaBytes, _ := json.Marshal(map[string]any{
		"acrioReply":           true,
		"acrioSummary":         true,
		"requestedByStaffId":   ac.User.ID,
		"requestedByStaffName": ac.User.Name,
		"model":                modelUsed,
	})
	_, _ = a.Pool.Exec(ctx, `
		INSERT INTO conversations.messages (
			id, conversation_id, direction, sender_type, sender_name, message_type,
			billing_category, body, metadata_json, delivery_status, created_at
		) VALUES ($1, $2, 'INTERNAL', 'ACRIO', 'ACRIO', 'INTERNAL_NOTE', 'INTERNAL', $3, $4, 'SAVED', $5)
	`, sumNoteID, ac.ID, noteBody, string(metaBytes), ac.NowISO)

	if a.Hub != nil {
		a.Hub.Emit("note:new", map[string]any{
			"conversationId": ac.ID,
			"senderName":     "ACRIO",
			"noteText":       noteBody,
		})
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":          true,
		"noteId":      sumNoteID,
		"summaryText": noteBody,
	})
}
