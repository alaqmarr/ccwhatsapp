package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"ccwhatsapp-web/internal/config"
	"ccwhatsapp-web/internal/runtime"
	"ccwhatsapp-web/internal/sse"
)

func TestPGIntegrationAllNativeGoHandlers(t *testing.T) {
	dsn := os.Getenv("TEST_PG_BRIDGE_URL")
	if dsn == "" {
		t.Skip("TEST_PG_BRIDGE_URL not set; skipping PG wire bridge integration test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("pgxpool.New failed: %v", err)
	}
	defer pool.Close()
	if err := pool.Ping(ctx); err != nil {
		t.Fatalf("pool.Ping failed: %v", err)
	}

	cfg := &config.Config{
		RepoRoot:             ".",
		DatabaseURL:          dsn,
		RedisDisabled:        true,
		TrackingPublicOrigin: "https://track.ccapl.cc",
	}
	app := runtime.NewForTest(cfg, pool, nil, nil, sse.NewHub(nil))

	staffTok := os.Getenv("TEST_STAFF_SESSION_TOKEN")
	devTok := os.Getenv("TEST_DEV_SESSION_TOKEN")
	if staffTok == "" || devTok == "" {
		t.Fatalf("TEST_STAFF_SESSION_TOKEN and TEST_DEV_SESSION_TOKEN are required")
	}

	// 0. /api/version (no-store + buildId)
	{
		vReq := httptest.NewRequest(http.MethodGet, "/api/version", nil)
		vRec := httptest.NewRecorder()
		HandleVersionGET(app, vRec, vReq)
		if vRec.Code != http.StatusOK {
			t.Fatalf("version expected 200, got %d", vRec.Code)
		}
		if !strings.Contains(vRec.Header().Get("Cache-Control"), "no-store") {
			t.Fatalf("expected Cache-Control no-store, got %q", vRec.Header().Get("Cache-Control"))
		}
	}

	// 1. /api/shell-badges
	{
		req := withCookie(httptest.NewRequest(http.MethodGet, "/api/shell-badges", nil), staffTok)
		rec := httptest.NewRecorder()
		HandleShellBadgesGET(app, rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("shell-badges expected 200, got %d: %s", rec.Code, rec.Body.String())
		}
	}

	// 2. /api/search
	{
		req := withCookie(httptest.NewRequest(http.MethodGet, "/api/search?q=acrylic", nil), staffTok)
		rec := httptest.NewRecorder()
		HandleSearchGET(app, rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("search expected 200, got %d: %s", rec.Code, rec.Body.String())
		}
	}

	// 3. /api/notifications (GET + POST)
	{
		req := withCookie(httptest.NewRequest(http.MethodGet, "/api/notifications", nil), staffTok)
		rec := httptest.NewRecorder()
		HandleNotificationsGET(app, rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("notifications GET expected 200, got %d: %s", rec.Code, rec.Body.String())
		}
		reqPost := withCookie(httptest.NewRequest(http.MethodPost, "/api/notifications", bytes.NewBufferString(`{"action":"mark_read"}`)), staffTok)
		recPost := httptest.NewRecorder()
		HandleNotificationsPOST(app, recPost, reqPost)
		if recPost.Code != http.StatusOK {
			t.Fatalf("notifications POST expected 200, got %d: %s", recPost.Code, recPost.Body.String())
		}
	}

	// 4. /api/quick-replies (POST create, GET list, POST delete)
	{
		createReq := withCookie(httptest.NewRequest(http.MethodPost, "/api/quick-replies", bytes.NewBufferString(`{"title":"Sample Greeting","body":"Hello from Go!","cmd":"sample","isShared":true}`)), staffTok)
		createRec := httptest.NewRecorder()
		HandleQuickRepliesPOST(app, createRec, createReq)
		if createRec.Code != http.StatusOK {
			t.Fatalf("quick-replies POST expected 200, got %d: %s", createRec.Code, createRec.Body.String())
		}
		var qrCreated struct {
			Ok         bool `json:"ok"`
			QuickReply struct {
				ID string `json:"id"`
			} `json:"quickReply"`
		}
		_ = json.Unmarshal(createRec.Body.Bytes(), &qrCreated)
		if !qrCreated.Ok || qrCreated.QuickReply.ID == "" {
			t.Fatalf("expected created quickReply id, got: %s", createRec.Body.String())
		}

		getReq := withCookie(httptest.NewRequest(http.MethodGet, "/api/quick-replies", nil), staffTok)
		getRec := httptest.NewRecorder()
		HandleQuickRepliesGET(app, getRec, getReq)
		if getRec.Code != http.StatusOK || !bytes.Contains(getRec.Body.Bytes(), []byte(qrCreated.QuickReply.ID)) {
			t.Fatalf("quick-replies GET missing created item: %d %s", getRec.Code, getRec.Body.String())
		}

		delReq := withCookie(httptest.NewRequest(http.MethodPost, "/api/quick-replies", bytes.NewBufferString(`{"action":"delete","id":"`+qrCreated.QuickReply.ID+`"}`)), staffTok)
		delRec := httptest.NewRecorder()
		HandleQuickRepliesPOST(app, delRec, delReq)
		if delRec.Code != http.StatusOK {
			t.Fatalf("quick-replies delete expected 200, got %d", delRec.Code)
		}
	}

	// 5. /api/profile + /api/profile/availability
	{
		req := withCookie(httptest.NewRequest(http.MethodGet, "/api/profile", nil), staffTok)
		rec := httptest.NewRecorder()
		HandleProfileGET(app, rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("profile GET expected 200, got %d", rec.Code)
		}

		availReq := withCookie(httptest.NewRequest(http.MethodPatch, "/api/profile/availability", bytes.NewBufferString(`{"status":"LUNCH","returnInMinutes":30,"note":"Lunch break"}`)), staffTok)
		availRec := httptest.NewRecorder()
		HandleProfileAvailabilityPATCH(app, availRec, availReq)
		if availRec.Code != http.StatusOK || !bytes.Contains(availRec.Body.Bytes(), []byte(`"LUNCH"`)) {
			t.Fatalf("availability PATCH failed: %d %s", availRec.Code, availRec.Body.String())
		}
	}

	// 6. /api/leads/mine + /api/callback-requests + /api/mobile/push-token
	{
		lReq := withCookie(httptest.NewRequest(http.MethodGet, "/api/leads/mine", nil), staffTok)
		lRec := httptest.NewRecorder()
		HandleLeadsMineGET(app, lRec, lReq)
		if lRec.Code != http.StatusOK {
			t.Fatalf("leads/mine expected 200, got %d: %s", lRec.Code, lRec.Body.String())
		}
		var leadsResp struct {
			Ok    bool             `json:"ok"`
			Leads []MyLeadItemDTO  `json:"leads"`
		}
		_ = json.Unmarshal(lRec.Body.Bytes(), &leadsResp)
		foundLead := false
		for _, item := range leadsResp.Leads {
			if item.CustomerName == "S48 Lead Customer" {
				foundLead = true
				break
			}
		}
		if !foundLead {
			t.Fatalf("expected seeded lead in /api/leads/mine response, got: %s", lRec.Body.String())
		}

		cbReq := withCookie(httptest.NewRequest(http.MethodGet, "/api/callback-requests", nil), staffTok)
		cbRec := httptest.NewRecorder()
		HandleCallbackRequestsGET(app, cbRec, cbReq)
		if cbRec.Code != http.StatusOK {
			t.Fatalf("callback-requests expected 200, got %d: %s", cbRec.Code, cbRec.Body.String())
		}
		if !strings.Contains(cbRec.Body.String(), "S48 Callback Customer") || !strings.Contains(cbRec.Body.String(), "S48 Go Staff") {
			t.Fatalf("expected seeded callback with assigned_staff_name in /api/callback-requests, got: %s", cbRec.Body.String())
		}

		ptReq := withCookie(httptest.NewRequest(http.MethodPost, "/api/mobile/push-token", bytes.NewBufferString(`{"token":"ExponentPushToken[test_go]","platform":"android","deviceName":"Pixel"}`)), staffTok)
		ptRec := httptest.NewRecorder()
		HandleMobilePushTokenPOST(app, ptRec, ptReq)
		if ptRec.Code != http.StatusOK {
			t.Fatalf("push-token POST expected 200, got %d: %s", ptRec.Code, ptRec.Body.String())
		}
		ptDel := withCookie(httptest.NewRequest(http.MethodDelete, "/api/mobile/push-token", bytes.NewBufferString(`{"token":"ExponentPushToken[test_go]"}`)), staffTok)
		ptDelRec := httptest.NewRecorder()
		HandleMobilePushTokenDELETE(app, ptDelRec, ptDel)
		if ptDelRec.Code != http.StatusOK {
			t.Fatalf("push-token DELETE expected 200, got %d", ptDelRec.Code)
		}
	}

	// 7. /api/utm-analytics/campaigns (POST + GET + DELETE) + /api/utm-analytics/collect + /l/[code]
	{
		cPost := withCookie(httptest.NewRequest(http.MethodPost, "/api/utm-analytics/campaigns", bytes.NewBufferString(`{"name":"PG Go Campaign","brand":"CLASSIC_CONCEPTS","destinationUrl":"https://classicconcepts.in/shop/p/ccp054","utmSource":"whatsapp","utmMedium":"broadcast","utmCampaign":"go_pg_test","createShortLink":true}`)), devTok)
		cRec := httptest.NewRecorder()
		HandleUtmCampaignsPOST(app, cRec, cPost)
		if cRec.Code != http.StatusOK {
			t.Fatalf("campaigns POST expected 200, got %d: %s", cRec.Code, cRec.Body.String())
		}
		var campResp struct {
			Ok       bool `json:"ok"`
			Campaign struct {
				ID        string `json:"id"`
				ShortCode string `json:"shortCode"`
			} `json:"campaign"`
		}
		_ = json.Unmarshal(cRec.Body.Bytes(), &campResp)
		if !campResp.Ok || campResp.Campaign.ID == "" || campResp.Campaign.ShortCode == "" {
			t.Fatalf("unexpected campaigns response: %s", cRec.Body.String())
		}

		// Resolve shortlink using r.PathValue-style code param
		slReq := httptest.NewRequest(http.MethodGet, "/l/"+campResp.Campaign.ShortCode, nil)
		slReq.Header.Set("User-Agent", "Mozilla/5.0 (Linux; Android 14) Chrome/125.0.0.0 Mobile Safari/537.36")
		slRec := httptest.NewRecorder()
		HandleShortLinkRedirectGET(app, slRec, slReq, campResp.Campaign.ShortCode)
		if slRec.Code != http.StatusTemporaryRedirect {
			t.Fatalf("shortlink expected 307, got %d", slRec.Code)
		}

		// Unknown shortlink must redirect cleanly to /shop fallback without error
		unkReq := httptest.NewRequest(http.MethodGet, "/l/non_existent_code_999", nil)
		unkRec := httptest.NewRecorder()
		HandleShortLinkRedirectGET(app, unkRec, unkReq, "non_existent_code_999")
		if unkRec.Code != http.StatusTemporaryRedirect {
			t.Fatalf("unknown shortlink expected 307, got %d", unkRec.Code)
		}
		if !strings.Contains(unkRec.Header().Get("Location"), "/shop") {
			t.Fatalf("unknown shortlink expected /shop fallback, got %q", unkRec.Header().Get("Location"))
		}

		// Public UTM collect
		uReq := httptest.NewRequest(http.MethodPost, "/api/utm-analytics/collect", bytes.NewBufferString(`{"eventType":"PRODUCT_VIEW","brand":"CLASSIC_CONCEPTS","url":"https://classicconcepts.in/shop/p/ccp054?utm_source=whatsapp&utm_campaign=go_pg_test"}`))
		uReq.Header.Set("Origin", "https://classicconcepts.in")
		uRec := httptest.NewRecorder()
		HandleUtmCollectPOST(app, uRec, uReq)
		if uRec.Code != http.StatusOK {
			t.Fatalf("utm collect expected 200, got %d: %s", uRec.Code, uRec.Body.String())
		}

		// Delete campaign
		cDel := withCookie(httptest.NewRequest(http.MethodDelete, "/api/utm-analytics/campaigns?id="+campResp.Campaign.ID, nil), devTok)
		cDelRec := httptest.NewRecorder()
		HandleUtmCampaignsDELETE(app, cDelRec, cDel)
		if cDelRec.Code != http.StatusOK {
			t.Fatalf("campaigns DELETE expected 200, got %d: %s", cDelRec.Code, cDelRec.Body.String())
		}
	}
}
