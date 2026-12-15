package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

var (
	userAvailabilityColsMu   sync.Mutex
	userAvailabilityColsDone bool
)

func ensureUserAvailabilityColumnsPG(ctx context.Context, pool *pgxpool.Pool) {
	if pool == nil {
		return
	}
	userAvailabilityColsMu.Lock()
	defer userAvailabilityColsMu.Unlock()
	if userAvailabilityColsDone {
		return
	}
	if _, err := pool.Exec(ctx, `ALTER TABLE core_auth.users ADD COLUMN IF NOT EXISTS availability_status TEXT NOT NULL DEFAULT 'ONLINE'`); err != nil {
		return
	}
	if _, err := pool.Exec(ctx, `ALTER TABLE core_auth.users ADD COLUMN IF NOT EXISTS availability_until TEXT`); err != nil {
		return
	}
	if _, err := pool.Exec(ctx, `ALTER TABLE core_auth.users ADD COLUMN IF NOT EXISTS availability_note TEXT DEFAULT ''`); err != nil {
		return
	}
	userAvailabilityColsDone = true
}

func resolveEffectiveAvailabilityStatus(rawStatus string, untilISO *string, now time.Time) string {
	norm := strings.ToUpper(strings.TrimSpace(rawStatus))
	if norm != "LUNCH" && norm != "AWAY" && norm != "ON_LEAVE" {
		norm = "ONLINE"
	}
	if norm == "ONLINE" {
		return "ONLINE"
	}
	if untilISO != nil && strings.TrimSpace(*untilISO) != "" {
		if t, err := parseISOAny(strings.TrimSpace(*untilISO)); err == nil {
			if !t.After(now) {
				return "ONLINE"
			}
		}
	}
	return norm
}

func HandleProfileGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user, ok := requireActiveUser(a, w, r)
	if !ok {
		return
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok": true,
		"profile": map[string]any{
			"id":             user.ID,
			"name":           user.Name,
			"email":          user.Email,
			"whatsappNumber": user.WhatsAppNumber,
			"department":     user.Department,
			"role":           user.Role,
		},
	})
}

func HandleProfilePATCH(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user, ok := requireActiveUser(a, w, r)
	if !ok {
		return
	}
	raw, _ := runtime.ReadLimitedBody(r, 64*1024)
	var body struct {
		Name           *string `json:"name"`
		WhatsAppNumber *string `json:"whatsappNumber"`
		Department     *string `json:"department"`
	}
	_ = json.Unmarshal(raw, &body)

	rawName := user.Name
	if body.Name != nil {
		rawName = *body.Name
	}
	name := strings.Join(strings.Fields(strings.TrimSpace(rawName)), " ")
	if len([]rune(name)) < 2 || len([]rune(name)) > 60 {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Name must be 2 to 60 characters."})
		return
	}

	rawPhone := user.WhatsAppNumber
	if body.WhatsAppNumber != nil {
		rawPhone = *body.WhatsAppNumber
	}
	valid, e164, _, phoneErr := auth.NormalizeWhatsAppNumber(rawPhone)
	if !valid {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": phoneErr})
		return
	}

	rawDept := user.Department
	if body.Department != nil {
		rawDept = *body.Department
	}
	dept := strings.TrimSpace(rawDept)
	if len([]rune(dept)) > 60 {
		dept = string([]rune(dept)[:60])
	}
	if dept == "" {
		dept = "Sales & Support"
	}

	if a.Pool != nil {
		if _, err := a.Pool.Exec(r.Context(), `
			UPDATE core_auth.users
			SET name = $1, whatsapp_number = $2, department = $3
			WHERE id = $4
		`, name, e164, dept, user.ID); err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to update profile."})
			return
		}
		_, _ = a.Pool.Exec(r.Context(), `UPDATE conversations.team_members SET staff_name = $1 WHERE staff_id = $2`, name, user.ID)
		_, _ = a.Pool.Exec(r.Context(), `UPDATE conversations.conversations SET assigned_staff_name = $1 WHERE assigned_staff_id = $2`, name, user.ID)
		a.InvalidateUserSessions(user.ID)
		a.InvalidateTeamMapCache()
		invalidateActiveStaffCachePG(a)
		invalidateTeamsCachePG(a)
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func HandleProfileAvailabilityGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user, ok := requireActiveInternalUser(a, w, r)
	if !ok {
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":       true,
			"status":   "ONLINE",
			"untilIso": nil,
			"note":     "",
		})
		return
	}
	ensureUserAvailabilityColumnsPG(r.Context(), a.Pool)

	var rawStatus, untilRaw, noteRaw *string
	err := a.Pool.QueryRow(r.Context(), `
		SELECT availability_status, availability_until, COALESCE(availability_note, '')
		FROM core_auth.users
		WHERE id = $1 LIMIT 1
	`, user.ID).Scan(&rawStatus, &untilRaw, &noteRaw)
	if err != nil {
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":       true,
			"status":   "ONLINE",
			"untilIso": nil,
			"note":     "",
		})
		return
	}

	curStatus := "ONLINE"
	if rawStatus != nil && strings.TrimSpace(*rawStatus) != "" {
		curStatus = *rawStatus
	}
	note := ""
	if noteRaw != nil {
		note = *noteRaw
	}

	effective := resolveEffectiveAvailabilityStatus(curStatus, untilRaw, time.Now())
	if effective == "ONLINE" && curStatus != "ONLINE" {
		_, _ = a.Pool.Exec(r.Context(), `
			UPDATE core_auth.users
			SET availability_status = 'ONLINE', availability_until = NULL, availability_note = ''
			WHERE id = $1
		`, user.ID)
		_, _ = a.Pool.Exec(r.Context(), `UPDATE conversations.team_members SET is_available = 1 WHERE staff_id = $1`, user.ID)
		a.InvalidateUserSessions(user.ID)
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":       true,
			"status":   "ONLINE",
			"untilIso": nil,
			"note":     "",
		})
		return
	}

	var respUntil any
	respNote := ""
	if effective != "ONLINE" {
		if untilRaw != nil && strings.TrimSpace(*untilRaw) != "" {
			respUntil = *untilRaw
		}
		respNote = note
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"status":   effective,
		"untilIso": respUntil,
		"note":     respNote,
	})
}

func HandleProfileAvailabilityPATCH(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user, ok := requireActiveInternalUser(a, w, r)
	if !ok {
		return
	}
	ensureUserAvailabilityColumnsPG(r.Context(), a.Pool)
	raw, _ := runtime.ReadLimitedBody(r, 64*1024)
	var body struct {
		Status          string   `json:"status"`
		ReturnInMinutes *float64 `json:"returnInMinutes"`
		UntilISO        *string  `json:"untilIso"`
		Note            string   `json:"note"`
	}
	_ = json.Unmarshal(raw, &body)

	rawStatus := strings.ToUpper(strings.TrimSpace(body.Status))
	status := "ONLINE"
	if rawStatus == "LUNCH" || rawStatus == "AWAY" || rawStatus == "ON_LEAVE" {
		status = rawStatus
	}

	now := time.Now()
	var untilISO *string
	if status != "ONLINE" {
		if body.ReturnInMinutes != nil && *body.ReturnInMinutes > 0 {
			mins := *body.ReturnInMinutes
			if mins < 5 {
				mins = 5
			}
			if mins > 720 {
				mins = 720
			}
			u := now.Add(time.Duration(mins) * time.Minute).UTC().Format(time.RFC3339Nano)
			untilISO = &u
		} else if body.UntilISO != nil && strings.TrimSpace(*body.UntilISO) != "" {
			if t, err := parseISOAny(strings.TrimSpace(*body.UntilISO)); err == nil && t.After(now) {
				u := t.UTC().Format(time.RFC3339Nano)
				untilISO = &u
			}
		}
	}

	effective := resolveEffectiveAvailabilityStatus(status, untilISO, now)
	var nextUntil *string
	nextNote := ""
	if effective != "ONLINE" {
		nextUntil = untilISO
		nextNote = strings.TrimSpace(body.Note)
		if len([]rune(nextNote)) > 120 {
			nextNote = string([]rune(nextNote)[:120])
		}
	}

	if a.Pool != nil {
		if _, err := a.Pool.Exec(r.Context(), `
			UPDATE core_auth.users
			SET availability_status = $1, availability_until = $2, availability_note = $3
			WHERE id = $4
		`, effective, nextUntil, nextNote, user.ID); err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Could not update availability status."})
			return
		}
		isAvail := 0
		if effective == "ONLINE" {
			isAvail = 1
		}
		_, _ = a.Pool.Exec(r.Context(), `UPDATE conversations.team_members SET is_available = $1 WHERE staff_id = $2`, isAvail, user.ID)
		a.InvalidateUserSessions(user.ID)
		invalidateActiveStaffCachePG(a)
	}

	var respUntil any
	if nextUntil != nil {
		respUntil = *nextUntil
	}

	if a.Hub != nil {
		a.Hub.Emit("staff:availability_changed", map[string]any{
			"userId":   user.ID,
			"userName": user.Name,
			"status":   effective,
			"untilIso": respUntil,
		})
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"status":   effective,
		"untilIso": respUntil,
		"note":     nextNote,
	})
}
