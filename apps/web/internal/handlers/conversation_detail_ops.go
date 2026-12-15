package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"html"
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
	if !isFirstCome && prevStaffID != "" && prevStaffID != "ACRIO" && prevStaffID != ac.User.ID && !auth.HasPermission(ac.User.Role, "inbox:assign_chats", ac.User.Status) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "Only Supervisors and Admins can reassign another teammate's active chat.",
		})
		return
	}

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
	isOwner := ac.Conv.AssignedStaffID != nil && *ac.Conv.AssignedStaffID == ac.User.ID
	if !isOwner && !auth.HasPermission(ac.User.Role, "inbox:assign_chats", ac.User.Status) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Only the chat owner or supervisors can add collaborators."})
		return
	}
	staffID := strings.TrimSpace(anyToStr(ac.Body["staffId"]))
	staffName := strings.TrimSpace(anyToStr(ac.Body["staffName"]))
	if staffID == "" || staffID == "ACRIO" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Select a valid staff member."})
		return
	}
	var uName, uRole string
	if a.Pool.QueryRow(ctx, `SELECT name, COALESCE(role, 'STAFF') FROM core_auth.users WHERE id = $1 LIMIT 1`, staffID).Scan(&uName, &uRole) == nil && uName != "" {
		if strings.EqualFold(uRole, "DEV") && staffID != ac.User.ID && !auth.CanAssignToDev(ac.User.Role) {
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
				"ok":    false,
				"error": "Only Managers and Superadmins can add Dev accounts.",
			})
			return
		}
		if staffName == "" {
			staffName = strings.TrimSpace(uName)
		}
	} else if staffName == "" {
		staffName = staffID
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
	isOwner := ac.Conv.AssignedStaffID != nil && *ac.Conv.AssignedStaffID == ac.User.ID
	if !isOwner && staffID != ac.User.ID && !auth.HasPermission(ac.User.Role, "inbox:assign_chats", ac.User.Status) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "You do not have permission to remove this collaborator."})
		return
	}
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
	isOwner := ac.Conv.AssignedStaffID != nil && *ac.Conv.AssignedStaffID == ac.User.ID
	if !isOwner && !auth.HasPermission(ac.User.Role, "inbox:assign_chats", ac.User.Status) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Only the chat owner or supervisors can return a chat to ACRIO."})
		return
	}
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

	if a.Pool != nil {
		var lastDir, lastBody, lastMsgType string
		var lastMetaRaw *string
		if a.Pool.QueryRow(ctx, `
			SELECT direction, COALESCE(body, ''), COALESCE(message_type, 'TEXT'), metadata_json
			FROM conversations.messages
			WHERE conversation_id = $1 AND direction IN ('INBOUND', 'OUTBOUND')
			ORDER BY created_at DESC LIMIT 1
		`, ac.ID).Scan(&lastDir, &lastBody, &lastMsgType, &lastMetaRaw) == nil && lastDir == "INBOUND" {
			turnPayload := map[string]any{
				"conversationId":    ac.ID,
				"customerPhone":     ac.Conv.CustomerPhone,
				"inboundText":       lastBody,
				"isNewConversation": false,
			}
			upperMsgType := strings.ToUpper(strings.TrimSpace(lastMsgType))
			if upperMsgType == "IMAGE" || upperMsgType == "DOCUMENT" || upperMsgType == "VIDEO" || upperMsgType == "AUDIO" {
				metaObj := map[string]any{}
				if lastMetaRaw != nil && strings.TrimSpace(*lastMetaRaw) != "" {
					_ = json.Unmarshal([]byte(*lastMetaRaw), &metaObj)
				}
				mediaObj, _ := metaObj["media"].(map[string]any)
				mediaID := firstNonEmptyStr(anyToStr(mediaObj["mediaId"]), anyToStr(mediaObj["media_id"]), anyToStr(metaObj["mediaId"]), anyToStr(metaObj["media_id"]))
				mimeType := firstNonEmptyStr(anyToStr(mediaObj["mimeType"]), anyToStr(mediaObj["mime_type"]), anyToStr(metaObj["mimeType"]), anyToStr(metaObj["mime_type"]))
				fileName := firstNonEmptyStr(anyToStr(mediaObj["filename"]), anyToStr(mediaObj["fileName"]), anyToStr(metaObj["filename"]), anyToStr(metaObj["fileName"]))
				caption := firstNonEmptyStr(anyToStr(mediaObj["caption"]), anyToStr(metaObj["caption"]))
				sha256Hex := firstNonEmptyStr(anyToStr(mediaObj["sha256"]), anyToStr(metaObj["sha256"]))
				isSticker, _ := mediaObj["isSticker"].(bool)
				if !isSticker {
					isSticker, _ = metaObj["isSticker"].(bool)
				}
				attMap := map[string]any{
					"mediaType": upperMsgType,
					"isSticker": isSticker,
				}
				if mediaID != "" {
					attMap["mediaId"] = mediaID
				}
				if mimeType != "" {
					attMap["mimeType"] = mimeType
				}
				if fileName != "" {
					attMap["filename"] = fileName
				}
				if caption != "" {
					attMap["caption"] = caption
				}
				if sha256Hex != "" {
					attMap["sha256"] = sha256Hex
				}
				turnPayload["attachment"] = attMap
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
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func handleConvSmartAssignPG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx) {
	isOwner := ac.Conv.AssignedStaffID != nil && *ac.Conv.AssignedStaffID == ac.User.ID
	if !isOwner && !auth.HasPermission(ac.User.Role, "inbox:assign_chats", ac.User.Status) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "You do not have permission to smart-assign this chat."})
		return
	}
	teamID := firstNonEmptyStr(strings.TrimSpace(anyToStr(ac.Body["teamId"])), "team_sales")
	tier := "P0"
	if t := anyToStr(ac.Body["tier"]); t == "P1" || t == "P2" {
		tier = t
	}
	var teamName string
	_ = a.Pool.QueryRow(ctx, `SELECT name FROM conversations.teams WHERE id = $1 LIMIT 1`, teamID).Scan(&teamName)
	teamName = firstNonEmptyStr(teamName, "Sales Team")

	staffAvail := listActiveNonClientStaffWithAvailabilityPG(ctx, a)
	teamMemberIDs := map[string]bool{}
	if rows, err := a.Pool.Query(ctx, `SELECT staff_id FROM conversations.team_members WHERE team_id = $1`, teamID); err == nil {
		defer rows.Close()
		for rows.Next() {
			var sid string
			if rows.Scan(&sid) == nil && sid != "" {
				teamMemberIDs[sid] = true
			}
		}
	}
	cands := make([]sequentialCandidate, 0, len(staffAvail))
	for _, s := range staffAvail {
		if s.AssignmentsEnabled && s.IsAvailableNow && s.Role != "DEV" && (len(teamMemberIDs) == 0 || teamMemberIDs[s.ID]) {
			cands = append(cands, sequentialCandidate{ID: s.ID, Name: s.Name, Role: s.Role})
		}
	}
	if len(cands) == 0 {
		for _, s := range staffAvail {
			if s.AssignmentsEnabled && s.Role != "DEV" && (len(teamMemberIDs) == 0 || teamMemberIDs[s.ID]) {
				cands = append(cands, sequentialCandidate{ID: s.ID, Name: s.Name, Role: s.Role})
			}
		}
	}
	if len(cands) == 0 && len(teamMemberIDs) > 0 {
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
		    escalation_level = $5,
		    waiting_since = COALESCE(waiting_since, $6)
		WHERE id = $7
	`, pick.Chosen.ID, pick.Chosen.Name, teamID, teamName, tier, ac.NowISO, ac.ID)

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
	isOwner := ac.Conv.AssignedStaffID != nil && *ac.Conv.AssignedStaffID == ac.User.ID
	isUnowned := ac.Conv.AssignedStaffID == nil || *ac.Conv.AssignedStaffID == "" || *ac.Conv.AssignedStaffID == "ACRIO"
	staffID := firstNonEmptyStr(strings.TrimSpace(anyToStr(ac.Body["staffId"])), ac.User.ID)
	if !auth.HasPermission(ac.User.Role, "inbox:assign_chats", ac.User.Status) {
		// Plain STAFF may only assign a chat they own, or claim an unowned/ACRIO chat for themselves
		if !isOwner && !(isUnowned && staffID == ac.User.ID) {
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "You do not have permission to assign this chat."})
			return
		}
	}
	body := ac.Body
	cRow := ac.Conv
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
				HTML:           "<p>" + strings.ReplaceAll(html.EscapeString(txt), "\n", "<br/>") + "</p>",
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
	invalidateOperationalReadCachesPG(a)
	if a.Hub != nil {
		a.Hub.Emit("conversation:updated", map[string]any{"conversationId": ac.ID, "status": "ASSIGNED"})
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func handleConvTogglePinPG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx, pin bool) {
	var pinnedAt *string
	if pin {
		v := ac.NowISO
		pinnedAt = &v
	}
	upsertStaffConvPinPG(ctx, a, ac.User.ID, ac.ID, pinnedAt, ac.NowISO)
	invalidateConversationDetailCachePG(a, ac.ID)
	if a.Hub != nil {
		a.Hub.Emit("conversation:updated", map[string]any{
			"conversationId": ac.ID,
			"pinnedAt":       pinnedAt,
			"actorUserId":    ac.User.ID,
		})
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "pinnedAt": pinnedAt})
}

func handleConvSetUnreadPG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx, unread bool) {
	var updatedCount int64
	if unread {
		updatedCount = upsertStaffConvUnreadPG(ctx, a, ac.User.ID, ac.ID, ac.NowISO)
	} else {
		upsertStaffConvReadPG(ctx, a, ac.User.ID, ac.ID, ac.NowISO)
		updatedCount = 0
	}
	invalidateConversationDetailCachePG(a, ac.ID)
	invalidateDashboardCachePG(a)
	invalidateBadgesCachePG(a)
	if a.Hub != nil {
		a.Hub.Emit("conversation:updated", map[string]any{
			"conversationId": ac.ID,
			"unreadCount":    updatedCount,
			"actorUserId":    ac.User.ID,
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
	hasEmail := 0
	if vRaw, ok := body["email"]; ok && vRaw != nil {
		hasEmail = 1
		v := strings.TrimSpace(anyToStr(vRaw))
		emailArg = &v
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
		    email = CASE WHEN $2 = 1 THEN NULLIF($3, '') ELSE email END,
		    company_name = COALESCE($4, company_name),
		    organization_type = COALESCE($5, organization_type),
		    city = COALESCE($6, city),
		    gst_number = COALESCE($7, gst_number),
		    acrio_segment = COALESCE($8, acrio_segment),
		    notes = COALESCE($9, notes),
		    preferred_staff_id = CASE WHEN $10 = 1 THEN $11 ELSE preferred_staff_id END,
		    preferred_staff_name = CASE WHEN $12 = 1 THEN $13 ELSE preferred_staff_name END,
		    tags_json = CASE WHEN $14 = 1 THEN $15 ELSE tags_json END,
		    last_interaction_at = $16
		WHERE phone = $17
	`, nameArg, hasEmail, emailArg, compArg, orgArg, cityArg, gstArg, segArg, notesArg,
		setPrefStaff, prefStaffID, setPrefName, prefStaffName, hasTags, tagsStr, ac.NowISO, cPhone)

	syncIn := syncedContactInput{
		Phone:              cPhone,
		PreferredStaffID:   prefStaffID,
		LastContactedAt:    ac.NowISO,
	}
	invalidateContactsCachePG(a)
	invalidateConversationDrawerCachePG(a)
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
	if setPrefStaff == 1 && prefStaffID == nil {
		emptyPref := ""
		syncIn.PreferredStaffID = &emptyPref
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
	invalidateConversationDrawerCachePG(a)
	if a.Hub != nil {
		a.Hub.Emit("conversation:updated", map[string]any{"conversationId": ac.ID})
	}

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
				nowQueueISO := time.Now().UTC().Format(pgQueueISOLayout)
				_, _ = a.Pool.Exec(ctx, `
					INSERT INTO queue_jobs.jobs (
						id, queue_name, payload_json, status, attempts, max_attempts, run_after, created_at
					) VALUES ($1, 'acrio:staff_note_answer', $2, 'PENDING', 0, 3, $3, $4)
				`, randomHexID("job_", 5), string(jobPayload), nowQueueISO, nowQueueISO)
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
	if !isWhatsAppServiceWindowOpenGo(ac.Conv.WindowExpiresAt, time.UnixMilli(ac.NowMs).UTC()) {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":           false,
			"windowClosed": true,
			"error":        "24-hour customer service window is closed. Choose an approved WhatsApp template instead.",
		})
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
	formattedOut := formatWhatsAppOutboundTextGo(textToSend)
	var waArg *string
	if sendRes.WaMessageID != "" {
		wID := sendRes.WaMessageID
		waArg = &wID
	}
	outMsgID = upsertOutboundMessagePG(ctx, a, outboundMsgUpsertInput{
		ID:              outMsgID,
		ConversationID:  ac.ID,
		Direction:       "OUTBOUND",
		SenderType:      "STAFF",
		SenderStaffID:   &ac.User.ID,
		SenderName:      ac.User.Name,
		MessageType:     "TEXT",
		BillingCategory: "FREE_CHAT",
		Body:            formattedOut,
		WaMessageID:     waArg,
		DeliveryStatus:  sendRes.DeliveryStatus,
		CreatedAt:       ac.NowISO,
	})

	previewNoteChat := reOpsGSTUpper.ReplaceAllString(formattedOut, " ")
	if len(previewNoteChat) > 140 {
		previewNoteChat = previewNoteChat[:140]
	}
	preserveAssignedStaffUnreadBeforeAnswerPG(ctx, a, ac.ID, ac.User.ID, ac.NowISO)
	_, _ = a.Pool.Exec(ctx, `
		UPDATE conversations.conversations
		SET status = 'ASSIGNED',
		    assigned_staff_id = CASE WHEN assigned_staff_id IS NULL OR assigned_staff_id = 'ACRIO' THEN $1 ELSE assigned_staff_id END,
		    assigned_staff_name = CASE WHEN assigned_staff_id IS NULL OR assigned_staff_id = 'ACRIO' THEN $2 ELSE assigned_staff_name END,
		    assigned_team_id = CASE WHEN assigned_team_id IS NULL THEN 'team_sales' ELSE assigned_team_id END,
		    assigned_team_name = CASE WHEN assigned_team_id IS NULL OR assigned_team_name = 'System (ACRIO)' THEN 'Sales Team' ELSE assigned_team_name END,
		    waiting_since = NULL,
		    unread_count = 0,
		    escalation_level = 'P0',
		    last_message_preview = $3,
		    last_message_at = $4,
		    last_message_direction = 'OUTBOUND',
		    last_message_status = $5
		WHERE id = $6
	`, ac.User.ID, ac.User.Name, previewNoteChat, ac.NowISO, sendRes.DeliveryStatus, ac.ID)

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

	updatedNotes := []map[string]any{{"id": noteMsgID, "metadata": meta}}
	// Settle any pending ACRIO action notes spawned from this accidental-reply note.
	if pRows, pErr := a.Pool.Query(ctx, `
		SELECT id, metadata_json FROM conversations.messages
		WHERE conversation_id = $1 AND message_type = 'INTERNAL_NOTE' AND metadata_json LIKE '%"PENDING_CONFIRMATION"%'
	`, ac.ID); pErr == nil {
		type linkedUpd struct {
			id   string
			meta map[string]any
		}
		var linked []linkedUpd
		for pRows.Next() {
			var pID string
			var pRaw *string
			if pRows.Scan(&pID, &pRaw) == nil && pRaw != nil {
				var pm map[string]any
				if json.Unmarshal([]byte(*pRaw), &pm) == nil {
					if pa, ok := pm["pendingAction"].(map[string]any); ok && anyToStr(pa["sourceNoteId"]) == noteMsgID && anyToStr(pa["status"]) == "PENDING_CONFIRMATION" {
						pa["status"] = "CONFIRMED"
						pa["decidedByStaffName"] = ac.User.Name
						pa["decidedAt"] = ac.NowISO
						pa["sentMessageId"] = outMsgID
						pm["pendingAction"] = pa
						linked = append(linked, linkedUpd{id: pID, meta: pm})
					}
				}
			}
		}
		pRows.Close()
		for _, lu := range linked {
			lBytes, _ := json.Marshal(lu.meta)
			_, _ = a.Pool.Exec(ctx, `UPDATE conversations.messages SET metadata_json = $1 WHERE id = $2`, string(lBytes), lu.id)
			updatedNotes = append(updatedNotes, map[string]any{"id": lu.id, "metadata": lu.meta})
		}
	}

	invalidateOperationalReadCachesPG(a)
	if a.Hub != nil {
		a.Hub.Emit("message:new", map[string]any{
			"conversationId": ac.ID,
			"messageId":      outMsgID,
			"waMessageId":    sendRes.WaMessageID,
			"deliveryStatus": sendRes.DeliveryStatus,
			"senderName":     ac.User.Name,
			"text":           textToSend,
		})
		a.Hub.Emit("conversation:updated", map[string]any{
			"conversationId": ac.ID,
			"updatedNotes":   updatedNotes,
		})
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":             true,
		"messageId":      outMsgID,
		"waMessageId":    sendRes.WaMessageID,
		"deliveryStatus": sendRes.DeliveryStatus,
		"status":         "SENT",
	})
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

	prevRaw := ""
	if metaRaw != nil {
		prevRaw = *metaRaw
	}
	if decision == "CANCEL" {
		pending["status"] = "CANCELLED"
		pending["decidedByStaffName"] = ac.User.Name
		pending["decidedAt"] = ac.NowISO
		meta["pendingAction"] = pending
		mb, _ := json.Marshal(meta)
		tag, _ := a.Pool.Exec(ctx, `UPDATE conversations.messages SET metadata_json = $1 WHERE id = $2 AND conversation_id = $3 AND COALESCE(metadata_json, '') = $4`, string(mb), noteMsgID, ac.ID, prevRaw)
		if tag.RowsAffected() == 0 {
			runtime.WriteJSON(w, http.StatusConflict, map[string]any{"ok": false, "error": "This ACRIO action has already been confirmed or cancelled."})
			return
		}
		if a.Hub != nil {
			a.Hub.Emit("conversation:updated", map[string]any{
				"conversationId": ac.ID,
				"updatedNotes":   []map[string]any{{"id": noteMsgID, "metadata": meta}},
			})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "actionStatus": "CANCELLED"})
		return
	}

	pending["status"] = "CONFIRMING"
	meta["pendingAction"] = pending
	claimBytes, _ := json.Marshal(meta)
	claimTag, claimErr := a.Pool.Exec(ctx, `UPDATE conversations.messages SET metadata_json = $1 WHERE id = $2 AND conversation_id = $3 AND COALESCE(metadata_json, '') = $4`, string(claimBytes), noteMsgID, ac.ID, prevRaw)
	if claimErr != nil || claimTag.RowsAffected() == 0 {
		runtime.WriteJSON(w, http.StatusConflict, map[string]any{"ok": false, "error": "This ACRIO action is already being processed or was completed."})
		return
	}

	selectedID := strings.TrimSpace(anyToStr(ac.Body["selectedOptionId"]))
	msgText := strings.TrimSpace(anyToStr(pending["messageText"]))
	nestedAtt, _ := pending["attachment"].(map[string]any)
	mediaID := ""
	waMediaID := ""
	mediaURL := ""
	mediaType := ""
	fileName := ""
	mimeType := ""
	if nestedAtt != nil {
		mediaID = strings.TrimSpace(anyToStr(nestedAtt["mediaId"]))
		waMediaID = strings.TrimSpace(anyToStr(nestedAtt["waMediaId"]))
		mediaURL = firstNonEmptyStr(strings.TrimSpace(anyToStr(nestedAtt["url"])), strings.TrimSpace(anyToStr(nestedAtt["mediaUrl"])))
		mediaType = strings.ToUpper(strings.TrimSpace(anyToStr(nestedAtt["mediaType"])))
		fileName = strings.TrimSpace(anyToStr(nestedAtt["fileName"]))
		mimeType = strings.TrimSpace(anyToStr(nestedAtt["mimeType"]))
	}
	mediaID = firstNonEmptyStr(mediaID, strings.TrimSpace(anyToStr(pending["mediaId"])))
	waMediaID = firstNonEmptyStr(waMediaID, strings.TrimSpace(anyToStr(pending["waMediaId"])))
	mediaURL = firstNonEmptyStr(mediaURL, strings.TrimSpace(anyToStr(pending["mediaUrl"])))
	mediaType = firstNonEmptyStr(mediaType, strings.ToUpper(strings.TrimSpace(anyToStr(pending["mediaType"]))))
	fileName = firstNonEmptyStr(fileName, strings.TrimSpace(anyToStr(pending["fileName"])))
	mimeType = firstNonEmptyStr(mimeType, strings.TrimSpace(anyToStr(pending["mimeType"])))

	if opts, ok := pending["candidateOptions"].([]any); ok && selectedID != "" {
		for _, item := range opts {
			if om, ok := item.(map[string]any); ok && anyToStr(om["id"]) == selectedID {
				msgText = firstNonEmptyStr(strings.TrimSpace(anyToStr(om["messageText"])), msgText)
				if u := strings.TrimSpace(anyToStr(om["mediaUrl"])); u != "" {
					mediaURL = u
					mediaID = firstNonEmptyStr(strings.TrimSpace(anyToStr(om["mediaId"])), mediaID)
					waMediaID = firstNonEmptyStr(strings.TrimSpace(anyToStr(om["waMediaId"])), waMediaID)
					mediaType = strings.ToUpper(firstNonEmptyStr(anyToStr(om["mediaType"]), mediaType))
					fileName = firstNonEmptyStr(anyToStr(om["fileName"]), fileName)
					mimeType = firstNonEmptyStr(anyToStr(om["mimeType"]), mimeType)
				}
				break
			}
		}
	}

	rawSandboxFlag, _ := ac.Body["forceSandbox"].(bool)
	forceSandbox := rawSandboxFlag && (auth.IsDevRole(ac.User.Role) || (a != nil && a.Cfg != nil && a.Cfg.WhatsAppForceSandbox))
	if !isWhatsAppServiceWindowOpenGo(ac.Conv.WindowExpiresAt, time.UnixMilli(ac.NowMs).UTC()) {
		errTxt := "24-hour customer service window is closed. Choose an approved WhatsApp template instead."
		pending["status"] = "FAILED"
		pending["error"] = errTxt
		meta["pendingAction"] = pending
		mb, _ := json.Marshal(meta)
		_, _ = a.Pool.Exec(ctx, `UPDATE conversations.messages SET metadata_json = $1 WHERE id = $2`, string(mb), noteMsgID)
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":           false,
			"windowClosed": true,
			"error":        errTxt,
		})
		return
	}
	hasAttachment := (mediaURL != "" || waMediaID != "" || mediaID != "") &&
		(mediaType == "IMAGE" || mediaType == "VIDEO" || mediaType == "DOCUMENT" || mediaType == "AUDIO")
	if hasAttachment && !forceSandbox {
		resolvedWaID, canLive := ensureMetaWaMediaIDForLocalPG(ctx, a, waMediaID, mediaID, mediaURL, mimeType, fileName)
		if !canLive {
			errTxt := "Could not upload this file to WhatsApp. Please re-upload or choose an approved file and try again."
			pending["status"] = "FAILED"
			pending["error"] = errTxt
			meta["pendingAction"] = pending
			mb, _ := json.Marshal(meta)
			_, _ = a.Pool.Exec(ctx, `UPDATE conversations.messages SET metadata_json = $1 WHERE id = $2`, string(mb), noteMsgID)
			runtime.WriteJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": errTxt})
			return
		}
		if resolvedWaID != "" {
			waMediaID = resolvedWaID
		}
	} else if !hasAttachment {
		mediaURL = ""
		mediaType = ""
	}

	replyToWaID := anyToStr(pending["replyToWaMessageId"])
	sendBody := formatWhatsAppOutboundTextGo(msgText)
	if !hasAttachment && sendBody == "" {
		sendBody = "Shared update"
	}
	sendRes := sendWhatsAppCloudMessagePG(ctx, a, sendWhatsAppCloudMessageInput{
		ToPhone:        ac.Conv.CustomerPhone,
		BodyText:       sendBody,
		MediaType:      mediaType,
		MediaID:        waMediaID,
		MediaURL:       mediaURL,
		FileName:       fileName,
		MimeType:       mimeType,
		ReplyToWaMsgID: replyToWaID,
		ForceSandbox:   forceSandbox,
	})
	if !sendRes.Ok {
		pending["status"] = "FAILED"
		pending["error"] = firstNonEmptyStr(sendRes.Error, "Action failed.")
		meta["pendingAction"] = pending
		mb, _ := json.Marshal(meta)
		_, _ = a.Pool.Exec(ctx, `UPDATE conversations.messages SET metadata_json = $1 WHERE id = $2`, string(mb), noteMsgID)
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": firstNonEmptyStr(sendRes.Error, "Action failed.")})
		return
	}

	effectiveMediaType := mediaType
	if sendRes.UsedDocumentFallback && hasAttachment {
		effectiveMediaType = "DOCUMENT"
	}
	outMsgID := randomHexID("msg_", 4)
	outMsgType := "TEXT"
	if hasAttachment {
		outMsgType = effectiveMediaType
	}
	outBody := firstNonEmptyStr(formatWhatsAppOutboundTextGo(msgText), func() string {
		if fileName != "" {
			return "[Document] " + fileName
		}
		return "[" + outMsgType + "]"
	}())
	outMeta := map[string]any{}
	if hasAttachment {
		outMeta["mediaType"] = effectiveMediaType
		if mediaURL != "" {
			outMeta["mediaUrl"] = mediaURL
			if effectiveMediaType == "IMAGE" {
				outMeta["imageUrl"] = mediaURL
			}
		}
		if mediaID != "" {
			outMeta["mediaId"] = mediaID
		}
		if waMediaID != "" {
			outMeta["waMediaId"] = waMediaID
		}
		if fileName != "" {
			outMeta["fileName"] = fileName
			outMeta["filename"] = fileName
		}
		if mimeType != "" {
			outMeta["mimeType"] = mimeType
		}
		outMeta["media"] = map[string]any{
			"mediaId":     firstNonEmptyStr(mediaID, waMediaID),
			"waMediaId":   waMediaID,
			"mimeType":    mimeType,
			"filename":    fileName,
			"caption":     msgText,
			"downloadUrl": mediaURL,
		}
	}
	var outMetaArg *string
	if len(outMeta) > 0 {
		ob, _ := json.Marshal(outMeta)
		s := string(ob)
		outMetaArg = &s
	}

	var waArg *string
	if sendRes.WaMessageID != "" {
		wID := sendRes.WaMessageID
		waArg = &wID
	}
	outMsgID = upsertOutboundMessagePG(ctx, a, outboundMsgUpsertInput{
		ID:              outMsgID,
		ConversationID:  ac.ID,
		Direction:       "OUTBOUND",
		SenderType:      "STAFF",
		SenderStaffID:   &ac.User.ID,
		SenderName:      ac.User.Name,
		MessageType:     outMsgType,
		BillingCategory: "FREE_CHAT",
		Body:            outBody,
		MetadataJSON:    outMetaArg,
		WaMessageID:     waArg,
		DeliveryStatus:  sendRes.DeliveryStatus,
		CreatedAt:       ac.NowISO,
	})

	previewConfirmed := reOpsGSTUpper.ReplaceAllString(outBody, " ")
	if len(previewConfirmed) > 140 {
		previewConfirmed = previewConfirmed[:140]
	}
	preserveAssignedStaffUnreadBeforeAnswerPG(ctx, a, ac.ID, ac.User.ID, ac.NowISO)
	_, _ = a.Pool.Exec(ctx, `
		UPDATE conversations.conversations
		SET status = 'ASSIGNED',
		    assigned_staff_id = CASE WHEN assigned_staff_id IS NULL OR assigned_staff_id = 'ACRIO' THEN $1 ELSE assigned_staff_id END,
		    assigned_staff_name = CASE WHEN assigned_staff_id IS NULL OR assigned_staff_id = 'ACRIO' THEN $2 ELSE assigned_staff_name END,
		    assigned_team_id = CASE WHEN assigned_team_id IS NULL THEN 'team_sales' ELSE assigned_team_id END,
		    assigned_team_name = CASE WHEN assigned_team_id IS NULL OR assigned_team_name = 'System (ACRIO)' THEN 'Sales Team' ELSE assigned_team_name END,
		    waiting_since = NULL,
		    unread_count = 0,
		    escalation_level = 'P0',
		    last_message_preview = $3,
		    last_message_at = $4,
		    last_message_direction = 'OUTBOUND',
		    last_message_status = $5
		WHERE id = $6
	`, ac.User.ID, ac.User.Name, previewConfirmed, ac.NowISO, sendRes.DeliveryStatus, ac.ID)

	pending["status"] = "CONFIRMED"
	delete(pending, "error")
	pending["decidedByStaffName"] = ac.User.Name
	pending["decidedAt"] = ac.NowISO
	pending["sentMessageId"] = outMsgID
	meta["pendingAction"] = pending
	mb, _ := json.Marshal(meta)
	_, _ = a.Pool.Exec(ctx, `UPDATE conversations.messages SET metadata_json = $1 WHERE id = $2`, string(mb), noteMsgID)

	updatedNotes := []map[string]any{{"id": noteMsgID, "metadata": meta}}
	if srcNoteID := strings.TrimSpace(anyToStr(pending["sourceNoteId"])); srcNoteID != "" {
		var srcRaw *string
		if a.Pool.QueryRow(ctx, `SELECT metadata_json FROM conversations.messages WHERE id = $1 AND conversation_id = $2 LIMIT 1`, srcNoteID, ac.ID).Scan(&srcRaw) == nil && srcRaw != nil {
			srcMeta := map[string]any{}
			if json.Unmarshal([]byte(*srcRaw), &srcMeta) == nil {
				acc, _ := srcMeta["accidentalCustomerReply"].(map[string]any)
				if acc == nil {
					acc = map[string]any{"detected": true}
				}
				acc["status"] = "CONFIRMED"
				acc["sentMessageId"] = outMsgID
				acc["sentByStaffName"] = ac.User.Name
				acc["sentAt"] = ac.NowISO
				srcMeta["accidentalCustomerReply"] = acc
				sb, _ := json.Marshal(srcMeta)
				_, _ = a.Pool.Exec(ctx, `UPDATE conversations.messages SET metadata_json = $1 WHERE id = $2`, string(sb), srcNoteID)
				updatedNotes = append(updatedNotes, map[string]any{"id": srcNoteID, "metadata": srcMeta})
			}
		}
	}

	invalidateOperationalReadCachesPG(a)
	if a.Hub != nil {
		a.Hub.Emit("message:new", map[string]any{
			"conversationId": ac.ID,
			"messageId":      outMsgID,
			"waMessageId":    sendRes.WaMessageID,
			"deliveryStatus": sendRes.DeliveryStatus,
			"senderName":     ac.User.Name,
			"text":           outBody,
		})
		a.Hub.Emit("conversation:updated", map[string]any{
			"conversationId": ac.ID,
			"updatedNotes":   updatedNotes,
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
		slug := makeDocSlug(firstNonEmptyStr(anyToStr(body["slug"]), title), "company-document")
		mt := strings.ToUpper(firstNonEmptyStr(anyToStr(body["mediaType"]), "DOCUMENT"))
		var savedID string
		if insErr := a.Pool.QueryRow(ctx, `
			INSERT INTO conversations.company_documents (
				id, slug, title, category, doc_number, media_id, wa_media_id, media_url,
				media_type, file_name, mime_type, keywords, is_enabled, uploaded_by, created_at, updated_at
			) VALUES ($1, $2, $3, 'COMPLIANCE', $4, $5, $6, $7, $8, $9, $10, $11, 1, $12, $13, $14)
			ON CONFLICT (slug) DO UPDATE SET
				title = excluded.title,
				doc_number = excluded.doc_number,
				media_id = excluded.media_id,
				wa_media_id = excluded.wa_media_id,
				media_url = excluded.media_url,
				media_type = excluded.media_type,
				file_name = excluded.file_name,
				mime_type = excluded.mime_type,
				keywords = excluded.keywords,
				updated_at = excluded.updated_at
			RETURNING id
		`, newID, slug, title, anyToStr(body["docNumber"]), anyToStr(body["mediaId"]), anyToStr(body["waMediaId"]),
			mURL, mt, anyToStr(body["fileName"]), firstNonEmptyStr(anyToStr(body["mimeType"]), "application/pdf"),
			anyToStr(body["keywords"]), ac.User.Name, ac.NowISO, ac.NowISO).Scan(&savedID); insErr != nil || savedID == "" {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to save company document."})
			return
		}
		matched = &companyDocumentRecord{
			ID:        savedID,
			Slug:      slug,
			Title:     title,
			Category:  "COMPLIANCE",
			DocNumber: anyToStr(body["docNumber"]),
			MediaID:   anyToStr(body["mediaId"]),
			WaMediaID: anyToStr(body["waMediaId"]),
			MediaURL:  mURL,
			MediaType: mt,
			FileName:  anyToStr(body["fileName"]),
			MimeType:  firstNonEmptyStr(anyToStr(body["mimeType"]), "application/pdf"),
		}
		invalidateMediaLibraryCache()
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
	custLabel := firstNonEmptyStr(ac.Conv.CustomerName, "Customer")
	defaultMsg := fmt.Sprintf("Please find attached our *%s* for your reference. Let us know if you need anything else.", matched.Title)
	if missing, ok := meta["missingCompanyDoc"].(map[string]any); ok && missing != nil {
		if dm := strings.TrimSpace(anyToStr(missing["defaultMessageText"])); dm != "" {
			defaultMsg = dm
		}
		missing["status"] = "RESOLVED"
		missing["uploadedDocId"] = matched.ID
		meta["missingCompanyDoc"] = missing
	}
	delete(meta, "suggestedReply")

	pending := map[string]any{
		"id":              randomHexID("pact_doc_", 4),
		"status":          "PENDING_CONFIRMATION",
		"type":            "send_customer_reply",
		"title":           fmt.Sprintf("Share %s with %s", matched.Title, custLabel),
		"messageText":     defaultMsg,
		"companyDocId":    matched.ID,
		"companyDocTitle": matched.Title,
		"docNumber":       matched.DocNumber,
		"attachment": map[string]any{
			"mediaId":   matched.MediaID,
			"waMediaId": matched.WaMediaID,
			"mediaType": matched.MediaType,
			"url":       matched.MediaURL,
			"fileName":  matched.FileName,
			"mimeType":  matched.MimeType,
		},
		"mediaUrl":             matched.MediaURL,
		"mediaType":            matched.MediaType,
		"fileName":             matched.FileName,
		"mimeType":             matched.MimeType,
		"requestedByStaffId":   ac.User.ID,
		"requestedByStaffName": ac.User.Name,
		"createdAt":            ac.NowISO,
	}
	meta["pendingAction"] = pending
	mb, _ := json.Marshal(meta)
	updatedBody := fmt.Sprintf("@%s Saved *%s* (`%s`) to Company Documents.\n\nReady to share it with *%s* on WhatsApp. Click *Confirm & Share with Client* below (or reply *@ACRIO confirm*).", ac.User.Name, matched.Title, firstNonEmptyStr(matched.FileName, matched.Title), custLabel)
	_, _ = a.Pool.Exec(ctx, `UPDATE conversations.messages SET body = $1, metadata_json = $2 WHERE id = $3`, updatedBody, string(mb), noteMsgID)

	invalidateOperationalReadCachesPG(a)
	if a.Hub != nil {
		a.Hub.Emit("conversation:updated", map[string]any{
			"conversationId": ac.ID,
			"updatedNotes": []map[string]any{{
				"id":       noteMsgID,
				"metadata": meta,
				"body":     updatedBody,
			}},
		})
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"document":      matched,
		"pendingAction": pending,
	})
}

func handleConvGenerateSummaryPG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx) {
	rows, err := a.Pool.Query(ctx, `
		SELECT direction, sender_name, message_type, body, created_at
		FROM (
			SELECT direction, COALESCE(sender_name, '') AS sender_name,
			       COALESCE(message_type, 'TEXT') AS message_type,
			       COALESCE(body, '') AS body, created_at
			FROM conversations.messages
			WHERE conversation_id = $1
			ORDER BY created_at DESC
			LIMIT 60
		) recent
		ORDER BY created_at ASC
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
