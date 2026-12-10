package server

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"ccwhatsapp-go-api/internal/auth"
)

func TestTier2RBACAndHelpers(t *testing.T) {
	if !auth.HasPermission("STAFF", "inbox:view", "ACTIVE") {
		t.Fatal("expected STAFF to have inbox:view")
	}
	if auth.HasPermission("STAFF", "automations:manage", "ACTIVE") {
		t.Fatal("expected STAFF NOT to have automations:manage")
	}
	if !auth.HasPermission("ADMIN", "automations:manage", "ACTIVE") {
		t.Fatal("expected ADMIN to have automations:manage")
	}
	if !auth.HasPermission("MANAGER", "settings:organization", "ACTIVE") {
		t.Fatal("expected MANAGER to have settings:organization")
	}
	if !auth.HasPermission("DEV", "billing:view_actual_meta_cost", "ACTIVE") {
		t.Fatal("expected DEV to have billing:view_actual_meta_cost")
	}
	if auth.HasPermission("SUPERADMIN", "billing:view_actual_meta_cost", "ACTIVE") {
		t.Fatal("expected SUPERADMIN NOT to have billing:view_actual_meta_cost")
	}
	if auth.HasPermission("STAFF", "inbox:view", "SUSPENDED") {
		t.Fatal("expected SUSPENDED user to lose inbox:view")
	}
	if !auth.HasPermission("STAFF", "onboarding:view", "PENDING_APPROVAL") {
		t.Fatal("expected PENDING_APPROVAL user to retain onboarding:view")
	}

	ok, e164, digits, _ := auth.NormalizeWhatsAppNumber("9876543210")
	if !ok || e164 != "+919876543210" || digits != "919876543210" {
		t.Fatalf("unexpected phone normalization: ok=%v e164=%s digits=%s", ok, e164, digits)
	}
	okBad, _, _, errMsg := auth.NormalizeWhatsAppNumber("123")
	if okBad || errMsg == "" {
		t.Fatalf("expected short number rejection")
	}

	if cmd := normalizeQuickCommand("  Acrylic Quote Sheet!  "); cmd != "/acrylic-quote-sheet" {
		t.Fatalf("unexpected quick command normalization: %s", cmd)
	}
}

func TestTier2ValidationAndAuthGuards(t *testing.T) {
	app, _ := newTestApp(t, nil)
	h := app.Router()

	// Unauthenticated search -> 401
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/search?q=acrylic", nil))
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 on unauth /api/search, got %d", rec.Code)
	}

	// Short query -> 200 empty hits
	reqSearch := httptest.NewRequest(http.MethodGet, "/api/search?q=a", nil)
	reqSearch.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: "staff_tok"})
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, reqSearch)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on short search, got %d", rec.Code)
	}

	// Unauth notifications -> 403
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/notifications", nil))
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 on unauth /api/notifications, got %d", rec.Code)
	}

	// Invalid PATCH action on notifications -> 400
	reqNotifPatch := httptest.NewRequest(http.MethodPatch, "/api/notifications", strings.NewReader(`{"action":"invalid"}`))
	reqNotifPatch.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: "staff_tok"})
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, reqNotifPatch)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on invalid notifications PATCH, got %d", rec.Code)
	}

	// Quick reply missing body -> 400
	reqQR := httptest.NewRequest(http.MethodPost, "/api/quick-replies", strings.NewReader(`{"title":"Hello","body":""}`))
	reqQR.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: "staff_tok"})
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, reqQR)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on empty quick reply body, got %d", rec.Code)
	}

	// Profile GET -> 200; PATCH short name -> 400
	reqProf := httptest.NewRequest(http.MethodGet, "/api/profile", nil)
	reqProf.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: "staff_tok"})
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, reqProf)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on GET /api/profile, got %d", rec.Code)
	}
	reqProfBad := httptest.NewRequest(http.MethodPatch, "/api/profile", strings.NewReader(`{"name":"A"}`))
	reqProfBad.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: "staff_tok"})
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, reqProfBad)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on 1-char name, got %d", rec.Code)
	}

	// Callback invalid status -> 400
	reqCB := httptest.NewRequest(http.MethodPatch, "/api/callback-requests", strings.NewReader(`{"id":"cb1","status":"INVALID"}`))
	reqCB.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: "staff_tok"})
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, reqCB)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on invalid callback status, got %d", rec.Code)
	}

	// Tracking lookup empty -> 400
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/tracking/lookup", nil))
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on empty tracking lookup, got %d", rec.Code)
	}

	// Logout clears cookie -> 200
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/api/auth/logout", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on POST /api/auth/logout, got %d", rec.Code)
	}
	if !strings.Contains(rec.Header().Get("Set-Cookie"), auth.SessionCookieName+"=;") {
		t.Fatalf("expected cleared session cookie header, got %q", rec.Header().Get("Set-Cookie"))
	}

	// Push token empty -> 400
	reqPush := httptest.NewRequest(http.MethodPost, "/api/mobile/push-token", strings.NewReader(`{}`))
	reqPush.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: "staff_tok"})
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, reqPush)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on missing push token, got %d", rec.Code)
	}

	// Staff GET non-superadmin projects filtered fields
	reqStaff := httptest.NewRequest(http.MethodGet, "/api/staff", nil)
	reqStaff.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: "staff_tok"})
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, reqStaff)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on GET /api/staff, got %d", rec.Code)
	}
	var staffResp struct {
		OK    bool             `json:"ok"`
		Staff []map[string]any `json:"staff"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &staffResp); err != nil || !staffResp.OK || len(staffResp.Staff) != 1 {
		t.Fatalf("expected 1 active non-client staff member, got %+v", staffResp)
	}
}

func TestTier2FallbackProxyPassthrough(t *testing.T) {
	var seen []string
	var seenAutoDryBody string

	upstream := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, r.Method+" "+r.URL.Path)
		if r.URL.Path == "/api/automations" {
			b, _ := io.ReadAll(r.Body)
			seenAutoDryBody = string(b)
		}
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "proxied": r.URL.Path})
	})

	app, _ := newTestApp(t, upstream)
	// Add an ADMIN session for automations POST dry_run test
	app.Sessions.(*stubSessionStore).users["admin_tok"] = &auth.AuthenticatedUser{
		ID:     "usr_admin_1",
		Name:   "Hussain",
		Email:  "hussain@classiconcepts.in",
		Role:   "ADMIN",
		Status: "ACTIVE",
	}
	h := app.Router()

	// POST /api/tasks should proxy to Next.js
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/tasks", strings.NewReader(`{"title":"Call client"}`))
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"proxied":"/api/tasks"`) {
		t.Fatalf("expected /api/tasks POST proxy, got code=%d body=%s", rec.Code, rec.Body.String())
	}

	// POST /api/automations with action=dry_run should replay body cleanly to Next.js
	rec = httptest.NewRecorder()
	reqDry := httptest.NewRequest(http.MethodPost, "/api/automations", strings.NewReader(`{"action":"dry_run","message":"acrylic"}`))
	reqDry.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: "admin_tok"})
	h.ServeHTTP(rec, reqDry)
	if rec.Code != http.StatusOK || !strings.Contains(seenAutoDryBody, `"dry_run"`) {
		t.Fatalf("expected dry_run body replayed to upstream, got code=%d body=%s", rec.Code, seenAutoDryBody)
	}

	// POST /api/tracking/lookup miss with Pool==nil should proxy with replayed body
	rec = httptest.NewRecorder()
	reqLookup := httptest.NewRequest(http.MethodPost, "/api/tracking/lookup", strings.NewReader(`{"orderId":"CC-9999"}`))
	h.ServeHTTP(rec, reqLookup)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"proxied":"/api/tracking/lookup"`) {
		t.Fatalf("expected tracking/lookup miss to proxy, got code=%d body=%s", rec.Code, rec.Body.String())
	}

	if len(seen) < 3 {
		t.Fatalf("expected 3 upstream proxy hits, got %v", seen)
	}
}
