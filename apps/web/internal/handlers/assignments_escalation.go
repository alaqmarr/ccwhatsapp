package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"golang.org/x/sync/errgroup"

	"ccwhatsapp-web/internal/runtime"
)

type sequentialCandidate struct {
	ID   string
	Name string
	Role string
}

type sequentialPickResult struct {
	Chosen   sequentialCandidate
	Position int
	Total    int
}

var (
	seqScopeMuMap   = make(map[string]*sync.Mutex)
	seqScopeMuGuard sync.Mutex
)

func getSeqScopeLock(scope string) *sync.Mutex {
	seqScopeMuGuard.Lock()
	defer seqScopeMuGuard.Unlock()
	m, ok := seqScopeMuMap[scope]
	if !ok {
		m = &sync.Mutex{}
		seqScopeMuMap[scope] = m
	}
	return m
}

func sortStaffAlphabeticallyAtoZGo(candidates []sequentialCandidate) []sequentialCandidate {
	out := make([]sequentialCandidate, len(candidates))
	copy(out, candidates)
	sort.Slice(out, func(i, j int) bool {
		aName := strings.ToLower(strings.TrimSpace(out[i].Name))
		bName := strings.ToLower(strings.TrimSpace(out[j].Name))
		if aName != bName {
			return aName < bName
		}
		return out[i].ID < out[j].ID
	})
	return out
}

func pickNextSequentialStaffAtoZPG(ctx context.Context, a *runtime.App, candidates []sequentialCandidate, scope string) *sequentialPickResult {
	if len(candidates) == 0 || a == nil || a.Pool == nil {
		return nil
	}
	sorted := sortStaffAlphabeticallyAtoZGo(candidates)

	mu := getSeqScopeLock(scope)
	mu.Lock()
	defer mu.Unlock()

	var lastID, lastName string
	_ = a.Pool.QueryRow(ctx, `
		SELECT COALESCE(last_staff_id, ''), COALESCE(last_staff_name, '')
		FROM conversations.assignment_round_robin_cursors
		WHERE scope = $1
		LIMIT 1
	`, scope).Scan(&lastID, &lastName)

	nextIdx := 0
	if lastID != "" {
		foundExact := -1
		for idx, c := range sorted {
			if c.ID == lastID {
				foundExact = idx
				break
			}
		}
		if foundExact >= 0 {
			nextIdx = (foundExact + 1) % len(sorted)
		} else if strings.TrimSpace(lastName) != "" {
			lastLower := strings.ToLower(strings.TrimSpace(lastName))
			for idx, c := range sorted {
				if strings.ToLower(strings.TrimSpace(c.Name)) > lastLower {
					nextIdx = idx
					break
				}
			}
		}
	}

	chosen := sorted[nextIdx]
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)
	_, _ = a.Pool.Exec(ctx, `
		INSERT INTO conversations.assignment_round_robin_cursors (
			scope, last_staff_id, last_staff_name, assigned_count, updated_at
		) VALUES ($1, $2, $3, 1, $4)
		ON CONFLICT (scope) DO UPDATE SET
			last_staff_id = EXCLUDED.last_staff_id,
			last_staff_name = EXCLUDED.last_staff_name,
			assigned_count = conversations.assignment_round_robin_cursors.assigned_count + 1,
			updated_at = EXCLUDED.updated_at
	`, scope, chosen.ID, strings.TrimSpace(chosen.Name), nowISO)

	return &sequentialPickResult{
		Chosen:   chosen,
		Position: nextIdx + 1,
		Total:    len(sorted),
	}
}

type logAssignmentInput struct {
	ConversationID   string
	CustomerPhone    string
	CustomerName     string
	FromStaffID      *string
	FromStaffName    *string
	FromTeamName     *string
	ToStaffID        *string
	ToStaffName      string
	ToTeamID         *string
	ToTeamName       string
	EscalationLevel  string
	AssignmentSource string
	AssignedByName   string
	Reason           string
	AssignedAt       string
}

func patchAssignmentEventMessageMetaPG(ctx context.Context, a *runtime.App, assignmentID string, patch map[string]any) {
	if a == nil || a.Pool == nil || assignmentID == "" {
		return
	}
	var msgID, metaRaw string
	err := a.Pool.QueryRow(ctx, `
		SELECT id, COALESCE(metadata_json, '{}')
		FROM conversations.messages
		WHERE message_type = 'ASSIGNMENT_EVENT'
		  AND metadata_json LIKE $1
		ORDER BY created_at DESC
		LIMIT 1
	`, "%"+assignmentID+"%").Scan(&msgID, &metaRaw)
	if err != nil {
		return
	}
	meta := make(map[string]any)
	_ = json.Unmarshal([]byte(metaRaw), &meta)
	for k, v := range patch {
		meta[k] = v
	}
	merged, _ := json.Marshal(meta)
	_, _ = a.Pool.Exec(ctx, `UPDATE conversations.messages SET metadata_json = $1 WHERE id = $2`, string(merged), msgID)
}

func logConversationAssignmentPG(ctx context.Context, a *runtime.App, in logAssignmentInput) string {
	if a == nil || a.Pool == nil || in.ConversationID == "" {
		return ""
	}
	assignedAt := firstNonEmptyStr(in.AssignedAt, time.Now().UTC().Format(time.RFC3339Nano))
	tier := firstNonEmptyStr(in.EscalationLevel, "P0")

	custPhone := strings.TrimSpace(in.CustomerPhone)
	custName := strings.TrimSpace(in.CustomerName)
	if custPhone == "" || custName == "" {
		var dbPhone, dbName string
		if a.Pool.QueryRow(ctx, `SELECT COALESCE(customer_phone, ''), COALESCE(customer_name, '') FROM conversations.conversations WHERE id = $1 LIMIT 1`, in.ConversationID).Scan(&dbPhone, &dbName) == nil {
			if custPhone == "" {
				custPhone = dbPhone
			}
			if custName == "" {
				custName = dbName
			}
		}
	}

	toStaffVal := ""
	if in.ToStaffID != nil {
		toStaffVal = *in.ToStaffID
	}
	toTeamIDVal := ""
	if in.ToTeamID != nil {
		toTeamIDVal = *in.ToTeamID
	}

	type openAsg struct {
		id              string
		toStaffID       string
		toTeamID        string
		toTeamName      string
		escalationLevel string
		firstResponseAt *string
	}
	openList := make([]openAsg, 0)
	rows, err := a.Pool.Query(ctx, `
		SELECT id, COALESCE(to_staff_id, ''), COALESCE(to_team_id, ''),
		       COALESCE(to_team_name, ''), COALESCE(escalation_level, 'P0'),
		       first_response_at
		FROM conversations.conversation_assignments
		WHERE conversation_id = $1 AND ended_at IS NULL
		ORDER BY assigned_at DESC
	`, in.ConversationID)
	if err == nil {
		for rows.Next() {
			var o openAsg
			if rows.Scan(&o.id, &o.toStaffID, &o.toTeamID, &o.toTeamName, &o.escalationLevel, &o.firstResponseAt) == nil {
				openList = append(openList, o)
			}
		}
		rows.Close()
	}

	if in.AssignmentSource != "REOPEN" {
		for _, prev := range openList {
			if prev.toStaffID == toStaffVal && prev.escalationLevel == tier {
				if toStaffVal == "ACRIO" || prev.toTeamID == toTeamIDVal || prev.toTeamName == in.ToTeamName {
					return prev.id
				}
			}
		}
	}

	for _, prev := range openList {
		prevOutcome := "REASSIGNED"
		if prev.firstResponseAt != nil && strings.TrimSpace(*prev.firstResponseAt) != "" {
			prevOutcome = "RESPONDED"
		} else if in.AssignmentSource == "AUTO_ESCALATION" {
			prevOutcome = "ESCALATED"
		}
		_, _ = a.Pool.Exec(ctx, `
			UPDATE conversations.conversation_assignments
			SET ended_at = $1, outcome = $2
			WHERE id = $3
		`, assignedAt, prevOutcome, prev.id)
		patchAssignmentEventMessageMetaPG(ctx, a, prev.id, map[string]any{
			"endedAt": assignedAt,
			"outcome": prevOutcome,
		})
	}

	assignmentID := randomHexID("asg_", 5)
	reason := strings.TrimSpace(in.Reason)

	_, _ = a.Pool.Exec(ctx, `
		INSERT INTO conversations.conversation_assignments (
			id, conversation_id, customer_phone, customer_name,
			from_staff_id, from_staff_name, from_team_name,
			to_staff_id, to_staff_name, to_team_id, to_team_name,
			escalation_level, assignment_source, assigned_by_name, reason,
			assigned_at, outcome
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, 'ACTIVE')
	`, assignmentID, in.ConversationID, custPhone, custName,
		in.FromStaffID, in.FromStaffName, in.FromTeamName,
		in.ToStaffID, in.ToStaffName, in.ToTeamID, in.ToTeamName,
		tier, in.AssignmentSource, in.AssignedByName, reason, assignedAt)

	summaryBody := ""
	switch {
	case toStaffVal == "ACRIO":
		if in.AssignmentSource == "INITIAL_SYSTEM" {
			summaryBody = "Assigned to System (ACRIO) for automatic handling."
		} else {
			summaryBody = fmt.Sprintf("%s assigned this chat to System (ACRIO).", in.AssignedByName)
		}
	case in.AssignmentSource == "AUTO_ESCALATION":
		summaryBody = fmt.Sprintf("%s Assigned to %s (%s * %s).", reason, in.ToStaffName, in.ToTeamName, tier)
	case in.AssignmentSource == "ACRIO_HANDOFF":
		prefix := ""
		if reason != "" {
			prefix = reason + " "
		}
		summaryBody = fmt.Sprintf("%sConnected by ACRIO to %s (%s: %s).", prefix, in.ToTeamName, tier, in.ToStaffName)
	case in.AssignmentSource == "STAFF_TAKEOVER":
		summaryBody = fmt.Sprintf("%s took over this chat (%s * %s).", in.ToStaffName, in.ToTeamName, tier)
	case in.AssignmentSource == "REOPEN":
		summaryBody = fmt.Sprintf("%s reopened this chat under %s (%s).", in.AssignedByName, in.ToTeamName, in.ToStaffName)
	case in.AssignmentSource == "OUTBOUND_START":
		summaryBody = fmt.Sprintf("%s (%s) started this outbound chat.", in.ToStaffName, in.ToTeamName)
	default:
		summaryBody = fmt.Sprintf("%s assigned this chat to %s (%s * %s).", in.AssignedByName, in.ToStaffName, in.ToTeamName, tier)
	}

	metaMap := map[string]any{
		"assignmentId":         assignmentID,
		"fromStaffName":        in.FromStaffName,
		"fromTeamName":         in.FromTeamName,
		"toStaffId":            in.ToStaffID,
		"toStaffName":          in.ToStaffName,
		"toTeamId":             in.ToTeamID,
		"toTeamName":           in.ToTeamName,
		"escalationLevel":      tier,
		"assignmentSource":     in.AssignmentSource,
		"assignedByName":       in.AssignedByName,
		"reason":               reason,
		"assignedAt":           assignedAt,
		"firstResponseAt":      nil,
		"firstResponseSeconds": nil,
		"firstResponderName":   nil,
		"outcome":              "ACTIVE",
	}
	metaBytes, _ := json.Marshal(metaMap)
	_, _ = a.Pool.Exec(ctx, `
		INSERT INTO conversations.messages (
			id, conversation_id, direction, sender_type, sender_name, message_type,
			billing_category, body, metadata_json, delivery_status, created_at
		) VALUES ($1, $2, 'INTERNAL', 'SYSTEM_EVENT', $3, 'ASSIGNMENT_EVENT', 'INTERNAL', $4, $5, 'SAVED', $6)
	`, randomHexID("msg_asg_", 4), in.ConversationID, in.AssignedByName, summaryBody, string(metaBytes), assignedAt)

	return assignmentID
}

func checkAndEscalateWaitingChatsPG(ctx context.Context, a *runtime.App) int {
	if a == nil || a.Pool == nil {
		return 0
	}
	now := time.Now().UTC()
	nowMs := now.UnixMilli()
	nowISO := now.Format(time.RFC3339Nano)

	type waitingConv struct {
		id              string
		customerPhone   string
		customerName    string
		smartCategory   string
		assignedStaffID *string
		assignedStaffNm *string
		assignedTeamID  *string
		assignedTeamNm  *string
		escalationLevel string
		waitingSince    string
		lastMsgPreview  string
	}
	type teamRow struct {
		id     string
		name   string
		p0Wait int
		p1Wait int
	}
	type memberRow struct {
		teamID    string
		staffID   string
		staffName string
		tier      string
	}

	var waitingRows []waitingConv
	teamMap := make(map[string]teamRow)
	var defaultTeam *teamRow
	var memberRows []memberRow
	excludedIDs := make(map[string]bool)

	g, gCtx := errgroup.WithContext(ctx)

	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT c.id, COALESCE(c.customer_phone, ''), COALESCE(c.customer_name, ''),
			       COALESCE(c.smart_category, 'General Enquiry'),
			       c.assigned_staff_id, c.assigned_staff_name,
			       c.assigned_team_id, c.assigned_team_name,
			       COALESCE(c.escalation_level, 'P0'), c.waiting_since,
			       COALESCE(c.last_message_preview, '')
			FROM conversations.conversations c
			WHERE c.status != 'RESOLVED'
			  AND c.waiting_since IS NOT NULL
			  AND COALESCE(c.assigned_staff_id, '') != 'ACRIO'
			  AND NOT EXISTS (
			    SELECT 1 FROM conversations.messages m
			    WHERE m.conversation_id = c.id
			      AND m.direction = 'OUTBOUND'
			      AND m.sender_type = 'STAFF'
			      AND (
			        c.resolved_at IS NULL
			        OR BTRIM(c.resolved_at) = ''
			        OR m.created_at > c.resolved_at
			      )
			  )
			  AND NOT EXISTS (
			    SELECT 1 FROM conversations.messages mc
			    WHERE mc.conversation_id = c.id
			      AND mc.message_type = 'INTERNAL_NOTE'
			      AND (
			        mc.metadata_json LIKE '%"assignmentConfirmedByStaffId":"' || COALESCE(c.assigned_staff_id, '') || '"%'
			        OR mc.body LIKE '%confirmed assignment via WhatsApp%'
			        OR mc.body LIKE '%accepted and claimed this chat first via WhatsApp%'
			      )
			      AND (
			        c.resolved_at IS NULL
			        OR BTRIM(c.resolved_at) = ''
			        OR mc.created_at > c.resolved_at
			      )
			      AND mc.created_at >= COALESCE(
			        (SELECT MAX(ca.assigned_at)
			         FROM conversations.conversation_assignments ca
			         WHERE ca.conversation_id = c.id AND ca.ended_at IS NULL),
			        ''
			      )
			  )
		`)
		if err != nil {
			return nil
		}
		defer rows.Close()
		for rows.Next() {
			var w waitingConv
			if rows.Scan(&w.id, &w.customerPhone, &w.customerName, &w.smartCategory,
				&w.assignedStaffID, &w.assignedStaffNm, &w.assignedTeamID, &w.assignedTeamNm,
				&w.escalationLevel, &w.waitingSince, &w.lastMsgPreview) == nil {
				waitingRows = append(waitingRows, w)
			}
		}
		return nil
	})

	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `SELECT id, name, COALESCE(p0_wait_minutes, 5), COALESCE(p1_wait_minutes, 12) FROM conversations.teams`)
		if err != nil {
			return nil
		}
		defer rows.Close()
		for rows.Next() {
			var t teamRow
			if rows.Scan(&t.id, &t.name, &t.p0Wait, &t.p1Wait) == nil {
				teamMap[t.id] = t
				if defaultTeam == nil || t.id == "team_sales" {
					copied := t
					defaultTeam = &copied
				}
			}
		}
		return nil
	})

	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `SELECT team_id, staff_id, COALESCE(staff_name, ''), COALESCE(tier, 'P0') FROM conversations.team_members WHERE COALESCE(is_available, 1) = 1`)
		if err != nil {
			return nil
		}
		defer rows.Close()
		for rows.Next() {
			var m memberRow
			if rows.Scan(&m.teamID, &m.staffID, &m.staffName, &m.tier) == nil {
				memberRows = append(memberRows, m)
			}
		}
		return nil
	})

	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `SELECT id FROM core_auth.users WHERE role = 'DEV' OR COALESCE(assignments_enabled, 1) = 0`)
		if err != nil {
			return nil
		}
		defer rows.Close()
		for rows.Next() {
			var id string
			if rows.Scan(&id) == nil {
				excludedIDs[id] = true
			}
		}
		return nil
	})

	_ = g.Wait()
	if len(waitingRows) == 0 {
		return 0
	}

	escalatedCount := 0
	for _, row := range waitingRows {
		wTime, err := parseISOAny(row.waitingSince)
		if err != nil {
			continue
		}
		waitedMinutes := float64(nowMs-wTime.UnixMilli()) / 60000.0
		currentLevel := firstNonEmptyStr(row.escalationLevel, "P0")

		teamID := ""
		if row.assignedTeamID != nil && *row.assignedTeamID != "" {
			teamID = *row.assignedTeamID
		} else if defaultTeam != nil {
			teamID = defaultTeam.id
		}
		team, ok := teamMap[teamID]
		if !ok && defaultTeam != nil {
			team = *defaultTeam
		}
		teamName := firstNonEmptyStr(team.name, "Sales Team")
		p0Wait := team.p0Wait
		if p0Wait <= 0 {
			p0Wait = 5
		}
		p1Wait := team.p1Wait
		if p1Wait <= 0 {
			p1Wait = 12
		}

		targetTier := ""
		if currentLevel == "P0" && waitedMinutes >= float64(p0Wait) {
			targetTier = "P1"
		} else if currentLevel == "P1" && waitedMinutes >= float64(p1Wait) {
			targetTier = "P2"
		}
		if targetTier == "" {
			continue
		}

		var candidates []sequentialCandidate
		for _, m := range memberRows {
			if m.teamID == teamID && m.tier == targetTier && !excludedIDs[m.staffID] {
				candidates = append(candidates, sequentialCandidate{ID: m.staffID, Name: firstNonEmptyStr(m.staffName, m.staffID)})
			}
		}
		if len(candidates) == 0 {
			for _, m := range memberRows {
				if m.tier == targetTier && !excludedIDs[m.staffID] {
					candidates = append(candidates, sequentialCandidate{ID: m.staffID, Name: firstNonEmptyStr(m.staffName, m.staffID)})
				}
			}
		}

		var nextStaffID *string
		nextStaffName := "Team Lead"
		if pick := pickNextSequentialStaffAtoZPG(ctx, a, candidates, fmt.Sprintf("wait_escalation_%s_%s", firstNonEmptyStr(teamID, "default"), targetTier)); pick != nil {
			idCopy := pick.Chosen.ID
			nextStaffID = &idCopy
			nextStaffName = pick.Chosen.Name
		} else if len(candidates) > 0 {
			idCopy := candidates[0].ID
			nextStaffID = &idCopy
			nextStaffName = candidates[0].Name
		} else {
			if row.assignedStaffID != nil {
				nextStaffID = row.assignedStaffID
			}
			if row.assignedStaffNm != nil && *row.assignedStaffNm != "" {
				nextStaffName = *row.assignedStaffNm
			}
		}

		prevStaffID := ""
		if row.assignedStaffID != nil {
			prevStaffID = *row.assignedStaffID
		}
		nextStaffVal := ""
		if nextStaffID != nil {
			nextStaffVal = *nextStaffID
		}
		if nextStaffVal == prevStaffID && targetTier == currentLevel {
			continue
		}

		nextPriority := "HIGH"
		if targetTier == "P2" {
			nextPriority = "URGENT"
		}
		roundedMins := int(waitedMinutes)
		if roundedMins < 1 {
			roundedMins = 1
		}

		var teamIDArg *string
		if teamID != "" {
			teamIDArg = &teamID
		}

		_, _ = a.Pool.Exec(ctx, `
			UPDATE conversations.conversations
			SET status = 'ASSIGNED',
			    assigned_team_id = COALESCE(assigned_team_id, $1),
			    assigned_team_name = COALESCE(assigned_team_name, $2),
			    assigned_staff_id = $3,
			    assigned_staff_name = $4,
			    escalation_level = $5,
			    priority = $6,
			    escalated_at = $7
			WHERE id = $8
		`, teamIDArg, teamName, nextStaffID, nextStaffName, targetTier, nextPriority, nowISO, row.id)

		reason := fmt.Sprintf("Customer waited %d min without a reply. Escalated from %s to %s.", roundedMins, currentLevel, targetTier)
		fromTeam := row.assignedTeamNm
		if fromTeam == nil {
			fromTeam = &teamName
		}
		logConversationAssignmentPG(ctx, a, logAssignmentInput{
			ConversationID:   row.id,
			CustomerPhone:    row.customerPhone,
			CustomerName:     row.customerName,
			FromStaffID:      row.assignedStaffID,
			FromStaffName:    row.assignedStaffNm,
			FromTeamName:     fromTeam,
			ToStaffID:        nextStaffID,
			ToStaffName:      nextStaffName,
			ToTeamID:         teamIDArg,
			ToTeamName:       teamName,
			EscalationLevel:  targetTier,
			AssignmentSource: "AUTO_ESCALATION",
			AssignedByName:   "Wait-Time Escalation",
			Reason:           reason,
			AssignedAt:       nowISO,
		})

		if nextStaffVal != "" && nextStaffVal != "ACRIO" && nextStaffVal != prevStaffID {
			go sendStaffAssignmentAlertPG(context.Background(), a, staffAssignmentAlertInput{
				StaffID:        nextStaffVal,
				StaffName:      nextStaffName,
				CustomerName:   firstNonEmptyStr(row.customerName, row.customerPhone, "Customer"),
				CustomerPhone:  row.customerPhone,
				SmartCategory:  firstNonEmptyStr(row.smartCategory, "General Enquiry"),
				Priority:       nextPriority,
				EscalationTier: targetTier,
				TeamName:       teamName,
				Reason:         reason,
				LatestMessage:  row.lastMsgPreview,
				ConversationID: row.id,
				IsEscalation:   true,
			})
		}

		escalatedCount++
		if a.Hub != nil {
			a.Hub.Emit("conversation:escalated", map[string]any{
				"conversationId":    row.id,
				"fromTier":          currentLevel,
				"toTier":            targetTier,
				"assignedStaffName": nextStaffName,
				"teamName":          teamName,
				"waitedMinutes":     roundedMins,
			})
		}
	}

	return escalatedCount
}

type bridgeEndpointStatusDTO struct {
	Online              bool   `json:"online"`
	URL                 string `json:"url"`
	LatencyMs           int64  `json:"latencyMs"`
	DbFallbackAvailable bool   `json:"dbFallbackAvailable"`
	SmtpConfigured      bool   `json:"smtpConfigured"`
}

type ecosystemBridgeHealthDTO struct {
	ClassicEdge3002     bridgeEndpointStatusDTO `json:"classicEdge3002"`
	ClassicConcepts3003 bridgeEndpointStatusDTO `json:"classicConcepts3003"`
	Whatsapp3007        struct {
		Online bool `json:"online"`
		Port   int  `json:"port"`
	} `json:"whatsapp3007"`
	CheckedAt string `json:"checkedAt"`
}

var (
	bridgeHealthStaleMu    sync.RWMutex
	bridgeHealthStale      = make(map[string]ecosystemBridgeHealthDTO)
	bridgeHealthRefreshing sync.Map
)

func probeEcosystemBridgesHealthNow(a *runtime.App) ecosystemBridgeHealthDTO {
	bgCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	ceURL := "http://127.0.0.1:3002"
	ccURL := "http://127.0.0.1:3003"
	bridgeKey := ""
	if a != nil && a.Cfg != nil {
		if a.Cfg.ClassicEdgeInternalURL != "" {
			ceURL = a.Cfg.ClassicEdgeInternalURL
		}
		if a.Cfg.ClassicConceptsInternalURL != "" {
			ccURL = a.Cfg.ClassicConceptsInternalURL
		}
		bridgeKey = a.Cfg.EcosystemBridgeKey
	}

	probe := func(baseURL string) bridgeEndpointStatusDTO {
		t0 := time.Now()
		res := bridgeEndpointStatusDTO{
			Online:              false,
			URL:                 baseURL,
			DbFallbackAvailable: false,
		}
		if strings.TrimSpace(baseURL) == "" {
			return res
		}
		if a != nil && a.Cfg != nil && a.Cfg.WhatsAppForceSandbox &&
			(strings.Contains(baseURL, "127.0.0.1:3002") || strings.Contains(baseURL, "127.0.0.1:3003")) {
			return res
		}
		reqCtx, reqCancel := context.WithTimeout(bgCtx, 800*time.Millisecond)
		defer reqCancel()
		client := sharedHTTPClient(800 * time.Millisecond)
		req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, strings.TrimRight(baseURL, "/")+"/api/internal/bridge?action=health", nil)
		if err != nil {
			res.LatencyMs = time.Since(t0).Milliseconds()
			return res
		}
		if bridgeKey != "" {
			req.Header.Set("x-cc-bridge-key", bridgeKey)
		}
		resp, err := client.Do(req)
		res.LatencyMs = time.Since(t0).Milliseconds()
		if err != nil {
			return res
		}
		defer resp.Body.Close()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return res
		}
		var body struct {
			Ok             bool `json:"ok"`
			SmtpConfigured bool `json:"smtpConfigured"`
		}
		if json.NewDecoder(resp.Body).Decode(&body) == nil {
			res.Online = body.Ok
			res.SmtpConfigured = body.SmtpConfigured
		}
		return res
	}

	var out ecosystemBridgeHealthDTO
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		out.ClassicEdge3002 = probe(ceURL)
	}()
	go func() {
		defer wg.Done()
		out.ClassicConcepts3003 = probe(ccURL)
	}()
	wg.Wait()

	out.Whatsapp3007.Online = true
	out.Whatsapp3007.Port = 3007
	out.CheckedAt = time.Now().UTC().Format(time.RFC3339Nano)
	return out
}

func checkEcosystemBridgesHealthGo(ctx context.Context, a *runtime.App) ecosystemBridgeHealthDTO {
	bKey := poolCacheKeyPrefix(a) + "bridge-health"
	if cached, ok := bridgeHealthCache.Get(bKey); ok {
		return cached
	}

	triggerBgRefresh := func() <-chan ecosystemBridgeHealthDTO {
		doneCh := make(chan ecosystemBridgeHealthDTO, 1)
		if _, loaded := bridgeHealthRefreshing.LoadOrStore(bKey, true); loaded {
			return nil
		}
		go func() {
			defer bridgeHealthRefreshing.Delete(bKey)
			out := probeEcosystemBridgesHealthNow(a)
			bridgeHealthCache.Set(bKey, out, 30*time.Second)
			bridgeHealthStaleMu.Lock()
			bridgeHealthStale[bKey] = out
			bridgeHealthStaleMu.Unlock()
			select {
			case doneCh <- out:
			default:
			}
		}()
		return doneCh
	}

	bridgeHealthStaleMu.RLock()
	stale, hasStale := bridgeHealthStale[bKey]
	bridgeHealthStaleMu.RUnlock()
	if hasStale {
		triggerBgRefresh()
		return stale
	}

	doneCh := triggerBgRefresh()
	if doneCh != nil {
		waitTimer := time.NewTimer(350 * time.Millisecond)
		defer waitTimer.Stop()
		select {
		case res := <-doneCh:
			return res
		case <-waitTimer.C:
		case <-ctx.Done():
		}
	}

	if cached, ok := bridgeHealthCache.Get(bKey); ok {
		return cached
	}
	ceURL := "http://127.0.0.1:3002"
	ccURL := "http://127.0.0.1:3003"
	if a != nil && a.Cfg != nil {
		if a.Cfg.ClassicEdgeInternalURL != "" {
			ceURL = a.Cfg.ClassicEdgeInternalURL
		}
		if a.Cfg.ClassicConceptsInternalURL != "" {
			ccURL = a.Cfg.ClassicConceptsInternalURL
		}
	}
	var fallback ecosystemBridgeHealthDTO
	fallback.ClassicEdge3002 = bridgeEndpointStatusDTO{URL: ceURL}
	fallback.ClassicConcepts3003 = bridgeEndpointStatusDTO{URL: ccURL}
	fallback.Whatsapp3007.Online = true
	fallback.Whatsapp3007.Port = 3007
	fallback.CheckedAt = time.Now().UTC().Format(time.RFC3339Nano)
	bridgeHealthCache.Set(bKey, fallback, 5*time.Second)
	return fallback
}
