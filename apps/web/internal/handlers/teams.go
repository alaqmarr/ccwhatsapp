package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"golang.org/x/sync/errgroup"

	"ccwhatsapp-web/internal/runtime"
)

func canManageTeamsRole(role string) bool {
	switch role {
	case "DEV", "SUPERADMIN", "ADMIN", "MANAGER":
		return true
	}
	return false
}

func HandleTeamsGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user, ok := requirePermission(a, w, r, "inbox:view")
	if !ok {
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{
			"ok":    false,
			"error": "Database unavailable.",
		})
		return
	}

	canManage := canManageTeamsRole(user.Role)
	canManageSmtp := user.Role == "DEV" || user.Role == "SUPERADMIN"
	manageFlag := "0"
	if canManage {
		manageFlag = "1"
	}
	smtpFlag := "0"
	if canManageSmtp {
		smtpFlag = "1"
	}
	cacheKey := "teams:" + poolCacheKeyPrefix(a) + manageFlag + ":" + smtpFlag

	_ = getOrComputeJSONCache(r.Context(), w, cacheKey, 10*time.Second, func(ctx context.Context) (any, error) {
		escKey := poolCacheKeyPrefix(a) + "esc"
		if lastRun, ok := escalationThrottleCache.Get(escKey); !ok || time.Since(lastRun) >= 30*time.Second {
			escalationThrottleCache.Set(escKey, time.Now(), 30*time.Second)
			_ = checkAndEscalateWaitingChatsPG(ctx, a)
		}

		type rawTeam struct {
			id                string
			name              string
			description       string
			brandScope        string
			routingKeywords   string
			priorityRank      int64
			p0WaitMinutes     int64
			p1WaitMinutes     int64
			autoAssignEnabled bool
		}
		type rawMember struct {
			ID                 string `json:"id"`
			TeamID             string `json:"teamId"`
			StaffID            string `json:"staffId"`
			StaffName          string `json:"staffName"`
			StaffEmail         string `json:"staffEmail"`
			Tier               string `json:"tier"`
			MaxActiveChats     int64  `json:"maxActiveChats"`
			IsAvailable        bool   `json:"isAvailable"`
			EmailAlertsEnabled bool   `json:"emailAlertsEnabled"`
			ActiveOpenChats    int64  `json:"activeOpenChats"`
		}
		type rawStaff struct {
			ID              string `json:"id"`
			Name            string `json:"name"`
			Email           string `json:"email"`
			WhatsappNumber  string `json:"whatsappNumber"`
			Role            string `json:"role"`
			Department      string `json:"department"`
			ActiveOpenChats int64  `json:"activeOpenChats"`
		}

		var (
			teamsRaw    []rawTeam
			membersRaw  []rawMember
			staffRaw    []rawStaff
			loadMap     = make(map[string]int64)
			waitingMap  = make(map[string]int64)
			smtpSummary any
			emailLogs   = []emailDispatchLogDTO{}
			ecoHealth   ecosystemBridgeHealthDTO
			syncInfo    map[string]any
		)

		g, gCtx := errgroup.WithContext(ctx)

	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT id, COALESCE(name, ''), COALESCE(description, ''), COALESCE(brand_scope, 'ALL'),
			       COALESCE(routing_keywords, ''), COALESCE(priority_rank, 10),
			       COALESCE(p0_wait_minutes, 5), COALESCE(p1_wait_minutes, 12),
			       COALESCE(auto_assign_enabled, 1)
			FROM conversations.teams
			ORDER BY COALESCE(priority_rank, 10) ASC, created_at ASC
		`)
		if err != nil {
			return nil
		}
		defer rows.Close()
		for rows.Next() {
			var t rawTeam
			var autoInt int64
			if rows.Scan(&t.id, &t.name, &t.description, &t.brandScope, &t.routingKeywords,
				&t.priorityRank, &t.p0WaitMinutes, &t.p1WaitMinutes, &autoInt) == nil {
				t.autoAssignEnabled = autoInt == 1
				teamsRaw = append(teamsRaw, t)
			}
		}
		return nil
	})

	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT id, team_id, staff_id, COALESCE(staff_name, ''), COALESCE(staff_email, ''),
			       COALESCE(tier, 'P0'), COALESCE(max_active_chats, 15),
			       COALESCE(is_available, 1), COALESCE(email_alerts_enabled, 1)
			FROM conversations.team_members
			ORDER BY CASE tier WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 ELSE 2 END, staff_name ASC
		`)
		if err != nil {
			return nil
		}
		defer rows.Close()
		for rows.Next() {
			var m rawMember
			var availInt, alertsInt int64
			if rows.Scan(&m.ID, &m.TeamID, &m.StaffID, &m.StaffName, &m.StaffEmail,
				&m.Tier, &m.MaxActiveChats, &availInt, &alertsInt) == nil {
				m.IsAvailable = availInt == 1
				m.EmailAlertsEnabled = alertsInt == 1
				membersRaw = append(membersRaw, m)
			}
		}
		return nil
	})

	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT id, name, email, COALESCE(whatsapp_number, ''), role, COALESCE(department, '')
			FROM core_auth.users
			WHERE status = 'ACTIVE' AND role NOT IN ('CLIENT', 'DEV')
			ORDER BY name ASC
		`)
		if err != nil {
			return nil
		}
		defer rows.Close()
		for rows.Next() {
			var s rawStaff
			if rows.Scan(&s.ID, &s.Name, &s.Email, &s.WhatsappNumber, &s.Role, &s.Department) == nil {
				staffRaw = append(staffRaw, s)
			}
		}
		return nil
	})

	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT assigned_staff_id, COUNT(*)
			FROM conversations.conversations
			WHERE status != 'RESOLVED' AND assigned_staff_id IS NOT NULL
			GROUP BY assigned_staff_id
		`)
		if err != nil {
			return nil
		}
		defer rows.Close()
		for rows.Next() {
			var sid string
			var cnt int64
			if rows.Scan(&sid, &cnt) == nil {
				loadMap[sid] = cnt
			}
		}
		return nil
	})

	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT assigned_team_id, COUNT(*)
			FROM conversations.conversations
			WHERE status != 'RESOLVED' AND waiting_since IS NOT NULL
			GROUP BY assigned_team_id
		`)
		if err != nil {
			return nil
		}
		defer rows.Close()
		for rows.Next() {
			var tid *string
			var cnt int64
			if rows.Scan(&tid, &cnt) == nil && tid != nil && *tid != "" {
				waitingMap[*tid] = cnt
			}
		}
		return nil
	})

	if canManage {
		g.Go(func() error {
			smtpSummary = getSmtpConfigSummaryPG(gCtx, a)
			return nil
		})
		g.Go(func() error {
			emailLogs = listRecentEmailDispatchLogsPG(gCtx, a, 25)
			return nil
		})
	}

	g.Go(func() error {
		ecoHealth = checkEcosystemBridgesHealthGo(gCtx, a)
		return nil
	})

	g.Go(func() error {
		snap := getCachedEcosystemCatalogGo(gCtx, a)
		machinesCnt := 0
		consumablesCnt := 0
		for _, it := range snap.ClassicEdgeItems {
			if it.ItemType == "MACHINE" {
				machinesCnt++
			} else if it.ItemType == "CONSUMABLE" {
				consumablesCnt++
			}
		}
		aiKey, aiSource := resolveSharedAnthropicAPIKeyPG(gCtx, a, "CLIENT")
		maskedKey := ""
		safeAiSource := ""
		if canManageSmtp {
			safeAiSource = aiSource
			if len(aiKey) > 14 {
				maskedKey = aiKey[:10] + "..." + aiKey[len(aiKey)-4:]
			} else if aiKey != "" {
				maskedKey = "***"
			}
		}
		syncInfo = map[string]any{
			"classicConceptsCount":        len(snap.ClassicConceptsProducts),
			"classicEdgeMachinesCount":    machinesCnt,
			"classicEdgeConsumablesCount": consumablesCnt,
			"lastSyncedAt":                snap.LastSyncedAt,
			"aiConnected":                 aiKey != "",
			"aiKeySource":                 safeAiSource,
			"aiMaskedKey":                 maskedKey,
		}
		return nil
	})

	_ = g.Wait()

	for i := range membersRaw {
		membersRaw[i].ActiveOpenChats = loadMap[membersRaw[i].StaffID]
	}
	for i := range staffRaw {
		staffRaw[i].ActiveOpenChats = loadMap[staffRaw[i].ID]
	}

	teamsOut := make([]map[string]any, 0, len(teamsRaw))
	for _, t := range teamsRaw {
		teamMembers := make([]rawMember, 0)
		for _, m := range membersRaw {
			if m.TeamID == t.id {
				teamMembers = append(teamMembers, m)
			}
		}
		teamsOut = append(teamsOut, map[string]any{
			"id":                t.id,
			"name":              t.name,
			"description":       t.description,
			"brandScope":        t.brandScope,
			"routingKeywords":   t.routingKeywords,
			"priorityRank":      t.priorityRank,
			"p0WaitMinutes":     t.p0WaitMinutes,
			"p1WaitMinutes":     t.p1WaitMinutes,
			"autoAssignEnabled": t.autoAssignEnabled,
			"waitingChatsCount": waitingMap[t.id],
			"members":           teamMembers,
		})
	}
	if staffRaw == nil {
		staffRaw = []rawStaff{}
	}

		canManageSmtp := user.Role == "DEV" || user.Role == "SUPERADMIN"
		return map[string]any{
			"ok":              true,
			"teams":           teamsOut,
			"activeStaff":     staffRaw,
			"canManage":       canManage,
			"canManageSmtp":   canManageSmtp,
			"smtpSummary":     smtpSummary,
			"emailLogs":       emailLogs,
			"ecosystemHealth": ecoHealth,
			"syncInfo":        syncInfo,
		}, nil
	})
}

func HandleTeamsPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user, ok := requireActiveUser(a, w, r)
	if !ok {
		return
	}
	if !canManageTeamsRole(user.Role) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "Manager or Admin access required to manage teams.",
		})
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Database unavailable."})
		return
	}

	raw, _ := runtime.ReadLimitedBody(r, 128*1024)
	var body map[string]any
	_ = json.Unmarshal(raw, &body)
	if body == nil {
		body = map[string]any{}
	}

	action := strings.TrimSpace(anyToStr(body["action"]))
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)

	switch action {
	case "create_team":
		name := strings.TrimSpace(anyToStr(body["name"]))
		if name == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Please enter a team name."})
			return
		}
		id := randomHexID("team_", 4)
		prio := anyToInt64Default(body["priorityRank"], 5)
		if prio < 1 {
			prio = 1
		}
		p0 := anyToInt64Default(body["p0WaitMinutes"], 5)
		if p0 < 1 {
			p0 = 1
		}
		p1 := anyToInt64Default(body["p1WaitMinutes"], 12)
		if p1 < 2 {
			p1 = 2
		}
		autoVal := int64(1)
		if b, ok := body["autoAssignEnabled"].(bool); ok && !b {
			autoVal = 0
		}
		_, err := a.Pool.Exec(r.Context(), `
			INSERT INTO conversations.teams (
				id, name, description, brand_scope, routing_keywords, priority_rank,
				p0_wait_minutes, p1_wait_minutes, auto_assign_enabled, created_at
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
		`, id, name, strings.TrimSpace(anyToStr(body["description"])), firstNonEmptyStr(anyToStr(body["brandScope"]), "ALL"),
			strings.TrimSpace(anyToStr(body["routingKeywords"])), prio, p0, p1, autoVal, nowISO)
		if err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Could not create team."})
			return
		}
		invalidateTeamsSimpleCachePG(a)
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "teamId": id})

	case "update_team":
		teamID := strings.TrimSpace(anyToStr(body["teamId"]))
		if teamID == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Missing team ID."})
			return
		}
		var nameArg, descArg, brandArg, kwArg *string
		var prioArg, p0Arg, p1Arg, autoArg *int64
		if v, exists := body["name"]; exists && v != nil {
			s := strings.TrimSpace(anyToStr(v))
			nameArg = &s
		}
		if v, exists := body["description"]; exists && v != nil {
			s := strings.TrimSpace(anyToStr(v))
			descArg = &s
		}
		if v, exists := body["brandScope"]; exists && v != nil {
			s := strings.TrimSpace(anyToStr(v))
			brandArg = &s
		}
		if v, exists := body["routingKeywords"]; exists && v != nil {
			s := strings.TrimSpace(anyToStr(v))
			kwArg = &s
		}
		if v, exists := body["priorityRank"]; exists && v != nil {
			n := anyToInt64Default(v, 5)
			if n < 1 {
				n = 1
			}
			prioArg = &n
		}
		if v, exists := body["p0WaitMinutes"]; exists && v != nil {
			n := anyToInt64Default(v, 5)
			if n < 1 {
				n = 1
			}
			p0Arg = &n
		}
		if v, exists := body["p1WaitMinutes"]; exists && v != nil {
			n := anyToInt64Default(v, 12)
			if n < 2 {
				n = 2
			}
			p1Arg = &n
		}
		if v, exists := body["autoAssignEnabled"]; exists && v != nil {
			n := int64(0)
			if truthyAny(v) {
				n = 1
			}
			autoArg = &n
		}
		_, _ = a.Pool.Exec(r.Context(), `
			UPDATE conversations.teams
			SET name = COALESCE($1, name),
			    description = COALESCE($2, description),
			    brand_scope = COALESCE($3, brand_scope),
			    routing_keywords = COALESCE($4, routing_keywords),
			    priority_rank = COALESCE($5, priority_rank),
			    p0_wait_minutes = COALESCE($6, p0_wait_minutes),
			    p1_wait_minutes = COALESCE($7, p1_wait_minutes),
			    auto_assign_enabled = COALESCE($8, auto_assign_enabled)
			WHERE id = $9
		`, nameArg, descArg, brandArg, kwArg, prioArg, p0Arg, p1Arg, autoArg, teamID)
		invalidateTeamsSimpleCachePG(a)
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})

	case "delete_team":
		teamID := strings.TrimSpace(anyToStr(body["teamId"]))
		tx, err := a.Pool.Begin(r.Context())
		if err == nil {
			_, _ = tx.Exec(r.Context(), `DELETE FROM conversations.team_members WHERE team_id = $1`, teamID)
			_, _ = tx.Exec(r.Context(), `DELETE FROM conversations.teams WHERE id = $1`, teamID)
			_ = tx.Commit(r.Context())
		}
		invalidateTeamsSimpleCachePG(a)
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})

	case "add_member", "add_members_bulk":
		teamID := strings.TrimSpace(anyToStr(body["teamId"]))
		seen := make(map[string]bool)
		uniqueIDs := make([]string, 0)
		if arr, ok := body["staffIds"].([]any); ok {
			for _, x := range arr {
				s := strings.TrimSpace(anyToStr(x))
				if s != "" && !seen[s] {
					seen[s] = true
					uniqueIDs = append(uniqueIDs, s)
				}
			}
		} else if sid := strings.TrimSpace(anyToStr(body["staffId"])); sid != "" {
			uniqueIDs = append(uniqueIDs, sid)
		}

		tier := "P0"
		if tStr := strings.TrimSpace(anyToStr(body["tier"])); tStr == "P1" || tStr == "P2" {
			tier = tStr
		}
		maxCap := anyToInt64Default(body["maxActiveChats"], 15)
		if maxCap < 1 {
			maxCap = 1
		}
		if teamID == "" || len(uniqueIDs) == 0 {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "Select a valid team and at least one staff member.",
			})
			return
		}

		rows, err := a.Pool.Query(r.Context(), `
			SELECT id, name, COALESCE(email, ''), role
			FROM core_auth.users
			WHERE id = ANY($1)
		`, uniqueIDs)
		if err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Database lookup failed."})
			return
		}
		type staffInfo struct {
			id, name, email string
		}
		validRows := make([]staffInfo, 0)
		for rows.Next() {
			var id, name, email, role string
			if rows.Scan(&id, &name, &email, &role) == nil && role != "DEV" {
				validRows = append(validRows, staffInfo{id: id, name: name, email: email})
			}
		}
		rows.Close()

		if len(validRows) == 0 {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "Dev accounts cannot be placed in automated round-robin pools. Please select active staff, admin, or manager accounts.",
			})
			return
		}

		for _, s := range validRows {
			_, _ = a.Pool.Exec(r.Context(), `DELETE FROM conversations.team_members WHERE team_id = $1 AND staff_id = $2`, teamID, s.id)
			_, _ = a.Pool.Exec(r.Context(), `
				INSERT INTO conversations.team_members (
					id, team_id, staff_id, staff_name, staff_email, tier, max_active_chats, is_available, email_alerts_enabled, created_at
				) VALUES ($1, $2, $3, $4, $5, $6, $7, 1, 1, $8)
			`, randomHexID("tm_", 4), teamID, s.id, s.name, s.email, tier, maxCap, nowISO)
		}
		invalidateTeamsCachePG(a)
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "addedCount": len(validRows)})

	case "toggle_member_availability":
		val := int64(0)
		if truthyAny(body["isAvailable"]) {
			val = 1
		}
		_, _ = a.Pool.Exec(r.Context(), `UPDATE conversations.team_members SET is_available = $1 WHERE id = $2`, val, strings.TrimSpace(anyToStr(body["memberId"])))
		invalidateTeamsCachePG(a)
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})

	case "toggle_member_email_alerts":
		val := int64(0)
		if truthyAny(body["emailAlertsEnabled"]) {
			val = 1
		}
		_, _ = a.Pool.Exec(r.Context(), `UPDATE conversations.team_members SET email_alerts_enabled = $1 WHERE id = $2`, val, strings.TrimSpace(anyToStr(body["memberId"])))
		invalidateTeamsCachePG(a)
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})

	case "update_member_capacity":
		memberID := strings.TrimSpace(anyToStr(body["memberId"]))
		maxCap := anyToInt64Default(body["maxActiveChats"], 15)
		if maxCap < 1 {
			maxCap = 1
		}
		if maxCap > 100 {
			maxCap = 100
		}
		tier := strings.TrimSpace(anyToStr(body["tier"]))
		if tier == "P0" || tier == "P1" || tier == "P2" {
			_, _ = a.Pool.Exec(r.Context(), `UPDATE conversations.team_members SET max_active_chats = $1, tier = $2 WHERE id = $3`, maxCap, tier, memberID)
		} else {
			_, _ = a.Pool.Exec(r.Context(), `UPDATE conversations.team_members SET max_active_chats = $1 WHERE id = $2`, maxCap, memberID)
		}
		invalidateTeamsCachePG(a)
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})

	case "remove_member":
		_, _ = a.Pool.Exec(r.Context(), `DELETE FROM conversations.team_members WHERE id = $1`, strings.TrimSpace(anyToStr(body["memberId"])))
		invalidateTeamsCachePG(a)
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})

	case "run_escalation_now":
		escalated := checkAndEscalateWaitingChatsPG(r.Context(), a)
		invalidateTeamsCachePG(a)
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "escalated": escalated})

	case "save_smtp_config":
		if user.Role != "DEV" && user.Role != "SUPERADMIN" {
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
				"ok":    false,
				"error": "Only Superadmin or Dev can modify SMTP server credentials.",
			})
			return
		}
		host := strings.TrimSpace(anyToStr(body["host"]))
		smtpUser := strings.TrimSpace(anyToStr(body["user"]))
		if host == "" || smtpUser == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "SMTP Host and Username are required.",
			})
			return
		}
		port := int(anyToInt64Default(body["port"], 587))
		_ = saveSmtpConfigPG(r.Context(), a, host, port, smtpUser, anyToStr(body["pass"]), anyToStr(body["from"]))
		invalidateTeamsCachePG(a)
		summary := getSmtpConfigSummaryPG(r.Context(), a)
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":          true,
			"smtpSummary": summary,
			"message":     "SMTP dispatch credentials saved.",
		})

	case "send_test_email":
		targetEmail := firstNonEmptyStr(anyToStr(body["toEmail"]), user.Email)
		res := dispatchSystemEmailPG(r.Context(), a, systemEmailInput{
			To:            targetEmail,
			RecipientName: user.Name,
			Subject:       "[Test Dispatch] Classic Concepts WhatsApp Assignment Mailer",
			Text:          fmt.Sprintf("Hello %s,\n\nThis is a live test email from your Classic Concepts WhatsApp Staff Hub (:3007).\nWhenever a chat is assigned or escalated to a team member, they receive an instant email alert with a 1-click Inbox button.\n", user.Name),
			DispatchType:  "SMTP_TEST",
		})
		status := http.StatusBadRequest
		invalidateTeamsCachePG(a)
		msg := firstNonEmptyStr(res.Error, "Could not send test email.")
		if res.Ok {
			status = http.StatusOK
			msg = fmt.Sprintf("Test email delivered to %s (via %s).", targetEmail, res.Via)
		}
		runtime.WriteJSON(w, status, map[string]any{
			"ok":      res.Ok,
			"via":     res.Via,
			"error":   res.Error,
			"message": msg,
		})

	default:
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Unsupported team action.",
		})
	}
}

func anyToStr(v any) string {
	if v == nil {
		return ""
	}
	switch s := v.(type) {
	case string:
		return s
	case *string:
		if s == nil {
			return ""
		}
		return *s
	default:
		return strings.TrimSpace(fmt.Sprintf("%v", v))
	}
}

func anyToInt64Default(v any, def int64) int64 {
	switch t := v.(type) {
	case float64:
		if t != 0 {
			return int64(t)
		}
	case int:
		if t != 0 {
			return int64(t)
		}
	case int64:
		if t != 0 {
			return t
		}
	case string:
		var parsed int64
		if _, err := fmt.Sscanf(strings.TrimSpace(t), "%d", &parsed); err == nil && parsed != 0 {
			return parsed
		}
	}
	return def
}

func truthyAny(v any) bool {
	switch t := v.(type) {
	case bool:
		return t
	case float64:
		return t != 0
	case int:
		return t != 0
	case string:
		s := strings.ToLower(strings.TrimSpace(t))
		return s == "1" || s == "true" || s == "yes"
	}
	return false
}
