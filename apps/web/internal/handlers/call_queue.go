package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"golang.org/x/sync/errgroup"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

type callDispatchRecordDTO struct {
	ID                string  `json:"id"`
	CustomerPhone     string  `json:"customerPhone"`
	CustomerName      string  `json:"customerName"`
	Source            string  `json:"source"`
	ProductTopic      string  `json:"productTopic"`
	Notes             string  `json:"notes"`
	RecordingUrl      string  `json:"recordingUrl"`
	RecordingFileName string  `json:"recordingFileName"`
	RecordingMimeType string  `json:"recordingMimeType"`
	AttachmentUrl     string  `json:"attachmentUrl"`
	AttachmentName    string  `json:"attachmentName"`
	AssignmentMode    string  `json:"assignmentMode"`
	AssignmentReason  string  `json:"assignmentReason"`
	AssignedStaffID   *string `json:"assignedStaffId"`
	AssignedStaffName string  `json:"assignedStaffName"`
	Status            string  `json:"status"`
	Priority          string  `json:"priority"`
	ConversationID    *string `json:"conversationId"`
	ResolutionNotes   string  `json:"resolutionNotes"`
	SubmittedByID     *string `json:"submittedById"`
	SubmittedByName   string  `json:"submittedByName"`
	PickedUpAt        *string `json:"pickedUpAt"`
	ResolvedAt        *string `json:"resolvedAt"`
	ResolvedByName    string  `json:"resolvedByName"`
	CreatedAt         string  `json:"createdAt"`
	UpdatedAt         string  `json:"updatedAt"`
}

type rankedStaffCandidateDTO struct {
	StaffID             string `json:"staffId"`
	StaffName           string `json:"staffName"`
	Role                string `json:"role"`
	Resolved30d         int64  `json:"resolved30d"`
	AvgFirstResponseSec *int64 `json:"avgFirstResponseSec"`
	OpenLoad            int64  `json:"openLoad"`
	PerformanceScore    int64  `json:"performanceScore"`
}

type callQueueStaffListItemDTO struct {
	ID                 string  `json:"id"`
	Name               string  `json:"name"`
	Email              string  `json:"email"`
	Role               string  `json:"role"`
	Department         string  `json:"department"`
	AssignmentsEnabled bool    `json:"assignmentsEnabled"`
	AvailabilityStatus string  `json:"availabilityStatus"`
	AvailabilityUntil  *string `json:"availabilityUntil"`
	AvailabilityNote   string  `json:"availabilityNote"`
	IsAvailableNow     bool    `json:"isAvailableNow"`
}

func resolveEffectiveAvailabilityGo(rawStatus string, untilISO *string, now time.Time) string {
	upper := strings.ToUpper(strings.TrimSpace(rawStatus))
	switch upper {
	case "LUNCH", "AWAY", "ON_LEAVE":
	default:
		return "ONLINE"
	}
	if untilISO != nil && strings.TrimSpace(*untilISO) != "" {
		if t, err := parseISOAny(strings.TrimSpace(*untilISO)); err == nil && !t.After(now) {
			return "ONLINE"
		}
	}
	return upper
}

func listActiveNonClientStaffWithAvailabilityPG(ctx context.Context, a *runtime.App) []callQueueStaffListItemDTO {
	if a == nil || a.Pool == nil {
		return []callQueueStaffListItemDTO{}
	}
	ensureUserAvailabilityColumnsPG(ctx, a.Pool)
	rows, err := a.Pool.Query(ctx, `
		SELECT id, name, email, role, COALESCE(department, 'Sales & Support'),
		       COALESCE(assignments_enabled, 1),
		       COALESCE(availability_status, 'ONLINE'),
		       availability_until,
		       COALESCE(availability_note, '')
		FROM core_auth.users
		WHERE status = 'ACTIVE' AND role != 'CLIENT'
		ORDER BY name ASC
	`)
	if err != nil {
		return []callQueueStaffListItemDTO{}
	}
	defer rows.Close()

	now := time.Now().UTC()
	out := make([]callQueueStaffListItemDTO, 0)
	for rows.Next() {
		var (
			item              callQueueStaffListItemDTO
			assignInt         int64
			rawAvail, noteRaw string
			untilPtr          *string
		)
		if rows.Scan(&item.ID, &item.Name, &item.Email, &item.Role, &item.Department,
			&assignInt, &rawAvail, &untilPtr, &noteRaw) == nil {
			item.Name = strings.TrimSpace(item.Name)
			item.Email = strings.TrimSpace(item.Email)
			item.AssignmentsEnabled = assignInt != 0
			eff := resolveEffectiveAvailabilityGo(rawAvail, untilPtr, now)
			item.AvailabilityStatus = eff
			if eff != "ONLINE" {
				item.AvailabilityUntil = untilPtr
				item.AvailabilityNote = noteRaw
			}
			item.IsAvailableNow = item.AssignmentsEnabled && eff == "ONLINE"
			out = append(out, item)
		}
	}
	return out
}

func computePerformanceRankedStaffPG(ctx context.Context, a *runtime.App) []rankedStaffCandidateDTO {
	all := listActiveNonClientStaffWithAvailabilityPG(ctx, a)
	enabled := make([]callQueueStaffListItemDTO, 0, len(all))
	online := make([]callQueueStaffListItemDTO, 0, len(all))
	for _, s := range all {
		if s.Role != "DEV" && s.AssignmentsEnabled {
			enabled = append(enabled, s)
			if s.IsAvailableNow {
				online = append(online, s)
			}
		}
	}
	staffList := enabled
	if len(online) > 0 {
		staffList = online
	}
	if len(staffList) == 0 || a == nil || a.Pool == nil {
		return []rankedStaffCandidateDTO{}
	}

	cutoff30 := time.Now().UTC().Add(-30 * 24 * time.Hour).Format(time.RFC3339Nano)
	resolvedMap := make(map[string]int64)
	avgSecMap := make(map[string]int64)
	openMap := make(map[string]int64)
	var mu sync.Mutex

	g, gCtx := errgroup.WithContext(ctx)

	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT resolved_by_id, COUNT(*)
			FROM conversations.conversations
			WHERE status = 'RESOLVED' AND resolved_at >= $1 AND resolved_by_id IS NOT NULL
			GROUP BY resolved_by_id
		`, cutoff30)
		if err != nil {
			return nil
		}
		defer rows.Close()
		for rows.Next() {
			var sid string
			var cnt int64
			if rows.Scan(&sid, &cnt) == nil && sid != "" {
				mu.Lock()
				resolvedMap[sid] += cnt
				mu.Unlock()
			}
		}
		return nil
	})

	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT to_staff_id, AVG(first_response_seconds)::float8
			FROM conversations.conversation_assignments
			WHERE assigned_at >= $1 AND first_response_seconds IS NOT NULL AND to_staff_id != 'ACRIO' AND to_staff_id IS NOT NULL
			GROUP BY to_staff_id
		`, cutoff30)
		if err != nil {
			return nil
		}
		defer rows.Close()
		for rows.Next() {
			var sid string
			var avgVal *float64
			if rows.Scan(&sid, &avgVal) == nil && sid != "" && avgVal != nil {
				mu.Lock()
				avgSecMap[sid] = int64(math.Round(*avgVal))
				mu.Unlock()
			}
		}
		return nil
	})

	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT assigned_staff_id, COUNT(*)
			FROM conversations.conversations
			WHERE status != 'RESOLVED' AND assigned_staff_id IS NOT NULL AND assigned_staff_id != 'ACRIO'
			GROUP BY assigned_staff_id
		`)
		if err != nil {
			return nil
		}
		defer rows.Close()
		for rows.Next() {
			var sid string
			var cnt int64
			if rows.Scan(&sid, &cnt) == nil && sid != "" {
				mu.Lock()
				openMap[sid] += cnt
				mu.Unlock()
			}
		}
		return nil
	})

	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT assigned_staff_id, COUNT(*)
			FROM conversations.call_dispatch_queue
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
			if rows.Scan(&sid, &cnt) == nil && sid != "" {
				mu.Lock()
				openMap[sid] += cnt
				mu.Unlock()
			}
		}
		return nil
	})

	_ = g.Wait()

	ranked := make([]rankedStaffCandidateDTO, 0, len(staffList))
	for _, s := range staffList {
		resCnt := resolvedMap[s.ID]
		var avgPtr *int64
		speedBonus := int64(15)
		if v, ok := avgSecMap[s.ID]; ok {
			vCopy := v
			avgPtr = &vCopy
			sb := 40 - int64(math.Round(float64(v)/45.0))
			if sb < 0 {
				sb = 0
			}
			speedBonus = sb
		}
		openLoad := openMap[s.ID]
		score := 50 + resCnt*4 + speedBonus - openLoad*6
		if score < 1 {
			score = 1
		}
		ranked = append(ranked, rankedStaffCandidateDTO{
			StaffID:             s.ID,
			StaffName:           s.Name,
			Role:                s.Role,
			Resolved30d:         resCnt,
			AvgFirstResponseSec: avgPtr,
			OpenLoad:            openLoad,
			PerformanceScore:    score,
		})
	}
	sort.Slice(ranked, func(i, j int) bool {
		if ranked[i].PerformanceScore != ranked[j].PerformanceScore {
			return ranked[i].PerformanceScore > ranked[j].PerformanceScore
		}
		return ranked[i].OpenLoad < ranked[j].OpenLoad
	})
	return ranked
}

func scanCallDispatchRow(scan func(dest ...any) error) (callDispatchRecordDTO, error) {
	var d callDispatchRecordDTO
	var modeRaw, statusRaw, prioRaw string
	err := scan(
		&d.ID, &d.CustomerPhone, &d.CustomerName, &d.Source, &d.ProductTopic, &d.Notes,
		&d.RecordingUrl, &d.RecordingFileName, &d.RecordingMimeType, &d.AttachmentUrl, &d.AttachmentName,
		&modeRaw, &d.AssignmentReason, &d.AssignedStaffID, &d.AssignedStaffName,
		&statusRaw, &prioRaw, &d.ConversationID, &d.ResolutionNotes, &d.SubmittedByID, &d.SubmittedByName,
		&d.PickedUpAt, &d.ResolvedAt, &d.ResolvedByName, &d.CreatedAt, &d.UpdatedAt,
	)
	if err != nil {
		return d, err
	}
	switch modeRaw {
	case "AUTO_PERFORMANCE", "AUTO_RANDOM", "PREFERRED_OR_PAST", "OPEN_POOL", "MANUAL":
		d.AssignmentMode = modeRaw
	default:
		d.AssignmentMode = "AUTO_PERFORMANCE"
	}
	switch statusRaw {
	case "IN_PROGRESS", "RESOLVED":
		d.Status = statusRaw
	default:
		d.Status = "PENDING"
	}
	switch prioRaw {
	case "URGENT", "HIGH":
		d.Priority = prioRaw
	default:
		d.Priority = "NORMAL"
	}
	if d.Source == "" {
		d.Source = "Direct Call"
	}
	if d.SubmittedByName == "" {
		d.SubmittedByName = "Desk"
	}
	return d, nil
}

const callDispatchSelectCols = `
	id, COALESCE(customer_phone, ''), COALESCE(customer_name, ''), COALESCE(source, 'Direct Call'),
	COALESCE(product_topic, ''), COALESCE(notes, ''), COALESCE(recording_url, ''),
	COALESCE(recording_file_name, ''), COALESCE(recording_mime_type, ''),
	COALESCE(attachment_url, ''), COALESCE(attachment_name, ''),
	COALESCE(assignment_mode, 'AUTO_PERFORMANCE'), COALESCE(assignment_reason, ''),
	assigned_staff_id, COALESCE(assigned_staff_name, ''),
	COALESCE(status, 'PENDING'), COALESCE(priority, 'NORMAL'),
	conversation_id, COALESCE(resolution_notes, ''), submitted_by_id, COALESCE(submitted_by_name, 'Desk'),
	picked_up_at, resolved_at, COALESCE(resolved_by_name, ''), COALESCE(created_at, ''), COALESCE(updated_at, '')
`

func listCallDispatchQueuePG(ctx context.Context, a *runtime.App, limit int) []callDispatchRecordDTO {
	if a == nil || a.Pool == nil {
		return []callDispatchRecordDTO{}
	}
	if limit <= 0 {
		limit = 200
	}
	rows, err := a.Pool.Query(ctx, `
		SELECT `+callDispatchSelectCols+`
		FROM conversations.call_dispatch_queue
		ORDER BY CASE status WHEN 'PENDING' THEN 0 WHEN 'IN_PROGRESS' THEN 1 ELSE 2 END, created_at DESC
		LIMIT $1
	`, limit)
	if err != nil {
		return []callDispatchRecordDTO{}
	}
	defer rows.Close()

	out := make([]callDispatchRecordDTO, 0)
	for rows.Next() {
		if item, err := scanCallDispatchRow(rows.Scan); err == nil {
			out = append(out, item)
		}
	}
	return out
}

func getCallDispatchItemByIDPG(ctx context.Context, a *runtime.App, id string) (callDispatchRecordDTO, bool) {
	if a == nil || a.Pool == nil || id == "" {
		return callDispatchRecordDTO{}, false
	}
	row := a.Pool.QueryRow(ctx, `SELECT `+callDispatchSelectCols+` FROM conversations.call_dispatch_queue WHERE id = $1 LIMIT 1`, id)
	item, err := scanCallDispatchRow(row.Scan)
	if err != nil {
		return callDispatchRecordDTO{}, false
	}
	return item, true
}

func resolvePreferredOrPastStaffForCallPG(ctx context.Context, a *runtime.App, customerPhone, inboundText string) (staffID, staffName, reason, matchType string, found bool) {
	all := listActiveNonClientStaffWithAvailabilityPG(ctx, a)
	nonDev := make([]callQueueStaffListItemDTO, 0, len(all))
	onlineNonDev := make([]callQueueStaffListItemDTO, 0, len(all))
	assignable := make([]callQueueStaffListItemDTO, 0, len(all))
	onlineAssignable := make([]callQueueStaffListItemDTO, 0, len(all))

	for _, s := range all {
		if s.Role == "DEV" {
			continue
		}
		nonDev = append(nonDev, s)
		if s.AvailabilityStatus == "ONLINE" {
			onlineNonDev = append(onlineNonDev, s)
		}
		if s.AssignmentsEnabled {
			assignable = append(assignable, s)
			if s.IsAvailableNow {
				onlineAssignable = append(onlineAssignable, s)
			}
		}
	}
	if len(nonDev) == 0 {
		return "", "", "", "", false
	}

	poolPref := nonDev
	if len(onlineNonDev) > 0 {
		poolPref = onlineNonDev
	}
	prefByID := make(map[string]callQueueStaffListItemDTO, len(poolPref))
	prefOpts := make([]activeStaffOption, 0, len(poolPref))
	for _, s := range poolPref {
		prefByID[s.ID] = s
		prefOpts = append(prefOpts, activeStaffOption{ID: s.ID, Name: s.Name, Role: s.Role, Department: s.Department})
	}

	poolPast := nonDev
	if len(onlineAssignable) > 0 {
		poolPast = onlineAssignable
	} else if len(assignable) > 0 {
		poolPast = assignable
	}
	pastByID := make(map[string]callQueueStaffListItemDTO, len(poolPast))
	for _, s := range poolPast {
		pastByID[s.ID] = s
	}

	if strings.TrimSpace(inboundText) != "" {
		lowerIn := strings.ToLower(inboundText)
		for _, s := range nonDev {
			nameLower := strings.ToLower(strings.TrimSpace(s.Name))
			if len(nameLower) >= 3 && strings.Contains(lowerIn, nameLower) {
				return s.ID, s.Name, fmt.Sprintf("Customer specifically asked for %s", s.Name), "REQUESTED_BY_CUSTOMER", true
			}
		}
	}

	normPhone := firstNonEmptyStr(normalizeWhatsAppPhoneGo(customerPhone), customerPhone)
	tail10 := phoneSuffix10(normPhone)

	var prefID, prefName string
	if tail10 != "" && a.Pool != nil {
		var crmPrefID, crmPrefName string
		_ = a.Pool.QueryRow(ctx, `
			SELECT COALESCE(preferred_staff_id, ''), COALESCE(preferred_staff_name, '')
			FROM crm_orders.customers
			WHERE phone = $1 OR RIGHT(REGEXP_REPLACE(phone, '[^0-9]', '', 'g'), 10) = $2
			ORDER BY CASE WHEN phone = $1 THEN 0 ELSE 1 END
			LIMIT 1
		`, normPhone, tail10).Scan(&crmPrefID, &crmPrefName)

		var cntPrefID, cntPrefName, cntOwnerID, cntOwnerName string
		_ = a.Pool.QueryRow(ctx, `
			SELECT COALESCE(preferred_staff_id, ''), COALESCE(preferred_staff_name, ''),
			       COALESCE(assigned_owner_id, ''), COALESCE(assigned_owner_name, '')
			FROM contacts.contacts
			WHERE phone = $1 OR RIGHT(REGEXP_REPLACE(phone, '[^0-9]', '', 'g'), 10) = $2
			ORDER BY CASE WHEN phone = $1 THEN 0 ELSE 1 END, updated_at DESC
			LIMIT 1
		`, normPhone, tail10).Scan(&cntPrefID, &cntPrefName, &cntOwnerID, &cntOwnerName)

		prefID = firstNonEmptyStr(crmPrefID, cntPrefID, cntOwnerID)
		prefName = firstNonEmptyStr(crmPrefName, cntPrefName, cntOwnerName)
	}

	if prefID != "" && prefID != "ACRIO" {
		if st, ok := prefByID[prefID]; ok {
			return st.ID, st.Name, fmt.Sprintf("Customer has preferred staff member set (%s)", st.Name), "PREFERRED_STAFF", true
		}
	}
	if prefName != "" && prefName != "ACRIO" && !strings.Contains(strings.ToLower(prefName), "system") {
		if resolved := resolveStaffMemberByQueryGo(prefName, prefOpts); resolved != nil {
			return resolved.ID, resolved.Name, fmt.Sprintf("Customer has preferred staff member (%s)", resolved.Name), "PREFERRED_STAFF", true
		}
	}

	if tail10 != "" && a.Pool != nil {
		var asgID, resID string
		err := a.Pool.QueryRow(ctx, `
			SELECT COALESCE(assigned_staff_id, ''), COALESCE(resolved_by_id, '')
			FROM conversations.conversations
			WHERE (customer_phone = $1 OR RIGHT(REGEXP_REPLACE(customer_phone, '[^0-9]', '', 'g'), 10) = $2)
			  AND ((resolved_by_id IS NOT NULL AND resolved_by_id != '' AND resolved_by_id != 'ACRIO')
			    OR (assigned_staff_id IS NOT NULL AND assigned_staff_id != '' AND assigned_staff_id != 'ACRIO'))
			ORDER BY last_message_at DESC
			LIMIT 1
		`, normPhone, tail10).Scan(&asgID, &resID)
		if err == nil {
			candID := firstNonEmptyStr(resID, asgID)
			if st, ok := pastByID[candID]; ok {
				return st.ID, st.Name, fmt.Sprintf("Previously handled by %s", st.Name), "PAST_HANDLER", true
			}
		}
	}

	return "", "", "", "", false
}

func createStaffNotificationPG(ctx context.Context, a *runtime.App, staffID, nType, convID, msgID, fromName, customerName, text string) {
	if a == nil || a.Pool == nil || staffID == "" || staffID == "ACRIO" {
		return
	}
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)
	id := randomHexID("notif_", 5)
	if len([]rune(text)) > 220 {
		text = string([]rune(text)[:220])
	}
	_, _ = a.Pool.Exec(ctx, `
		INSERT INTO conversations.staff_notifications (
			id, staff_id, type, conversation_id, message_id, from_name, customer_name, text, is_read, is_archived, created_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, 0, $9)
	`, id, staffID, nType, convID, msgID, fromName, customerName, text, nowISO)
	if a.Hub != nil {
		a.Hub.Emit("staff:mention", map[string]any{
			"id":             id,
			"staffId":        staffID,
			"type":           nType,
			"conversationId": convID,
			"customerName":   customerName,
			"fromName":       fromName,
			"text":           text,
		})
	}
}

func HandleCallQueueGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user, ok := requirePermission(a, w, r, "call_queue:view")
	if !ok {
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":            true,
			"currentUserId": user.ID,
			"items":         []any{},
			"rankedStaff":   []any{},
			"staffList":     []any{},
		})
		return
	}

	var (
		items       []callDispatchRecordDTO
		rankedStaff []rankedStaffCandidateDTO
		allStaff    []callQueueStaffListItemDTO
	)
	g, gCtx := errgroup.WithContext(r.Context())
	g.Go(func() error {
		items = listCallDispatchQueuePG(gCtx, a, 200)
		return nil
	})
	g.Go(func() error {
		rankedStaff = computePerformanceRankedStaffPG(gCtx, a)
		return nil
	})
	g.Go(func() error {
		allStaff = listActiveNonClientStaffWithAvailabilityPG(gCtx, a)
		return nil
	})
	_ = g.Wait()

	filteredStaff := make([]callQueueStaffListItemDTO, 0, len(allStaff))
	for _, s := range allStaff {
		if s.Role != "DEV" || user.Role == "DEV" {
			filteredStaff = append(filteredStaff, s)
		}
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"currentUserId": user.ID,
		"items":         items,
		"rankedStaff":   rankedStaff,
		"staffList":     filteredStaff,
	})
}

var (
	cqImageExtRe = regexp.MustCompile(`(?i)\.(jpe?g|png|webp|gif|bmp|svg)(\?|$)`)
	cqVideoExtRe = regexp.MustCompile(`(?i)\.(mp4|mov|webm|m4v)(\?|$)`)
	cqAudioExtRe = regexp.MustCompile(`(?i)\.(mp3|ogg|opus|wav|m4a|aac)(\?|$)`)
)

func HandleCallQueuePOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user, ok := requirePermission(a, w, r, "call_queue:manage")
	if !ok {
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "Database unavailable."})
		return
	}

	raw, _ := runtime.ReadLimitedBody(r, 128*1024)
	var body map[string]any
	_ = json.Unmarshal(raw, &body)
	if body == nil {
		body = map[string]any{}
	}
	handleCallQueueMutationWithBody(a, w, r, user, body)
}

func HandleCallQueuePATCH(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user, ok := requirePermission(a, w, r, "call_queue:manage")
	if !ok {
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "Database unavailable."})
		return
	}

	raw, _ := runtime.ReadLimitedBody(r, 128*1024)
	var body map[string]any
	_ = json.Unmarshal(raw, &body)
	if body == nil {
		body = map[string]any{}
	}
	if strings.TrimSpace(anyToStr(body["action"])) == "" {
		st := strings.ToUpper(strings.TrimSpace(anyToStr(body["status"])))
		switch st {
		case "RESOLVED", "DONE":
			body["action"] = "resolve"
		case "IN_PROGRESS", "PICK_UP":
			body["action"] = "pick_up"
		case "PENDING", "REOPEN":
			body["action"] = "reopen"
		}
	}
	handleCallQueueMutationWithBody(a, w, r, user, body)
}

func handleCallQueueMutationWithBody(a *runtime.App, w http.ResponseWriter, r *http.Request, user *auth.AuthenticatedUser, body map[string]any) {

	action := firstNonEmptyStr(anyToStr(body["action"]), "create")
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)

	switch action {
	case "create":
		rawPhone := strings.TrimSpace(anyToStr(body["customerPhone"]))
		notes := strings.TrimSpace(anyToStr(body["notes"]))
		productTopic := strings.TrimSpace(anyToStr(body["productTopic"]))
		recordingUrl := strings.TrimSpace(anyToStr(body["recordingUrl"]))
		if rawPhone == "" && notes == "" && recordingUrl == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "Enter customer phone, notes, or attach a call recording.",
			})
			return
		}

		mode := firstNonEmptyStr(anyToStr(body["assignmentMode"]), "AUTO_PERFORMANCE")
		switch mode {
		case "AUTO_PERFORMANCE", "AUTO_RANDOM", "PREFERRED_OR_PAST", "OPEN_POOL", "MANUAL":
		default:
			mode = "AUTO_PERFORMANCE"
		}
		prio := "NORMAL"
		if p := strings.TrimSpace(anyToStr(body["priority"])); p == "URGENT" || p == "HIGH" {
			prio = p
		}

		normPhone := firstNonEmptyStr(normalizeWhatsAppPhoneGo(rawPhone), rawPhone)
		custName := firstNonEmptyStr(anyToStr(body["customerName"]), normPhone, "Caller")
		source := firstNonEmptyStr(anyToStr(body["source"]), "Direct Call")

		var assignedStaffID *string
		assignedStaffName := ""
		assignmentReason := ""

		manualID := strings.TrimSpace(anyToStr(body["manualStaffId"]))
		if mode == "MANUAL" && manualID != "" {
			for _, s := range listActiveNonClientStaffWithAvailabilityPG(r.Context(), a) {
				if s.ID == manualID {
					if strings.EqualFold(s.Role, "DEV") && s.ID != user.ID && !auth.CanAssignToDev(user.Role) {
						runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Only Managers and Superadmins can assign leads to Dev accounts."})
						return
					}
					idCopy := s.ID
					assignedStaffID = &idCopy
					assignedStaffName = s.Name
					assignmentReason = "Manually assigned by " + user.Name
					break
				}
			}
		} else if mode == "PREFERRED_OR_PAST" && normPhone != "" {
			if pID, pName, pReason, pMatch, ok := resolvePreferredOrPastStaffForCallPG(r.Context(), a, normPhone, productTopic+" "+notes); ok {
				idCopy := pID
				assignedStaffID = &idCopy
				assignedStaffName = pName
				assignmentReason = fmt.Sprintf("%s (%s)", pReason, strings.ReplaceAll(pMatch, "_", " "))
			} else {
				assignmentReason = "Added to open team pickup pool"
			}
		} else if mode == "AUTO_PERFORMANCE" || mode == "AUTO_RANDOM" {
			ranked := computePerformanceRankedStaffPG(r.Context(), a)
			if len(ranked) > 0 {
				cands := make([]sequentialCandidate, 0, len(ranked))
				for _, rk := range ranked {
					cands = append(cands, sequentialCandidate{ID: rk.StaffID, Name: rk.StaffName})
				}
				if pick := pickNextSequentialStaffAtoZPG(r.Context(), a, cands, "call_dispatch_queue"); pick != nil {
					idCopy := pick.Chosen.ID
					assignedStaffID = &idCopy
					assignedStaffName = pick.Chosen.Name
					assignmentReason = fmt.Sprintf("Assigned sequentially A-Z (%d of %d)", pick.Position, pick.Total)
				} else {
					assignmentReason = "Added to open team pickup pool"
				}
			} else {
				assignmentReason = "Added to open team pickup pool"
			}
		} else {
			assignmentReason = "Added to open team pickup pool"
		}

		var convIDPtr *string
		if normPhone != "" {
			if cid, _, _, found := findConversationByPhoneFlexiblePG(r.Context(), a, normPhone); found {
				convIDPtr = &cid
			}
		}

		id := randomHexID("cq_", 4)
		_, err := a.Pool.Exec(r.Context(), `
			INSERT INTO conversations.call_dispatch_queue (
				id, customer_phone, customer_name, source, product_topic, notes,
				recording_url, recording_file_name, recording_mime_type, attachment_url, attachment_name,
				assignment_mode, assignment_reason, assigned_staff_id, assigned_staff_name,
				status, priority, conversation_id, submitted_by_id, submitted_by_name, created_at, updated_at
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 'PENDING', $16, $17, $18, $19, $20, $21)
		`, id, normPhone, custName, source, productTopic, notes,
			recordingUrl, strings.TrimSpace(anyToStr(body["recordingFileName"])), strings.TrimSpace(anyToStr(body["recordingMimeType"])),
			strings.TrimSpace(anyToStr(body["attachmentUrl"])), strings.TrimSpace(anyToStr(body["attachmentName"])),
			mode, assignmentReason, assignedStaffID, assignedStaffName, prio, convIDPtr, user.ID, user.Name, nowISO, nowISO)
		if err != nil {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Could not create call queue item."})
			return
		}

		created, _ := getCallDispatchItemByIDPG(r.Context(), a, id)
		if created.CustomerPhone != "" && normalizeWhatsAppPhoneGo(created.CustomerPhone) != "" {
			var notePtr *string
			if created.Notes != "" {
				n := fmt.Sprintf("Call Queue (%s): %s", created.Source, created.Notes)
				notePtr = &n
			}
			upsertSyncedContactFullPG(r.Context(), a, syncedContactInput{
				Phone:           created.CustomerPhone,
				Name:            created.CustomerName,
				Source:          "MANUAL",
				Notes:           notePtr,
				LastContactedAt: nowISO,
			})
		}

		if created.AssignedStaffID != nil && *created.AssignedStaffID != "" && *created.AssignedStaffID != user.ID {
			targetConv := "/dashboard/call-queue"
			alertConvID := ""
			if created.ConversationID != nil && *created.ConversationID != "" {
				targetConv = *created.ConversationID
				alertConvID = *created.ConversationID
			}
			topic := firstNonEmptyStr(created.ProductTopic, created.Notes, "See recording")
			createStaffNotificationPG(r.Context(), a, *created.AssignedStaffID, "CALLBACK", targetConv, created.ID,
				user.Name, firstNonEmptyStr(created.CustomerName, created.CustomerPhone),
				fmt.Sprintf("Call query from %s: %s (%s)", created.Source, topic, created.AssignmentReason))

			recNote := created.Notes
			if created.RecordingUrl != "" {
				recNote += " (Call recording attached)"
			}
			go sendStaffAssignmentAlertPG(context.Background(), a, staffAssignmentAlertInput{
				StaffID:        *created.AssignedStaffID,
				StaffName:      firstNonEmptyStr(created.AssignedStaffName, "Team Member"),
				CustomerName:   firstNonEmptyStr(created.CustomerName, created.CustomerPhone, "Caller"),
				CustomerPhone:  created.CustomerPhone,
				SmartCategory:  firstNonEmptyStr(created.ProductTopic, created.Source),
				Priority:       created.Priority,
				EscalationTier: "P0",
				TeamName:       "Call Dispatch Queue",
				Reason:         created.AssignmentReason,
				LatestMessage:  recNote,
				ConversationID: alertConvID,
			})
		}

		invalidateDashboardCachePG(a)
		if a.Hub != nil {
			a.Hub.Emit("call_queue:updated", map[string]any{"id": created.ID, "action": "created"})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "item": created})

	case "open_in_inbox":
		id := strings.TrimSpace(anyToStr(body["id"]))
		item, found := getCallDispatchItemByIDPG(r.Context(), a, id)
		if !found {
			runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Queue item not found."})
			return
		}
		if item.AssignedStaffID == nil || strings.TrimSpace(*item.AssignedStaffID) == "" {
			res, err := a.Pool.Exec(r.Context(), `
				UPDATE conversations.call_dispatch_queue
				SET assigned_staff_id = $1,
				    assigned_staff_name = $2,
				    status = 'IN_PROGRESS',
				    picked_up_at = COALESCE(picked_up_at, $3),
				    updated_at = $4
				WHERE id = $5
				  AND (assigned_staff_id IS NULL OR BTRIM(assigned_staff_id) = '' OR assigned_staff_id = $1)
			`, user.ID, user.Name, nowISO, nowISO, id)
			refreshed, _ := getCallDispatchItemByIDPG(r.Context(), a, id)
			if err != nil || res.RowsAffected() == 0 {
				ownerName := firstNonEmptyStr(refreshed.AssignedStaffName, "another team member")
				runtime.WriteJSON(w, http.StatusConflict, map[string]any{
					"ok":             false,
					"alreadyClaimed": true,
					"error":          fmt.Sprintf("Already accepted by %s (first-come, first-serve).", ownerName),
				})
				return
			}
			item = refreshed
		}

		phone := normalizeWhatsAppPhoneGo(item.CustomerPhone)
		if phone == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "This call query has no valid WhatsApp phone number.",
			})
			return
		}

		ownerID := user.ID
		if item.AssignedStaffID != nil && *item.AssignedStaffID != "" {
			ownerID = *item.AssignedStaffID
		}
		ownerName := firstNonEmptyStr(item.AssignedStaffName, user.Name)
		custName := firstNonEmptyStr(item.CustomerName, phone)

		upsertSyncedContactFullPG(r.Context(), a, syncedContactInput{
			Phone:              phone,
			Name:               custName,
			Source:             "MANUAL",
			PreferredStaffID:   &ownerID,
			PreferredStaffName: &ownerName,
			LastContactedAt:    nowISO,
		})

		convID, _, _, convFound := findConversationByPhoneFlexiblePG(r.Context(), a, phone)
		if !convFound {
			custID, _ := findOrCreateCustomerForPhonePG(r.Context(), a, phone, custName, nowISO, "New Lead")
			convID = randomHexID("conv_", 4)
			preview := fmt.Sprintf("Call Queue (%s): %s", item.Source, firstNonEmptyStr(item.ProductTopic, item.Notes))
			if len([]rune(preview)) > 140 {
				preview = string([]rune(preview)[:140])
			}
			var custIDArg *string
			if custID != "" {
				custIDArg = &custID
			}
			_, _ = a.Pool.Exec(r.Context(), `
				INSERT INTO conversations.conversations (
					id, customer_phone, customer_name, customer_id, status, priority, smart_category,
					assigned_staff_id, assigned_staff_name, assigned_team_id, assigned_team_name,
					escalation_level, waiting_since, unread_count, last_message_preview, last_message_at, created_at
				) VALUES ($1, $2, $3, $4, 'ASSIGNED', $5, 'General Enquiry', $6, $7, 'team_sales', 'Sales Team', 'P0', NULL, 0, $8, $9, $10)
			`, convID, phone, custName, custIDArg, item.Priority, ownerID, ownerName, preview, nowISO, nowISO)

			teamSales := "team_sales"
			asgReason := firstNonEmptyStr(item.AssignmentReason, "Picked up from Call Dispatch Queue by "+user.Name)
			logConversationAssignmentPG(r.Context(), a, logAssignmentInput{
				ConversationID:   convID,
				CustomerPhone:    phone,
				CustomerName:     custName,
				ToStaffID:        &ownerID,
				ToStaffName:      ownerName,
				ToTeamID:         &teamSales,
				ToTeamName:       "Sales Team",
				EscalationLevel:  "P0",
				AssignmentSource: "CALL_DISPATCH_QUEUE",
				AssignedByName:   user.Name,
				Reason:           asgReason,
				AssignedAt:       nowISO,
			})
		}

		noteAttachments := make([]map[string]any, 0)
		seenKeys := make(map[string]bool)
		pushAtt := func(att map[string]any, key string) {
			k := strings.TrimSpace(key)
			if k != "" {
				if seenKeys[k] {
					return
				}
				seenKeys[k] = true
			}
			noteAttachments = append(noteAttachments, att)
		}

		if item.RecordingUrl != "" {
			pushAtt(map[string]any{
				"kind":     "AUDIO",
				"url":      item.RecordingUrl,
				"fileName": firstNonEmptyStr(item.RecordingFileName, "Call Recording"),
				"mimeType": firstNonEmptyStr(item.RecordingMimeType, "audio/mpeg"),
			}, "url:"+item.RecordingUrl)
		}
		if item.AttachmentUrl != "" {
			combined := strings.ToLower(item.AttachmentName + " " + item.AttachmentUrl)
			kind := "DOCUMENT"
			if cqImageExtRe.MatchString(combined) {
				kind = "IMAGE"
			} else if cqVideoExtRe.MatchString(combined) {
				kind = "VIDEO"
			} else if cqAudioExtRe.MatchString(combined) {
				kind = "AUDIO"
			}
			pushAtt(map[string]any{
				"kind":     kind,
				"url":      item.AttachmentUrl,
				"fileName": firstNonEmptyStr(item.AttachmentName, "Attachment"),
				"mimeType": "",
			}, "url:"+item.AttachmentUrl)
		}

		// Attach OWNER_FORWARD items from customer_shared_media created near the call queue item.
		tail10 := phoneSuffix10(phone)
		itemCreatedMs := time.Now().UTC().UnixMilli()
		if t, err := parseISOAny(item.CreatedAt); err == nil {
			itemCreatedMs = t.UnixMilli()
		}
		vRows, vErr := a.Pool.Query(r.Context(), `
			SELECT id, COALESCE(wa_media_id, ''), COALESCE(local_media_id, ''), COALESCE(item_kind, 'DOCUMENT'),
			       COALESCE(title, ''), COALESCE(caption, ''), COALESCE(mime_type, ''),
			       latitude, longitude, COALESCE(location_address, ''), COALESCE(maps_url, ''), COALESCE(created_at, '')
			FROM conversations.customer_shared_media
			WHERE source_type = 'OWNER_FORWARD'
			  AND (conversation_id = $1 OR customer_phone = $2 OR ($3 != '' AND RIGHT(REGEXP_REPLACE(customer_phone, '[^0-9]', '', 'g'), 10) = $3))
			ORDER BY created_at DESC
			LIMIT 25
		`, convID, phone, tail10)
		if vErr == nil {
			for vRows.Next() {
				var (
					vID, waID, locID, kind, title, caption, mime, locAddr, mapsURL, vCreated string
					lat, lng                                                                *float64
				)
				if vRows.Scan(&vID, &waID, &locID, &kind, &title, &caption, &mime, &lat, &lng, &locAddr, &mapsURL, &vCreated) != nil {
					continue
				}
				if vt, err := parseISOAny(vCreated); err == nil {
					diff := vt.UnixMilli() - itemCreatedMs
					if diff < 0 {
						diff = -diff
					}
					if diff > 2*60*60*1000 {
						continue
					}
				}
				upperKind := strings.ToUpper(strings.TrimSpace(kind))
				if upperKind == "LOCATION" {
					key := "id:" + vID
					if mapsURL != "" {
						key = "map:" + mapsURL
					}
					pushAtt(map[string]any{
						"kind":      "LOCATION",
						"title":     firstNonEmptyStr(title, "Shared Location"),
						"address":   locAddr,
						"latitude":  lat,
						"longitude": lng,
						"mapsUrl":   mapsURL,
						"caption":   caption,
					}, key)
				} else {
					mID := firstNonEmptyStr(locID, waID)
					if mID != "" {
						mURL := "/api/media/" + url.PathEscape(mID)
						att := map[string]any{
							"kind":     upperKind,
							"url":      mURL,
							"fileName": firstNonEmptyStr(title, upperKind),
							"mimeType": mime,
							"caption":  caption,
						}
						if locID != "" {
							att["mediaId"] = locID
						}
						if waID != "" {
							att["waMediaId"] = waID
						}
						dedupKey := "url:" + mURL
						if waID != "" {
							dedupKey = "wa:" + waID
						} else if locID != "" {
							dedupKey = "loc:" + locID
						}
						pushAtt(att, dedupKey)
					}
				}
			}
			vRows.Close()
		}

		noteParts := []string{
			fmt.Sprintf("*Call / External Query Intake (%s)*", item.Source),
			fmt.Sprintf("* *Dropped by:* %s", item.SubmittedByName),
		}
		if item.ProductTopic != "" {
			noteParts = append(noteParts, fmt.Sprintf("* *Topic / Product:* %s", item.ProductTopic))
		}
		if item.Notes != "" {
			noteParts = append(noteParts, fmt.Sprintf("* *Notes:* %s", item.Notes))
		}
		noteLines := strings.Join(noteParts, "\n")
		metaMap := map[string]any{
			"isLeadIntakeNote": true,
			"callQueueId":      item.ID,
		}
		if len(noteAttachments) > 0 {
			metaMap["attachments"] = noteAttachments
		}
		if item.RecordingUrl != "" {
			metaMap["mediaType"] = "AUDIO"
			metaMap["mediaUrl"] = item.RecordingUrl
			metaMap["fileName"] = firstNonEmptyStr(item.RecordingFileName, "Call Recording")
			metaMap["mimeType"] = firstNonEmptyStr(item.RecordingMimeType, "audio/mpeg")
		}
		metaBytes, _ := json.Marshal(metaMap)

		_, _ = a.Pool.Exec(r.Context(), `
			INSERT INTO conversations.messages (
				id, conversation_id, direction, sender_type, sender_name, message_type,
				billing_category, body, metadata_json, delivery_status, created_at
			) VALUES ($1, $2, 'INTERNAL', 'STAFF_NOTE', $3, 'INTERNAL_NOTE', 'INTERNAL', $4, $5, 'SAVED', $6)
		`, randomHexID("msg_cq_", 4), convID, user.Name, noteLines, string(metaBytes), nowISO)

		_, _ = a.Pool.Exec(r.Context(), `
			UPDATE conversations.call_dispatch_queue
			SET conversation_id = $1,
			    status = CASE WHEN status = 'PENDING' THEN 'IN_PROGRESS' ELSE status END,
			    picked_up_at = COALESCE(picked_up_at, $2),
			    updated_at = $3
			WHERE id = $4
		`, convID, nowISO, nowISO, item.ID)

		invalidateDashboardCachePG(a)
		if a.Hub != nil {
			a.Hub.Emit("call_queue:updated", map[string]any{"id": item.ID, "action": "linked", "conversationId": convID})
			a.Hub.Emit("note:new", map[string]any{"conversationId": convID, "senderName": user.Name, "noteText": noteLines})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "conversationId": convID})

	case "pick_up":
		id := strings.TrimSpace(anyToStr(body["id"]))
		existing, found := getCallDispatchItemByIDPG(r.Context(), a, id)
		if !found {
			runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Queue item not found."})
			return
		}
		_ = existing
		res, err := a.Pool.Exec(r.Context(), `
			UPDATE conversations.call_dispatch_queue
			SET assigned_staff_id = $1,
			    assigned_staff_name = $2,
			    status = 'IN_PROGRESS',
			    picked_up_at = COALESCE(picked_up_at, $3),
			    updated_at = $4
			WHERE id = $5
			  AND (assigned_staff_id IS NULL OR BTRIM(assigned_staff_id) = '' OR assigned_staff_id = $1)
		`, user.ID, user.Name, nowISO, nowISO, id)
		refreshed, _ := getCallDispatchItemByIDPG(r.Context(), a, id)
		if err != nil || res.RowsAffected() == 0 {
			ownerName := firstNonEmptyStr(refreshed.AssignedStaffName, "another team member")
			runtime.WriteJSON(w, http.StatusConflict, map[string]any{
				"ok":                 false,
				"alreadyClaimed":     true,
				"claimedByStaffName": ownerName,
				"error":              fmt.Sprintf("Already accepted by %s (first-come, first-serve).", ownerName),
				"item":               refreshed,
			})
			return
		}
		invalidateDashboardCachePG(a)
		if a.Hub != nil {
			a.Hub.Emit("call_queue:updated", map[string]any{"id": refreshed.ID, "action": "picked_up"})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "item": refreshed})

	case "reassign":
		id := strings.TrimSpace(anyToStr(body["id"]))
		targetStaffID := strings.TrimSpace(anyToStr(body["targetStaffId"]))
		var target *callQueueStaffListItemDTO
		for _, s := range listActiveNonClientStaffWithAvailabilityPG(r.Context(), a) {
			if s.ID == targetStaffID {
				cp := s
				target = &cp
				break
			}
		}
		if target == nil {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Select a valid teammate."})
			return
		}
		if strings.EqualFold(target.Role, "DEV") && target.ID != user.ID && !auth.CanAssignToDev(user.Role) {
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Only a DEV account can assign items to a DEV account."})
			return
		}
		res, err := a.Pool.Exec(r.Context(), `
			UPDATE conversations.call_dispatch_queue
			SET assigned_staff_id = $1,
			    assigned_staff_name = $2,
			    assignment_reason = $3,
			    status = CASE WHEN status = 'RESOLVED' THEN 'PENDING' ELSE status END,
			    updated_at = $4
			WHERE id = $5
		`, target.ID, target.Name, "Reassigned by "+user.Name, nowISO, id)
		if err != nil || res.RowsAffected() == 0 {
			runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Queue item not found."})
			return
		}
		updated, _ := getCallDispatchItemByIDPG(r.Context(), a, id)
		if target.ID != user.ID {
			targetConv := "/dashboard/call-queue"
			if updated.ConversationID != nil && *updated.ConversationID != "" {
				targetConv = *updated.ConversationID
			}
			createStaffNotificationPG(r.Context(), a, target.ID, "CALLBACK", targetConv, updated.ID,
				user.Name, firstNonEmptyStr(updated.CustomerName, updated.CustomerPhone),
				fmt.Sprintf("Call query reassigned to you by %s: %s", user.Name, firstNonEmptyStr(updated.ProductTopic, updated.Notes)))
		}
		invalidateDashboardCachePG(a)
		if a.Hub != nil {
			a.Hub.Emit("call_queue:updated", map[string]any{"id": updated.ID, "action": "reassigned"})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "item": updated})

	case "resolve":
		id := strings.TrimSpace(anyToStr(body["id"]))
		resNotes := firstNonEmptyStr(anyToStr(body["resolutionNotes"]), "Handled and resolved.")
		res, err := a.Pool.Exec(r.Context(), `
			UPDATE conversations.call_dispatch_queue
			SET status = 'RESOLVED',
			    resolution_notes = $1,
			    resolved_by_name = $2,
			    resolved_at = $3,
			    updated_at = $4
			WHERE id = $5
		`, resNotes, user.Name, nowISO, nowISO, id)
		if err != nil || res.RowsAffected() == 0 {
			runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Queue item not found."})
			return
		}
		updated, _ := getCallDispatchItemByIDPG(r.Context(), a, id)
		invalidateDashboardCachePG(a)
		if a.Hub != nil {
			a.Hub.Emit("call_queue:updated", map[string]any{"id": updated.ID, "action": "resolve"})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "item": updated})

	case "reopen":
		id := strings.TrimSpace(anyToStr(body["id"]))
		res, err := a.Pool.Exec(r.Context(), `
			UPDATE conversations.call_dispatch_queue
			SET status = 'PENDING',
			    resolved_at = NULL,
			    updated_at = $1
			WHERE id = $2
		`, nowISO, id)
		if err != nil || res.RowsAffected() == 0 {
			runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Queue item not found."})
			return
		}
		updated, _ := getCallDispatchItemByIDPG(r.Context(), a, id)
		invalidateDashboardCachePG(a)
		if a.Hub != nil {
			a.Hub.Emit("call_queue:updated", map[string]any{"id": updated.ID, "action": "reopen"})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "item": updated})

	default:
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Unsupported action"})
	}
}
