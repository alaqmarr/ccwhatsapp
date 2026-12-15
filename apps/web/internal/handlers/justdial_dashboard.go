package handlers

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"golang.org/x/sync/errgroup"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

type justdialLeadsStatsDTO struct {
	Total          int64 `json:"total"`
	NewCount       int64 `json:"newCount"`
	ContactedCount int64 `json:"contactedCount"`
	QuotedCount    int64 `json:"quotedCount"`
	ConvertedCount int64 `json:"convertedCount"`
	DndCount       int64 `json:"dndCount"`
	TodayCount     int64 `json:"todayCount"`
}

func canManageJustdialConfigGo(role string) bool {
	return auth.IsSuperAdminCapable(role) || role == "ADMIN" || role == "MANAGER"
}

const justdialLeadSelectCols = `
	id, COALESCE(leadid, ''), COALESCE(leadtype, ''), COALESCE(prefix, ''), COALESCE(name, ''),
	COALESCE(mobile, ''), COALESCE(phone, ''), COALESCE(normalized_phone, ''), COALESCE(email, ''),
	COALESCE(lead_date, ''), COALESCE(lead_time, ''), COALESCE(category, ''), COALESCE(city, ''),
	COALESCE(area, ''), COALESCE(brancharea, ''), COALESCE(dncmobile, 0), COALESCE(dncphone, 0),
	COALESCE(company, ''), COALESCE(pincode, ''), COALESCE(branchpin, ''), COALESCE(parentid, ''),
	COALESCE(status, 'New'), assigned_staff_id, COALESCE(assigned_staff_name, ''),
	COALESCE(claimed_by_id, ''), COALESCE(claimed_by_name, ''), claimed_at,
	COALESCE(notes, ''), conversation_id, COALESCE(request_method, 'POST'),
	COALESCE(received_at, ''), COALESCE(updated_at, '')
`

func scanJustdialLeadRow(scan func(dest ...any) error) (justdialLeadRecord, error) {
	var rec justdialLeadRecord
	err := scan(
		&rec.ID, &rec.LeadID, &rec.LeadType, &rec.Prefix, &rec.Name,
		&rec.Mobile, &rec.Phone, &rec.NormalizedPhone, &rec.Email,
		&rec.LeadDate, &rec.LeadTime, &rec.Category, &rec.City,
		&rec.Area, &rec.BranchArea, &rec.DncMobile, &rec.DncPhone,
		&rec.Company, &rec.Pincode, &rec.BranchPin, &rec.ParentID,
		&rec.Status, &rec.AssignedStaffID, &rec.AssignedStaffName,
		&rec.ClaimedByID, &rec.ClaimedByName, &rec.ClaimedAt,
		&rec.Notes, &rec.ConversationID, &rec.RequestMethod,
		&rec.ReceivedAt, &rec.UpdatedAt,
	)
	if err != nil {
		return justdialLeadRecord{}, err
	}
	switch rec.Status {
	case "New", "Contacted", "Quoted", "Converted", "Closed":
	default:
		rec.Status = "New"
	}
	return rec, nil
}

func getJustdialLeadByIDPG(ctx context.Context, a *runtime.App, id string) (*justdialLeadRecord, error) {
	if a == nil || a.Pool == nil {
		return nil, pgx.ErrNoRows
	}
	row := a.Pool.QueryRow(ctx, `SELECT `+justdialLeadSelectCols+` FROM crm_orders.justdial_leads WHERE id = $1 LIMIT 1`, id)
	rec, err := scanJustdialLeadRow(row.Scan)
	if err != nil {
		return nil, err
	}
	return &rec, nil
}

func HandleJustdialDashboardGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user, ok := requirePermission(a, w, r, "inbox:view")
	if !ok {
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Database unavailable"})
		return
	}

	ctx := r.Context()
	q := r.URL.Query()
	statusFilter := firstNonEmptyStr(q.Get("status"), "ALL")
	search := strings.TrimSpace(q.Get("search"))
	dndOnly := q.Get("dndOnly") == "1"
	limit := 250
	if rawLim := strings.TrimSpace(q.Get("limit")); rawLim != "" {
		if n, err := strconv.Atoi(rawLim); err == nil {
			if n < 1 {
				limit = 1
			} else if n > 500 {
				limit = 500
			} else {
				limit = n
			}
		}
	}

	devFlag := "0"
	if user.Role == "DEV" {
		devFlag = "1"
	}
	cacheKey := ""
	if statusFilter == "ALL" && search == "" && !dndOnly && limit == 250 {
		cacheKey = "justdial:" + poolCacheKeyPrefix(a) + devFlag + ":" + user.Role
	}

	okCache := getOrComputeJSONCache(ctx, w, cacheKey, 5*time.Second, func(ctx context.Context) (any, error) {
		where := make([]string, 0, 3)
		args := make([]any, 0, 4)
		addArg := func(v any) string {
			args = append(args, v)
			return "$" + strconv.Itoa(len(args))
		}

		if statusFilter != "" && statusFilter != "ALL" {
			where = append(where, "status = "+addArg(statusFilter))
		}
		if dndOnly {
			where = append(where, "(dncmobile = 1 OR dncphone = 1)")
		}
		if search != "" {
			pat := addArg("%" + search + "%")
			where = append(where, "(leadid ILIKE "+pat+" OR name ILIKE "+pat+" OR mobile ILIKE "+pat+" OR phone ILIKE "+pat+" OR company ILIKE "+pat+" OR category ILIKE "+pat+" OR city ILIKE "+pat+" OR area ILIKE "+pat+")")
		}

		sqlQuery := `SELECT ` + justdialLeadSelectCols + ` FROM crm_orders.justdial_leads`
		if len(where) > 0 {
			sqlQuery += ` WHERE ` + strings.Join(where, " AND ")
		}
		sqlQuery += ` ORDER BY received_at DESC LIMIT ` + strconv.Itoa(limit)

		leads := make([]justdialLeadRecord, 0)
		var leadsErr error
		now := time.Now()
		todayIst := now.In(istLocation).Format("2006-01-02")
		todayUTC := now.UTC().Format("2006-01-02")
		var stats justdialLeadsStatsDTO
		var allStaff []activeStaffOption

		eg, egCtx := errgroup.WithContext(ctx)
		eg.Go(func() error {
			rows, qErr := a.Pool.Query(egCtx, sqlQuery, args...)
			if qErr != nil {
				leadsErr = qErr
				return nil
			}
			defer rows.Close()
			for rows.Next() {
				if rec, sErr := scanJustdialLeadRow(rows.Scan); sErr == nil {
					leads = append(leads, rec)
				}
			}
			return nil
		})
		eg.Go(func() error {
			_ = a.Pool.QueryRow(egCtx, `
				SELECT COUNT(*),
				       COALESCE(SUM(CASE WHEN status = 'New' THEN 1 ELSE 0 END), 0),
				       COALESCE(SUM(CASE WHEN status = 'Contacted' THEN 1 ELSE 0 END), 0),
				       COALESCE(SUM(CASE WHEN status = 'Quoted' THEN 1 ELSE 0 END), 0),
				       COALESCE(SUM(CASE WHEN status = 'Converted' THEN 1 ELSE 0 END), 0),
				       COALESCE(SUM(CASE WHEN dncmobile = 1 OR dncphone = 1 THEN 1 ELSE 0 END), 0),
				       COALESCE(SUM(CASE WHEN lead_date = $1 OR SUBSTRING(received_at FROM 1 FOR 10) = $2 THEN 1 ELSE 0 END), 0)
				FROM crm_orders.justdial_leads
			`, todayIst, todayUTC).Scan(
				&stats.Total, &stats.NewCount, &stats.ContactedCount, &stats.QuotedCount,
				&stats.ConvertedCount, &stats.DndCount, &stats.TodayCount,
			)
			return nil
		})
		eg.Go(func() error {
			allStaff = listActiveNonClientStaffPG(egCtx, a)
			return nil
		})
		_ = eg.Wait()

		if leadsErr != nil {
			return nil, leadsErr
		}

		staffList := make([]activeStaffOption, 0, len(allStaff))
		for _, s := range allStaff {
			if s.Role != "DEV" || user.Role == "DEV" {
				staffList = append(staffList, s)
			}
		}

		feedbackEmail := "sales@classicconcepts.in"
		if a.Cfg != nil && strings.TrimSpace(a.Cfg.JustdialFeedbackEmail) != "" {
			feedbackEmail = strings.TrimSpace(a.Cfg.JustdialFeedbackEmail)
		}

		return map[string]any{
			"ok":           true,
			"leads":        leads,
			"stats":        stats,
			"staffList":    staffList,
			"canManageApi": canManageJustdialConfigGo(user.Role),
			"integration": map[string]any{
				"endpointUrl":   "https://api.ccapl.cc/v1/justdial/leads",
				"guidePdfUrl":   "/downloads/Classic-Concepts-Justdial-Leads-API-Guide.pdf",
				"feedbackEmail": feedbackEmail,
			},
		}, nil
	})
	if !okCache {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to list Justdial leads"})
	}
}

func HandleJustdialDashboardPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user, ok := requirePermission(a, w, r, "enquiries:reply")
	if !ok {
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "Database unavailable"})
		return
	}

	ctx := r.Context()
	rawBytes, _ := runtime.ReadLimitedBody(r, 1<<20)
	var body map[string]any
	if err := json.Unmarshal(rawBytes, &body); err != nil || body == nil {
		body = map[string]any{}
	}
	action := strings.TrimSpace(jdCleanStr(body["action"], 100))

	if action == "send_test_lead" {
		if !canManageJustdialConfigGo(user.Role) {
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
				"ok":    false,
				"error": "Manager or Admin role required.",
			})
			return
		}
		istNow := time.Now().In(istLocation)
		rndBytes := make([]byte, 3)
		_, _ = rand.Read(rndBytes)
		sampleID := "JDTEST" + strings.ToUpper(hex.EncodeToString(rndBytes))
		rawMap := map[string]any{
			"leadid":     sampleID,
			"leadtype":   "category",
			"prefix":     "Mr",
			"name":       "Sample Justdial Caller",
			"mobile":     "9848000111",
			"phone":      "04023456789",
			"email":      "sample.buyer@example.com",
			"date":       istNow.Format("2006-01-02"),
			"category":   "Acrylic Podium Manufacturers",
			"city":       "Hyderabad",
			"area":       "Secunderabad",
			"brancharea": "Ranigunj",
			"dncmobile":  0,
			"dncphone":   0,
			"company":    "Deccan Institutions",
			"pincode":    "500003",
			"time":       istNow.Format("15:04:05"),
			"branchpin":  "500003",
			"parentid":   "PXX40.XX40.TEST0001",
		}
		payload, ok := parseJustdialLeadPayload(rawMap)
		if !ok {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Missing required Justdial caller or leadid fields."})
			return
		}
		nowISO := time.Now().UTC().Format(time.RFC3339Nano)
		normalizedPhone := normalizeWhatsAppPhoneGo(firstNonEmptyStr(payload.Mobile, payload.Phone))
		recordID := randomHexID("jd_", 6)
		_, err := a.Pool.Exec(ctx, `
			INSERT INTO crm_orders.justdial_leads (
				id, leadid, leadtype, prefix, name, mobile, phone, normalized_phone,
				email, lead_date, category, city, area, brancharea, dncmobile, dncphone,
				company, pincode, lead_time, branchpin, parentid, status,
				raw_payload_json, request_method, received_at, updated_at
			) VALUES (
				$1, $2, $3, $4, $5, $6, $7, $8,
				$9, $10, $11, $12, $13, $14, $15, $16,
				$17, $18, $19, $20, $21, 'New',
				$22, 'TEST', $23, $24
			)
		`,
			recordID, payload.LeadID, payload.LeadType, payload.Prefix, payload.Name,
			payload.Mobile, payload.Phone, normalizedPhone,
			payload.Email, payload.LeadDate, payload.Category, payload.City,
			payload.Area, payload.BranchArea, payload.DncMobile, payload.DncPhone,
			payload.Company, payload.Pincode, payload.LeadTime, payload.BranchPin,
			payload.ParentID, payload.RawPayloadJSON, nowISO, nowISO,
		)
		if err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to insert test Justdial lead."})
			return
		}
		if normalizedPhone != "" {
			fullName := strings.TrimSpace(strings.TrimSpace(payload.Prefix + " " + payload.Name))
			upsertSyncedContactPG(ctx, a, syncedContactInput{
				Phone:       normalizedPhone,
				Name:        firstNonEmptyStr(fullName, payload.Company, normalizedPhone),
				Email:       payload.Email,
				CompanyName: payload.Company,
				City:        payload.City,
				Source:      "JUSTDIAL",
				Tags:        []string{"Justdial: " + payload.Category},
			})
		}
		saved, _ := getJustdialLeadByIDPG(ctx, a, recordID)
		invalidateJustdialCachePG(a)
		if a.Hub != nil && saved != nil {
			a.Hub.Emit("justdial:updated", map[string]any{
				"action": "inserted",
				"id":     saved.ID,
				"leadid": saved.LeadID,
				"status": saved.Status,
			})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "lead": saved})
		return
	}

	id := strings.TrimSpace(jdCleanStr(body["id"], 200))
	if id == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Lead ID is required."})
		return
	}
	existing, err := getJustdialLeadByIDPG(ctx, a, id)
	if err != nil || existing == nil {
		runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Justdial lead not found."})
		return
	}

	nowISO := time.Now().UTC().Format(time.RFC3339Nano)

	switch action {
	case "update_status":
		nextStatus := strings.TrimSpace(jdCleanStr(body["status"], 40))
		switch nextStatus {
		case "New", "Contacted", "Quoted", "Converted", "Closed":
		default:
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Invalid status value."})
			return
		}
		_, _ = a.Pool.Exec(ctx, `UPDATE crm_orders.justdial_leads SET status = $1, updated_at = $2 WHERE id = $3`, nextStatus, nowISO, id)
		updated, _ := getJustdialLeadByIDPG(ctx, a, id)
		invalidateJustdialCachePG(a)
		if a.Hub != nil {
			a.Hub.Emit("justdial:updated", map[string]any{"action": "updated", "id": id, "leadid": existing.LeadID, "status": nextStatus})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "lead": updated})
		return

	case "claim", "unclaim":
		if action == "claim" {
			_, _ = a.Pool.Exec(ctx, `UPDATE crm_orders.justdial_leads SET claimed_by_id = $1, claimed_by_name = $2, claimed_at = $3, updated_at = $4 WHERE id = $5`,
				user.ID, user.Name, nowISO, nowISO, id)
		} else {
			_, _ = a.Pool.Exec(ctx, `UPDATE crm_orders.justdial_leads SET claimed_by_id = '', claimed_by_name = '', claimed_at = NULL, updated_at = $1 WHERE id = $2`,
				nowISO, id)
		}
		updated, _ := getJustdialLeadByIDPG(ctx, a, id)
		invalidateJustdialCachePG(a)
		st := existing.Status
		if updated != nil {
			st = updated.Status
		}
		if a.Hub != nil {
			a.Hub.Emit("justdial:updated", map[string]any{"action": "updated", "id": id, "leadid": existing.LeadID, "status": st})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "lead": updated})
		return

	case "assign":
		var staffIDPtr *string
		staffName := ""
		if rawSID := strings.TrimSpace(jdCleanStr(body["staffId"], 120)); rawSID != "" {
			if rawSID != user.ID && !auth.HasPermission(user.Role, "inbox:assign_chats", user.Status) {
				runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Permission denied to assign leads to another teammate."})
				return
			}
			var foundRole string
			if a.Pool.QueryRow(ctx, `
				SELECT COALESCE(name, ''), COALESCE(role, '')
				FROM core_auth.users
				WHERE id = $1 AND status = 'ACTIVE' AND role != 'CLIENT'
				LIMIT 1
			`, rawSID).Scan(&staffName, &foundRole) != nil {
				runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Selected staff account was not found or is inactive."})
				return
			}
			if strings.EqualFold(foundRole, "DEV") && rawSID != user.ID && !auth.CanAssignToDev(user.Role) {
				runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Only Managers and Superadmins can assign leads to Dev accounts."})
				return
			}
			staffIDPtr = &rawSID
		}
		_, _ = a.Pool.Exec(ctx, `UPDATE crm_orders.justdial_leads SET assigned_staff_id = $1, assigned_staff_name = $2, updated_at = $3 WHERE id = $4`,
			staffIDPtr, staffName, nowISO, id)
		updated, _ := getJustdialLeadByIDPG(ctx, a, id)
		invalidateJustdialCachePG(a)
		st := existing.Status
		if updated != nil {
			st = updated.Status
		}
		if a.Hub != nil {
			a.Hub.Emit("justdial:updated", map[string]any{"action": "updated", "id": id, "leadid": existing.LeadID, "status": st})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "lead": updated})
		return

	case "save_notes":
		notes := strings.TrimSpace(jdCleanStr(body["notes"], 2000))
		_, _ = a.Pool.Exec(ctx, `UPDATE crm_orders.justdial_leads SET notes = $1, updated_at = $2 WHERE id = $3`, notes, nowISO, id)
		updated, _ := getJustdialLeadByIDPG(ctx, a, id)
		invalidateJustdialCachePG(a)
		st := existing.Status
		if updated != nil {
			st = updated.Status
		}
		if a.Hub != nil {
			a.Hub.Emit("justdial:updated", map[string]any{"action": "updated", "id": id, "leadid": existing.LeadID, "status": st})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "lead": updated})
		return

	case "start_whatsapp_chat":
		normalizedPhone := firstNonEmptyStr(existing.NormalizedPhone, normalizeWhatsAppPhoneGo(existing.Mobile), normalizeWhatsAppPhoneGo(existing.Phone))
		if normalizedPhone == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "This Justdial lead does not have a valid WhatsApp mobile number.",
			})
			return
		}

		fullName := strings.TrimSpace(strings.TrimSpace(existing.Prefix + " " + existing.Name))
		displayName := firstNonEmptyStr(fullName, existing.Company, normalizedPhone)

		var optIn *bool
		if existing.DncMobile == 1 {
			f := false
			optIn = &f
		}
		syncedID, _, _, syncedOK, _ := upsertSyncedContactFullPG(ctx, a, syncedContactInput{
			Phone:           normalizedPhone,
			Name:            displayName,
			Email:           existing.Email,
			CompanyName:     existing.Company,
			City:            existing.City,
			Source:          "JUSTDIAL",
			OptInMarketing:  optIn,
			LastContactedAt: nowISO,
		})
		var custIDPtr *string
		if syncedOK && syncedID != "" {
			custIDPtr = &syncedID
		}

		var conversationID string
		_ = a.Pool.QueryRow(ctx, `SELECT id FROM conversations.conversations WHERE customer_phone = $1 LIMIT 1`, normalizedPhone).Scan(&conversationID)

		previewLine := "Justdial Lead"
		if existing.Category != "" {
			previewLine = "Justdial Lead: " + existing.Category
		}
		if len(previewLine) > 140 {
			previewLine = previewLine[:140]
		}

		if conversationID == "" {
			conversationID = randomHexID("conv_", 4)
			tagsBytes, _ := json.Marshal([]string{"Classic Concepts", "Justdial Lead"})
			_, _ = a.Pool.Exec(ctx, `
				INSERT INTO conversations.conversations (
					id, customer_phone, customer_name, customer_id, status, priority, smart_category,
					assigned_staff_id, assigned_staff_name, assigned_team_name, escalation_level,
					unread_count, last_message_preview, last_message_at, waiting_since, window_expires_at,
					tags_json, created_at
				) VALUES ($1, $2, $3, $4, 'ASSIGNED', 'NORMAL', 'General Enquiry', $5, $6, 'Sales Team', 'P0', 0, $7, $8, NULL, NULL, $9, $10)
			`, conversationID, normalizedPhone, displayName, custIDPtr, user.ID, user.Name, previewLine, nowISO, string(tagsBytes), nowISO)
		}

		dndNote := ""
		if existing.DncMobile == 1 || existing.DncPhone == 1 {
			dndNote = " | DND Flagged (do not send bulk promos)"
		}
		var noteLines []string
		noteLines = append(noteLines, "Justdial Lead Opened ("+existing.LeadID+")"+dndNote)
		if existing.Category != "" {
			noteLines = append(noteLines, "Category: "+existing.Category)
		}
		if existing.Company != "" {
			noteLines = append(noteLines, "Company: "+existing.Company)
		}
		var locParts []string
		for _, p := range []string{existing.Area, existing.City, existing.Pincode} {
			if strings.TrimSpace(p) != "" {
				locParts = append(locParts, strings.TrimSpace(p))
			}
		}
		if len(locParts) > 0 {
			noteLines = append(noteLines, "Location: "+strings.Join(locParts, ", "))
		}
		if existing.Notes != "" {
			noteLines = append(noteLines, "Notes: "+existing.Notes)
		}
		noteBody := strings.Join(noteLines, "\n")
		metaBytes, _ := json.Marshal(map[string]any{
			"justdialLeadId":     existing.ID,
			"justdialExternalId": existing.LeadID,
		})

		_, _ = a.Pool.Exec(ctx, `
			INSERT INTO conversations.messages (
				id, conversation_id, direction, sender_type, sender_staff_id, sender_name,
				message_type, billing_category, body, metadata_json, delivery_status, created_at
			) VALUES ($1, $2, 'INTERNAL', 'STAFF', $3, $4, 'INTERNAL_NOTE', 'INTERNAL', $5, $6, 'SAVED', $7)
		`, randomHexID("msg_jd_ctx_", 4), conversationID, user.ID, user.Name, noteBody, string(metaBytes), nowISO)

		nextClaimID := firstNonEmptyStr(existing.ClaimedByID, user.ID)
		nextClaimName := firstNonEmptyStr(existing.ClaimedByName, user.Name)
		nextClaimAt := nowISO
		if existing.ClaimedAt != nil && strings.TrimSpace(*existing.ClaimedAt) != "" {
			nextClaimAt = *existing.ClaimedAt
		}
		_, _ = a.Pool.Exec(ctx, `
			UPDATE crm_orders.justdial_leads
			SET conversation_id = $1,
			    claimed_by_id = $2,
			    claimed_by_name = $3,
			    claimed_at = $4,
			    updated_at = $5
			WHERE id = $6
		`, conversationID, nextClaimID, nextClaimName, nextClaimAt, nowISO, id)

		updated, _ := getJustdialLeadByIDPG(ctx, a, id)
		invalidateJustdialCachePG(a)
		st := existing.Status
		if updated != nil {
			st = updated.Status
		}
		if a.Hub != nil {
			a.Hub.Emit("conversation:updated", map[string]any{"conversationId": conversationID})
			a.Hub.Emit("justdial:updated", map[string]any{"action": "updated", "id": id, "leadid": existing.LeadID, "status": st})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":             true,
			"conversationId": conversationID,
			"lead":           updated,
		})
		return

	case "delete":
		if !auth.IsSuperAdminCapable(user.Role) && user.Role != "ADMIN" {
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
				"ok":    false,
				"error": "Only Admin, Superadmin, or Dev can delete leads.",
			})
			return
		}
		_, _ = a.Pool.Exec(ctx, `DELETE FROM crm_orders.justdial_leads WHERE id = $1`, id)
		invalidateJustdialCachePG(a)
		if a.Hub != nil {
			a.Hub.Emit("justdial:updated", map[string]any{"action": "deleted", "id": id, "leadid": existing.LeadID})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
		return

	default:
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Unsupported Justdial action."})
	}
}
