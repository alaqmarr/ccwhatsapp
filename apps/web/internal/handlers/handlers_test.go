package handlers

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/config"
	"ccwhatsapp-web/internal/ratelimit"
	"ccwhatsapp-web/internal/runtime"
	"ccwhatsapp-web/internal/sse"
)

type stubSessionStore struct {
	users     map[string]*auth.AuthenticatedUser
	full      map[string]*auth.FullUser
	lookupErr error
}

func (s *stubSessionStore) GetSessionUserByToken(_ context.Context, token string) (*auth.AuthenticatedUser, error) {
	if s.lookupErr != nil {
		return nil, s.lookupErr
	}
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
			"dev-tok": {
				ID:     "usr_dev_1",
				Name:   "Platform Dev",
				Role:   "DEV",
				Status: "ACTIVE",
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

func TestRateHandlerAndValidation(t *testing.T) {
	if got, ok := validateRatingRedirectURL("g.page/r/classic-concepts/review"); !ok || got != "https://g.page/r/classic-concepts/review" {
		t.Fatalf("expected normalized https review URL, got ok=%v url=%q", ok, got)
	}
	if _, ok := validateRatingRedirectURL("javascript:alert(1)"); ok {
		t.Fatal("expected javascript: URL to be rejected")
	}
	if _, ok := validateRatingRedirectURL("https://rate.ccapl.cc/loop"); ok {
		t.Fatal("expected self-redirect rate.ccapl.cc to be rejected")
	}

	app := newStubApp(t)
	req := httptest.NewRequest(http.MethodGet, "/rate", nil)
	rec := httptest.NewRecorder()
	HandleRateGET(app, rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 HTML when unconfigured, got %d", rec.Code)
	}
	if !strings.Contains(rec.Header().Get("Content-Type"), "text/html") || !strings.Contains(rec.Body.String(), "classicconcepts.in") {
		t.Fatalf("unexpected fallback /rate HTML headers/body: %q", rec.Header().Get("Content-Type"))
	}
}

func TestTrackingLookupValidation(t *testing.T) {
	app := newStubApp(t)

	reqEmpty := httptest.NewRequest(http.MethodGet, "/api/tracking/lookup", nil)
	recEmpty := httptest.NewRecorder()
	HandleTrackingLookupGET(app, recEmpty, reqEmpty)
	if recEmpty.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for empty GET order, got %d", recEmpty.Code)
	}

	reqPostEmpty := httptest.NewRequest(http.MethodPost, "/api/tracking/lookup", bytes.NewBufferString(`{"order":""}`))
	recPostEmpty := httptest.NewRecorder()
	HandleTrackingLookupPOST(app, recPostEmpty, reqPostEmpty)
	if recPostEmpty.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for empty POST order, got %d", recPostEmpty.Code)
	}

	reqMiss := httptest.NewRequest(http.MethodGet, "/api/tracking/lookup?order=CC-MISSING-1", nil)
	recMiss := httptest.NewRecorder()
	HandleTrackingLookupGET(app, recMiss, reqMiss)
	if recMiss.Code != http.StatusOK || !strings.Contains(recMiss.Body.String(), `"found":false`) {
		t.Fatalf("expected 200 found:false when pool is nil, got %d %s", recMiss.Code, recMiss.Body.String())
	}
}

func TestMediaHandlerGuardsAndLocalStream(t *testing.T) {
	app := newStubApp(t)
	uploadsDir := t.TempDir()
	app.Cfg.UploadsDir = uploadsDir

	// 400 on path traversal
	for _, bad := range []string{"../../etc/passwd", "a%2Fb", "..\\win.ini"} {
		req := withCookie(httptest.NewRequest(http.MethodGet, "/api/media/bad", nil), "staff-tok")
		rec := httptest.NewRecorder()
		HandleMediaGET(app, rec, req, bad)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 for traversal ID %q, got %d", bad, rec.Code)
		}
	}

	// 401 unauthenticated
	unauthRec := httptest.NewRecorder()
	HandleMediaGET(app, unauthRec, httptest.NewRequest(http.MethodGet, "/api/media/sim_1", nil), "sim_1")
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauthenticated, got %d", unauthRec.Code)
	}

	// 403 pending approval
	pendRec := httptest.NewRecorder()
	HandleMediaGET(app, pendRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/media/sim_1", nil), "pending-tok"), "sim_1")
	if pendRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for pending account, got %d", pendRec.Code)
	}

	// 200 on sim_ SVG + 304 on ETag match
	simReq := withCookie(httptest.NewRequest(http.MethodGet, "/api/media/sim_test_1", nil), "staff-tok")
	simRec := httptest.NewRecorder()
	HandleMediaGET(app, simRec, simReq, "sim_test_1")
	if simRec.Code != http.StatusOK || !strings.Contains(simRec.Header().Get("Content-Type"), "image/svg+xml") {
		t.Fatalf("expected 200 SVG for sim_test_1, got %d %q", simRec.Code, simRec.Header().Get("Content-Type"))
	}
	simEtag := simRec.Header().Get("ETag")
	sim304Req := withCookie(httptest.NewRequest(http.MethodGet, "/api/media/sim_test_1", nil), "staff-tok")
	sim304Req.Header.Set("If-None-Match", simEtag)
	sim304Rec := httptest.NewRecorder()
	HandleMediaGET(app, sim304Rec, sim304Req, "sim_test_1")
	if sim304Rec.Code != http.StatusNotModified {
		t.Fatalf("expected 304 on matching ETag, got %d", sim304Rec.Code)
	}

	// Local disk upload streaming: 200, 206, suffix 206, 416, 304, download disposition, HEAD
	mediaID := "local_unit_test_1"
	payload := []byte("0123456789ABCDEF")
	storedName := mediaID + "_sample.bin"
	if err := os.WriteFile(filepath.Join(uploadsDir, storedName), payload, 0o644); err != nil {
		t.Fatalf("failed to write test binary: %v", err)
	}
	metaBytes, _ := json.Marshal(localMediaMeta{
		FileName:       "sample.bin",
		StoredFileName: storedName,
		MimeType:       "application/octet-stream",
	})
	if err := os.WriteFile(filepath.Join(uploadsDir, mediaID+".json"), metaBytes, 0o644); err != nil {
		t.Fatalf("failed to write test meta: %v", err)
	}

	fullRec := httptest.NewRecorder()
	HandleMediaGET(app, fullRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/media/"+mediaID+"?download=1&filename=Specs.pdf", nil), "staff-tok"), mediaID)
	if fullRec.Code != http.StatusOK || fullRec.Body.String() != string(payload) {
		t.Fatalf("expected 200 full payload, got %d %q", fullRec.Code, fullRec.Body.String())
	}
	if !strings.Contains(fullRec.Header().Get("Content-Disposition"), `attachment; filename="Specs.pdf"`) {
		t.Fatalf("unexpected Content-Disposition: %q", fullRec.Header().Get("Content-Disposition"))
	}
	localEtag := fullRec.Header().Get("ETag")

	partReq := withCookie(httptest.NewRequest(http.MethodGet, "/api/media/"+mediaID, nil), "staff-tok")
	partReq.Header.Set("Range", "bytes=0-4")
	partRec := httptest.NewRecorder()
	HandleMediaGET(app, partRec, partReq, mediaID)
	if partRec.Code != http.StatusPartialContent || partRec.Body.String() != "01234" {
		t.Fatalf("expected 206 01234, got %d %q", partRec.Code, partRec.Body.String())
	}

	sufReq := withCookie(httptest.NewRequest(http.MethodGet, "/api/media/"+mediaID, nil), "staff-tok")
	sufReq.Header.Set("Range", "bytes=-4")
	sufRec := httptest.NewRecorder()
	HandleMediaGET(app, sufRec, sufReq, mediaID)
	if sufRec.Code != http.StatusPartialContent || sufRec.Body.String() != "CDEF" {
		t.Fatalf("expected 206 CDEF, got %d %q", sufRec.Code, sufRec.Body.String())
	}

	badRangeReq := withCookie(httptest.NewRequest(http.MethodGet, "/api/media/"+mediaID, nil), "staff-tok")
	badRangeReq.Header.Set("Range", "bytes=999-1000")
	badRangeRec := httptest.NewRecorder()
	HandleMediaGET(app, badRangeRec, badRangeReq, mediaID)
	if badRangeRec.Code != http.StatusRequestedRangeNotSatisfiable {
		t.Fatalf("expected 416 for invalid range, got %d", badRangeRec.Code)
	}

	etagReq := withCookie(httptest.NewRequest(http.MethodGet, "/api/media/"+mediaID, nil), "staff-tok")
	etagReq.Header.Set("If-None-Match", localEtag)
	etagRec := httptest.NewRecorder()
	HandleMediaGET(app, etagRec, etagReq, mediaID)
	if etagRec.Code != http.StatusNotModified {
		t.Fatalf("expected 304 Not Modified, got %d", etagRec.Code)
	}

	headReq := withCookie(httptest.NewRequest(http.MethodHead, "/api/media/"+mediaID, nil), "staff-tok")
	headRec := httptest.NewRecorder()
	HandleMediaGET(app, headRec, headReq, mediaID)
	if headRec.Code != http.StatusOK || headRec.Body.Len() != 0 || headRec.Header().Get("Content-Length") != "16" {
		t.Fatalf("expected HEAD 200 with Content-Length=16 and empty body, got %d len=%d cl=%q", headRec.Code, headRec.Body.Len(), headRec.Header().Get("Content-Length"))
	}
}

func TestWebhookHandlerVerificationAndSignature(t *testing.T) {
	app := newStubApp(t)
	app.Cfg.WebhookVerifyToken = "unit_verify_tok"
	app.Cfg.MetaAppSecret = "unit_app_secret"

	// GET bad token -> 403
	badVerifyRec := httptest.NewRecorder()
	HandleWebhookGET(app, badVerifyRec, httptest.NewRequest(http.MethodGet, "/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=abc", nil))
	if badVerifyRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 on bad verify token, got %d", badVerifyRec.Code)
	}

	// GET valid token -> 200 challenge
	okVerifyRec := httptest.NewRecorder()
	HandleWebhookGET(app, okVerifyRec, httptest.NewRequest(http.MethodGet, "/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=unit_verify_tok&hub.challenge=ch_123", nil))
	if okVerifyRec.Code != http.StatusOK || okVerifyRec.Body.String() != "ch_123" {
		t.Fatalf("expected 200 ch_123, got %d %q", okVerifyRec.Code, okVerifyRec.Body.String())
	}

	sign := func(raw []byte) string {
		mac := hmac.New(sha256.New, []byte("unit_app_secret"))
		mac.Write(raw)
		return "sha256=" + hex.EncodeToString(mac.Sum(nil))
	}

	// POST forged signature -> 401
	forgedReq := httptest.NewRequest(http.MethodPost, "/api/webhooks/whatsapp", bytes.NewBufferString(`{"entry":[]}`))
	forgedReq.Header.Set("X-Hub-Signature-256", "sha256=deadbeef")
	forgedRec := httptest.NewRecorder()
	HandleWebhookPOST(app, forgedRec, forgedReq)
	if forgedRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 on invalid HMAC, got %d", forgedRec.Code)
	}

	// POST invalid JSON with valid HMAC -> 400
	badJSON := []byte(`{"entry": [bad`)
	badJSONReq := httptest.NewRequest(http.MethodPost, "/api/webhooks/whatsapp", bytes.NewReader(badJSON))
	badJSONReq.Header.Set("X-Hub-Signature-256", sign(badJSON))
	badJSONRec := httptest.NewRecorder()
	HandleWebhookPOST(app, badJSONRec, badJSONReq)
	if badJSONRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on bad JSON, got %d", badJSONRec.Code)
	}

	// POST valid JSON + valid HMAC -> 200
	validJSON := []byte(`{"object":"whatsapp_business_account","entry":[]}`)
	validReq := httptest.NewRequest(http.MethodPost, "/api/webhooks/whatsapp", bytes.NewReader(validJSON))
	validReq.Header.Set("X-Hub-Signature-256", sign(validJSON))
	validRec := httptest.NewRecorder()
	HandleWebhookPOST(app, validRec, validReq)
	if validRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on valid webhook POST, got %d %s", validRec.Code, validRec.Body.String())
	}
}

func TestSettingsAuthAndValidation(t *testing.T) {
	app := newStubApp(t)

	// STAFF cannot open Settings (403)
	sReq := withCookie(httptest.NewRequest(http.MethodGet, "/api/settings", nil), "staff-tok")
	sRec := httptest.NewRecorder()
	HandleSettingsGET(app, sRec, sReq)
	if sRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for STAFF on /api/settings, got %d", sRec.Code)
	}

	if got := maskProviderKey(""); got != "" {
		t.Fatalf("expected empty mask, got %q", got)
	}
	if got := maskProviderKey("gsk_1234567890abcdefgh"); got != "gsk_1234...efgh" {
		t.Fatalf("unexpected key mask: %q", got)
	}

	if _, errMsg := validateVoiceSttInput(storedVoiceSttRow{}, false, false, "bad-openai", "", "Admin"); errMsg == "" {
		t.Fatal("expected invalid OpenAI prefix to return validation error")
	}
	if _, errMsg := validateVoiceSttInput(storedVoiceSttRow{}, false, false, "", "bad-groq", "Admin"); errMsg == "" {
		t.Fatal("expected invalid Groq prefix to return validation error")
	}
	validRow, errMsg := validateVoiceSttInput(storedVoiceSttRow{}, false, false, "sk-validtestkey1234567890", "gsk_validtestkey123456789", "Admin")
	if errMsg != "" || validRow.OpenAiApiKey == "" || validRow.GroqApiKey == "" {
		t.Fatalf("expected valid STT keys, got err=%q", errMsg)
	}
}

func TestProfilePasswordValidation(t *testing.T) {
	app := newStubApp(t)

	// Unauthenticated blocked with 401
	unauthRec := httptest.NewRecorder()
	HandleProfilePasswordPOST(app, unauthRec, httptest.NewRequest(http.MethodPost, "/api/profile/password", bytes.NewBufferString(`{"currentPassword":"old","newPassword":"newpassword1"}`)))
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauth, got %d", unauthRec.Code)
	}

	// Too short password rejected 400
	shortReq := withCookie(httptest.NewRequest(http.MethodPost, "/api/profile/password", bytes.NewBufferString(`{"currentPassword":"old","newPassword":"123"}`)), "staff-tok")
	shortRec := httptest.NewRecorder()
	HandleProfilePasswordPOST(app, shortRec, shortReq)
	if shortRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on short password, got %d", shortRec.Code)
	}

	// Same password rejected 400
	sameReq := withCookie(httptest.NewRequest(http.MethodPost, "/api/profile/password", bytes.NewBufferString(`{"currentPassword":"SamePass123","newPassword":"SamePass123"}`)), "staff-tok")
	sameRec := httptest.NewRecorder()
	HandleProfilePasswordPOST(app, sameRec, sameReq)
	if sameRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on identical password, got %d", sameRec.Code)
	}
}

func TestAiLogsAuthGuardsAndFormatter(t *testing.T) {
	app := newStubApp(t)
	app.Cfg.EcosystemBridgeKey = "unit_bridge_key"
	app.Cfg.NodeEnv = "production"
	app.Cfg.AiLogsFilePath = filepath.Join(t.TempDir(), "ai.logs")
	t.Cleanup(func() { aiLogWriteWG.Wait() })

	// Missing/invalid bridge key in production -> 401
	unauthRec := httptest.NewRecorder()
	HandleInternalAiLogsPOST(app, unauthRec, httptest.NewRequest(http.MethodPost, "/api/internal/ai-logs", bytes.NewBufferString(`{"feature":"Test"}`)))
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without bridge key in production, got %d", unauthRec.Code)
	}

	// Valid bridge key -> 200
	validReq := httptest.NewRequest(http.MethodPost, "/api/internal/ai-logs", bytes.NewBufferString(`{"feature":"UnitTest","question":"Hi","response":"Hello","tokenUsage":{"inputTokens":12,"outputTokens":4}}`))
	validReq.Header.Set("x-cc-bridge-key", "unit_bridge_key")
	validRec := httptest.NewRecorder()
	HandleInternalAiLogsPOST(app, validRec, validReq)
	if validRec.Code != http.StatusOK || !strings.Contains(validRec.Body.String(), `"count":1`) {
		t.Fatalf("expected 200 count:1 with valid bridge key, got %d %s", validRec.Code, validRec.Body.String())
	}

	// STAFF cannot read or delete /api/dev/ai-logs (403)
	getRec := httptest.NewRecorder()
	HandleDevAiLogsGET(app, getRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/dev/ai-logs", nil), "staff-tok"))
	if getRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for STAFF on /api/dev/ai-logs GET, got %d", getRec.Code)
	}

	delRec := httptest.NewRecorder()
	HandleDevAiLogsDELETE(app, delRec, withCookie(httptest.NewRequest(http.MethodDelete, "/api/dev/ai-logs", nil), "staff-tok"))
	if delRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for STAFF on /api/dev/ai-logs DELETE, got %d", delRec.Code)
	}

	if got := formatUtcToIstLogTimestamp("2025-11-15T09:20:00.000Z"); got != "2025-11-15 14:50:00 IST" {
		t.Fatalf("unexpected IST log timestamp: %q", got)
	}
}

func TestJustdialParsingAndMethodGuards(t *testing.T) {
	if _, ok := parseJustdialLeadPayload(map[string]any{}); ok {
		t.Fatal("expected empty Justdial payload to fail validation")
	}

	p, ok := parseJustdialLeadPayload(map[string]any{
		"name":     "Ravi Kumar",
		"mobile":   "9876543210",
		"date":     "2026-12-10",
		"time":     "11:00:00",
		"category": "Acrylic Podium",
		"dncmobile": "1",
		"parentid": "PXX11",
	})
	if !ok || !strings.HasPrefix(p.LeadID, "JD_AUTO_") || p.DncMobile != 1 || p.LeadDate != "2026-12-10" {
		t.Fatalf("unexpected parsed Justdial payload: ok=%v %+v", ok, p)
	}

	app := newStubApp(t)
	app.Cfg.JustdialAllowedParentIDs = "ALLOW_ONE,ALLOW_TWO"
	if !isAllowedJustdialParentID(app, "ALLOW_ONE") || isAllowedJustdialParentID(app, "DENY_THREE") {
		t.Fatal("Justdial parentid allowlist check failed")
	}

	mRec := httptest.NewRecorder()
	HandleJustdialLeadsMethodNotAllowed(mRec)
	if mRec.Code != http.StatusMethodNotAllowed || mRec.Header().Get("Allow") != "GET, POST" || mRec.Body.String() != "METHOD_NOT_ALLOWED" {
		t.Fatalf("unexpected Justdial 405 response: %d allow=%q body=%q", mRec.Code, mRec.Header().Get("Allow"), mRec.Body.String())
	}
}

func TestQuotationsAndTrackingValidationGuards(t *testing.T) {
	app := newStubApp(t)
	app.Cfg.ExternalOrdersAPIKey = "cc_unit_ext_key"

	mRec := httptest.NewRecorder()
	HandleExternalPostOnlyMethodNotAllowed(mRec)
	if mRec.Code != http.StatusMethodNotAllowed || mRec.Header().Get("Allow") != "POST" {
		t.Fatalf("expected 405 Allow: POST, got %d allow=%q", mRec.Code, mRec.Header().Get("Allow"))
	}

	unauthRec := httptest.NewRecorder()
	HandleQuotationsInsertPOST(app, unauthRec, httptest.NewRequest(http.MethodPost, "/api/v1/quotations/insert", bytes.NewBufferString(`{}`)))
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without x-api-key, got %d", unauthRec.Code)
	}

	badLinkReq := httptest.NewRequest(http.MethodPost, "/v1/quotations/insert", bytes.NewBufferString(`{"quotationLink":"ftp://invalid.local/q.pdf","custname":"Test","custmobile":"9848001101"}`))
	badLinkReq.Header.Set("x-api-key", "cc_unit_ext_key")
	badLinkRec := httptest.NewRecorder()
	HandleQuotationsInsertPOST(app, badLinkRec, badLinkReq)
	if badLinkRec.Code != http.StatusBadRequest || !strings.Contains(badLinkRec.Body.String(), "http:// or https://") {
		t.Fatalf("expected 400 invalid scheme, got %d %s", badLinkRec.Code, badLinkRec.Body.String())
	}

	// Tracking DELETE requires active auth & id
	tGetUnauth := httptest.NewRecorder()
	HandleTrackingGET(app, tGetUnauth, httptest.NewRequest(http.MethodGet, "/api/tracking", nil))
	if tGetUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauth tracking GET, got %d", tGetUnauth.Code)
	}
	tDelBad := httptest.NewRecorder()
	HandleTrackingDELETE(app, tDelBad, withCookie(httptest.NewRequest(http.MethodDelete, "/api/tracking", nil), "staff-tok"))
	if tDelBad.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 missing tracking id, got %d", tDelBad.Code)
	}
}

func TestAutomationsTriggerAndCompanyDocsGuards(t *testing.T) {
	detModel := extractOrderLookupCandidateGo("Send price for CCP054")
	if detModel.ExplicitOrderID != nil || detModel.AsksAboutOrder {
		t.Fatalf("expected bare product model CCP054 not to trigger order lookup: %+v", detModel)
	}
	detOrder := extractOrderLookupCandidateGo("Track my order #CC-2026-1089")
	if detOrder.ExplicitOrderID == nil || *detOrder.ExplicitOrderID != "CC-2026-1089" || !detOrder.AsksAboutOrder {
		t.Fatalf("expected order ID CC-2026-1089 detection, got %+v", detOrder)
	}
	if !matchAutomationTriggerGo("KEYWORD", "quote, price", "Need a quick quote", false, "") {
		t.Fatal("expected KEYWORD automation trigger match")
	}
	if !matchAutomationTriggerGo("REGEX", "podium|lectern", "Acrylic Lectern price", false, "") {
		t.Fatal("expected REGEX automation trigger match")
	}
	if !matchAutomationTriggerGo("FIRST_CONTACT", "", "Hello", true, "") {
		t.Fatal("expected FIRST_CONTACT automation trigger match")
	}

	app := newStubApp(t)
	// STAFF cannot manage automations (403)
	aPostRec := httptest.NewRecorder()
	HandleAutomationsPOST(app, aPostRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/automations", bytes.NewBufferString(`{"action":"create"}`)), "staff-tok"))
	if aPostRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for STAFF on /api/automations POST, got %d", aPostRec.Code)
	}

	// Unauthenticated blocked on /api/company-documents GET/POST/DELETE
	cGetRec := httptest.NewRecorder()
	HandleCompanyDocumentsGET(app, cGetRec, httptest.NewRequest(http.MethodGet, "/api/company-documents", nil))
	if cGetRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauth GET /api/company-documents, got %d", cGetRec.Code)
	}
	cDelRec := httptest.NewRecorder()
	HandleCompanyDocumentsDELETE(app, cDelRec, httptest.NewRequest(http.MethodDelete, "/api/company-documents?id=1", nil))
	if cDelRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauth DELETE /api/company-documents, got %d", cDelRec.Code)
	}
	if slug := makeDocSlug("ISO 9001:2015 Certificate!", "fallback"); slug != "iso-9001-2015-certificate" {
		t.Fatalf("unexpected doc slug: %q", slug)
	}
}

func TestMediaUploadGuardsAndMagicBytes(t *testing.T) {
	if mime, ext := detectCanonicalUploadMimeAndExt("application/octet-stream", "test.bin", []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a}); mime != "image/png" || ext != "png" {
		t.Fatalf("expected PNG magic detection, got %s %s", mime, ext)
	}
	if mime, ext := detectCanonicalUploadMimeAndExt("audio/opus", "voice.opus", []byte("OggS\x00")); mime != "audio/ogg" || ext != "ogg" {
		t.Fatalf("expected OGG magic detection, got %s %s", mime, ext)
	}
	if mt := classifyUploadMediaType("application/pdf", "quote.pdf"); mt != "DOCUMENT" {
		t.Fatalf("expected DOCUMENT media type, got %s", mt)
	}

	app := newStubApp(t)
	app.Cfg.UploadsDir = t.TempDir()

	// Unauthenticated -> 401
	unauthRec := httptest.NewRecorder()
	HandleMediaUploadPOST(app, unauthRec, httptest.NewRequest(http.MethodPost, "/api/media/upload", nil))
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauth /api/media/upload, got %d", unauthRec.Code)
	}

	// Missing file part -> 400
	var emptyBuf bytes.Buffer
	mw := multipart.NewWriter(&emptyBuf)
	_ = mw.Close()
	emptyReq := withCookie(httptest.NewRequest(http.MethodPost, "/api/media/upload", &emptyBuf), "staff-tok")
	emptyReq.Header.Set("Content-Type", mw.FormDataContentType())
	emptyRec := httptest.NewRecorder()
	HandleMediaUploadPOST(app, emptyRec, emptyReq)
	if emptyRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 when file part is missing, got %d %s", emptyRec.Code, emptyRec.Body.String())
	}
}

func TestStaffAndSetupAuthGuards(t *testing.T) {
	app := newStubApp(t)

	// Unauthenticated GET /api/staff -> 401
	sUnauth := httptest.NewRecorder()
	HandleStaffGET(app, sUnauth, httptest.NewRequest(http.MethodGet, "/api/staff", nil))
	if sUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauth GET /api/staff, got %d", sUnauth.Code)
	}

	// STAFF cannot POST /api/staff -> 403
	sForb := httptest.NewRecorder()
	HandleStaffPOST(app, sForb, withCookie(httptest.NewRequest(http.MethodPost, "/api/staff", bytes.NewBufferString(`{"action":"delete_staff"}`)), "staff-tok"))
	if sForb.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for STAFF POST /api/staff, got %d", sForb.Code)
	}

	// Active non-DEV GET /api/staff filters slim objects cleanly
	sOk := httptest.NewRecorder()
	HandleStaffGET(app, sOk, withCookie(httptest.NewRequest(http.MethodGet, "/api/staff", nil), "staff-tok"))
	if sOk.Code != http.StatusOK || !strings.Contains(sOk.Body.String(), `"Lalitha Barma"`) {
		t.Fatalf("expected 200 slim directory for staff, got %d %s", sOk.Code, sOk.Body.String())
	}

	// Non-DEV POST /api/setup returns 500 only if pool is nil; validation helper works cleanly
	if got := maskAnthropicKeyForSetup("sk-ant-api03-abcdef123456"); got != "sk-ant-api0...3456" {
		t.Fatalf("unexpected setup key mask: %q", got)
	}
}

func TestContactsCsvParserAndPhoneExtraction(t *testing.T) {
	phones, emails := extractPhonesAndEmailsFromCellGo("7066942727 ( ansolnetworks@gmail.com )", "Whatup number 9657716501")
	if len(phones) != 2 || phones[0] != "+917066942727" || phones[1] != "+919657716501" {
		t.Fatalf("unexpected extracted phones: %v", phones)
	}
	if len(emails) != 1 || emails[0] != "ansolnetworks@gmail.com" {
		t.Fatalf("unexpected extracted emails: %v", emails)
	}

	// Reject malformed "+9140280329" (8 subscriber digits) while keeping valid "+91 63063 66024"
	phones2, _ := extractPhonesAndEmailsFromCellGo("+91 63063 66024' +9140280329", "")
	if len(phones2) != 1 || phones2[0] != "+916306366024" {
		t.Fatalf("expected only valid +916306366024, got %v", phones2)
	}

	sampleCsv := strings.Join([]string{
		"Company Name,Customer Name,Number,Manage By",
		"NOVOTEL,Roopesh,8904473075'7799884010,Syed Murtuza",
		"Date,Customer Name,Number,Lead Source,Call Status,Cust Voice",
		"2026-08-13,Roopesh,8904473075,Just Dial,Order Closed,Order no 7142",
	}, "\n")
	parsed := parseAndSanitizeContactsImportGo(sampleCsv, "Stage5Tag")
	if parsed.HeaderSectionsDetected != 2 || parsed.MultiNumberRowCount != 1 || len(parsed.Rows) != 2 {
		t.Fatalf("unexpected CSV import parse result: %+v", parsed)
	}
	if parsed.Rows[0].Stage != "CUSTOMER" || parsed.Rows[0].AcrioSegment != "Converted Customer" {
		t.Fatalf("expected CUSTOMER funnel stage promotion, got %+v", parsed.Rows[0])
	}
	if got := pickHigherFunnelStageGo("QUOTED", "NEW_LEAD"); got != "QUOTED" {
		t.Fatalf("expected higher funnel stage QUOTED, got %q", got)
	}
}

func TestWhatsAppChatExportParserAndZip(t *testing.T) {
	chatTxt := strings.Join([]string{
		"12/08/26, 10:15 am - Messages and calls are end-to-end encrypted.",
		"12/08/26, 10:16 am - Arjun Buyer: Need 5 acrylic podiums",
		"[12/08/2026, 10:18:00 AM] Classic Concepts Acrylic: Sure sir, sharing details.",
		"12/08/26, 10:19 am - Arjun Buyer: <Media omitted>",
	}, "\n")

	var zipBuf bytes.Buffer
	zw := zip.NewWriter(&zipBuf)
	fw, err := zw.Create("WhatsApp Chat/_chat.txt")
	if err != nil {
		t.Fatalf("zip Create failed: %v", err)
	}
	_, _ = fw.Write([]byte(chatTxt))
	_ = zw.Close()

	extracted := extractChatTextFromZipBytesGo(zipBuf.Bytes())
	if extracted == "" {
		t.Fatal("expected _chat.txt extracted from zip buffer")
	}
	res := parseWhatsAppExportedChatTextGo(extracted, nil)
	if len(res.Messages) != 3 || res.SkippedSystemLines != 1 {
		t.Fatalf("unexpected chat parse result: msgs=%d skipped=%d", len(res.Messages), res.SkippedSystemLines)
	}
	if res.Messages[0].Direction != "INBOUND" || res.Messages[1].Direction != "OUTBOUND" || res.Messages[2].Body != "[Media shared in earlier WhatsApp chat]" {
		t.Fatalf("unexpected message directions/body: %+v", res.Messages)
	}
}

func TestOrderTemplatePayloadBuilderAndStageMapping(t *testing.T) {
	if m := getMappedTemplateForOrderStageGo("under cutting"); m.TemplateName != "cc_production_started" || !m.HasDynamicTrackButton {
		t.Fatalf("unexpected mapping for under cutting: %+v", m)
	}
	if m := getMappedTemplateForOrderStageGo("delivered"); m.TemplateName != "cc_delivery_review" || m.HasDynamicTrackButton {
		t.Fatalf("unexpected mapping for delivered: %+v", m)
	}
	if got := formatInrPlainGo("125000"); got != "1,25,000" {
		t.Fatalf("expected Indian comma formatting 1,25,000, got %q", got)
	}

	built := buildMappedOrderTemplatePayloadGo(orderRecordDTO{
		ID:           "ord_1",
		Orderno:      "CC-2026-999",
		Custname:     "Ramesh Gupta",
		Itemname:     "Acrylic Podium",
		Qty:          "2",
		Ordamt:       "50000",
		Paidamt:      "20000",
		Dueamt:       "30000",
		Salesperson:  "Syed Murtuza",
		Dispatchdate: "2026-12-20",
		Orderstatus:  "pending",
	}, "", "", "+91 98490 11223", "", "", "", time.Now())
	if built.TemplateName != "order_confirmed" || len(built.BodyValues) != 10 || built.ButtonURLSuffix != "CC-2026-999" {
		t.Fatalf("unexpected built order_confirmed payload: %+v", built)
	}
	if !strings.Contains(built.RenderedText, "Ramesh") || !strings.Contains(built.RenderedText, "50,000") {
		t.Fatalf("expected rendered text with Ramesh and 50,000, got: %s", built.RenderedText)
	}
}

func TestStage5AuthGuards(t *testing.T) {
	app := newStubApp(t)
	app.Cfg.ExternalOrdersAPIKey = "cc_unit_orders_key"

	jdUnauth := httptest.NewRecorder()
	HandleJustdialDashboardGET(app, jdUnauth, httptest.NewRequest(http.MethodGet, "/api/justdial", nil))
	if jdUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauth GET /api/justdial, got %d", jdUnauth.Code)
	}

	impUnauth := httptest.NewRecorder()
	HandleChatsImportPOST(app, impUnauth, httptest.NewRequest(http.MethodPost, "/api/chats/import", nil))
	if impUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauth POST /api/chats/import, got %d", impUnauth.Code)
	}

	cntUnauth := httptest.NewRecorder()
	HandleContactsGET(app, cntUnauth, httptest.NewRequest(http.MethodGet, "/api/contacts", nil))
	if cntUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauth GET /api/contacts, got %d", cntUnauth.Code)
	}

	ordUnauth := httptest.NewRecorder()
	HandleOrdersInsertPOST(app, ordUnauth, httptest.NewRequest(http.MethodPost, "/api/v1/orders/insert", bytes.NewBufferString(`{}`)))
	if ordUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauth POST /api/v1/orders/insert, got %d", ordUnauth.Code)
	}
}

func TestStage6OtpCostsAnalyticsAndCsvHelpers(t *testing.T) {
	// OTP hashing parity with Node crypto SHA-256("${salt}:${code}")
	otpHash := hashOtpGo("654321", "ab12cd34")
	if !safeEqualHexGo(otpHash, hashOtpGo("654321", "ab12cd34")) || safeEqualHexGo(otpHash, hashOtpGo("000000", "ab12cd34")) {
		t.Fatal("OTP SHA-256 constant-time hash comparison failed")
	}

	// Analytics hour labels & cutoff window
	if formatHourLabelGo(0) != "12 AM" || formatHourLabelGo(12) != "12 PM" || formatHourLabelGo(15) != "3 PM" {
		t.Fatalf("unexpected hour labels: 0=%q 12=%q 15=%q", formatHourLabelGo(0), formatHourLabelGo(12), formatHourLabelGo(15))
	}
	fixedNow := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)
	normR, cut, span := resolveAnalyticsCutoffGo("today", fixedNow)
	if normR != "today" || span != 1 || cut == "" {
		t.Fatalf("unexpected cutoff result: %s %s %d", normR, cut, span)
	}

	// Claude Haiku 5.5 + Groq voice cost breakdown
	entries := []aiTraceLogEntry{
		{
			ID:            "t1",
			Website:       "WHATSAPP_HUB",
			Feature:       "inbox_reply",
			Model:         "claude-haiku-5-5",
			OutcomeSource: "LIVE_AI",
			TokenUsage: &aiTokenUsage{
				InputTokens:              1_000_000,
				OutputTokens:             100_000,
				CacheReadInputTokens:     500_000,
				CacheCreationInputTokens: 200_000,
			},
		},
		{
			ID:            "t2",
			Website:       "WHATSAPP_HUB",
			Feature:       "voice_transcribe",
			Model:         "groq:whisper-large-v3-turbo",
			OutcomeSource: "LIVE_AI",
			TokenUsage: &aiTokenUsage{
				AudioSeconds: 1800,
			},
		},
	}
	costs := computeClaudeAiCostBreakdownGo(entries, 93.4, 18.0)
	// $0.10 + $0.05 + $0.005 + $0.025 = $0.18 tokens + $0.02 voice = $0.20 USD
	if costs.AllEcosystem.TotalUsd < 0.199 || costs.AllEcosystem.TotalUsd > 0.201 {
		t.Fatalf("expected ~0.20 USD total AI cost, got %f", costs.AllEcosystem.TotalUsd)
	}
	if costs.VoiceStt.BilledCalls != 1 || costs.VoiceStt.AudioMinutes != 30 {
		t.Fatalf("unexpected voice STT metrics: %+v", costs.VoiceStt)
	}

	// RFC-4180 CSV escaping for UTM events
	src := "whatsapp"
	csvOut := formatUtmEventsCsvGo([]utmEventNormalized{
		{
			OccurredAt:   "2026-12-10T10:00:00.000Z",
			Brand:        "CLASSIC_CONCEPTS",
			EventType:    "PAGE_VIEW",
			ChannelGroup: "WhatsApp",
			UtmSource:    &src,
			Pathname:     `/shop, "vip"`,
			FullUrl:      "https://classicconcepts.in/shop",
			DeviceType:   "Mobile",
			OsName:       "Android",
			BrowserName:  "Chrome",
		},
	})
	if !strings.Contains(csvOut, `"/shop, ""vip"""`) {
		t.Fatalf("expected CSV quoting on comma/quote cell, got:\n%s", csvOut)
	}

	// Auth guards for Stage 6 routes
	app := newStubApp(t)
	regBad := httptest.NewRecorder()
	HandleAuthRegisterPOST(app, regBad, httptest.NewRequest(http.MethodPost, "/api/auth/register", bytes.NewBufferString(`{"name":"Test"}`)))
	if regBad.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 invalid register payload, got %d", regBad.Code)
	}
	profEmailUnauth := httptest.NewRecorder()
	HandleProfileEmailPOST(app, profEmailUnauth, httptest.NewRequest(http.MethodPost, "/api/profile/email", bytes.NewBufferString(`{"action":"request"}`)))
	if profEmailUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauth POST /api/profile/email, got %d", profEmailUnauth.Code)
	}
	teamsUnauth := httptest.NewRecorder()
	HandleTeamsGET(app, teamsUnauth, httptest.NewRequest(http.MethodGet, "/api/teams", nil))
	if teamsUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauth GET /api/teams, got %d", teamsUnauth.Code)
	}
	cqUnauth := httptest.NewRecorder()
	HandleCallQueueGET(app, cqUnauth, httptest.NewRequest(http.MethodGet, "/api/call-queue", nil))
	if cqUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauth GET /api/call-queue, got %d", cqUnauth.Code)
	}
	dashUnauth := httptest.NewRecorder()
	HandleDashboardGET(app, dashUnauth, httptest.NewRequest(http.MethodGet, "/api/dashboard", nil))
	if dashUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauth GET /api/dashboard, got %d", dashUnauth.Code)
	}
	anaDevForbidden := httptest.NewRecorder()
	HandleAnalyticsGET(app, anaDevForbidden, withCookie(httptest.NewRequest(http.MethodGet, "/api/analytics?scope=dev", nil), "staff-tok"))
	if anaDevForbidden.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for STAFF on /api/analytics?scope=dev, got %d", anaDevForbidden.Code)
	}
	utmUnauth := httptest.NewRecorder()
	HandleUtmAnalyticsGET(app, utmUnauth, httptest.NewRequest(http.MethodGet, "/api/utm-analytics", nil))
	if utmUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauth GET /api/utm-analytics, got %d", utmUnauth.Code)
	}
}

func TestStage7TemplateValidationClaudeAndPricingHelpers(t *testing.T) {
	// Template rule validation
	validTpl := waTemplateDefDTO{
		Name:       "order_update_utility_2026",
		Language:   "en",
		Category:   "UTILITY",
		HeaderType: "NONE",
		BodyText:   "Hello {{1}}, your order #{{2}} is ready for dispatch.",
		VariablesSchema: []waTemplateVarSpecDTO{
			{Index: 1, Label: "Name", SampleValue: "Arjun"},
			{Index: 2, Label: "OrderNo", SampleValue: "CC-1001"},
		},
	}
	ok, errs, _ := validateWhatsAppTemplateRulesGo(validTpl)
	if !ok || len(errs) != 0 {
		t.Fatalf("expected valid utility template, got errs=%v", errs)
	}

	badTpl := waTemplateDefDTO{
		Name:       "bad_var_position",
		Language:   "en",
		Category:   "UTILITY",
		HeaderType: "NONE",
		BodyText:   "{{1}} is ready {{2}}",
		VariablesSchema: []waTemplateVarSpecDTO{
			{Index: 1, Label: "A", SampleValue: "x"},
			{Index: 2, Label: "B", SampleValue: "y"},
		},
	}
	okBad, badErrs, _ := validateWhatsAppTemplateRulesGo(badTpl)
	if okBad || len(badErrs) == 0 {
		t.Fatalf("expected start/end variable validation error on bad template")
	}

	metaPayload := buildMetaGraphTemplatePayloadGo(validTpl, "")
	if metaPayload["name"] != "order_update_utility_2026" || metaPayload["category"] != "UTILITY" {
		t.Fatalf("unexpected Meta template payload: %+v", metaPayload)
	}

	// Claude JSON extraction and plain-English sanitizer
	var parsed struct {
		Ok    bool   `json:"ok"`
		Reply string `json:"reply"`
	}
	if !parseClaudeJSONGo("```json\n{\"ok\":true,\"reply\":\"Hello\"}\n```", &parsed) || !parsed.Ok || parsed.Reply != "Hello" {
		t.Fatalf("expected fenced JSON parse to succeed, got %+v", parsed)
	}
	sanitized := sanitizePlainEnglishGo("We provide seamless bespoke optical-grade fabrication — ready today.")
	if strings.Contains(strings.ToLower(sanitized), "bespoke") || strings.Contains(strings.ToLower(sanitized), "seamless") || strings.Contains(sanitized, "—") {
		t.Fatalf("expected buzzwords and em-dash sanitized, got %q", sanitized)
	}

	// Anthropic Usage cost calculation & UTC window bounds
	usd := computeUsdFromAnthropicUsageItemGo(map[string]any{
		"model":                       "claude-haiku-5-5",
		"uncached_input_tokens":       1_000_000.0,
		"output_tokens":               100_000.0,
		"cache_read_input_tokens":     500_000.0,
		"cache_creation_input_tokens": 200_000.0,
	})
	// $0.10 + $0.05 + $0.005 + $0.025 = $0.18
	if usd < 0.179 || usd > 0.181 {
		t.Fatalf("expected ~$0.18 USD, got %f", usd)
	}
	preset, startUtc, endUtc := resolveReportWindowUtcGo("7d", "", "", time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC))
	if preset != "7d" || startUtc != "2026-12-04T00:00:00Z" || endUtc != "2026-12-11T00:00:00Z" {
		t.Fatalf("unexpected 7d window: preset=%s start=%s end=%s", preset, startUtc, endUtc)
	}

	// Marketing pacing defaults
	dSafe, bSafe, pSafe := pacingDefaultsForModeGo("EXTRA_CAREFUL", broadcastQueueSafetySettingsDTO{})
	if dSafe != 8 || bSafe != 15 || pSafe != 30 {
		t.Fatalf("unexpected EXTRA_CAREFUL pacing: %d %d %d", dSafe, bSafe, pSafe)
	}
	dFast, bFast, pFast := pacingDefaultsForModeGo("WARMED_FAST", broadcastQueueSafetySettingsDTO{})
	if dFast != 2 || bFast != 40 || pFast != 15 {
		t.Fatalf("unexpected WARMED_FAST pacing: %d %d %d", dFast, bFast, pFast)
	}

	// Stage 7 auth guards (unauth and STAFF)
	app := newStubApp(t)
	checkStatus := func(name string, got, want int) {
		t.Helper()
		if got != want {
			t.Fatalf("%s expected HTTP %d, got %d", name, want, got)
		}
	}

	csRec := httptest.NewRecorder()
	HandleCacheSyncGET(app, csRec, httptest.NewRequest(http.MethodGet, "/api/cache/sync", nil))
	checkStatus("unauth /api/cache/sync", csRec.Code, http.StatusUnauthorized)

	mlRec := httptest.NewRecorder()
	HandleMediaLibraryGET(app, mlRec, httptest.NewRequest(http.MethodGet, "/api/media/library", nil))
	checkStatus("unauth /api/media/library", mlRec.Code, http.StatusUnauthorized)

	dbRec := httptest.NewRecorder()
	HandleDevBackupsGET(app, dbRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/dev/backups", nil), "staff-tok"))
	checkStatus("staff /api/dev/backups", dbRec.Code, http.StatusForbidden)

	cuRec := httptest.NewRecorder()
	HandleDevClaudeUsageGET(app, cuRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/dev/claude-usage", nil), "staff-tok"))
	checkStatus("staff /api/dev/claude-usage", cuRec.Code, http.StatusForbidden)

	prRec := httptest.NewRecorder()
	HandlePricingGET(app, prRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/pricing", nil), "staff-tok"))
	checkStatus("staff /api/pricing", prRec.Code, http.StatusForbidden)

	odRec := httptest.NewRecorder()
	HandleOrdersDashboardGET(app, odRec, httptest.NewRequest(http.MethodGet, "/api/orders", nil))
	checkStatus("unauth /api/orders", odRec.Code, http.StatusUnauthorized)

	tpRec := httptest.NewRecorder()
	HandleTemplatesGET(app, tpRec, httptest.NewRequest(http.MethodGet, "/api/templates", nil))
	checkStatus("unauth /api/templates", tpRec.Code, http.StatusUnauthorized)

	mkRec := httptest.NewRecorder()
	HandleMarketingGET(app, mkRec, httptest.NewRequest(http.MethodGet, "/api/marketing", nil))
	checkStatus("unauth /api/marketing", mkRec.Code, http.StatusUnauthorized)
}

func TestStage8ATasksEnquiriesIssuesHelpers(t *testing.T) {
	nowUTC := time.Date(2026, 12, 10, 6, 30, 0, 0, time.UTC) // 12:00 PM IST
	iso1, lbl1 := resolveTaskDueAtIstGo("", "in 30 mins", nowUTC)
	if iso1 == nil || !strings.Contains(lbl1, "Today, 12:30 PM IST") {
		t.Fatalf("expected Today, 12:30 PM IST for in 30 mins, got %v %q", iso1, lbl1)
	}
	iso2, lbl2 := resolveTaskDueAtIstGo("", "tomorrow 4pm", nowUTC)
	if iso2 == nil || !strings.Contains(lbl2, "Tomorrow, 4:00 PM IST") {
		t.Fatalf("expected Tomorrow, 4:00 PM IST, got %v %q", iso2, lbl2)
	}

	futureWin := time.Now().Add(2 * time.Hour).UTC().Format(time.RFC3339Nano)
	pastWin := time.Now().Add(-2 * time.Hour).UTC().Format(time.RFC3339Nano)
	if !isWhatsAppServiceWindowOpenGo(&futureWin, time.Now()) || isWhatsAppServiceWindowOpenGo(&pastWin, time.Now()) {
		t.Fatal("window open check failed")
	}

	var issFound []ecoDetectedIssueDTO
	scanShortlinksForIssuesGo([]map[string]string{
		{"code": "bad123", "title": "Local", "targetUrl": "http://localhost:3003/shop", "productSlug": "cc:product:podium", "linkType": "PRODUCT"},
	}, map[string]bool{"podium": true, "cc:product:podium": true}, func(iss ecoDetectedIssueDTO) {
		issFound = append(issFound, iss)
	})
	if len(issFound) != 1 || issFound[0].Severity != "CRITICAL" {
		t.Fatalf("expected 1 CRITICAL localhost issue, got %+v", issFound)
	}

	app := newStubApp(t)
	checkCode := func(label string, got, want int) {
		t.Helper()
		if got != want {
			t.Fatalf("%s expected HTTP %d, got %d", label, want, got)
		}
	}

	tskRec := httptest.NewRecorder()
	HandleTasksGET(app, tskRec, httptest.NewRequest(http.MethodGet, "/api/tasks", nil))
	checkCode("unauth /api/tasks", tskRec.Code, http.StatusUnauthorized)

	aitRec := httptest.NewRecorder()
	HandleAiTrainingGET(app, aitRec, httptest.NewRequest(http.MethodGet, "/api/ai-training", nil))
	checkCode("unauth /api/ai-training", aitRec.Code, http.StatusUnauthorized)

	enqRec := httptest.NewRecorder()
	HandleEnquiriesGET(app, enqRec, httptest.NewRequest(http.MethodGet, "/api/enquiries", nil))
	checkCode("unauth /api/enquiries", enqRec.Code, http.StatusUnauthorized)

	webEnqRec := httptest.NewRecorder()
	HandleWebsiteEnquiryPOST(app, webEnqRec, httptest.NewRequest(http.MethodPost, "/api/internal/website-enquiry", bytes.NewBufferString(`{}`)))
	checkCode("unauth /api/internal/website-enquiry POST", webEnqRec.Code, http.StatusUnauthorized)

	fwdRec := httptest.NewRecorder()
	HandleLeadsForwardPOST(app, fwdRec, httptest.NewRequest(http.MethodPost, "/api/leads/forward", bytes.NewBufferString(`{}`)))
	checkCode("unauth /api/leads/forward POST", fwdRec.Code, http.StatusUnauthorized)

	issStaffRec := httptest.NewRecorder()
	HandleDevIssuesIdentifierGET(app, issStaffRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/dev/issues-identifier", nil), "staff-tok"))
	checkCode("staff /api/dev/issues-identifier", issStaffRec.Code, http.StatusForbidden)
}

func TestStage8BConversationsHelpers(t *testing.T) {
	if !resolveAudioContainerSupportsWhatsAppGo("audio/ogg; codecs=opus", "note.ogg") {
		t.Fatal("expected OGG opus to be supported native WhatsApp audio")
	}
	if resolveAudioContainerSupportsWhatsAppGo("audio/webm; codecs=opus", "clip.webm") {
		t.Fatal("expected WebM to downgrade from native WhatsApp audio")
	}
	if resolveAudioContainerSupportsWhatsAppGo("audio/mp4", "voice.m4a") {
		t.Fatal("expected M4A to downgrade to DOCUMENT to avoid Meta error 131053")
	}

	if normalizeInboxAudienceTabGo("staff_admin") != "STAFF_ADMIN" || normalizeInboxAudienceTabGo("customers") != "CUSTOMERS" {
		t.Fatal("audience tab normalization mismatch")
	}

	teamMap := map[string]convInternalPhoneEntry{
		"9849050752": {Role: "SUPERADMIN", Label: "Owner / Admin", Name: "Owner Desk"},
	}
	isInt, roleLbl := classifyConvAudienceGo("+919849050752", nil, "General Enquiry", teamMap)
	if !isInt || roleLbl == nil || *roleLbl != "Owner / Admin" {
		t.Fatalf("expected internal owner team classification, got %v %v", isInt, roleLbl)
	}
	isCust, custLbl := classifyConvAudienceGo("+919848099999", nil, "General Enquiry", teamMap)
	if isCust || custLbl != nil {
		t.Fatalf("expected normal customer classification, got %v %v", isCust, custLbl)
	}

	if h := detectLangHintGo("मुझे 10 पीस चाहिए"); !h.IsNonEnglish || h.LanguageCode != "hi" || h.Script != "NATIVE" {
		t.Fatalf("expected Devanagari Hindi detection, got %+v", h)
	}
	if h := detectLangHintGo("कृपया प्रति पीस कीमत बताइए।"); !h.IsNonEnglish || h.LanguageCode != "hi" {
		t.Fatalf("expected Devanagari Hindi detection when using 'कृपया', got %+v", h)
	}
	if h := detectLangHintGo("मराठी भाषा"); !h.IsNonEnglish || h.LanguageCode != "mr" || h.LanguageName != "Marathi" {
		t.Fatalf("expected Marathi detection for 'मराठी भाषा', got %+v", h)
	}
	if h := detectLangHintGo("मला किंमत सांगा"); !h.IsNonEnglish || h.LanguageCode != "mr" || h.LanguageName != "Marathi" {
		t.Fatalf("expected Marathi detection for 'मला किंमत सांगा', got %+v", h)
	}
	if h := detectLangHintGo("ಕನ್ನಡ"); !h.IsNonEnglish || h.LanguageCode != "kn" {
		t.Fatalf("expected Kannada detection, got %+v", h)
	}
	if h := detectLangHintGo("ଓଡ଼ିଆ"); !h.IsNonEnglish || h.LanguageCode != "or" {
		t.Fatalf("expected Odia detection, got %+v", h)
	}
	if h := detectLangHintGo("অসমীয়া"); !h.IsNonEnglish || h.LanguageCode != "as" {
		t.Fatalf("expected Assamese detection, got %+v", h)
	}
	if h := detectLangHintGo("مرحبا بكم"); !h.IsNonEnglish || h.LanguageCode != "ar" {
		t.Fatalf("expected Arabic detection, got %+v", h)
	}
	if h := detectLangHintGo("مجھے قیمت بتائیں"); !h.IsNonEnglish || h.LanguageCode != "ur" {
		t.Fatalf("expected Urdu detection, got %+v", h)
	}
	if h := detectLangHintGo("mala podium chi kimmat sanga"); !h.IsNonEnglish || h.LanguageCode != "mr" {
		t.Fatalf("expected Romanized Marathi detection, got %+v", h)
	}
	if h := detectLangHintGo("podium rate entha cheppandi"); !h.IsNonEnglish || h.LanguageCode != "te" {
		t.Fatalf("expected Romanized Telugu detection, got %+v", h)
	}
	if h := detectLangHintGo("bhaiya mujhe podium ka rate batao"); !h.IsNonEnglish || h.Script != "ROMANIZED" {
		t.Fatalf("expected Hinglish detection, got %+v", h)
	}

	polished := deterministicPolishStaffDraftGo("pls share ur qty and dtls")
	if !strings.Contains(polished, "Please") || !strings.Contains(polished, "quantity") || !strings.Contains(polished, "details") {
		t.Fatalf("unexpected polished text: %q", polished)
	}

	app := newStubApp(t)
	convUnauth := httptest.NewRecorder()
	HandleConversationsGET(app, convUnauth, httptest.NewRequest(http.MethodGet, "/api/conversations", nil))
	if convUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauth /api/conversations, got %d", convUnauth.Code)
	}
	detUnauth := httptest.NewRecorder()
	HandleConversationDetailGET(app, detUnauth, httptest.NewRequest(http.MethodGet, "/api/conversations/c1", nil), "c1")
	if detUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauth /api/conversations/[id], got %d", detUnauth.Code)
	}

	if got := extractAcrioStaffNoteQuestion("@ACRIO please share CCP054 link and details"); got != "please share CCP054 link and details" {
		t.Fatalf("unexpected extracted ACRIO question: %q", got)
	}
	if got := extractAcrioStaffNoteQuestion("@acrio: check customer phone"); got != "check customer phone" {
		t.Fatalf("unexpected extracted ACRIO colon question: %q", got)
	}
	if got := extractAcrioStaffNoteQuestion("@acrio"); got != "@acrio" {
		t.Fatalf("expected fallback for bare @acrio mention, got %q", got)
	}
}

func TestRound4ConfigSandboxAndNonBlockingFallbacks(t *testing.T) {
	t.Setenv("WHATSAPP_FORCE_SANDBOX_FOR_TESTS", "")
	t.Setenv("WHATSAPP_FORCE_SANDBOX", "1")
	t.Setenv("WHATSAPP_MODE", "LIVE_META_CLOUD")
	cfg := config.Load()
	if !cfg.WhatsAppForceSandbox {
		t.Fatal("expected WHATSAPP_FORCE_SANDBOX=1 to enable WhatsAppForceSandbox")
	}

	app := newStubApp(t)
	app.Cfg.WhatsAppForceSandbox = true
	app.Cfg.ClassicConceptsInternalURL = "http://127.0.0.1:59991"
	app.Cfg.ClassicEdgeInternalURL = "http://127.0.0.1:59992"

	catStart := time.Now()
	snap := getCachedEcosystemCatalogGo(context.Background(), app)
	if len(snap.AllItems) == 0 {
		t.Fatal("expected fallback catalog items in sandbox mode")
	}
	if time.Since(catStart) > 400*time.Millisecond {
		t.Fatalf("expected fast catalog fallback in sandbox mode, took %v", time.Since(catStart))
	}

	bhStart := time.Now()
	health := checkEcosystemBridgesHealthGo(context.Background(), app)
	if !health.Whatsapp3007.Online {
		t.Fatal("expected Whatsapp3007.Online = true")
	}
	if time.Since(bhStart) > 600*time.Millisecond {
		t.Fatalf("expected bounded non-blocking bridge health check, took %v", time.Since(bhStart))
	}
}

func TestRound5CtwaAdsUploadSniffingAndDashboardContractRegressions(t *testing.T) {
	// 1. maskProviderKey handles short/edge-case secrets safely without slicing out of bounds
	if got := maskProviderKey(""); got != "" {
		t.Fatalf("expected empty mask, got %q", got)
	}
	if got := maskProviderKey("ab"); got != "***" {
		t.Fatalf("expected '***' for 2-char key, got %q", got)
	}
	if got := maskProviderKey("abcd"); got != "***" {
		t.Fatalf("expected '***' for 4-char key, got %q", got)
	}
	if got := maskProviderKey("sk-ant-1234"); got != "sk-a..." {
		t.Fatalf("expected 'sk-a...' for 11-char key, got %q", got)
	}

	// 2. ISO-BMFF ftyp brand sniffing distinguishes HEIC/AVIF/M4A from MP4 video
	heicHdr := []byte{0x00, 0x00, 0x00, 0x18, 'f', 't', 'y', 'p', 'h', 'e', 'i', 'c', 0x00, 0x00, 0x00, 0x00}
	if mime, ext := detectCanonicalUploadMimeAndExt("application/octet-stream", "photo.heic", heicHdr); mime != "image/heic" || ext != "heic" {
		t.Fatalf("expected image/heic + heic, got %q + %q", mime, ext)
	}
	avifHdr := []byte{0x00, 0x00, 0x00, 0x18, 'f', 't', 'y', 'p', 'a', 'v', 'i', 'f', 0x00, 0x00, 0x00, 0x00}
	if mime, ext := detectCanonicalUploadMimeAndExt("application/octet-stream", "img.avif", avifHdr); mime != "image/avif" || ext != "avif" {
		t.Fatalf("expected image/avif + avif, got %q + %q", mime, ext)
	}
	m4aHdr := []byte{0x00, 0x00, 0x00, 0x18, 'f', 't', 'y', 'p', 'M', '4', 'A', ' ', 0x00, 0x00, 0x00, 0x00}
	if mime, ext := detectCanonicalUploadMimeAndExt("application/octet-stream", "clip.m4a", m4aHdr); mime != "audio/mp4" || ext != "m4a" {
		t.Fatalf("expected audio/mp4 + m4a, got %q + %q", mime, ext)
	}
	mp4Hdr := []byte{0x00, 0x00, 0x00, 0x18, 'f', 't', 'y', 'p', 'i', 's', 'o', 'm', 0x00, 0x00, 0x00, 0x00}
	if mime, ext := detectCanonicalUploadMimeAndExt("application/octet-stream", "clip.mp4", mp4Hdr); mime != "video/mp4" || ext != "mp4" {
		t.Fatalf("expected video/mp4 + mp4, got %q + %q", mime, ext)
	}

	// 3. liveAnthropicActualCostsSnapshot JSON uses camelCase matching DevProfitTab.tsx
	wsName := "Classic Concepts"
	snap := liveAnthropicActualCostsSnapshot{
		Configured:        true,
		WorkspaceName:     &wsName,
		WorkspaceSpendUsd: 1.25,
		BaseInr:           116.75,
		GstInr:            21.02,
		TotalWithGstInr:   137.77,
		ClientKeyUsd:      1.0,
		AdminKeyUsd:       0.25,
	}
	snapBytes, err := json.Marshal(snap)
	if err != nil {
		t.Fatalf("marshal snapshot failed: %v", err)
	}
	var snapMap map[string]any
	_ = json.Unmarshal(snapBytes, &snapMap)
	for _, key := range []string{"configured", "workspaceName", "workspaceSpendUsd", "baseInr", "gstInr", "totalWithGstInr", "clientKeyUsd", "adminKeyUsd"} {
		if _, ok := snapMap[key]; !ok {
			t.Fatalf("expected camelCase key %q in snapshot JSON: %s", key, string(snapBytes))
		}
	}

	// 4. Nil pool returns 503 instead of incomplete 200 on read endpoints
	app := newStubApp(t)
	app.Cfg.WhatsAppForceSandbox = true
	dashRec := httptest.NewRecorder()
	HandleDashboardGET(app, dashRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/dashboard", nil), "staff-tok"))
	if dashRec.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 on nil-pool /api/dashboard, got %d", dashRec.Code)
	}
	anaRec := httptest.NewRecorder()
	HandleAnalyticsGET(app, anaRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/analytics?range=30d", nil), "staff-tok"))
	if anaRec.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 on nil-pool /api/analytics, got %d", anaRec.Code)
	}
	tmRec := httptest.NewRecorder()
	HandleTeamsGET(app, tmRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/teams", nil), "staff-tok"))
	if tmRec.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 on nil-pool /api/teams, got %d", tmRec.Code)
	}

	// 5. Automations test_rule allows active STAFF while toggle requires automations:manage
	testRuleReq := withCookie(httptest.NewRequest(http.MethodPost, "/api/automations", bytes.NewBufferString(`{"action":"test_rule","sampleText":"Hello"}`)), "staff-tok")
	testRuleRec := httptest.NewRecorder()
	HandleAutomationsPOST(app, testRuleRec, testRuleReq)
	if testRuleRec.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected STAFF test_rule to pass permission check and reach 503 nil-pool check, got %d: %s", testRuleRec.Code, testRuleRec.Body.String())
	}
	toggleReq := withCookie(httptest.NewRequest(http.MethodPost, "/api/automations", bytes.NewBufferString(`{"action":"toggle","id":"auto_1","isEnabled":true}`)), "staff-tok")
	toggleRec := httptest.NewRecorder()
	HandleAutomationsPOST(app, toggleRec, toggleReq)
	if toggleRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for STAFF automation toggle, got %d", toggleRec.Code)
	}

	// 6. ai-training simulate returns nextState, needsHumanHandoff, smartCategory
	simReq := withCookie(httptest.NewRequest(http.MethodPost, "/api/ai-training", bytes.NewBufferString(`{"action":"simulate","question":"Need custom acrylic podium price"}`)), "staff-tok")
	simRec := httptest.NewRecorder()
	HandleAiTrainingPOST(app, simRec, simReq)
	if simRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for simulate, got %d: %s", simRec.Code, simRec.Body.String())
	}
	var simOut struct {
		Ok     bool `json:"ok"`
		Result struct {
			ReplyText         string         `json:"replyText"`
			NeedsHumanHandoff *bool          `json:"needsHumanHandoff"`
			SmartCategory     string         `json:"smartCategory"`
			NextState         map[string]any `json:"nextState"`
		} `json:"result"`
	}
	_ = json.Unmarshal(simRec.Body.Bytes(), &simOut)
	if !simOut.Ok || simOut.Result.NeedsHumanHandoff == nil || simOut.Result.SmartCategory == "" || simOut.Result.NextState == nil {
		t.Fatalf("unexpected simulate result contract: %s", simRec.Body.String())
	}
	upsertNilReq := withCookie(httptest.NewRequest(http.MethodPost, "/api/ai-training", bytes.NewBufferString(`{"action":"upsert_example","title":"T","customerQuestion":"Q","idealAnswer":"A"}`)), "dev-tok")
	upsertNilRec := httptest.NewRecorder()
	HandleAiTrainingPOST(app, upsertNilRec, upsertNilReq)
	if upsertNilRec.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 for nil-pool upsert_example, got %d", upsertNilRec.Code)
	}
}

func TestTestingProcessForcesWhatsAppSandboxMode(t *testing.T) {
	t.Setenv("WHATSAPP_FORCE_SANDBOX", "")
	t.Setenv("WHATSAPP_FORCE_SANDBOX_FOR_TESTS", "")
	t.Setenv("WHATSAPP_MODE", "LIVE_META_CLOUD")

	app := &runtime.App{
		Cfg: &config.Config{
			WhatsAppForceSandbox: false,
			NodeEnv:              "production",
			WhatsAppMode:         "LIVE_META_CLOUD",
		},
	}

	msgRes := sendWhatsAppCloudMessagePG(context.Background(), app, sendWhatsAppCloudMessageInput{
		ToPhone:      "+919618443558",
		BodyText:     "Sandbox regression check message",
		ForceSandbox: false,
	})
	if !msgRes.Ok || msgRes.Mode != "SANDBOX_SIMULATOR" {
		t.Fatalf("expected testing.Testing() to lock sendWhatsAppCloudMessagePG in SANDBOX_SIMULATOR, got %+v", msgRes)
	}

	tplRes := sendWhatsAppCloudTemplatePG(context.Background(), app, sendWhatsAppTemplateInput{
		ToPhone:      "+919618443558",
		TemplateName: "order_confirmed",
		BodyText:     "Order update sandbox regression check",
		ForceSandbox: false,
	})
	if !tplRes.Ok || tplRes.Mode != "SANDBOX_SIMULATOR" {
		t.Fatalf("expected testing.Testing() to lock sendWhatsAppCloudTemplatePG in SANDBOX_SIMULATOR, got %+v", tplRes)
	}
}

func TestDetectImageOrPdfMimeAndSiblingKeyFallback(t *testing.T) {
	if got := detectImageOrPdfMimeGo([]byte{0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10}); got != "image/jpeg" {
		t.Fatalf("expected image/jpeg, got %q", got)
	}
	if got := detectImageOrPdfMimeGo([]byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a}); got != "image/png" {
		t.Fatalf("expected image/png, got %q", got)
	}
	if got := detectImageOrPdfMimeGo([]byte("RIFF\x00\x00\x00\x00WEBP")); got != "image/webp" {
		t.Fatalf("expected image/webp, got %q", got)
	}
	if got := detectImageOrPdfMimeGo([]byte("%PDF-1.7\n")); got != "application/pdf" {
		t.Fatalf("expected application/pdf, got %q", got)
	}

	tmpBase := t.TempDir()
	ccwaRoot := filepath.Join(tmpBase, "ccwhatsapp")
	siblingRoot := filepath.Join(tmpBase, "classicconcepts")
	if err := os.MkdirAll(ccwaRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(siblingRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(siblingRoot, ".env.production"), []byte("ANTHROPIC_CLIENT_API_KEY=\"sk-ant-sibling-client-999\"\nANTHROPIC_ADMIN_API_KEY=\"sk-ant-sibling-admin-888\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	siblingKeyMu.Lock()
	siblingKeyCache = map[string]string{}
	siblingKeyCachedAt = time.Time{}
	siblingKeyMu.Unlock()
	t.Cleanup(func() {
		siblingKeyMu.Lock()
		siblingKeyCache = map[string]string{}
		siblingKeyCachedAt = time.Time{}
		siblingKeyMu.Unlock()
	})

	app := &runtime.App{
		Cfg: &config.Config{
			RepoRoot: ccwaRoot,
		},
	}
	cKey, cSrc := resolveSharedAnthropicAPIKeyPG(context.Background(), app, "client")
	if cKey != "sk-ant-sibling-client-999" || cSrc != "classicconcepts_env" {
		t.Fatalf("expected client sibling key, got (%q, %q)", cKey, cSrc)
	}
	aKey, aSrc := resolveSharedAnthropicAPIKeyPG(context.Background(), app, "admin")
	if aKey != "sk-ant-sibling-admin-888" || aSrc != "classicconcepts_env" {
		t.Fatalf("expected admin sibling key, got (%q, %q)", aKey, aSrc)
	}
}

func TestSWRCacheAndConversationInvalidation(t *testing.T) {
	app := newStubApp(t)
	prefix := poolCacheKeyPrefix(app)
	key := "contacts:" + prefix + "test-swr"
	swrRespCache.InvalidatePrefix("contacts:" + prefix)
	t.Cleanup(func() {
		swrRespCache.InvalidatePrefix("contacts:" + prefix)
		jsonRespCache.InvalidatePrefix("convdetail:" + prefix)
	})

	var calls int64
	compute := func(_ context.Context) (any, error) {
		n := atomic.AddInt64(&calls, 1)
		return map[string]any{"ok": true, "seq": n}, nil
	}

	// Cold miss computes synchronously
	rec1 := httptest.NewRecorder()
	if !getOrComputeJSONCacheSWR(context.Background(), rec1, key, 40*time.Millisecond, 2*time.Second, compute) {
		t.Fatal("expected SWR cold compute to succeed")
	}
	if !strings.Contains(rec1.Body.String(), `"seq":1`) {
		t.Fatalf("expected seq 1 on cold compute, got %s", rec1.Body.String())
	}

	// Fresh hit returns cached value without recomputing
	rec2 := httptest.NewRecorder()
	if !getOrComputeJSONCacheSWR(context.Background(), rec2, key, 40*time.Millisecond, 2*time.Second, compute) {
		t.Fatal("expected fresh SWR hit")
	}
	if atomic.LoadInt64(&calls) != 1 {
		t.Fatalf("expected calls=1 during fresh window, got %d", atomic.LoadInt64(&calls))
	}

	// Wait past freshTTL, stay inside staleTTL -> returns stale seq 1 immediately and refreshes asynchronously
	time.Sleep(60 * time.Millisecond)
	rec3 := httptest.NewRecorder()
	if !getOrComputeJSONCacheSWR(context.Background(), rec3, key, 40*time.Millisecond, 2*time.Second, compute) {
		t.Fatal("expected stale SWR hit")
	}
	if !strings.Contains(rec3.Body.String(), `"seq":1`) {
		t.Fatalf("expected immediate stale seq 1 response, got %s", rec3.Body.String())
	}

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && atomic.LoadInt64(&calls) < 2 {
		time.Sleep(10 * time.Millisecond)
	}
	if atomic.LoadInt64(&calls) < 2 {
		t.Fatalf("expected background SWR refresh to increment calls to 2, got %d", atomic.LoadInt64(&calls))
	}
	rec4 := httptest.NewRecorder()
	if !getOrComputeJSONCacheSWR(context.Background(), rec4, key, 1*time.Second, 2*time.Second, compute) {
		t.Fatal("expected refreshed SWR hit")
	}
	if !strings.Contains(rec4.Body.String(), `"seq":2`) {
		t.Fatalf("expected seq 2 after background SWR refresh, got %s", rec4.Body.String())
	}

	// Invalidate Contacts SWR clears cached entry
	invalidateContactsCachePG(app)
	if _, f, s := swrRespCache.Get(key); f || s {
		t.Fatal("expected invalidateContactsCachePG to clear SWR entry")
	}

	// Conversation detail cache invalidation by conversation ID
	cdKey1 := "convdetail:" + prefix + "conv_A|d=true"
	cdKey2 := "convdetail:" + prefix + "conv_B|d=true"
	jsonRespCache.Set(cdKey1, []byte(`{"id":"conv_A"}`), 3*time.Second)
	jsonRespCache.Set(cdKey2, []byte(`{"id":"conv_B"}`), 3*time.Second)
	invalidateConversationDetailCachePG(app, "conv_A")
	if _, ok := jsonRespCache.Get(cdKey1); ok {
		t.Fatal("expected conv_A detail cache entry to be invalidated")
	}
	if _, ok := jsonRespCache.Get(cdKey2); !ok {
		t.Fatal("expected unrelated conv_B detail cache entry to remain warm")
	}
	invalidateConversationDrawerCachePG(app)
	if _, ok := jsonRespCache.Get(cdKey2); ok {
		t.Fatal("expected drawer invalidation to clear remaining conversation detail cache")
	}

	// Shell badges cache invalidation on unread changes
	globalBadgeCountsCache.Set(prefix+"global-badges", globalBadgeCounts{newEnquiries: 5}, 10*time.Second)
	invalidateBadgesCachePG(app)
	if _, ok := globalBadgeCountsCache.Get(prefix + "global-badges"); ok {
		t.Fatal("expected invalidateBadgesCachePG to clear globalBadgeCountsCache")
	}
}

func TestSessionGuardMediaMimeAndFailedMessagesHelpers(t *testing.T) {
	// 1. anyToStr dereferences string pointers safely
	var nilPtr *string
	if got := anyToStr(nilPtr); got != "" {
		t.Fatalf("expected empty string for nil *string, got %q", got)
	}
	val := "smtp_verified"
	if got := anyToStr(&val); got != "smtp_verified" {
		t.Fatalf("expected dereferenced string pointer, got %q", got)
	}

	// 2. normalizeWhatsAppMimeGo strips codec suffix and standardizes MIME types
	if got := normalizeWhatsAppMimeGo("audio/ogg; codecs=opus", "voice.ogg"); got != "audio/ogg" {
		t.Fatalf("expected audio/ogg, got %q", got)
	}
	if got := normalizeWhatsAppMimeGo("audio/mp3", "voice.mp3"); got != "audio/mpeg" {
		t.Fatalf("expected audio/mpeg for mp3, got %q", got)
	}

	// 3. classifyFailedReasonCategory classifies 131047/131049/131053/template errors
	if got := classifyFailedReasonCategory("131047", "Re-engagement message", false, false); got != "WINDOW_CLOSED" {
		t.Fatalf("expected WINDOW_CLOSED, got %q", got)
	}
	if got := classifyFailedReasonCategory("131053", "Media upload error", false, true); got != "MEDIA_ERROR" {
		t.Fatalf("expected MEDIA_ERROR, got %q", got)
	}
	if got := classifyFailedReasonCategory("131049", "Healthy ecosystem limit", true, false); got != "MARKETING_LIMIT" {
		t.Fatalf("expected MARKETING_LIMIT, got %q", got)
	}
	if got := classifyFailedReasonCategory("132001", "Template not found", true, false); got != "TEMPLATE_ERROR" {
		t.Fatalf("expected TEMPLATE_ERROR, got %q", got)
	}

	// 4. requireAuthUser / requirePermission returns 401 authRequired on missing session, 403 on pending user, 503 on DB lookup error
	app := newStubApp(t)
	unauthRec := httptest.NewRecorder()
	if _, ok := requirePermission(app, unauthRec, httptest.NewRequest(http.MethodGet, "/api/failed-messages", nil), "inbox:view"); ok {
		t.Fatal("expected requirePermission to fail without session")
	}
	if unauthRec.Code != http.StatusUnauthorized || !strings.Contains(unauthRec.Body.String(), `"authRequired":true`) {
		t.Fatalf("expected 401 with authRequired:true, got %d %s", unauthRec.Code, unauthRec.Body.String())
	}

	pendRec := httptest.NewRecorder()
	if _, ok := requirePermission(app, pendRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/failed-messages", nil), "pending-tok"), "inbox:view"); ok {
		t.Fatal("expected requirePermission to fail for pending user")
	}
	if pendRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for pending user, got %d", pendRec.Code)
	}

	app.Sessions.(*stubSessionStore).lookupErr = errors.New("temporary postgres timeout")
	errRec := httptest.NewRecorder()
	if _, ok := requireAuthUser(app, errRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/failed-messages", nil), "staff-tok")); ok {
		t.Fatal("expected requireAuthUser to fail on transient session store error")
	}
	if errRec.Code != http.StatusServiceUnavailable || !strings.Contains(errRec.Body.String(), `"temporaryError":true`) {
		t.Fatalf("expected 503 temporaryError on store failure, got %d %s", errRec.Code, errRec.Body.String())
	}
	app.Sessions.(*stubSessionStore).lookupErr = nil

	// 5. Failed Messages handlers enforce 401 unauthenticated and 503 when pool is nil
	fmUnauth := httptest.NewRecorder()
	HandleFailedMessagesGET(app, fmUnauth, httptest.NewRequest(http.MethodGet, "/api/failed-messages", nil))
	if fmUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauth GET /api/failed-messages, got %d", fmUnauth.Code)
	}
	fmPostUnauth := httptest.NewRecorder()
	HandleFailedMessagesPOST(app, fmPostUnauth, httptest.NewRequest(http.MethodPost, "/api/failed-messages", bytes.NewBufferString(`{"action":"bulk_retry","messageIds":["m1"]}`)))
	if fmPostUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 unauth POST /api/failed-messages, got %d", fmPostUnauth.Code)
	}

	fmStaffNoPool := httptest.NewRecorder()
	HandleFailedMessagesGET(app, fmStaffNoPool, withCookie(httptest.NewRequest(http.MethodGet, "/api/failed-messages", nil), "staff-tok"))
	if fmStaffNoPool.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 with nil pool, got %d", fmStaffNoPool.Code)
	}
}

func TestWave1AuthOTPPreviewCacheSyncAndExternalOrderKeyHelpers(t *testing.T) {
	// 1. allowDevOTPPreview is disabled strictly in NODE_ENV=production
	prodApp := runtime.NewForTest(&config.Config{NodeEnv: "production"}, nil, nil, nil, nil)
	if allowDevOTPPreview(prodApp) {
		t.Fatal("expected allowDevOTPPreview to return false when NodeEnv=production")
	}
	devApp := runtime.NewForTest(&config.Config{NodeEnv: "development"}, nil, nil, nil, nil)
	if !allowDevOTPPreview(devApp) {
		t.Fatal("expected allowDevOTPPreview to return true in non-production NodeEnv")
	}

	// 2. HandleCacheSyncPOST rejects CLIENT accounts while still permitting internal bridge key
	store := &stubSessionStore{
		users: map[string]*auth.AuthenticatedUser{
			"client-tok": {
				ID:     "usr_client_1",
				Name:   "Portal Client",
				Role:   "CLIENT",
				Status: "ACTIVE",
			},
		},
	}
	syncApp := runtime.NewForTest(&config.Config{RepoRoot: "."}, nil, nil, store, sse.NewHub(nil))

	clientReq := withCookie(httptest.NewRequest(http.MethodPost, "/api/cache/sync", bytes.NewBufferString(`{"action":"sync"}`)), "client-tok")
	clientRec := httptest.NewRecorder()
	HandleCacheSyncPOST(syncApp, clientRec, clientReq)
	if clientRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 Forbidden for CLIENT role on /api/cache/sync, got %d (%s)", clientRec.Code, clientRec.Body.String())
	}

	bridgeReq := httptest.NewRequest(http.MethodPost, "/api/cache/sync", bytes.NewBufferString(`{"action":"save_ai_key"}`))
	bridgeReq.Header.Set("x-cc-bridge-key", "cc_internal_bridge_2026")
	bridgeRec := httptest.NewRecorder()
	HandleCacheSyncPOST(syncApp, bridgeRec, bridgeReq)
	if bridgeRec.Code != http.StatusForbidden {
		// Bridge passes auth gate, then save_ai_key action rejects bridge as Admin-only -> confirms bridge key itself is accepted cleanly
		t.Fatalf("expected bridge request to pass auth gate and hit Admin-only save_ai_key guard (403), got %d (%s)", bridgeRec.Code, bridgeRec.Body.String())
	}

	// 3. Preserved fallback external orders API key works with nil pool
	nilPoolApp := runtime.NewForTest(&config.Config{}, nil, nil, nil, nil)
	if got := resolveExternalOrdersAPIKeyPG(context.Background(), nilPoolApp); got != "cc_orders_live_8f42a9c1e7b04d65" {
		t.Fatalf("expected preserved fallback key cc_orders_live_8f42a9c1e7b04d65, got %q", got)
	}
}

func TestWave2ASecurityRBACAndMediaAllowlists(t *testing.T) {
	// 1. ExtractClientIP ignores spoofed proxy headers from non-private RemoteAddr
	publicReq := httptest.NewRequest(http.MethodPost, "/api/auth/login", nil)
	publicReq.RemoteAddr = "203.0.113.9:54321"
	publicReq.Header.Set("X-Forwarded-For", "198.51.100.77")
	publicReq.Header.Set("CF-Connecting-IP", "198.51.100.88")
	if got := ratelimit.ExtractClientIP(publicReq); got != "203.0.113.9" {
		t.Fatalf("expected public RemoteAddr 203.0.113.9 to ignore spoofed proxy headers, got %q", got)
	}

	loopbackReq := httptest.NewRequest(http.MethodPost, "/api/auth/login", nil)
	loopbackReq.RemoteAddr = "127.0.0.1:41234"
	loopbackReq.Header.Set("CF-Connecting-IP", "198.51.100.88")
	if got := ratelimit.ExtractClientIP(loopbackReq); got != "198.51.100.88" {
		t.Fatalf("expected loopback proxy to honor valid CF-Connecting-IP, got %q", got)
	}

	// 2. isAllowedMetaCdnURL strictly permits Meta/FB CDN HTTPS hosts
	if !isAllowedMetaCdnURL("https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=123") {
		t.Fatal("expected lookaside.fbsbx.com HTTPS URL to be allowed")
	}
	if !isAllowedMetaCdnURL("https://scontent.whatsapp.net/v/t62.1/file.jpg") {
		t.Fatal("expected whatsapp.net HTTPS URL to be allowed")
	}
	for _, bad := range []string{
		"http://lookaside.fbsbx.com/a",
		"https://127.0.0.1/secret",
		"https://evil.com/fbsbx.com",
		"https://169.254.169.254/latest/meta-data",
	} {
		if isAllowedMetaCdnURL(bad) {
			t.Fatalf("expected untrusted URL %q to be blocked", bad)
		}
	}

	// 3. RBAC enforcement on push token delete, ai-training, and marketing segment preview
	store := &stubSessionStore{
		users: map[string]*auth.AuthenticatedUser{
			"client-tok": {
				ID:     "usr_client_w2",
				Name:   "Client User",
				Role:   "CLIENT",
				Status: "ACTIVE",
			},
			"staff-tok": {
				ID:     "usr_staff_w2",
				Name:   "Staff User",
				Role:   "STAFF",
				Status: "ACTIVE",
			},
		},
	}
	app := runtime.NewForTest(&config.Config{RepoRoot: "."}, nil, nil, store, sse.NewHub(nil))

	delPushRec := httptest.NewRecorder()
	HandleMobilePushTokenDELETE(app, delPushRec, withCookie(httptest.NewRequest(http.MethodDelete, "/api/mobile/push-token", bytes.NewBufferString(`{"token":"tok_1"}`)), "client-tok"))
	if delPushRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for CLIENT on DELETE /api/mobile/push-token, got %d", delPushRec.Code)
	}

	aiTrainRec := httptest.NewRecorder()
	HandleAiTrainingPOST(app, aiTrainRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/ai-training", bytes.NewBufferString(`{"action":"upsert_example"}`)), "staff-tok"))
	if aiTrainRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for STAFF on POST /api/ai-training without acrio:manage_training, got %d (%s)", aiTrainRec.Code, aiTrainRec.Body.String())
	}

	mktClientRec := httptest.NewRecorder()
	HandleMarketingPOST(app, mktClientRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/marketing", bytes.NewBufferString(`{"action":"acrio_preview_segment","prompt":"all"}`)), "client-tok"))
	if mktClientRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for CLIENT on POST /api/marketing, got %d", mktClientRec.Code)
	}
}

func TestWave2BMessagingCSVAndClientPricing(t *testing.T) {
	// 1. escapeCsvCellGo blocks formula injection prefixes
	for _, tc := range []struct {
		in   string
		want string
	}{
		{"=CMD|'/C calc'!A0", "'=CMD|'/C calc'!A0"},
		{"+SUM(A1:A2)", "'+SUM(A1:A2)"},
		{"-1+1", "'-1+1"},
		{"@SUM(1,1)", `"'@SUM(1,1)"`},
		{"  =HYPERLINK(\"https://evil.com\")", `"  '=HYPERLINK"`},
		{"google_cpc", "google_cpc"},
	} {
		got := escapeCsvCellGo(tc.in)
		if tc.in == "  =HYPERLINK(\"https://evil.com\")" {
			if !strings.HasPrefix(got, `"`) || !strings.Contains(got, "'  =HYPERLINK") {
				t.Fatalf("expected formula-guarded quoted CSV cell for %q, got %q", tc.in, got)
			}
			continue
		}
		if tc.in == "@SUM(1,1)" {
			if got != `"'@SUM(1,1)"` {
				t.Fatalf("expected quoted formula-guarded CSV cell for %q, got %q", tc.in, got)
			}
			continue
		}
		if got != tc.want {
			t.Fatalf("escapeCsvCellGo(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}

	// 2. normalizeTranslationTextKeyGo matches client normalization
	if got := normalizeTranslationTextKeyGo("  Hello   WORLD \n  Test "); got != "hello world test" {
		t.Fatalf("unexpected normalized translation key: %q", got)
	}

	// 3. CLIENT can view client pricing rate card (200) and is blocked from dev scope (403); STAFF is denied (403)
	if !canViewCostBreakdownGo("CLIENT") || canViewCostBreakdownGo("STAFF") {
		t.Fatalf("unexpected canViewCostBreakdownGo matrix: CLIENT=%v STAFF=%v", canViewCostBreakdownGo("CLIENT"), canViewCostBreakdownGo("STAFF"))
	}
	store := &stubSessionStore{
		users: map[string]*auth.AuthenticatedUser{
			"client-tok": {
				ID:     "usr_client_pricing",
				Name:   "Client Billing",
				Role:   "CLIENT",
				Status: "ACTIVE",
			},
			"staff-tok": {
				ID:     "usr_staff_pricing",
				Name:   "Staff User",
				Role:   "STAFF",
				Status: "ACTIVE",
			},
		},
	}
	app := runtime.NewForTest(&config.Config{RepoRoot: "."}, nil, nil, store, sse.NewHub(nil))

	clientOkRec := httptest.NewRecorder()
	HandlePricingGET(app, clientOkRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/pricing", nil), "client-tok"))
	if clientOkRec.Code != http.StatusOK || strings.Contains(clientOkRec.Body.String(), "actualMetaCost") || strings.Contains(clientOkRec.Body.String(), "dev_actual_and_margin") {
		t.Fatalf("expected CLIENT /api/pricing to return 200 client rate card without dev fields, got %d (%s)", clientOkRec.Code, clientOkRec.Body.String())
	}

	clientDevRec := httptest.NewRecorder()
	HandlePricingGET(app, clientDevRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/pricing?scope=dev", nil), "client-tok"))
	if clientDevRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for CLIENT on /api/pricing?scope=dev, got %d", clientDevRec.Code)
	}

	staffRec := httptest.NewRecorder()
	HandlePricingGET(app, staffRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/pricing", nil), "staff-tok"))
	if staffRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for STAFF on /api/pricing, got %d", staffRec.Code)
	}
}

func TestWave3ABackendPerfAndSafety(t *testing.T) {
	// 1. invalidateContactsCachePG(nil) must not panic
	invalidateContactsCachePG(nil)

	// 2. generateSixDigitOtpGo returns a valid 6-digit OTP without hardcoded fallback
	otp, err := generateSixDigitOtpGo()
	if err != nil {
		t.Fatalf("generateSixDigitOtpGo failed: %v", err)
	}
	if len(otp) != 6 || otp < "100000" || otp > "999999" {
		t.Fatalf("unexpected 6-digit OTP %q", otp)
	}

	// 3. isValidPositiveWholeFloatID rejects 0, negatives, fractions, NaN, Inf, and overflowing JS safe ints
	for _, bad := range []float64{0, -1, 1.5, math.NaN(), math.Inf(1), math.Inf(-1), 9007199254740992} {
		if isValidPositiveWholeFloatID(bad) {
			t.Fatalf("expected isValidPositiveWholeFloatID(%v) == false", bad)
		}
	}
	if !isValidPositiveWholeFloatID(1042) {
		t.Fatalf("expected isValidPositiveWholeFloatID(1042) == true")
	}

	// 4. escapeLikePatternGo escapes wildcard metacharacters
	if got := escapeLikePatternGo(`a\b%c_d`); got != `a\\b\%c\_d` {
		t.Fatalf("escapeLikePatternGo mismatch: %q", got)
	}

	// 5. buildUtmAnalyticsCacheKey normalizes filters and drops bloated keys
	k1 := buildUtmAnalyticsCacheKey(nil, "30d", "ALL", false, "ig", "cpc", "podiums", "", "", "", "")
	k2 := buildUtmAnalyticsCacheKey(nil, "30d", "ALL", false, "ig", "cpc", "podiums", "", "", "", "")
	if k1 == "" || k1 != k2 {
		t.Fatalf("expected deterministic non-empty UTM cache key, got %q vs %q", k1, k2)
	}
	if bloated := buildUtmAnalyticsCacheKey(nil, "30d", "ALL", false, strings.Repeat("x", 65), "", "", "", "", "", ""); bloated != "" {
		t.Fatalf("expected bloated UTM filter to skip cache key, got %q", bloated)
	}

	// 6. sortPresenceViewersGo orders TYPING ahead of VIEWING, then by UserName/UserID
	viewers := []runtime.ChatPresenceViewer{
		{UserID: "u3", UserName: "Zed", State: "VIEWING"},
		{UserID: "u2", UserName: "Amy", State: "VIEWING"},
		{UserID: "u1", UserName: "Bob", State: "TYPING"},
	}
	sortPresenceViewersGo(viewers)
	if viewers[0].UserID != "u1" || viewers[1].UserID != "u2" || viewers[2].UserID != "u3" {
		t.Fatalf("unexpected sorted presence order: %+v", viewers)
	}

	// 7. HandleNotificationsPOST rejects invalid JSON with 400 rather than defaulting to mark_read
	store := &stubSessionStore{
		users: map[string]*auth.AuthenticatedUser{
			"staff-tok": {ID: "usr_staff_w3a", Name: "Staff One", Role: "STAFF", Status: "ACTIVE"},
			"admin-tok": {ID: "usr_admin_w3a", Name: "Admin One", Role: "SUPERADMIN", Status: "ACTIVE"},
		},
	}
	app := runtime.NewForTest(&config.Config{RepoRoot: "."}, nil, nil, store, sse.NewHub(nil))
	badNotifRec := httptest.NewRecorder()
	HandleNotificationsPOST(app, badNotifRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/notifications", bytes.NewBufferString("{bad-json")), "staff-tok"))
	if badNotifRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on malformed notifications JSON, got %d (%s)", badNotifRec.Code, badNotifRec.Body.String())
	}

	// 8. HandleSettingsSave rejects malformed JSON with 400
	badSettingsRec := httptest.NewRecorder()
	HandleSettingsSave(app, badSettingsRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/settings", bytes.NewBufferString("{bad-json")), "admin-tok"))
	if badSettingsRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on malformed settings JSON, got %d (%s)", badSettingsRec.Code, badSettingsRec.Body.String())
	}
}

func TestWave4ASecurityAndRegressionGuards(t *testing.T) {
	store := &stubSessionStore{
		users: map[string]*auth.AuthenticatedUser{
			"client-tok": {ID: "usr_client_w4a", Name: "Client User", Role: "CLIENT", Status: "ACTIVE"},
			"staff-tok":  {ID: "usr_staff_w4a", Name: "Staff User", Role: "STAFF", Status: "ACTIVE"},
			"dev-tok":    {ID: "usr_dev_w4a", Name: "Dev User", Role: "DEV", Status: "ACTIVE"},
		},
	}
	hub := sse.NewHub(nil)
	app := runtime.NewForTest(&config.Config{RepoRoot: "."}, nil, nil, store, hub)

	// 1. SSE stream rejects CLIENT accounts with 403 Forbidden
	sseClientRec := httptest.NewRecorder()
	HandleRealtimeStreamGET(app, sseClientRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/realtime/stream", nil), "client-tok"))
	if sseClientRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for CLIENT on SSE stream, got %d (%s)", sseClientRec.Code, sseClientRec.Body.String())
	}

	// 2. SSE Hub role isolation: ai:log -> DEV only; settings:updated -> non-STAFF managers only
	staffClient := hub.SubscribeWithRole("usr_staff_w4a", "STAFF")
	devClient := hub.SubscribeWithRole("usr_dev_w4a", "DEV")
	defer hub.Unsubscribe(staffClient)
	defer hub.Unsubscribe(devClient)

	hub.Emit("ai:log", map[string]any{"secret": "prompt"})
	select {
	case <-staffClient.Ch:
		t.Fatal("STAFF SSE subscriber must not receive ai:log events")
	default:
	}
	select {
	case frame := <-devClient.Ch:
		if !strings.Contains(string(frame), "ai:log") {
			t.Fatalf("expected ai:log frame for DEV, got %s", string(frame))
		}
	default:
		t.Fatal("expected DEV SSE subscriber to receive ai:log")
	}

	hub.Emit("settings:updated", map[string]any{"ok": true})
	select {
	case <-staffClient.Ch:
		t.Fatal("STAFF SSE subscriber must not receive settings:updated events")
	default:
	}
	select {
	case <-devClient.Ch:
	default:
		t.Fatal("expected DEV SSE subscriber to receive settings:updated")
	}

	// 3. HandleWebhookPOST fails closed when Pool == nil for non-empty events (503) and in production without MetaAppSecret (503)
	nonEmptyPayload := []byte(`{"object":"whatsapp_business_account","entry":[{"id":"waba_1","changes":[]}]}`)
	nilPoolRec := httptest.NewRecorder()
	HandleWebhookPOST(app, nilPoolRec, httptest.NewRequest(http.MethodPost, "/api/webhooks/whatsapp", bytes.NewReader(nonEmptyPayload)))
	if nilPoolRec.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 when Pool is nil for non-empty webhook payload, got %d", nilPoolRec.Code)
	}

	t.Setenv("NODE_ENV", "production")
	prodNoSecretRec := httptest.NewRecorder()
	HandleWebhookPOST(app, prodNoSecretRec, httptest.NewRequest(http.MethodPost, "/api/webhooks/whatsapp", bytes.NewBufferString(`{"entry":[]}`)))
	if prodNoSecretRec.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 in production when MetaAppSecret is unset, got %d", prodNoSecretRec.Code)
	}

	// 4. HandleCallQueuePATCH requires auth and handles unavailable DB cleanly instead of 405
	cqUnauth := httptest.NewRecorder()
	HandleCallQueuePATCH(app, cqUnauth, httptest.NewRequest(http.MethodPatch, "/api/call-queue", bytes.NewBufferString(`{"id":"cq_1","status":"RESOLVED"}`)))
	if cqUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauth PATCH /api/call-queue, got %d", cqUnauth.Code)
	}
	cqNoDB := httptest.NewRecorder()
	HandleCallQueuePATCH(app, cqNoDB, withCookie(httptest.NewRequest(http.MethodPatch, "/api/call-queue", bytes.NewBufferString(`{"id":"cq_1","status":"RESOLVED"}`)), "staff-tok"))
	if cqNoDB.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 for PATCH /api/call-queue with nil pool, got %d", cqNoDB.Code)
	}

	// 5. SSRF URL guard blocks private/loopback/metadata/userinfo targets
	for _, blocked := range []string{
		"http://127.0.0.1:8080/a.png",
		"http://localhost/a.png",
		"http://169.254.169.254/latest/meta-data",
		"http://10.0.0.5/internal.png",
		"https://user:pass@example.com/a.png",
		"file:///etc/passwd",
	} {
		if _, err := validateSafeExternalURL(blocked); err == nil {
			t.Fatalf("expected validateSafeExternalURL to block %q", blocked)
		}
	}
	if _, err := validateSafeExternalURL("https://www.classicconcepts.in/logo.png"); err != nil {
		t.Fatalf("expected valid external URL to pass, got %v", err)
	}
}

func TestWave4BSecurityAndValidationGuards(t *testing.T) {
	// 1. SMTP MIME header sanitization strips CR/LF injection attempts
	rawMime := string(buildMimeMessage(
		"Sender <a@example.com>\r\nBcc: evil@attacker.tld",
		"victim@example.com\nCc: leak@attacker.tld",
		"reply@example.com\r\nX-Injected: yes",
		"Hello\r\nBcc: subj@attacker.tld",
		"Body",
		"<p>Body</p>",
	))
	headerPart := strings.SplitN(rawMime, "\r\n\r\n", 2)[0]
	for _, line := range strings.Split(headerPart, "\r\n") {
		low := strings.ToLower(line)
		if strings.HasPrefix(low, "bcc:") || strings.HasPrefix(low, "cc:") || strings.HasPrefix(low, "x-injected:") {
			t.Fatalf("injected MIME header found in output: %q", line)
		}
	}

	// 2. Active-content detector catches SVG, XML, XHTML, JS, HTML
	for _, tc := range []struct {
		ct   string
		name string
		want bool
	}{
		{"image/svg+xml", "icon.svg", true},
		{"text/xml", "feed.xml", true},
		{"application/javascript", "script.js", true},
		{"application/octet-stream", "payload.mjs", true},
		{"image/png", "photo.png", false},
		{"application/pdf", "quote.pdf", false},
	} {
		if got := isActiveContentMimeOrName(tc.ct, tc.name); got != tc.want {
			t.Fatalf("isActiveContentMimeOrName(%q, %q) = %v, want %v", tc.ct, tc.name, got, tc.want)
		}
	}

	// 3. Trusted proxy IP extraction ignores spoofed headers from untrusted peers
	t.Setenv("TRUSTED_PROXY_IPS", "10.10.0.0/16")
	untrustedReq := httptest.NewRequest(http.MethodGet, "/api/version", nil)
	untrustedReq.RemoteAddr = "198.51.100.77:54321"
	untrustedReq.Header.Set("CF-Connecting-IP", "1.2.3.4")
	untrustedReq.Header.Set("X-Forwarded-For", "5.6.7.8")
	if got := ratelimit.ExtractClientIP(untrustedReq); got != "198.51.100.77" {
		t.Fatalf("expected untrusted peer RemoteAddr 198.51.100.77, got %q", got)
	}

	trustedProxyReq := httptest.NewRequest(http.MethodGet, "/api/version", nil)
	trustedProxyReq.RemoteAddr = "10.10.1.5:443"
	trustedProxyReq.Header.Set("X-Forwarded-For", "203.0.113.9, 10.10.2.8")
	if got := ratelimit.ExtractClientIP(trustedProxyReq); got != "203.0.113.9" {
		t.Fatalf("expected right-to-left non-proxy IP 203.0.113.9, got %q", got)
	}

	// 4. Team enrollment resolves real canonical team IDs
	for dept, wantTeam := range map[string]string{
		"Machines & CE53":    "team_ce53_machines",
		"Custom Fabrication": "team_custom_fab",
		"Dispatch & Orders":  "team_support",
		"Sales":              "team_sales",
	} {
		teamID, _ := resolveTeamEnrollmentForDeptAndRole(dept, "STAFF")
		if teamID != wantTeam {
			t.Fatalf("resolveTeamEnrollmentForDeptAndRole(%q) = %q, want %q", dept, teamID, wantTeam)
		}
	}

	// 5. Staff approval fails closed cleanly (503) when database pool is nil
	store := &stubSessionStore{
		users: map[string]*auth.AuthenticatedUser{
			"dev-tok": {ID: "usr_dev", Name: "Dev", Email: "dev@cc.in", Role: "DEV", Status: "ACTIVE"},
		},
		full: map[string]*auth.FullUser{
			"usr_dev": {ID: "usr_dev", Name: "Dev", Email: "dev@cc.in", Role: "DEV", Status: "ACTIVE"},
		},
	}
	app := runtime.NewForTest(&config.Config{RepoRoot: "."}, nil, nil, store, nil)

	nilPoolStaffRec := httptest.NewRecorder()
	HandleStaffPOST(app, nilPoolStaffRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/staff", bytes.NewBufferString(`{"targetUserId":"usr_dev","decision":"NOPE"}`)), "dev-tok"))
	if nilPoolStaffRec.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 when Pool is nil for HandleStaffPOST, got %d", nilPoolStaffRec.Code)
	}
}

func TestLanguageDetectionAndBackupAndRetryHelpers(t *testing.T) {
	// 1. Non-English detection covers Tenglish, brief foreign words, European text, and leaves English alone
	nonEnglishSamples := []string{
		"Ha eroju aypothe e rju pampista sir ledhu ante repu share chesta.",
		"Repa",
		"Hola quiero cotizar",
		"Je voudrais un devis pour cinq pieces",
		"మనం రేపు మాట్లాడుదాం",
	}
	for _, s := range nonEnglishSamples {
		if h := detectLangHintGo(s); !h.IsNonEnglish {
			t.Fatalf("expected detectLangHintGo(%q) IsNonEnglish=true, got %+v", s, h)
		}
	}
	englishSamples := []string{
		"Ok",
		"Please share price for 5mm clear acrylic podium",
		"Your order CC-9001 was dispatched today",
	}
	for _, s := range englishSamples {
		if h := detectLangHintGo(s); h.IsNonEnglish {
			t.Fatalf("expected detectLangHintGo(%q) IsNonEnglish=false, got %+v", s, h)
		}
	}

	// 2. Backup relative file resolver blocks traversal and validates real .dump files
	tmpDir := t.TempDir()
	dumpPath := filepath.Join(tmpDir, "pre-update-pg-test.dump")
	if err := os.WriteFile(dumpPath, []byte("PGDMP_TEST"), 0o644); err != nil {
		t.Fatalf("failed to create test dump file: %v", err)
	}
	if _, _, errMsg := resolveBackupRelativeFileGo(tmpDir, "../etc/passwd"); errMsg == "" {
		t.Fatalf("expected traversal path to be rejected")
	}
	if _, _, errMsg := resolveBackupRelativeFileGo(tmpDir, dumpPath); errMsg == "" {
		t.Fatalf("expected absolute path to be rejected")
	}
	absGot, relGot, errMsg := resolveBackupRelativeFileGo(tmpDir, "pre-update-pg-test.dump")
	if errMsg != "" || absGot == "" || relGot != "pre-update-pg-test.dump" {
		t.Fatalf("expected valid dump resolution, got abs=%q rel=%q err=%q", absGot, relGot, errMsg)
	}

	// 3. Bulk retry job counters, rate-limit classification, and access checks
	counts := computeBulkRetryCounts([]bulkRetryJobItemDTO{
		{MessageID: "m1", Stage: "QUEUED"},
		{MessageID: "m2", Stage: "PREPARING"},
		{MessageID: "m3", Stage: "SENDING"},
		{MessageID: "m4", Stage: "SENT"},
		{MessageID: "m5", Stage: "DELIVERED"},
		{MessageID: "m6", Stage: "FAILED"},
		{MessageID: "m7", Stage: "SKIPPED"},
	})
	if counts.Total != 7 || counts.Queued != 1 || counts.Preparing != 1 || counts.Sending != 1 || counts.Sent != 1 || counts.Delivered != 1 || counts.Failed != 1 || counts.Skipped != 1 {
		t.Fatalf("unexpected bulk retry counts: %+v", counts)
	}
	if !isMetaRateLimitErrorCode("131056", "") || !isMetaRateLimitErrorCode("131049", "") {
		t.Fatalf("expected 131056 and 131049 to be classified as Meta rate limit codes")
	}
	if isMetaRateLimitErrorCode("131047", "24h window closed") {
		t.Fatalf("did not expect 131047 to be classified as rate limit")
	}
	job := &bulkRetryJobDTO{ID: "j1", CreatedByUserID: "usr_a"}
	if !canAccessBulkRetryJob(&auth.AuthenticatedUser{ID: "usr_a", Role: "STAFF"}, job) {
		t.Fatalf("creator should access own bulk retry job")
	}
	if canAccessBulkRetryJob(&auth.AuthenticatedUser{ID: "usr_b", Role: "STAFF"}, job) {
		t.Fatalf("other staff should not access someone else's bulk retry job")
	}
	if !canAccessBulkRetryJob(&auth.AuthenticatedUser{ID: "usr_admin", Role: "SUPERADMIN"}, job) {
		t.Fatalf("SUPERADMIN should access bulk retry job")
	}
}
