package handlers

import (
	"crypto/rand"
	"encoding/hex"
	"net/http"
	"strings"
	"time"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

var istLocation = time.FixedZone("Asia/Kolkata", 5*3600+30*60)

func parseISOAny(raw string) (time.Time, error) {
	if t, err := time.Parse(time.RFC3339Nano, raw); err == nil {
		return t, nil
	}
	if t, err := time.Parse(time.RFC3339, raw); err == nil {
		return t, nil
	}
	return time.Parse("2006-01-02 15:04:05", raw)
}

func endOfTodayIstUtcIso(now time.Time) string {
	local := now.In(istLocation)
	endLocal := time.Date(local.Year(), local.Month(), local.Day(), 23, 59, 59, 999_000_000, istLocation)
	return endLocal.UTC().Format("2006-01-02T15:04:05.000Z")
}

func phoneSuffix10(raw string) string {
	var b strings.Builder
	for i := 0; i < len(raw); i++ {
		c := raw[i]
		if c >= '0' && c <= '9' {
			b.WriteByte(c)
		}
	}
	digits := b.String()
	if len(digits) >= 10 {
		return digits[len(digits)-10:]
	}
	return digits
}

func joinNonEmptyBullets(parts ...string) string {
	filtered := make([]string, 0, len(parts))
	for _, p := range parts {
		if t := strings.TrimSpace(p); t != "" {
			filtered = append(filtered, t)
		}
	}
	return strings.Join(filtered, " \u2022 ")
}

func firstNonEmptyStr(vals ...string) string {
	for _, v := range vals {
		if t := strings.TrimSpace(v); t != "" {
			return t
		}
	}
	return ""
}

func randomHexID(prefix string, numBytes int) string {
	b := make([]byte, numBytes)
	_, _ = rand.Read(b)
	return prefix + hex.EncodeToString(b)
}

func anyToStrSlice(v any) []string {
	raw, ok := v.([]any)
	if !ok {
		return nil
	}
	out := make([]string, 0, len(raw))
	for _, item := range raw {
		if item == nil {
			continue
		}
		if s := strings.TrimSpace(anyToStr(item)); s != "" {
			out = append(out, s)
		}
	}
	return out
}

func requireAuthUserWithOptions(a *runtime.App, w http.ResponseWriter, r *http.Request, allowQueryParam bool) (*auth.AuthenticatedUser, bool) {
	if a == nil {
		runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{
			"ok":             false,
			"temporaryError": true,
			"error":          "Service temporarily busy. Please try again.",
		})
		return nil, false
	}
	user, dbErr, renewedToken := a.CurrentUserWithStatus(r.Context(), r, allowQueryParam)
	if dbErr != nil {
		runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{
			"ok":             false,
			"temporaryError": true,
			"error":          "Service temporarily busy. Please try again.",
		})
		return nil, false
	}
	if user == nil {
		runtime.WriteJSON(w, http.StatusUnauthorized, map[string]any{
			"ok":           false,
			"authRequired": true,
			"error":        "Please sign in to continue.",
		})
		return nil, false
	}
	if renewedToken != "" {
		setSessionCookieForRequest(w, r, renewedToken)
	}
	return user, true
}

func requireAuthUser(a *runtime.App, w http.ResponseWriter, r *http.Request) (*auth.AuthenticatedUser, bool) {
	return requireAuthUserWithOptions(a, w, r, false)
}

func requireActiveUser(a *runtime.App, w http.ResponseWriter, r *http.Request) (*auth.AuthenticatedUser, bool) {
	user, ok := requireAuthUser(a, w, r)
	if !ok {
		return nil, false
	}
	if user.Status != "ACTIVE" {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "Your account is not active.",
		})
		return nil, false
	}
	return user, true
}

func requireActiveInternalUser(a *runtime.App, w http.ResponseWriter, r *http.Request) (*auth.AuthenticatedUser, bool) {
	user, ok := requireActiveUser(a, w, r)
	if !ok {
		return nil, false
	}
	if user.Role == "CLIENT" {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "Forbidden",
		})
		return nil, false
	}
	return user, true
}

func requirePermission(a *runtime.App, w http.ResponseWriter, r *http.Request, perm string) (*auth.AuthenticatedUser, bool) {
	user, ok := requireAuthUser(a, w, r)
	if !ok {
		return nil, false
	}
	if !auth.HasPermission(user.Role, perm, user.Status) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "Forbidden",
		})
		return nil, false
	}
	return user, true
}

func requireRole(a *runtime.App, w http.ResponseWriter, r *http.Request, errMsg string, roles ...string) (*auth.AuthenticatedUser, bool) {
	user, ok := requireActiveUser(a, w, r)
	if !ok {
		return nil, false
	}
	for _, allowed := range roles {
		if user.Role == allowed {
			return user, true
		}
	}
	if strings.TrimSpace(errMsg) == "" {
		errMsg = "Forbidden"
	}
	runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
		"ok":    false,
		"error": errMsg,
	})
	return nil, false
}
