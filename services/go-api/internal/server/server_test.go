package server

import (
	"bufio"
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"ccwhatsapp-go-api/internal/auth"
	"ccwhatsapp-go-api/internal/config"
	"ccwhatsapp-go-api/internal/sse"
)

type stubSessionStore struct {
	users map[string]*auth.AuthenticatedUser
	full  []auth.FullUser
}

func (s *stubSessionStore) GetSessionUserByToken(_ context.Context, token string) (*auth.AuthenticatedUser, error) {
	if u, ok := s.users[token]; ok {
		return u, nil
	}
	return nil, nil
}

func (s *stubSessionStore) GetFullUserByID(_ context.Context, userID string) (*auth.FullUser, error) {
	for i := range s.full {
		if s.full[i].ID == userID {
			cp := s.full[i]
			return &cp, nil
		}
	}
	for _, u := range s.users {
		if u.ID == userID {
			return &auth.FullUser{
				ID:                 u.ID,
				Name:               u.Name,
				Email:              u.Email,
				WhatsAppNumber:     u.WhatsAppNumber,
				Role:               u.Role,
				Status:             u.Status,
				Department:         u.Department,
				OnboardingSteps:    []string{},
				AssignmentsEnabled: u.AssignmentsEnabled,
				ChatFilterEnabled:  u.ChatFilterEnabled,
			}, nil
		}
	}
	return nil, nil
}

func (s *stubSessionStore) ListAllStaffAccounts(_ context.Context) ([]auth.FullUser, error) {
	if len(s.full) > 0 {
		out := make([]auth.FullUser, len(s.full))
		copy(out, s.full)
		return out, nil
	}
	out := make([]auth.FullUser, 0, len(s.users))
	for _, u := range s.users {
		out = append(out, auth.FullUser{
			ID:                 u.ID,
			Name:               u.Name,
			Email:              u.Email,
			WhatsAppNumber:     u.WhatsAppNumber,
			Role:               u.Role,
			Status:             u.Status,
			Department:         u.Department,
			OnboardingSteps:    []string{},
			AssignmentsEnabled: u.AssignmentsEnabled,
			ChatFilterEnabled:  u.ChatFilterEnabled,
		})
	}
	return out, nil
}

func newTestApp(t *testing.T, upstream http.Handler) (*App, string) {
	t.Helper()
	tmpDir := t.TempDir()
	uploadsDir := filepath.Join(tmpDir, "data", "uploads")
	if err := os.MkdirAll(uploadsDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(tmpDir, "apps", "web", ".next"), 0o755); err != nil {
		t.Fatal(err)
	}
	_ = os.WriteFile(filepath.Join(tmpDir, "apps", "web", ".next", "BUILD_ID"), []byte("test-build-id-123"), 0o644)

	var upstreamURL string
	if upstream != nil {
		srv := httptest.NewServer(upstream)
		t.Cleanup(srv.Close)
		upstreamURL = srv.URL
	}

	cfg := &config.Config{
		Host:                 "127.0.0.1",
		Port:                 "0",
		NextUpstreamURL:      upstreamURL,
		RepoRoot:             tmpDir,
		UploadsDir:           uploadsDir,
		WebhookAsyncReceipts: true,
	}
	sessions := &stubSessionStore{
		users: map[string]*auth.AuthenticatedUser{
			"staff_tok": {
				ID:     "usr_staff_1",
				Name:   "Priya",
				Email:  "priya@classiconcepts.in",
				Role:   "STAFF",
				Status: "ACTIVE",
			},
			"client_tok": {
				ID:     "usr_client_1",
				Name:   "Customer",
				Email:  "client@example.com",
				Role:   "CLIENT",
				Status: "ACTIVE",
			},
		},
	}
	hub := sse.NewHub(nil)
	app, err := New(cfg, nil, nil, sessions, hub)
	if err != nil {
		t.Fatal(err)
	}
	return app, tmpDir
}

func TestVersionAndHealthz(t *testing.T) {
	app, _ := newTestApp(t, nil)
	h := app.Router()

	req := httptest.NewRequest(http.MethodGet, "/api/version", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", rec.Code)
	}
	if !strings.Contains(rec.Header().Get("Cache-Control"), "no-store") {
		t.Fatalf("expected no-store header, got %q", rec.Header().Get("Cache-Control"))
	}
	var ver map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &ver); err != nil {
		t.Fatal(err)
	}
	if ver["buildId"] != "test-build-id-123" || ver["ok"] != true {
		t.Fatalf("unexpected version payload: %v", ver)
	}

	reqH := httptest.NewRequest(http.MethodGet, "/healthz", nil)
	recH := httptest.NewRecorder()
	h.ServeHTTP(recH, reqH)
	if recH.Code != http.StatusOK {
		t.Fatalf("expected /healthz 200, got %d", recH.Code)
	}
}

func TestPresenceLifecycle(t *testing.T) {
	app, _ := newTestApp(t, nil)
	h := app.Router()

	// Unauthenticated -> 401
	unauthReq := httptest.NewRequest(http.MethodGet, "/api/presence?conversationId=c1", nil)
	unauthRec := httptest.NewRecorder()
	h.ServeHTTP(unauthRec, unauthReq)
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401, got %d", unauthRec.Code)
	}

	// CLIENT -> 401
	clientReq := httptest.NewRequest(http.MethodGet, "/api/presence?conversationId=c1", nil)
	clientReq.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: "client_tok"})
	clientRec := httptest.NewRecorder()
	h.ServeHTTP(clientRec, clientReq)
	if clientRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for CLIENT, got %d", clientRec.Code)
	}

	// POST VIEWING -> visible in GET -> POST LEFT removes
	postReq := httptest.NewRequest(http.MethodPost, "/api/presence", strings.NewReader(`{"conversationId":"conv_1","state":"TYPING"}`))
	postReq.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: "staff_tok"})
	postRec := httptest.NewRecorder()
	h.ServeHTTP(postRec, postReq)
	if postRec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", postRec.Code)
	}
	var resp struct {
		OK      bool                 `json:"ok"`
		Viewers []ChatPresenceViewer `json:"viewers"`
	}
	if err := json.Unmarshal(postRec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if !resp.OK || len(resp.Viewers) != 1 || resp.Viewers[0].State != "TYPING" || resp.Viewers[0].UserName != "Priya" {
		t.Fatalf("unexpected viewers: %+v", resp)
	}

	leftReq := httptest.NewRequest(http.MethodPost, "/api/presence", strings.NewReader(`{"conversationId":"conv_1","state":"LEFT"}`))
	leftReq.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: "staff_tok"})
	leftRec := httptest.NewRecorder()
	h.ServeHTTP(leftRec, leftReq)
	if leftRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on LEFT, got %d", leftRec.Code)
	}
	if err := json.Unmarshal(leftRec.Body.Bytes(), &resp); err != nil {
		t.Fatal(err)
	}
	if len(resp.Viewers) != 0 {
		t.Fatalf("expected empty viewers after LEFT, got %+v", resp.Viewers)
	}
}

func TestRealtimeStreamAndMentionFiltering(t *testing.T) {
	app, _ := newTestApp(t, nil)
	ts := httptest.NewServer(app.Router())
	defer ts.Close()

	req, _ := http.NewRequest(http.MethodGet, ts.URL+"/api/realtime/stream?token=staff_tok", nil)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	req = req.WithContext(ctx)

	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		t.Fatalf("expected 200, got %d", res.StatusCode)
	}

	reader := bufio.NewReader(res.Body)
	var firstLines []string
	for i := 0; i < 3; i++ {
		line, err := reader.ReadString('\n')
		if err != nil {
			t.Fatal(err)
		}
		firstLines = append(firstLines, line)
	}
	joined := strings.Join(firstLines, "")
	if !strings.Contains(joined, "event: connected") || !strings.Contains(joined, "test-build-id-123") {
		t.Fatalf("expected connected SSE frame, got %q", joined)
	}

	// Mention for another staff must be filtered out; mention for usr_staff_1 must arrive
	app.Hub.Emit("staff:mention", map[string]any{"staffId": "usr_other"})
	app.Hub.Emit("staff:mention", map[string]any{"staffId": "usr_staff_1", "msg": "hi priya"})

	var nextChunk strings.Builder
	for i := 0; i < 3; i++ {
		line, err := reader.ReadString('\n')
		if err != nil {
			t.Fatal(err)
		}
		nextChunk.WriteString(line)
	}
	got := nextChunk.String()
	if !strings.Contains(got, "hi priya") || strings.Contains(got, "usr_other") {
		t.Fatalf("unexpected mention filtering output: %q", got)
	}
}

func TestMediaStreamingRangesAndProxy(t *testing.T) {
	proxyCalled := false
	upstream := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		proxyCalled = true
		w.Header().Set("X-From-Next", "1")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("proxied:" + r.URL.Path))
	})
	app, _ := newTestApp(t, upstream)
	h := app.Router()

	// Seed local uploaded binary + metadata
	payload := []byte("0123456789ABCDEF")
	storedName := "med_1_sample.bin"
	if err := os.WriteFile(filepath.Join(app.Cfg.UploadsDir, storedName), payload, 0o644); err != nil {
		t.Fatal(err)
	}
	metaJSON := `{"id":"med_1","fileName":"sample \"doc\".bin","storedFileName":"` + storedName + `","mimeType":"application/octet-stream"}`
	if err := os.WriteFile(filepath.Join(app.Cfg.UploadsDir, "med_1.json"), []byte(metaJSON), 0o644); err != nil {
		t.Fatal(err)
	}

	// Path traversal blocked -> 400
	travReq := httptest.NewRequest(http.MethodGet, "/api/media/..%2Fsecret", nil)
	travRec := httptest.NewRecorder()
	h.ServeHTTP(travRec, travReq)
	if travRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 traversal block, got %d", travRec.Code)
	}

	// Full download 200
	fullReq := httptest.NewRequest(http.MethodGet, "/api/media/med_1?download=1", nil)
	fullReq.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: "staff_tok"})
	fullRec := httptest.NewRecorder()
	h.ServeHTTP(fullRec, fullReq)
	if fullRec.Code != http.StatusOK || fullRec.Body.String() != string(payload) {
		t.Fatalf("unexpected full response: %d %q", fullRec.Code, fullRec.Body.String())
	}
	etag := fullRec.Header().Get("ETag")
	if etag == "" || !strings.HasPrefix(fullRec.Header().Get("Content-Disposition"), "attachment;") {
		t.Fatalf("missing ETag or attachment header: %q / %q", etag, fullRec.Header().Get("Content-Disposition"))
	}

	// 304 Not Modified
	condReq := httptest.NewRequest(http.MethodGet, "/api/media/med_1", nil)
	condReq.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: "staff_tok"})
	condReq.Header.Set("If-None-Match", etag)
	condRec := httptest.NewRecorder()
	h.ServeHTTP(condRec, condReq)
	if condRec.Code != http.StatusNotModified {
		t.Fatalf("expected 304, got %d", condRec.Code)
	}

	// Partial range 206
	rangeReq := httptest.NewRequest(http.MethodGet, "/api/media/med_1", nil)
	rangeReq.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: "staff_tok"})
	rangeReq.Header.Set("Range", "bytes=2-5")
	rangeRec := httptest.NewRecorder()
	h.ServeHTTP(rangeRec, rangeReq)
	if rangeRec.Code != http.StatusPartialContent || rangeRec.Body.String() != "2345" || rangeRec.Header().Get("Content-Range") != "bytes 2-5/16" {
		t.Fatalf("unexpected 206 response: %d %q %q", rangeRec.Code, rangeRec.Body.String(), rangeRec.Header().Get("Content-Range"))
	}

	// Invalid range 416
	badRangeReq := httptest.NewRequest(http.MethodGet, "/api/media/med_1", nil)
	badRangeReq.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: "staff_tok"})
	badRangeReq.Header.Set("Range", "bytes=999-1000")
	badRangeRec := httptest.NewRecorder()
	h.ServeHTTP(badRangeRec, badRangeReq)
	if badRangeRec.Code != http.StatusRequestedRangeNotSatisfiable {
		t.Fatalf("expected 416, got %d", badRangeRec.Code)
	}

	// sim_ sandbox SVG
	simReq := httptest.NewRequest(http.MethodGet, "/api/media/sim_photo_1", nil)
	simReq.AddCookie(&http.Cookie{Name: auth.SessionCookieName, Value: "staff_tok"})
	simRec := httptest.NewRecorder()
	h.ServeHTTP(simRec, simReq)
	if simRec.Code != http.StatusOK || !strings.Contains(simRec.Body.String(), "Sandbox Media: sim_photo_1") {
		t.Fatalf("expected SVG response, got %d %q", simRec.Code, simRec.Body.String())
	}

	// pdf_ and cache-miss proxy to Next.js
	pdfReq := httptest.NewRequest(http.MethodGet, "/api/media/pdf_catalog", nil)
	pdfRec := httptest.NewRecorder()
	h.ServeHTTP(pdfRec, pdfReq)
	if !proxyCalled || pdfRec.Header().Get("X-From-Next") != "1" {
		t.Fatalf("expected pdf_ request to proxy to Next.js")
	}
}

func TestWebhookVerifyAndSignature(t *testing.T) {
	t.Setenv("WHATSAPP_VERIFY_TOKEN", "verify_123")
	t.Setenv("META_APP_SECRET", "super_secret_key")

	proxiedInbound := false
	upstream := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		proxiedInbound = true
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true,"via":"next"}`))
	})
	app, _ := newTestApp(t, upstream)
	h := app.Router()

	// Verify GET challenge
	vReq := httptest.NewRequest(http.MethodGet, "/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=verify_123&hub.challenge=hello_meta", nil)
	vRec := httptest.NewRecorder()
	h.ServeHTTP(vRec, vReq)
	if vRec.Code != http.StatusOK || vRec.Body.String() != "hello_meta" {
		t.Fatalf("unexpected verify response: %d %q", vRec.Code, vRec.Body.String())
	}

	// Invalid HMAC -> 401
	badSigReq := httptest.NewRequest(http.MethodPost, "/api/webhooks/whatsapp", strings.NewReader(`{"entry":[]}`))
	badSigReq.Header.Set("X-Hub-Signature-256", "sha256=deadbeef")
	badSigRec := httptest.NewRecorder()
	h.ServeHTTP(badSigRec, badSigReq)
	if badSigRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 on bad signature, got %d", badSigRec.Code)
	}

	// Valid HMAC -> inbound proxies to Next
	body := []byte(`{"entry":[{"changes":[{"field":"messages","value":{"messages":[{"id":"wamid.1"}]}}]}]}`)
	mac := hmac.New(sha256.New, []byte("super_secret_key"))
	mac.Write(body)
	sig := "sha256=" + hex.EncodeToString(mac.Sum(nil))

	goodReq := httptest.NewRequest(http.MethodPost, "/api/webhooks/whatsapp", bytes.NewReader(body))
	goodReq.Header.Set("X-Hub-Signature-256", sig)
	goodRec := httptest.NewRecorder()
	h.ServeHTTP(goodRec, goodReq)
	if goodRec.Code != http.StatusOK || !proxiedInbound {
		t.Fatalf("expected valid inbound webhook to proxy to Next, got %d proxied=%v", goodRec.Code, proxiedInbound)
	}
}

func TestHelpersAndProxyFallback(t *testing.T) {
	if got := NormalizePublicEcosystemUrl("http://127.0.0.1:3002/machines/ce53", ""); got != "https://classicedge53.com/machines/ce53" {
		t.Fatalf("unexpected normalized url: %q", got)
	}
	if got := hashVisitorKey("1.2.3.4", "Mozilla", ""); len(got) != 24 {
		t.Fatalf("expected 24-char visitor hash, got %q", got)
	}
	dev, osName, browser, _, isBot := parseUserAgentDetails("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1")
	if isBot || dev != "Mobile" || osName != "iOS" || browser != "Safari" {
		t.Fatalf("unexpected UA parse: %s %s %s %v", dev, osName, browser, isBot)
	}
	_, _, _, botName, isBot2 := parseUserAgentDetails("WhatsApp/2.23.1")
	if !isBot2 || botName != "WhatsApp Link Preview" {
		t.Fatalf("expected WhatsApp link preview bot detection, got %v %q", isBot2, botName)
	}
}
