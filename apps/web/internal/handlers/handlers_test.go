package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/config"
	"ccwhatsapp-web/internal/runtime"
	"ccwhatsapp-web/internal/sse"
)

type stubSessionStore struct {
	users map[string]*auth.AuthenticatedUser
	full  map[string]*auth.FullUser
}

func (s *stubSessionStore) GetSessionUserByToken(_ context.Context, token string) (*auth.AuthenticatedUser, error) {
	return s.users[token], nil
}

func (s *stubSessionStore) GetFullUserByID(_ context.Context, userID string) (*auth.FullUser, error) {
	return s.full[userID], nil
}

func (s *stubSessionStore) ListAllStaffAccounts(_ context.Context) ([]auth.FullUser, error) {
	out := make([]auth.FullUser, 0, len(s.full))
	for _, u := range s.full {
		out = append(out, *u)
	}
	return out, nil
}

func newStubApp(t *testing.T) *runtime.App {
	t.Helper()
	store := &stubSessionStore{
		users: map[string]*auth.AuthenticatedUser{
			"staff-tok": {
				ID:                 "usr_staff_1",
				Name:               "Lalitha Barma",
				Email:              "lalitha@ccapl.cc",
				WhatsAppNumber:     "+919876543210",
				Role:               "STAFF",
				Status:             "ACTIVE",
				Department:         "Sales",
				AssignmentsEnabled: true,
			},
			"pending-tok": {
				ID:     "usr_pending",
				Name:   "Pending Staff",
				Role:   "STAFF",
				Status: "PENDING_APPROVAL",
			},
		},
		full: map[string]*auth.FullUser{
			"usr_staff_1": {
				ID:              "usr_staff_1",
				Name:            "Lalitha Barma",
				Email:           "lalitha@ccapl.cc",
				WhatsAppNumber:  "+919876543210",
				Role:            "STAFF",
				Status:          "ACTIVE",
				Department:      "Sales",
				OnboardingSteps: []string{"welcome"},
			},
		},
	}
	cfg := &config.Config{
		RepoRoot:             ".",
		TrackingPublicOrigin: "https://track.ccapl.cc",
	}
	return runtime.NewForTest(cfg, nil, nil, store, sse.NewHub(nil))
}

func withCookie(req *http.Request, tok string) *http.Request {
	if tok != "" {
		req.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: tok})
	}
	return req
}

func TestVersionHandler(t *testing.T) {
	app := newStubApp(t)
	req := httptest.NewRequest(http.MethodGet, "/api/version", nil)
	rec := httptest.NewRecorder()
	HandleVersionGET(app, rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	var payload map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("invalid json: %v", err)
	}
	if payload["ok"] != true || payload["buildId"] == "" {
		t.Fatalf("unexpected version payload: %#v", payload)
	}
}

func TestPresenceLifecycle(t *testing.T) {
	app := newStubApp(t)

	// Unauthenticated blocked
	req0 := httptest.NewRequest(http.MethodGet, "/api/presence?conversationId=c1", nil)
	rec0 := httptest.NewRecorder()
	HandlePresenceGET(app, rec0, req0)
	if rec0.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", rec0.Code)
	}

	// Post viewing
	body := bytes.NewBufferString(`{"conversationId":"conv_1","state":"TYPING"}`)
	req1 := withCookie(httptest.NewRequest(http.MethodPost, "/api/presence", body), "staff-tok")
	rec1 := httptest.NewRecorder()
	HandlePresencePOST(app, rec1, req1)
	if rec1.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d (%s)", rec1.Code, rec1.Body.String())
	}

	// Verify active viewer present
	req2 := withCookie(httptest.NewRequest(http.MethodGet, "/api/presence?conversationId=conv_1", nil), "staff-tok")
	rec2 := httptest.NewRecorder()
	HandlePresenceGET(app, rec2, req2)
	var resp struct {
		Ok      bool                         `json:"ok"`
		Viewers []runtime.ChatPresenceViewer `json:"viewers"`
	}
	_ = json.Unmarshal(rec2.Body.Bytes(), &resp)
	if !resp.Ok || len(resp.Viewers) != 1 || resp.Viewers[0].State != "TYPING" {
		t.Fatalf("expected 1 TYPING viewer, got %#v", resp)
	}

	// Post LEFT clears viewer
	req3 := withCookie(httptest.NewRequest(http.MethodPost, "/api/presence", bytes.NewBufferString(`{"conversationId":"conv_1","state":"LEFT"}`)), "staff-tok")
	rec3 := httptest.NewRecorder()
	HandlePresencePOST(app, rec3, req3)
	_ = json.Unmarshal(rec3.Body.Bytes(), &resp)
	if len(resp.Viewers) != 0 {
		t.Fatalf("expected 0 viewers after LEFT, got %#v", resp.Viewers)
	}
}

func TestUtmCollectOptionsAndValidation(t *testing.T) {
	app := newStubApp(t)

	optReq := httptest.NewRequest(http.MethodOptions, "/api/utm-analytics/collect", nil)
	optReq.Header.Set("Origin", "https://classicconcepts.in")
	optRec := httptest.NewRecorder()
	HandleUtmCollectOPTIONS(app, optRec, optReq)
	if optRec.Code != http.StatusNoContent {
		t.Fatalf("expected 204, got %d", optRec.Code)
	}
	if optRec.Header().Get("Access-Control-Allow-Origin") != "https://classicconcepts.in" {
		t.Fatalf("unexpected CORS origin header: %q", optRec.Header().Get("Access-Control-Allow-Origin"))
	}

	postReq := httptest.NewRequest(http.MethodPost, "/api/utm-analytics/collect", bytes.NewBufferString(`{"url":"https://classicconcepts.in/shop?utm_source=whatsapp&utm_campaign=summer"}`))
	postReq.Header.Set("Origin", "https://classicconcepts.in")
	postRec := httptest.NewRecorder()
	HandleUtmCollectPOST(app, postRec, postReq)
	if postRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on collect with nil DB, got %d (%s)", postRec.Code, postRec.Body.String())
	}
}

func TestStandardizedUtmAndShortCodeHelpers(t *testing.T) {
	u, err := buildStandardizedUtmURL("https://classicconcepts.in/shop", "whatsapp", "broadcast", "diwali", "", "", "")
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if u == "" || u == "https://classicconcepts.in/shop" {
		t.Fatalf("expected UTM params appended, got %q", u)
	}
	code := generateSixCharShortCode("cc:product:podium", 0)
	if len(code) != 6 {
		t.Fatalf("expected 6-char short code, got %q", code)
	}
	if got := NormalizePublicEcosystemURL("http://localhost:3002/machines/ce53", "CLASSIC_EDGE_53"); got != "https://classicedge53.com/machines/ce53" {
		t.Fatalf("unexpected normalized URL: %q", got)
	}
}

func TestNotificationsAndProfileAuthGuards(t *testing.T) {
	app := newStubApp(t)

	// Pending user blocked on notifications
	req := withCookie(httptest.NewRequest(http.MethodGet, "/api/notifications", nil), "pending-tok")
	rec := httptest.NewRecorder()
	HandleNotificationsGET(app, rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for pending user, got %d", rec.Code)
	}

	// Active user succeeds on profile & shell badges
	pReq := withCookie(httptest.NewRequest(http.MethodGet, "/api/profile", nil), "staff-tok")
	pRec := httptest.NewRecorder()
	HandleProfileGET(app, pRec, pReq)
	if pRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for profile GET, got %d", pRec.Code)
	}

	bReq := withCookie(httptest.NewRequest(http.MethodGet, "/api/shell-badges", nil), "staff-tok")
	bRec := httptest.NewRecorder()
	HandleShellBadgesGET(app, bRec, bReq)
	if bRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for shell-badges, got %d", bRec.Code)
	}

	// Availability resolution respects expired until timestamp
	past := time.Now().Add(-10 * time.Minute).UTC().Format(time.RFC3339Nano)
	if got := resolveEffectiveAvailabilityStatus("LUNCH", &past, time.Now()); got != "ONLINE" {
		t.Fatalf("expected expired LUNCH to resolve to ONLINE, got %s", got)
	}
}
