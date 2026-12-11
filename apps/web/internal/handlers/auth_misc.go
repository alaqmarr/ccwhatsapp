package handlers

import (
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

func HandleAuthLogoutPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	tok := auth.ExtractSessionToken(r, false)
	if tok != "" {
		a.InvalidateSessionToken(tok)
		if a.Pool != nil {
			_, _ = a.Pool.Exec(r.Context(), `DELETE FROM core_auth.sessions WHERE token = $1`, tok)
		}
	}

	http.SetCookie(w, &http.Cookie{
		Name:     auth.SessionCookieName,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		Expires:  time.Unix(0, 0).UTC(),
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
	})
	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func HandleOnboardingPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user := a.CurrentUser(r.Context(), r, false)
	if user == nil {
		runtime.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "Unauthorized"})
		return
	}

	raw, _ := runtime.ReadLimitedBody(r, 64*1024)
	var body struct {
		StepID          string `json:"stepId"`
		MarkAllComplete bool   `json:"markAllComplete"`
	}
	_ = json.Unmarshal(raw, &body)

	full, err := a.Sessions.GetFullUserByID(r.Context(), user.ID)
	if err != nil || full == nil {
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "user": nil})
		return
	}

	stepSet := make(map[string]bool, len(full.OnboardingSteps)+1)
	nextSteps := make([]string, 0, len(full.OnboardingSteps)+1)
	for _, s := range full.OnboardingSteps {
		if s != "" && !stepSet[s] {
			stepSet[s] = true
			nextSteps = append(nextSteps, s)
		}
	}
	stepID := strings.TrimSpace(body.StepID)
	if stepID != "" && !stepSet[stepID] {
		stepSet[stepID] = true
		nextSteps = append(nextSteps, stepID)
	}

	completedAt := full.OnboardingCompletedAt
	if (body.MarkAllComplete || len(nextSteps) >= 6) && (completedAt == nil || *completedAt == "") {
		nowStr := time.Now().UTC().Format(time.RFC3339Nano)
		completedAt = &nowStr
	}

	stepsBytes, _ := json.Marshal(nextSteps)
	if a.Pool != nil {
		_, _ = a.Pool.Exec(r.Context(), `
			UPDATE core_auth.users
			SET onboarding_progress_json = $1, onboarding_completed_at = $2
			WHERE id = $3
		`, string(stepsBytes), completedAt, full.ID)
		a.InvalidateUserSessions(full.ID)
		if reloaded, err := a.Sessions.GetFullUserByID(r.Context(), full.ID); err == nil && reloaded != nil {
			runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "user": reloaded})
			return
		}
	}

	full.OnboardingSteps = nextSteps
	full.OnboardingCompletedAt = completedAt
	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "user": full})
}

func HandleMobilePushTokenPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user := a.CurrentUser(r.Context(), r, false)
	if user == nil || user.Status != "ACTIVE" || user.Role == "CLIENT" {
		runtime.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "Unauthorized"})
		return
	}
	raw, _ := runtime.ReadLimitedBody(r, 32*1024)
	var body struct {
		Token      string  `json:"token"`
		Platform   string  `json:"platform"`
		DeviceName *string `json:"deviceName"`
	}
	_ = json.Unmarshal(raw, &body)
	tok := strings.TrimSpace(body.Token)
	if tok == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Missing push token."})
		return
	}
	plat := strings.TrimSpace(body.Platform)
	if plat == "" {
		plat = "mobile"
	}
	if len([]rune(plat)) > 32 {
		plat = string([]rune(plat)[:32])
	}
	var devName *string
	if body.DeviceName != nil && strings.TrimSpace(*body.DeviceName) != "" {
		d := strings.TrimSpace(*body.DeviceName)
		if len([]rune(d)) > 120 {
			d = string([]rune(d)[:120])
		}
		devName = &d
	}
	if a.Pool != nil {
		nowISO := time.Now().UTC().Format(time.RFC3339Nano)
		_, err := a.Pool.Exec(r.Context(), `
			INSERT INTO core_auth.staff_push_tokens (token, staff_id, platform, device_name, created_at, updated_at)
			VALUES ($1, $2, $3, $4, $5, $6)
			ON CONFLICT (token) DO UPDATE SET
				staff_id = EXCLUDED.staff_id,
				platform = EXCLUDED.platform,
				device_name = EXCLUDED.device_name,
				updated_at = EXCLUDED.updated_at
		`, tok, user.ID, plat, devName, nowISO, nowISO)
		if err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to register push token."})
			return
		}
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func HandleMobilePushTokenDELETE(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user := a.CurrentUser(r.Context(), r, false)
	if user == nil {
		runtime.WriteJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "Unauthorized"})
		return
	}
	raw, _ := runtime.ReadLimitedBody(r, 32*1024)
	var body struct {
		Token string `json:"token"`
	}
	_ = json.Unmarshal(raw, &body)
	tok := strings.TrimSpace(body.Token)
	if tok != "" && a.Pool != nil {
		_, _ = a.Pool.Exec(r.Context(), `DELETE FROM core_auth.staff_push_tokens WHERE token = $1`, tok)
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}
