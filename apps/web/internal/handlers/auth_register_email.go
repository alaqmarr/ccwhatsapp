package handlers

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math/big"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/crypto/bcrypt"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/ratelimit"
	"ccwhatsapp-web/internal/runtime"
)

var (
	emailChangeTableMu   sync.Mutex
	emailChangeTableDone bool
)

func generateSixDigitOtpGo() (string, error) {
	n, err := rand.Int(rand.Reader, big.NewInt(900000))
	if err != nil {
		return "", err
	}
	return strconv.Itoa(100000 + int(n.Int64())), nil
}

func hashOtpGo(code, salt string) string {
	sum := sha256.Sum256([]byte(salt + ":" + code))
	return hex.EncodeToString(sum[:])
}

func safeEqualHexGo(aHex, bHex string) bool {
	aBytes, errA := hex.DecodeString(strings.TrimSpace(aHex))
	bBytes, errB := hex.DecodeString(strings.TrimSpace(bHex))
	if errA != nil || errB != nil || len(aBytes) == 0 || len(aBytes) != len(bBytes) {
		return false
	}
	return subtle.ConstantTimeCompare(aBytes, bBytes) == 1
}

func ensureEmailChangeTablePG(ctx context.Context, a *runtime.App) {
	if a == nil || a.Pool == nil {
		return
	}
	emailChangeTableMu.Lock()
	defer emailChangeTableMu.Unlock()
	if emailChangeTableDone {
		return
	}
	if _, err := a.Pool.Exec(ctx, `
		CREATE TABLE IF NOT EXISTS core_auth.email_change_requests (
			id TEXT PRIMARY KEY,
			user_id TEXT NOT NULL,
			old_email TEXT NOT NULL,
			new_email TEXT NOT NULL,
			old_otp_hash TEXT NOT NULL,
			new_otp_hash TEXT NOT NULL,
			salt TEXT NOT NULL,
			attempts BIGINT NOT NULL DEFAULT 0,
			status TEXT NOT NULL DEFAULT 'PENDING',
			expires_at TEXT NOT NULL,
			created_at TEXT NOT NULL,
			completed_at TEXT
		)
	`); err != nil {
		return
	}
	if _, err := a.Pool.Exec(ctx, `CREATE INDEX IF NOT EXISTS idx_email_change_user ON core_auth.email_change_requests (user_id, created_at)`); err != nil {
		return
	}
	emailChangeTableDone = true
}

func allowDevOTPPreview(a *runtime.App) bool {
	if a == nil || a.Cfg == nil {
		return true
	}
	return !strings.EqualFold(strings.TrimSpace(a.Cfg.NodeEnv), "production")
}

func HandleAuthRegisterPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ip := ratelimit.ExtractClientIP(r)
	if allowed, retryAfter := a.Limiter.Allow("auth-register", ip, 20, time.Minute); !allowed {
		runtime.WriteJSONWithHeaders(w, http.StatusTooManyRequests, map[string]string{
			"Retry-After": strconv.Itoa(retryAfter),
		}, map[string]any{
			"ok":    false,
			"error": fmt.Sprintf("Too many requests. Please try again in %d seconds.", retryAfter),
		})
		return
	}

	raw, _ := runtime.ReadLimitedBody(r, 64*1024)
	var body struct {
		Name           string `json:"name"`
		Email          string `json:"email"`
		WhatsappNumber string `json:"whatsappNumber"`
		Password       string `json:"password"`
		Department     string `json:"department"`
		RequestedRole  string `json:"requestedRole"`
	}
	_ = json.Unmarshal(raw, &body)

	cleanName := strings.TrimSpace(body.Name)
	cleanEmail := strings.ToLower(strings.TrimSpace(body.Email))
	if cleanName == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Full name is required."})
		return
	}
	if !isAllowedStaffEmailFormat(cleanEmail) {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Please enter a valid email address."})
		return
	}
	validPhone, phoneE164, _, phoneErr := auth.NormalizeWhatsAppNumber(body.WhatsappNumber)
	if !validPhone {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": phoneErr})
		return
	}
	if len(body.Password) < 6 {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Password must be at least 6 characters."})
		return
	}
	if len([]byte(body.Password)) > 72 {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Password must be at most 72 bytes."})
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Registration failed."})
		return
	}

	now := time.Now().UTC()
	isoNow := now.Format(time.RFC3339Nano)
	expiresAt := now.Add(15 * time.Minute).Format(time.RFC3339Nano)
	otpCode, otpErr := generateSixDigitOtpGo()
	if otpErr != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Registration failed."})
		return
	}

	var existingID, existingStatus string
	err := a.Pool.QueryRow(r.Context(), `
		SELECT id, COALESCE(status, '') FROM core_auth.users WHERE LOWER(email) = $1 LIMIT 1
	`, cleanEmail).Scan(&existingID, &existingStatus)
	if err == nil && existingID != "" {
		if existingStatus == "UNVERIFIED_EMAIL" {
			if a.Limiter != nil {
				if allowed, retryAfter := a.Limiter.Allow("auth-register-resend", cleanEmail, 5, 15*time.Minute); !allowed {
					runtime.WriteJSONWithHeaders(w, http.StatusTooManyRequests, map[string]string{
						"Retry-After": strconv.Itoa(retryAfter),
					}, map[string]any{
						"ok":    false,
						"error": "Too many verification code requests for this email. Please wait before requesting another code.",
					})
					return
				}
			}
			_, insErr := a.Pool.Exec(r.Context(), `
				INSERT INTO core_auth.email_verifications (id, user_id, email, otp_code, expires_at, created_at)
				VALUES ($1, $2, $3, $4, $5, $6)
			`, randomHexID("otp_", 4), existingID, cleanEmail, otpCode, expiresAt, isoNow)
			if insErr != nil {
				runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Registration failed."})
				return
			}
			delivered, preview := sendStaffVerificationEmailPG(r.Context(), a, cleanEmail, cleanName, otpCode)
			resp := map[string]any{
				"ok":               true,
				"email":            cleanEmail,
				"deliveredViaSmtp": delivered,
			}
			if !delivered && preview != "" && allowDevOTPPreview(a) {
				resp["devPreviewCode"] = preview
			} else if !delivered {
				resp["message"] = "We could not send the verification email right now. Please try again shortly or ask an admin for help."
			}
			runtime.WriteJSON(w, http.StatusOK, resp)
			return
		}
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "An account with this email already exists. Please sign in.",
		})
		return
	}

	pwHashBytes, hashErr := bcrypt.GenerateFromPassword([]byte(body.Password), 10)
	if hashErr != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Registration failed."})
		return
	}
	role := "STAFF"
	if body.RequestedRole == "ADMIN" {
		role = "ADMIN"
	} else if body.RequestedRole == "MANAGER" {
		role = "MANAGER"
	}
	dept := firstNonEmptyStr(body.Department, "Sales & Support")
	userID := randomHexID("usr_", 4)
	otpID := randomHexID("otp_", 4)

	tx, txErr := a.Pool.Begin(r.Context())
	if txErr != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Registration failed."})
		return
	}
	defer tx.Rollback(r.Context())

	if _, err := tx.Exec(r.Context(), `
		INSERT INTO core_auth.users (
			id, name, email, whatsapp_number, password_hash, role, status, department, created_at
		) VALUES ($1, $2, $3, $4, $5, $6, 'UNVERIFIED_EMAIL', $7, $8)
	`, userID, cleanName, cleanEmail, phoneE164, string(pwHashBytes), role, dept, isoNow); err != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Registration failed."})
		return
	}
	if _, err := tx.Exec(r.Context(), `
		INSERT INTO core_auth.email_verifications (id, user_id, email, otp_code, expires_at, created_at)
		VALUES ($1, $2, $3, $4, $5, $6)
	`, otpID, userID, cleanEmail, otpCode, expiresAt, isoNow); err != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Registration failed."})
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Registration failed."})
		return
	}

	delivered, preview := sendStaffVerificationEmailPG(r.Context(), a, cleanEmail, cleanName, otpCode)
	resp := map[string]any{
		"ok":               true,
		"email":            cleanEmail,
		"deliveredViaSmtp": delivered,
	}
	if !delivered && preview != "" && allowDevOTPPreview(a) {
		resp["devPreviewCode"] = preview
	} else if !delivered {
		resp["message"] = "We could not send the verification email right now. Please try again shortly or ask an admin for help."
	}
	runtime.WriteJSON(w, http.StatusOK, resp)
}

func HandleProfileEmailPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user, ok := requireActiveUser(a, w, r)
	if !ok {
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Database unavailable."})
		return
	}
	ensureEmailChangeTablePG(r.Context(), a)

	raw, _ := runtime.ReadLimitedBody(r, 64*1024)
	var body struct {
		Action    string `json:"action"`
		NewEmail  string `json:"newEmail"`
		RequestID string `json:"requestId"`
		OldOtp    string `json:"oldOtp"`
		NewOtp    string `json:"newOtp"`
	}
	_ = json.Unmarshal(raw, &body)
	action := strings.TrimSpace(body.Action)

	if action == "request" {
		newEmail := strings.ToLower(strings.TrimSpace(body.NewEmail))
		if !isAllowedStaffEmailFormat(newEmail) {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Please enter a valid email address."})
			return
		}
		oldEmail := strings.ToLower(strings.TrimSpace(user.Email))
		if newEmail == oldEmail {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "That is already your login email."})
			return
		}
		var takenID string
		if a.Pool.QueryRow(r.Context(), `SELECT id FROM core_auth.users WHERE LOWER(email) = $1 LIMIT 1`, newEmail).Scan(&takenID) == nil && takenID != "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Another account already uses that email."})
			return
		}

		hourAgo := time.Now().UTC().Add(-1 * time.Hour).Format(time.RFC3339Nano)
		var recentCnt int64
		_ = a.Pool.QueryRow(r.Context(), `SELECT COUNT(*) FROM core_auth.email_change_requests WHERE user_id = $1 AND created_at >= $2`, user.ID, hourAgo).Scan(&recentCnt)
		if recentCnt >= 5 {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Too many email change attempts. Please try again in an hour."})
			return
		}

		now := time.Now().UTC()
		expiresAt := now.Add(10 * time.Minute).Format(time.RFC3339Nano)
		oldOtp, oldErr := generateSixDigitOtpGo()
		newOtp, newErr := generateSixDigitOtpGo()
		if oldErr != nil || newErr != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Could not start the email change."})
			return
		}
		saltBytes := make([]byte, 12)
		_, _ = rand.Read(saltBytes)
		salt := hex.EncodeToString(saltBytes)
		requestID := randomHexID("ecr_", 5)

		tx, txErr := a.Pool.Begin(r.Context())
		if txErr != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Could not start the email change."})
			return
		}
		defer tx.Rollback(r.Context())

		_, _ = tx.Exec(r.Context(), `UPDATE core_auth.email_change_requests SET status = 'CANCELLED' WHERE user_id = $1 AND status = 'PENDING'`, user.ID)
		if _, err := tx.Exec(r.Context(), `
			INSERT INTO core_auth.email_change_requests (
				id, user_id, old_email, new_email, old_otp_hash, new_otp_hash, salt, attempts, status, expires_at, created_at
			) VALUES ($1, $2, $3, $4, $5, $6, $7, 0, 'PENDING', $8, $9)
		`, requestID, user.ID, oldEmail, newEmail, hashOtpGo(oldOtp, salt), hashOtpGo(newOtp, salt), salt, expiresAt, now.Format(time.RFC3339Nano)); err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Could not start the email change."})
			return
		}
		if err := tx.Commit(r.Context()); err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Could not start the email change."})
			return
		}

		var oldOk, newOk bool
		var wg sync.WaitGroup
		wg.Add(2)
		go func() {
			defer wg.Done()
			oldOk = sendEmailChangeOtpEmailPG(r.Context(), a, user.Email, user.Name, oldOtp, "OLD", user.Email, newEmail)
		}()
		go func() {
			defer wg.Done()
			newOk = sendEmailChangeOtpEmailPG(r.Context(), a, newEmail, user.Name, newOtp, "NEW", user.Email, newEmail)
		}()
		wg.Wait()

		delivered := oldOk && newOk
		resp := map[string]any{
			"ok":           true,
			"requestId":    requestID,
			"expiresAt":    expiresAt,
			"oldEmail":     user.Email,
			"newEmail":     newEmail,
			"delivered":    delivered,
			"deliveredOld": oldOk,
			"deliveredNew": newOk,
		}
		isProd := a.Cfg != nil && a.Cfg.NodeEnv == "production"
		if !isProd && !delivered {
			resp["devPreviewOldCode"] = oldOtp
			resp["devPreviewNewCode"] = newOtp
		}
		runtime.WriteJSON(w, http.StatusOK, resp)
		return
	}

	if action == "verify" {
		reqID := strings.TrimSpace(body.RequestID)
		var (
			rowOldEmail, rowNewEmail, rowOldHash, rowNewHash, rowSalt, rowStatus, rowExpiresAt string
			attempts                                                                           int64
		)
		err := a.Pool.QueryRow(r.Context(), `
			SELECT old_email, new_email, old_otp_hash, new_otp_hash, salt, attempts, status, expires_at
			FROM core_auth.email_change_requests
			WHERE id = $1 AND user_id = $2
			LIMIT 1
		`, reqID, user.ID).Scan(&rowOldEmail, &rowNewEmail, &rowOldHash, &rowNewHash, &rowSalt, &attempts, &rowStatus, &rowExpiresAt)
		if err != nil || rowStatus != "PENDING" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "This email change request is no longer active. Please start again.",
			})
			return
		}

		if expTime, expErr := parseISOAny(rowExpiresAt); expErr != nil || time.Now().UTC().After(expTime) {
			_, _ = a.Pool.Exec(r.Context(), `UPDATE core_auth.email_change_requests SET status = 'EXPIRED' WHERE id = $1`, reqID)
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "The codes expired. Please start again."})
			return
		}
		if attempts >= 5 {
			_, _ = a.Pool.Exec(r.Context(), `UPDATE core_auth.email_change_requests SET status = 'LOCKED' WHERE id = $1`, reqID)
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Too many wrong codes. Please start again."})
			return
		}

		oldOk := safeEqualHexGo(hashOtpGo(strings.TrimSpace(body.OldOtp), rowSalt), rowOldHash)
		newOk := safeEqualHexGo(hashOtpGo(strings.TrimSpace(body.NewOtp), rowSalt), rowNewHash)
		if !oldOk || !newOk {
			var newAttempts int64
			if err := a.Pool.QueryRow(r.Context(), `
				UPDATE core_auth.email_change_requests
				SET attempts = attempts + 1,
				    status = CASE WHEN attempts + 1 >= 5 THEN 'LOCKED' ELSE status END
				WHERE id = $1 AND status = 'PENDING'
				RETURNING attempts
			`, reqID).Scan(&newAttempts); err != nil {
				newAttempts = attempts + 1
			}
			left := 5 - newAttempts
			if left < 0 {
				left = 0
			}
			msgPrefix := "The code from your new email is"
			if !oldOk && !newOk {
				msgPrefix = "Both codes are"
			} else if !oldOk {
				msgPrefix = "The code from your current email is"
			}
			plural := "s"
			if left == 1 {
				plural = ""
			}
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": fmt.Sprintf("%s wrong. %d attempt%s left.", msgPrefix, left, plural),
			})
			return
		}

		var takenID string
		if a.Pool.QueryRow(r.Context(), `SELECT id FROM core_auth.users WHERE LOWER(email) = $1 AND id != $2 LIMIT 1`, rowNewEmail, user.ID).Scan(&takenID) == nil && takenID != "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "Another account just started using that email. Please pick a different one.",
			})
			return
		}

		keepTok := auth.ExtractSessionToken(r, false)
		nowISO := time.Now().UTC().Format(time.RFC3339Nano)
		tx, txErr := a.Pool.Begin(r.Context())
		if txErr != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Verification failed."})
			return
		}
		defer tx.Rollback(r.Context())

		if _, err := tx.Exec(r.Context(), `UPDATE core_auth.users SET email = $1, email_verified_at = $2 WHERE id = $3`, rowNewEmail, nowISO, user.ID); err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Verification failed."})
			return
		}
		if _, err := tx.Exec(r.Context(), `UPDATE core_auth.email_change_requests SET status = 'COMPLETED', completed_at = $1 WHERE id = $2`, nowISO, reqID); err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Verification failed."})
			return
		}
		if keepTok != "" {
			_, _ = tx.Exec(r.Context(), `DELETE FROM core_auth.sessions WHERE user_id = $1 AND token != $2`, user.ID, keepTok)
		} else {
			_, _ = tx.Exec(r.Context(), `DELETE FROM core_auth.sessions WHERE user_id = $1`, user.ID)
		}
		if err := tx.Commit(r.Context()); err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Verification failed."})
			return
		}
		a.InvalidateUserSessions(user.ID)

		_, _ = a.Pool.Exec(r.Context(), `UPDATE conversations.team_members SET staff_email = $1 WHERE staff_id = $2`, rowNewEmail, user.ID)

		go func(oldAddr, newAddr, staffNm string) {
			bgCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			sendEmailChangedNoticeEmailPG(bgCtx, a, oldAddr, staffNm, oldAddr, newAddr)
			sendEmailChangedNoticeEmailPG(bgCtx, a, newAddr, staffNm, oldAddr, newAddr)
		}(rowOldEmail, rowNewEmail, user.Name)

		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "email": rowNewEmail})
		return
	}

	runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Unknown action."})
}
