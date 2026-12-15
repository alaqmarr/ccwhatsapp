package handlers

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"golang.org/x/crypto/bcrypt"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/ratelimit"
	"ccwhatsapp-web/internal/runtime"
)

func createSessionForUserPG(ctx context.Context, a *runtime.App, userID string) (string, error) {
	b := make([]byte, 28)
	_, _ = rand.Read(b)
	token := "ccsess_" + hex.EncodeToString(b)
	sesID := randomHexID("ses_", 4)
	now := time.Now().UTC()
	nowISO := now.Format("2006-01-02T15:04:05.000Z")
	expiresISO := now.Add(auth.SessionTTL).Format("2006-01-02T15:04:05.000Z")

	tx, err := a.Pool.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer func() {
		_ = tx.Rollback(ctx)
	}()

	if _, err := tx.Exec(ctx, `
		INSERT INTO core_auth.sessions (id, token, user_id, expires_at, created_at)
		VALUES ($1, $2, $3, $4, $5)
	`, sesID, token, userID, expiresISO, nowISO); err != nil {
		return "", err
	}
	if _, err := tx.Exec(ctx, `UPDATE core_auth.users SET last_active_at = $1 WHERE id = $2`, nowISO, userID); err != nil {
		return "", err
	}
	if err := tx.Commit(ctx); err != nil {
		return "", err
	}
	return token, nil
}

func isHTTPSRequest(r *http.Request) bool {
	if r == nil {
		return false
	}
	if r.TLS != nil {
		return true
	}
	proto := strings.TrimSpace(strings.Split(r.Header.Get("X-Forwarded-Proto"), ",")[0])
	return strings.EqualFold(proto, "https")
}

func setSessionCookieForRequest(w http.ResponseWriter, r *http.Request, token string) {
	now := time.Now().UTC()
	http.SetCookie(w, &http.Cookie{
		Name:     auth.SessionCookieName,
		Value:    token,
		Path:     "/",
		HttpOnly: true,
		Secure:   isHTTPSRequest(r),
		SameSite: http.SameSiteLaxMode,
		MaxAge:   int(auth.SessionTTL.Seconds()),
		Expires:  now.Add(auth.SessionTTL),
	})
}

func setSessionCookie(w http.ResponseWriter, token string) {
	setSessionCookieForRequest(w, nil, token)
}

func HandleAuthLoginPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ip := ratelimit.ExtractClientIP(r)
	if allowed, retryAfter := a.Limiter.Allow("auth-login", ip, 30, time.Minute); !allowed {
		runtime.WriteJSONWithHeaders(w, http.StatusTooManyRequests, map[string]string{
			"Retry-After": strconv.Itoa(retryAfter),
		}, map[string]any{
			"ok":    false,
			"error": fmt.Sprintf("Too many login attempts. Please try again in %d seconds.", retryAfter),
		})
		return
	}

	raw, _ := runtime.ReadLimitedBody(r, 64*1024)
	var body struct {
		Email        string `json:"email"`
		Password     string `json:"password"`
		IncludeToken bool   `json:"includeToken"`
		Client       string `json:"client"`
	}
	_ = json.Unmarshal(raw, &body)

	cleanEmail := strings.ToLower(strings.TrimSpace(body.Email))
	if cleanEmail != "" {
		if allowed, retryAfter := a.Limiter.Allow("auth-login-acct", cleanEmail, 15, 15*time.Minute); !allowed {
			runtime.WriteJSONWithHeaders(w, http.StatusTooManyRequests, map[string]string{
				"Retry-After": strconv.Itoa(retryAfter),
			}, map[string]any{
				"ok":    false,
				"error": fmt.Sprintf("Too many login attempts for this account. Please try again in %d seconds.", retryAfter),
			})
			return
		}
	}
	if a.Pool == nil || cleanEmail == "" || body.Password == "" {
		runtime.WriteJSON(w, http.StatusUnauthorized, map[string]any{
			"ok":    false,
			"error": "Invalid email or password.",
		})
		return
	}

	var (
		userID          string
		passwordHash    string
		status          string
		rejectionReason *string
	)
	err := a.Pool.QueryRow(r.Context(), `
		SELECT id, COALESCE(password_hash, ''), status, rejection_reason
		FROM core_auth.users
		WHERE LOWER(email) = $1
		LIMIT 1
	`, cleanEmail).Scan(&userID, &passwordHash, &status, &rejectionReason)
	if err != nil {
		runtime.WriteJSON(w, http.StatusUnauthorized, map[string]any{
			"ok":    false,
			"error": "Invalid email or password.",
		})
		return
	}

	if bcrypt.CompareHashAndPassword([]byte(passwordHash), []byte(body.Password)) != nil {
		runtime.WriteJSON(w, http.StatusUnauthorized, map[string]any{
			"ok":    false,
			"error": "Invalid email or password.",
		})
		return
	}

	if status == "UNVERIFIED_EMAIL" {
		runtime.WriteJSON(w, http.StatusUnauthorized, map[string]any{
			"ok":               false,
			"needsEmailVerify": true,
			"error":            "Please verify your company email OTP before signing in.",
		})
		return
	}
	if status == "REJECTED" || status == "SUSPENDED" {
		suffix := "."
		if rejectionReason != nil && strings.TrimSpace(*rejectionReason) != "" {
			suffix = ": " + *rejectionReason
		}
		runtime.WriteJSON(w, http.StatusUnauthorized, map[string]any{
			"ok":    false,
			"error": "This account is " + strings.ToLower(status) + suffix,
		})
		return
	}

	fullUser, err := a.Sessions.GetFullUserByID(r.Context(), userID)
	if err != nil || fullUser == nil {
		runtime.WriteJSON(w, http.StatusUnauthorized, map[string]any{
			"ok":    false,
			"error": "Invalid email or password.",
		})
		return
	}

	sessionToken, err := createSessionForUserPG(r.Context(), a, userID)
	if err != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{
			"ok":    false,
			"error": "Sign-in failed.",
		})
		return
	}

	setSessionCookieForRequest(w, r, sessionToken)
	resp := map[string]any{
		"ok":   true,
		"user": fullUser,
	}
	if body.IncludeToken || body.Client == "mobile" || body.Client == "desktop" {
		resp["sessionToken"] = sessionToken
	}
	runtime.WriteJSON(w, http.StatusOK, resp)
}

func HandleAuthAppHandoffPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ip := ratelimit.ExtractClientIP(r)
	if allowed, retryAfter := a.Limiter.Allow("auth-app-handoff", ip, 20, time.Minute); !allowed {
		runtime.WriteJSONWithHeaders(w, http.StatusTooManyRequests, map[string]string{
			"Retry-After": strconv.Itoa(retryAfter),
		}, map[string]any{
			"ok":    false,
			"error": fmt.Sprintf("Too many sign-in handoff attempts. Please try again in %d seconds.", retryAfter),
		})
		return
	}
	raw, _ := runtime.ReadLimitedBody(r, 64*1024)
	var body struct {
		Code   string `json:"code"`
		Client string `json:"client"`
	}
	_ = json.Unmarshal(raw, &body)

	code := strings.TrimSpace(body.Code)
	if code == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Missing sign-in code.",
		})
		return
	}
	if len(code) < 16 || a.Pool == nil {
		runtime.WriteJSON(w, http.StatusUnauthorized, map[string]any{
			"ok":    false,
			"error": "This sign-in link has expired. Please sign in again.",
		})
		return
	}

	var (
		userID     string
		expiresAt  string
		consumedAt *string
	)
	err := a.Pool.QueryRow(r.Context(), `
		SELECT user_id, expires_at, consumed_at
		FROM core_auth.app_handoff_codes
		WHERE code = $1
		LIMIT 1
	`, code).Scan(&userID, &expiresAt, &consumedAt)
	now := time.Now().UTC()
	nowISO := now.Format(time.RFC3339Nano)
	expTime, expErr := parseISOAny(expiresAt)
	if err != nil || (consumedAt != nil && *consumedAt != "") || expErr != nil || now.After(expTime) {
		runtime.WriteJSON(w, http.StatusUnauthorized, map[string]any{
			"ok":    false,
			"error": "This sign-in link has expired. Please sign in again.",
		})
		return
	}

	upd, err := a.Pool.Exec(r.Context(), `
		UPDATE core_auth.app_handoff_codes
		SET consumed_at = $1
		WHERE code = $2 AND (consumed_at IS NULL OR consumed_at = '')
	`, nowISO, code)
	if err != nil || upd.RowsAffected() == 0 {
		runtime.WriteJSON(w, http.StatusUnauthorized, map[string]any{
			"ok":    false,
			"error": "This sign-in link has expired. Please sign in again.",
		})
		return
	}

	user, err := a.Sessions.GetFullUserByID(r.Context(), userID)
	if err != nil || user == nil || user.Status != "ACTIVE" {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "Your staff account is not active.",
		})
		return
	}

	sessionToken, err := createSessionForUserPG(r.Context(), a, user.ID)
	if err != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{
			"ok":    false,
			"error": "Could not complete sign-in.",
		})
		return
	}

	var dept any
	if user.Department != "" {
		dept = user.Department
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok": true,
		"user": map[string]any{
			"id":         user.ID,
			"name":       user.Name,
			"email":      user.Email,
			"role":       user.Role,
			"status":     user.Status,
			"department": dept,
		},
		"sessionToken": sessionToken,
	})
}

func HandleAuthVerifyEmailPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ip := ratelimit.ExtractClientIP(r)
	if allowed, retryAfter := a.Limiter.Allow("auth-verify-email", ip, 30, time.Minute); !allowed {
		runtime.WriteJSONWithHeaders(w, http.StatusTooManyRequests, map[string]string{
			"Retry-After": strconv.Itoa(retryAfter),
		}, map[string]any{
			"ok":    false,
			"error": fmt.Sprintf("Too many verification attempts. Please try again in %d seconds.", retryAfter),
		})
		return
	}

	raw, _ := runtime.ReadLimitedBody(r, 64*1024)
	var body struct {
		Email   string `json:"email"`
		OtpCode string `json:"otpCode"`
	}
	_ = json.Unmarshal(raw, &body)

	cleanEmail := strings.ToLower(strings.TrimSpace(body.Email))
	cleanOtp := strings.TrimSpace(body.OtpCode)
	if a.Pool == nil || cleanEmail == "" || cleanOtp == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Invalid or expired 6-digit verification code.",
		})
		return
	}

	if allowed, retryAfter := a.Limiter.Allow("auth-verify-email-acct", cleanEmail, 5, 15*time.Minute); !allowed {
		runtime.WriteJSONWithHeaders(w, http.StatusTooManyRequests, map[string]string{
			"Retry-After": strconv.Itoa(retryAfter),
		}, map[string]any{
			"ok":    false,
			"error": fmt.Sprintf("Too many wrong code attempts for this email. Please wait %d seconds or request a new code.", retryAfter),
		})
		return
	}

	rows, err := a.Pool.Query(r.Context(), `
		SELECT id, user_id, otp_code, expires_at, verified_at
		FROM core_auth.email_verifications
		WHERE LOWER(email) = $1
		ORDER BY created_at DESC
		LIMIT 5
	`, cleanEmail)
	if err != nil {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Invalid or expired 6-digit verification code.",
		})
		return
	}
	defer rows.Close()

	now := time.Now().UTC()
	nowISO := now.Format(time.RFC3339Nano)
	var matchedID, matchedUserID string
	for rows.Next() {
		var (
			id, userID, otpCode, expiresAt string
			verifiedAt                     *string
		)
		if rows.Scan(&id, &userID, &otpCode, &expiresAt, &verifiedAt) != nil {
			continue
		}
		otpMatch := len(otpCode) == len(cleanOtp) && subtle.ConstantTimeCompare([]byte(otpCode), []byte(cleanOtp)) == 1
		expTime, expErr := parseISOAny(expiresAt)
		if otpMatch && (verifiedAt == nil || *verifiedAt == "") && expErr == nil && !now.After(expTime) {
			matchedID = id
			matchedUserID = userID
			break
		}
	}
	rows.Close()

	if matchedID == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Invalid or expired 6-digit verification code.",
		})
		return
	}

	tx, err := a.Pool.Begin(r.Context())
	if err != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{
			"ok":    false,
			"error": "Verification failed.",
		})
		return
	}
	defer func() {
		_ = tx.Rollback(r.Context())
	}()

	updVer, err := tx.Exec(r.Context(), `
		UPDATE core_auth.email_verifications
		SET verified_at = $1
		WHERE id = $2 AND (verified_at IS NULL OR verified_at = '')
	`, nowISO, matchedID)
	if err != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Verification failed."})
		return
	}
	if updVer.RowsAffected() == 0 {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Invalid or expired 6-digit verification code."})
		return
	}
	var verifiedStatus string
	if err := tx.QueryRow(r.Context(), `
		UPDATE core_auth.users
		SET email_verified_at = $1,
		    status = CASE WHEN status = 'UNVERIFIED_EMAIL' THEN 'PENDING_APPROVAL' ELSE status END
		WHERE id = $2
		RETURNING status
	`, nowISO, matchedUserID).Scan(&verifiedStatus); err != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Verification failed."})
		return
	}
	if verifiedStatus == "SUSPENDED" || verifiedStatus == "REJECTED" {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "This account has been suspended or rejected."})
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Verification failed."})
		return
	}
	a.InvalidateUserSessions(matchedUserID)

	sessionToken, err := createSessionForUserPG(r.Context(), a, matchedUserID)
	if err != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Verification failed."})
		return
	}
	user, _ := a.Sessions.GetFullUserByID(r.Context(), matchedUserID)
	if a.Hub != nil && user != nil {
		a.Hub.Emit("staff:approval_changed", map[string]any{
			"userId": user.ID,
			"status": user.Status,
			"name":   user.Name,
		})
	}
	setSessionCookieForRequest(w, r, sessionToken)
	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":   true,
		"user": user,
	})
}

func validatePasswordChangeInput(currentPassword, newPassword string) string {
	if currentPassword == "" {
		return "Please enter your current password."
	}
	if len(newPassword) < 8 {
		return "New password must be at least 8 characters long."
	}
	if currentPassword == newPassword {
		return "New password must be different from your current password."
	}
	return ""
}

func HandleProfilePasswordPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user, ok := requireActiveUser(a, w, r)
	if !ok {
		return
	}

	raw, _ := runtime.ReadLimitedBody(r, 64*1024)
	var body struct {
		CurrentPassword string `json:"currentPassword"`
		NewPassword     string `json:"newPassword"`
	}
	_ = json.Unmarshal(raw, &body)

	if errMsg := validatePasswordChangeInput(body.CurrentPassword, body.NewPassword); errMsg != "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": errMsg,
		})
		return
	}
	if len([]byte(body.NewPassword)) > 72 {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Password must be 72 characters or fewer.",
		})
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Account not found.",
		})
		return
	}

	var pwHash string
	err := a.Pool.QueryRow(r.Context(), `
		SELECT COALESCE(password_hash, '') FROM core_auth.users WHERE id = $1 LIMIT 1
	`, user.ID).Scan(&pwHash)
	if err != nil {
		if err == pgx.ErrNoRows {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Account not found."})
			return
		}
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Could not update password."})
		return
	}

	if bcrypt.CompareHashAndPassword([]byte(pwHash), []byte(body.CurrentPassword)) != nil {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Current password is incorrect.",
		})
		return
	}

	nextHashBytes, err := bcrypt.GenerateFromPassword([]byte(body.NewPassword), 10)
	if err != nil {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Could not update password.",
		})
		return
	}

	if _, err := a.Pool.Exec(r.Context(), `
		UPDATE core_auth.users SET password_hash = $1 WHERE id = $2
	`, string(nextHashBytes), user.ID); err != nil {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Could not update password.",
		})
		return
	}
	curTok := auth.ExtractSessionToken(r, false)
	if curTok != "" {
		_, _ = a.Pool.Exec(r.Context(), `DELETE FROM core_auth.sessions WHERE user_id = $1 AND token != $2`, user.ID, curTok)
	} else {
		_, _ = a.Pool.Exec(r.Context(), `DELETE FROM core_auth.sessions WHERE user_id = $1`, user.ID)
	}
	a.InvalidateUserSessions(user.ID)

	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}
