package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"golang.org/x/crypto/bcrypt"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

var reValidEmailFormat = regexp.MustCompile(`^[^\s@]+@[^\s@]+\.[^\s@]{2,}$`)

func isAllowedStaffEmailFormat(email string) bool {
	clean := strings.ToLower(strings.TrimSpace(email))
	if len(clean) < 5 || len(clean) > 254 {
		return false
	}
	return reValidEmailFormat.MatchString(clean)
}

func resolveTeamEnrollmentForDeptAndRole(deptRaw, role string) (teamID, tier string) {
	dept := strings.ToLower(deptRaw)
	switch {
	case strings.Contains(dept, "machine") || strings.Contains(dept, "ce53"):
		teamID = "team_ce53_machines"
	case strings.Contains(dept, "fab") || strings.Contains(dept, "custom") || strings.Contains(dept, "workshop"):
		teamID = "team_custom_fab"
	case strings.Contains(dept, "dispatch") || strings.Contains(dept, "billing") || strings.Contains(dept, "account") || strings.Contains(dept, "order") || strings.Contains(dept, "support"):
		teamID = "team_support"
	default:
		teamID = "team_sales"
	}
	switch role {
	case "SUPERADMIN":
		tier = "P2"
	case "MANAGER", "ADMIN":
		tier = "P1"
	default:
		tier = "P0"
	}
	return teamID, tier
}

func HandleStaffGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, ok := requireActiveInternalUser(a, w, r)
	if !ok {
		return
	}

	cKey := "staff:" + poolCacheKeyPrefix(a) + user.Role
	okCache := getOrComputeJSONCache(ctx, w, cKey, 8*time.Second, func(ctx context.Context) (any, error) {
		accounts, err := a.Sessions.ListAllStaffAccounts(ctx)
		if err != nil {
			return nil, err
		}

		if !auth.IsSuperAdminCapable(user.Role) {
			allowDevAssign := auth.CanAssignToDev(user.Role)
			slim := make([]map[string]any, 0, len(accounts))
			for _, acc := range accounts {
				if acc.Status == "ACTIVE" && acc.Role != "CLIENT" && (acc.Role != "DEV" || allowDevAssign) {
					slim = append(slim, map[string]any{
						"id":         acc.ID,
						"name":       acc.Name,
						"email":      acc.Email,
						"role":       acc.Role,
						"department": acc.Department,
					})
				}
			}
			return map[string]any{
				"ok":         true,
				"viewerRole": user.Role,
				"staff":      slim,
			}, nil
		}

		return map[string]any{
			"ok":         true,
			"viewerRole": user.Role,
			"staff":      accounts,
		}, nil
	})
	if !okCache {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to list staff"})
	}
}

func HandleStaffPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, ok := requireRole(a, w, r, "Only SUPERADMIN or DEV can approve or modify staff accounts.", "SUPERADMIN", "DEV")
	if !ok {
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "Database unavailable"})
		return
	}

	raw, _ := runtime.ReadLimitedBody(r, 256*1024)
	var body map[string]any
	if err := json.Unmarshal(raw, &body); err != nil || body == nil {
		body = map[string]any{}
	}

	action := strings.TrimSpace(jdCleanStr(body["action"], 64))

	if action == "create_dev" {
		if !auth.IsDevRole(user.Role) {
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
				"ok":    false,
				"error": "Only an active DEV account can create another DEV account.",
			})
			return
		}
		if user.Status != "ACTIVE" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "Only an active DEV account can create another DEV account.",
			})
			return
		}
		cleanName := strings.TrimSpace(jdCleanStr(body["name"], 255))
		cleanEmail := strings.ToLower(strings.TrimSpace(jdCleanStr(body["email"], 255)))
		waNum := strings.TrimSpace(jdCleanStr(body["whatsappNumber"], 64))
		password := jdCleanStr(body["password"], 255)

		if cleanName == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Full name is required."})
			return
		}
		if !isAllowedStaffEmailFormat(cleanEmail) {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Please enter a valid email address."})
			return
		}
		validPhone, e164Phone, _, phoneErr := auth.NormalizeWhatsAppNumber(waNum)
		if !validPhone {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": phoneErr})
			return
		}
		if len(password) < 6 {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Password must be at least 6 characters."})
			return
		}
		if len([]byte(password)) > 72 {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Password must be at most 72 characters."})
			return
		}

		var existingID string
		errDup := a.Pool.QueryRow(ctx, `SELECT id FROM core_auth.users WHERE LOWER(email) = $1 LIMIT 1`, cleanEmail).Scan(&existingID)
		if errDup == nil && existingID != "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "An account with this email already exists."})
			return
		}

		hashBytes, err := bcrypt.GenerateFromPassword([]byte(password), 10)
		if err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to hash password"})
			return
		}
		newUserID := randomHexID("usr_dev_", 4)
		nowISO := time.Now().UTC().Format(time.RFC3339Nano)

		_, err = a.Pool.Exec(ctx, `
			INSERT INTO core_auth.users (
				id, name, email, whatsapp_number, password_hash, role, status,
				department, email_verified_at, approved_by_id, approved_by_name, approved_at,
				onboarding_completed_at, created_at
			) VALUES ($1, $2, $3, $4, $5, 'DEV', 'ACTIVE', 'Platform Engineering & Dev', $6, $7, $8, $9, $10, $11)
		`, newUserID, cleanName, cleanEmail, e164Phone, string(hashBytes), nowISO, user.ID, user.Name+" (DEV)", nowISO, nowISO, nowISO)
		if err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to create DEV account"})
			return
		}

		created, _ := a.Sessions.GetFullUserByID(ctx, newUserID)
		invalidateActiveStaffCachePG(a)
		invalidateStaffCachePG(a)
		invalidateTeamsCachePG(a)
		if a.Hub != nil && created != nil {
			a.Hub.Emit("staff:approval_changed", map[string]any{
				"targetUserId": created.ID,
				"status":       created.Status,
				"role":         created.Role,
				"approvedBy":   user.Name,
			})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "created": created})
		return
	}

	if action == "toggle_assignments" {
		targetID := strings.TrimSpace(jdCleanStr(body["targetUserId"], 255))
		enabled, _ := body["assignmentsEnabled"].(bool)
		target, _ := a.Sessions.GetFullUserByID(ctx, targetID)
		if target == nil {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Staff account not found."})
			return
		}
		if target.Role == "DEV" && user.Role != "DEV" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "Only a DEV account can modify assignment settings for another DEV account.",
			})
			return
		}
		flag := int64(0)
		if enabled {
			flag = 1
		}
		_, _ = a.Pool.Exec(ctx, `UPDATE core_auth.users SET assignments_enabled = $1 WHERE id = $2`, flag, target.ID)
		_, _ = a.Pool.Exec(ctx, `UPDATE conversations.team_members SET is_available = $1 WHERE staff_id = $2`, flag, target.ID)
		a.InvalidateUserSessions(target.ID)

		updated, _ := a.Sessions.GetFullUserByID(ctx, target.ID)
		invalidateActiveStaffCachePG(a)
		invalidateStaffCachePG(a)
		invalidateTeamsCachePG(a)
		if a.Hub != nil && updated != nil {
			a.Hub.Emit("staff:approval_changed", map[string]any{
				"targetUserId":       updated.ID,
				"status":             updated.Status,
				"role":               updated.Role,
				"assignmentsEnabled": updated.AssignmentsEnabled,
				"approvedBy":         user.Name,
			})
		}
		verb := "Turned off"
		if enabled {
			verb = "Enabled"
		}
		dispName := "member"
		if updated != nil && updated.Name != "" {
			dispName = updated.Name
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":      true,
			"updated": updated,
			"message": verb + ` assignments and leads for "` + dispName + `".`,
		})
		return
	}

	if action == "toggle_chat_filter" {
		targetID := strings.TrimSpace(jdCleanStr(body["targetUserId"], 255))
		enabled, _ := body["chatFilterEnabled"].(bool)
		target, _ := a.Sessions.GetFullUserByID(ctx, targetID)
		if target == nil {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Staff account not found."})
			return
		}
		if target.Role == "DEV" || target.Role == "SUPERADMIN" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "DEV and SUPERADMIN accounts always keep full chat filter access.",
			})
			return
		}
		flag := int64(0)
		if enabled {
			flag = 1
		}
		_, _ = a.Pool.Exec(ctx, `UPDATE core_auth.users SET chat_filter_enabled = $1 WHERE id = $2`, flag, target.ID)
		a.InvalidateUserSessions(target.ID)

		updated, _ := a.Sessions.GetFullUserByID(ctx, target.ID)
		invalidateActiveStaffCachePG(a)
		invalidateStaffCachePG(a)
		invalidateTeamsCachePG(a)
		if a.Hub != nil && updated != nil {
			a.Hub.Emit("staff:approval_changed", map[string]any{
				"targetUserId":      updated.ID,
				"status":            updated.Status,
				"role":              updated.Role,
				"chatFilterEnabled": updated.ChatFilterEnabled,
				"approvedBy":        user.Name,
			})
		}
		verb := "Hid"
		if enabled {
			verb = "Showed"
		}
		dispName := "member"
		if updated != nil && updated.Name != "" {
			dispName = updated.Name
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":      true,
			"updated": updated,
			"message": verb + ` chat filter options for "` + dispName + `".`,
		})
		return
	}

	if action == "delete_staff" {
		targetID := strings.TrimSpace(jdCleanStr(body["targetUserId"], 255))
		if user.ID == targetID {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "You cannot delete your own active account."})
			return
		}
		target, _ := a.Sessions.GetFullUserByID(ctx, targetID)
		if target == nil {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Staff account not found."})
			return
		}
		if target.Role == "DEV" && user.Role != "DEV" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "Only a DEV account can delete another DEV account.",
			})
			return
		}
		tx, txErr := a.Pool.Begin(ctx)
		if txErr != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to delete staff account."})
			return
		}
		defer func() {
			_ = tx.Rollback(ctx)
		}()
		if _, err := tx.Exec(ctx, `DELETE FROM core_auth.sessions WHERE user_id = $1`, target.ID); err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to clear staff sessions."})
			return
		}
		if _, err := tx.Exec(ctx, `DELETE FROM core_auth.email_verifications WHERE user_id = $1`, target.ID); err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to clear staff verifications."})
			return
		}
		if _, err := tx.Exec(ctx, `DELETE FROM core_auth.users WHERE id = $1`, target.ID); err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to delete staff account."})
			return
		}
		if _, err := tx.Exec(ctx, `DELETE FROM conversations.team_members WHERE staff_id = $1`, target.ID); err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to remove team memberships."})
			return
		}
		if _, err := tx.Exec(ctx, `
			UPDATE conversations.conversations
			SET assigned_staff_id = 'ACRIO',
			    assigned_staff_name = 'ACRIO',
			    assigned_team_id = NULL,
			    assigned_team_name = 'System (ACRIO)'
			WHERE assigned_staff_id = $1 AND status != 'RESOLVED'
		`, target.ID); err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to reassign active conversations."})
			return
		}
		if commitErr := tx.Commit(ctx); commitErr != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to commit staff deletion."})
			return
		}
		a.InvalidateUserSessions(target.ID)
		a.InvalidateTeamMapCache()

		invalidateActiveStaffCachePG(a)
		invalidateStaffCachePG(a)
		invalidateTeamsCachePG(a)
		if a.Hub != nil {
			a.Hub.Emit("staff:approval_changed", map[string]any{
				"targetUserId": target.ID,
				"status":       "DELETED",
				"deletedName":  target.Name,
				"approvedBy":   user.Name,
			})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":          true,
			"deletedName": target.Name,
			"message":     `Deleted account "` + target.Name + `".`,
		})
		return
	}

	targetID := strings.TrimSpace(jdCleanStr(body["targetUserId"], 255))
	decisionRaw := strings.ToUpper(strings.TrimSpace(jdCleanStr(body["decision"], 32)))
	switch decisionRaw {
	case "APPROVE", "REJECT", "SUSPEND":
	default:
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Invalid decision. Must be APPROVE, REJECT, or SUSPEND."})
		return
	}
	decision := decisionRaw
	target, _ := a.Sessions.GetFullUserByID(ctx, targetID)
	if target == nil {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Staff account not found."})
		return
	}
	if target.ID == user.ID && (decision == "SUSPEND" || decision == "REJECT") {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "You cannot suspend or reject your own active account."})
		return
	}

	assignedRole := strings.ToUpper(strings.TrimSpace(jdCleanStr(body["assignedRole"], 32)))
	finalRole := target.Role
	if assignedRole != "" {
		switch assignedRole {
		case "STAFF", "ADMIN", "MANAGER", "SUPERADMIN", "DEV", "CLIENT":
			finalRole = assignedRole
		default:
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Invalid assignedRole."})
			return
		}
	}
	if (target.Role == "DEV" || finalRole == "DEV") && user.Role != "DEV" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Only a DEV account can create, approve, or modify another DEV account.",
		})
		return
	}

	nowISO := time.Now().UTC().Format(time.RFC3339Nano)
	approvedByName := user.Name + " (" + user.Role + ")"

	if decision == "APPROVE" {
		_, err := a.Pool.Exec(ctx, `
			UPDATE core_auth.users
			SET status = 'ACTIVE',
			    role = $1,
			    approved_by_id = $2,
			    approved_by_name = $3,
			    approved_at = $4,
			    rejection_reason = NULL
			WHERE id = $5
		`, finalRole, user.ID, approvedByName, nowISO, target.ID)
		if err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to approve staff account"})
			return
		}
		a.InvalidateUserSessions(target.ID)
		a.InvalidateTeamMapCache()

		if finalRole != "DEV" {
			teamID, tier := resolveTeamEnrollmentForDeptAndRole(target.Department, finalRole)
			var existingMemberID string
			errTM := a.Pool.QueryRow(ctx, `
				SELECT id FROM conversations.team_members WHERE team_id = $1 AND staff_id = $2 LIMIT 1
			`, teamID, target.ID).Scan(&existingMemberID)
			if errTM == nil && existingMemberID != "" {
				_, _ = a.Pool.Exec(ctx, `
					UPDATE conversations.team_members
					SET staff_name = $1, staff_email = $2, tier = $3, is_available = 1
					WHERE id = $4
				`, target.Name, target.Email, tier, existingMemberID)
			} else if errTM == pgx.ErrNoRows {
				tmID := randomHexID("tm_", 5)
				_, _ = a.Pool.Exec(ctx, `
					INSERT INTO conversations.team_members (
						id, team_id, staff_id, staff_name, staff_email, tier, max_active_chats, is_available, email_alerts_enabled, created_at
					) VALUES ($1, $2, $3, $4, $5, $6, 15, 1, 1, $7)
				`, tmID, teamID, target.ID, target.Name, target.Email, tier, nowISO)
			}
		}
	} else {
		nextStatus := "REJECTED"
		if decision == "SUSPEND" {
			nextStatus = "SUSPENDED"
		}
		reason := firstNonEmptyStr(strings.TrimSpace(jdCleanStr(body["reason"], 500)), "Account not approved by Superadmin.")
		_, _ = a.Pool.Exec(ctx, `
			UPDATE core_auth.users
			SET status = $1,
			    approved_by_id = $2,
			    approved_by_name = $3,
			    approved_at = $4,
			    rejection_reason = $5
			WHERE id = $6
		`, nextStatus, user.ID, approvedByName, nowISO, reason, target.ID)
		_, _ = a.Pool.Exec(ctx, `DELETE FROM core_auth.sessions WHERE user_id = $1`, target.ID)
		_, _ = a.Pool.Exec(ctx, `UPDATE conversations.team_members SET is_available = 0 WHERE staff_id = $1`, target.ID)
		a.InvalidateUserSessions(target.ID)
		a.InvalidateTeamMapCache()
	}

	updated, _ := a.Sessions.GetFullUserByID(ctx, target.ID)
	invalidateActiveStaffCachePG(a)
	invalidateStaffCachePG(a)
	invalidateTeamsCachePG(a)
	if a.Hub != nil && updated != nil {
		a.Hub.Emit("staff:approval_changed", map[string]any{
			"targetUserId": updated.ID,
			"status":       updated.Status,
			"role":         updated.Role,
			"approvedBy":   user.Name,
		})
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":      true,
		"updated": updated,
	})
}
