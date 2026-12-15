package handlers

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/crypto/bcrypt"

	"ccwhatsapp-web/internal/config"
	"ccwhatsapp-web/internal/runtime"
	"ccwhatsapp-web/internal/sse"
)

func TestPGIntegrationAllNativeGoHandlers(t *testing.T) {
	dsn := os.Getenv("TEST_PG_BRIDGE_URL")
	if dsn == "" {
		t.Skip("TEST_PG_BRIDGE_URL not set; skipping PG wire bridge integration test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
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
		UploadsDir:           t.TempDir(),
		DatabaseURL:          dsn,
		RedisDisabled:        true,
		WhatsAppForceSandbox: true,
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

	// 8. /rate (unconfigured HTML -> configured 307 + click increment -> ?preview=1 no increment)
	{
		_, _ = pool.Exec(ctx, `DELETE FROM core_auth.setup_state WHERE key = 'platform_settings'`)
		rUnconfRec := httptest.NewRecorder()
		HandleRateGET(app, rUnconfRec, httptest.NewRequest(http.MethodGet, "/rate", nil))
		if rUnconfRec.Code != http.StatusOK || !strings.Contains(rUnconfRec.Body.String(), "classicconcepts.in") {
			t.Fatalf("/rate unconfigured expected 200 fallback HTML, got %d", rUnconfRec.Code)
		}

		_, err := pool.Exec(ctx, `
			INSERT INTO core_auth.setup_state (key, value_json, updated_at)
			VALUES ('platform_settings', $1, $2)
			ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = EXCLUDED.updated_at
		`, `{"ratingRedirectUrl":"https://g.page/r/cc-s48/review","ratingClickCount":0}`, time.Now().UTC().Format(time.RFC3339Nano))
		if err != nil {
			t.Fatalf("failed to seed platform_settings: %v", err)
		}

		rRedirRec := httptest.NewRecorder()
		HandleRateGET(app, rRedirRec, httptest.NewRequest(http.MethodGet, "/rate", nil))
		if rRedirRec.Code != http.StatusTemporaryRedirect || rRedirRec.Header().Get("Location") != "https://g.page/r/cc-s48/review" {
			t.Fatalf("/rate configured expected 307 to g.page, got %d %q", rRedirRec.Code, rRedirRec.Header().Get("Location"))
		}

		rPrevRec := httptest.NewRecorder()
		HandleRateGET(app, rPrevRec, httptest.NewRequest(http.MethodGet, "/rate?preview=1", nil))
		if rPrevRec.Code != http.StatusTemporaryRedirect {
			t.Fatalf("/rate?preview=1 expected 307, got %d", rPrevRec.Code)
		}

		var ps platformSettingsRecord
		deadline := time.Now().Add(1 * time.Second)
		for {
			var rawPlatform string
			if err := pool.QueryRow(ctx, `SELECT value_json FROM core_auth.setup_state WHERE key = 'platform_settings' LIMIT 1`).Scan(&rawPlatform); err != nil {
				t.Fatalf("failed to query platform_settings: %v", err)
			}
			_ = json.Unmarshal([]byte(rawPlatform), &ps)
			if ps.RatingClickCount == 1 || time.Now().After(deadline) {
				break
			}
			time.Sleep(10 * time.Millisecond)
		}
		if ps.RatingClickCount != 1 {
			t.Fatalf("expected ratingClickCount=1 (preview must not increment), got %d", ps.RatingClickCount)
		}
		time.Sleep(30 * time.Millisecond)
		var rawPlatformAfter string
		if err := pool.QueryRow(ctx, `SELECT value_json FROM core_auth.setup_state WHERE key = 'platform_settings' LIMIT 1`).Scan(&rawPlatformAfter); err == nil {
			var psAfter platformSettingsRecord
			_ = json.Unmarshal([]byte(rawPlatformAfter), &psAfter)
			if psAfter.RatingClickCount != 1 {
				t.Fatalf("expected ratingClickCount to stay 1 after preview=1, got %d", psAfter.RatingClickCount)
			}
		}
	}

	// 9. /api/tracking/lookup (order_trackings + customer_orders auto-upsert + ?redirect=1 + miss)
	{
		nowISO := time.Now().UTC().Format(time.RFC3339Nano)
		_, err := pool.Exec(ctx, `
			INSERT INTO crm_orders.order_trackings (
				id, order_id, lookup_key, brand, customer_name, items_summary,
				provider_code, provider_name, awb_number, provider_tracking_url, shipment_status,
				created_at, updated_at
			) VALUES (
				'trk_s48_9001', 'CC-GO-9001', 'cc-go-9001', 'CLASSIC_CONCEPTS', 'S48 Track Client', 'Acrylic Podium',
				'DELHIVERY', 'Delhivery', 'DEL9001', 'https://www.delhivery.com/track/package/DEL9001', 'DISPATCHED',
				$1, $1
			)
		`, nowISO)
		if err != nil {
			t.Fatalf("failed to seed order_trackings: %v", err)
		}

		_, err = pool.Exec(ctx, `
			INSERT INTO crm_orders.customer_orders (
				id, customer_id, customer_phone, order_number, custname, custmobile, itemname, items_summary,
				quantity, total_amount_inr, courier_name, awb_no, orderstatus, ordered_at
			) VALUES (
				'ord_s48_9002', 'cust_s48_9002', '+919800990022', 'CC-GO-9002', 'S48 Order Client', '9800990022', 'Acrylic Stand', 'Acrylic Stand',
				2, 5000, 'DTDC', 'DTDC22', 'shipped', $1
			)
		`, nowISO)
		if err != nil {
			t.Fatalf("failed to seed customer_orders: %v", err)
		}

		tGetRec := httptest.NewRecorder()
		HandleTrackingLookupGET(app, tGetRec, httptest.NewRequest(http.MethodGet, "/api/tracking/lookup?order=CC-GO-9001", nil))
		if tGetRec.Code != http.StatusOK || !strings.Contains(tGetRec.Body.String(), `"found":true`) || !strings.Contains(tGetRec.Body.String(), `"action":"REDIRECT"`) {
			t.Fatalf("tracking GET CC-GO-9001 failed: %d %s", tGetRec.Code, tGetRec.Body.String())
		}

		tRedirRec := httptest.NewRecorder()
		HandleTrackingLookupGET(app, tRedirRec, httptest.NewRequest(http.MethodGet, "/api/tracking/lookup?order=CC-GO-9001&redirect=1", nil))
		if tRedirRec.Code != http.StatusTemporaryRedirect || !strings.Contains(tRedirRec.Header().Get("Location"), "delhivery.com") {
			t.Fatalf("tracking redirect expected 307 to delhivery, got %d %q", tRedirRec.Code, tRedirRec.Header().Get("Location"))
		}

		tPostRec := httptest.NewRecorder()
		HandleTrackingLookupPOST(app, tPostRec, httptest.NewRequest(http.MethodPost, "/api/tracking/lookup", bytes.NewBufferString(`{"order":"CC-GO-9002"}`)))
		if tPostRec.Code != http.StatusOK || !strings.Contains(tPostRec.Body.String(), `"found":true`) || !strings.Contains(tPostRec.Body.String(), `"providerName":"DTDC"`) {
			t.Fatalf("tracking POST CC-GO-9002 auto-upsert failed: %d %s", tPostRec.Code, tPostRec.Body.String())
		}

		tMissRec := httptest.NewRecorder()
		HandleTrackingLookupGET(app, tMissRec, httptest.NewRequest(http.MethodGet, "/api/tracking/lookup?order=NONEXISTENT_9999", nil))
		if tMissRec.Code != http.StatusOK || !strings.Contains(tMissRec.Body.String(), `"found":false`) {
			t.Fatalf("tracking miss expected 200 found:false, got %d %s", tMissRec.Code, tMissRec.Body.String())
		}
	}

	// 10. /api/media/[id] (unauth 401 -> auth local file 200 -> 206 byte range)
	{
		mediaID := "local_s48_pg_1"
		binPayload := []byte("HELLO_PG_MEDIA_STREAM")
		storedName := mediaID + "_clip.txt"
		if err := os.WriteFile(filepath.Join(app.Cfg.UploadsDir, storedName), binPayload, 0o644); err != nil {
			t.Fatalf("failed to write test upload: %v", err)
		}
		mMeta, _ := json.Marshal(localMediaMeta{
			FileName:       "clip.txt",
			StoredFileName: storedName,
			MimeType:       "text/plain",
		})
		if err := os.WriteFile(filepath.Join(app.Cfg.UploadsDir, mediaID+".json"), mMeta, 0o644); err != nil {
			t.Fatalf("failed to write test upload meta: %v", err)
		}

		unauthRec := httptest.NewRecorder()
		HandleMediaGET(app, unauthRec, httptest.NewRequest(http.MethodGet, "/api/media/"+mediaID, nil), mediaID)
		if unauthRec.Code != http.StatusUnauthorized {
			t.Fatalf("media unauth expected 401, got %d", unauthRec.Code)
		}

		authRec := httptest.NewRecorder()
		HandleMediaGET(app, authRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/media/"+mediaID, nil), staffTok), mediaID)
		if authRec.Code != http.StatusOK || authRec.Body.String() != string(binPayload) {
			t.Fatalf("media auth expected 200 exact bytes, got %d %q", authRec.Code, authRec.Body.String())
		}

		rngReq := withCookie(httptest.NewRequest(http.MethodGet, "/api/media/"+mediaID, nil), staffTok)
		rngReq.Header.Set("Range", "bytes=0-3")
		rngRec := httptest.NewRecorder()
		HandleMediaGET(app, rngRec, rngReq, mediaID)
		if rngRec.Code != http.StatusPartialContent || rngRec.Body.String() != "HELL" {
			t.Fatalf("media range expected 206 HELL, got %d %q", rngRec.Code, rngRec.Body.String())
		}
	}

	// 11. /api/webhooks/whatsapp (GET subscribe + POST HMAC -> status_receipts + webhook:events in queue_jobs.jobs)
	{
		whCfg := &config.Config{
			RepoRoot:           ".",
			DatabaseURL:        dsn,
			RedisDisabled:      true,
			MetaAppSecret:      "s48_test_secret",
			WebhookVerifyToken: "s48_verify_tok",
		}
		whApp := runtime.NewForTest(whCfg, pool, nil, nil, sse.NewHub(nil))
		whApp.FacebookCfgCached = runtime.FacebookConfig{
			MetaAppSecret:      "s48_test_secret",
			WebhookVerifyToken: "s48_verify_tok",
		}
		whApp.FacebookCfgExpires = time.Now().Add(time.Minute)

		gOkRec := httptest.NewRecorder()
		HandleWebhookGET(whApp, gOkRec, httptest.NewRequest(http.MethodGet, "/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=s48_verify_tok&hub.challenge=chal_s48", nil))
		if gOkRec.Code != http.StatusOK || gOkRec.Body.String() != "chal_s48" {
			t.Fatalf("webhook GET expected 200 chal_s48, got %d %q", gOkRec.Code, gOkRec.Body.String())
		}

		gBadRec := httptest.NewRecorder()
		HandleWebhookGET(whApp, gBadRec, httptest.NewRequest(http.MethodGet, "/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=nope", nil))
		if gBadRec.Code != http.StatusForbidden {
			t.Fatalf("webhook GET bad token expected 403, got %d", gBadRec.Code)
		}

		signS48 := func(b []byte) string {
			mac := hmac.New(sha256.New, []byte("s48_test_secret"))
			mac.Write(b)
			return "sha256=" + hex.EncodeToString(mac.Sum(nil))
		}

		statusPayload := []byte(`{"object":"whatsapp_business_account","entry":[{"changes":[{"field":"messages","value":{"statuses":[{"id":"wamid.s48.st1","status":"delivered","timestamp":"1763198400"}]}}]}]}`)
		stReq := httptest.NewRequest(http.MethodPost, "/api/webhooks/whatsapp", bytes.NewReader(statusPayload))
		stReq.Header.Set("X-Hub-Signature-256", signS48(statusPayload))
		stRec := httptest.NewRecorder()
		HandleWebhookPOST(whApp, stRec, stReq)
		if stRec.Code != http.StatusOK {
			t.Fatalf("webhook POST status expected 200, got %d %s", stRec.Code, stRec.Body.String())
		}

		var stQueueName string
		if err := pool.QueryRow(ctx, `SELECT queue_name FROM queue_jobs.jobs WHERE queue_name = 'webhook:status_receipts' AND payload_json LIKE '%wamid.s48.st1%' LIMIT 1`).Scan(&stQueueName); err != nil || stQueueName != "webhook:status_receipts" {
			t.Fatalf("expected queued webhook:status_receipts job in PG, err=%v q=%q", err, stQueueName)
		}

		eventPayload := []byte(`{"object":"whatsapp_business_account","entry":[{"changes":[{"field":"messages","value":{"contacts":[{"profile":{"name":"S48 Inbound"}}],"messages":[{"id":"wamid.s48.in1","from":"919876543210","timestamp":"1763198400","type":"text","text":{"body":"Hello Go webhook"}}]}}]}]}`)
		evReq := httptest.NewRequest(http.MethodPost, "/api/webhooks/whatsapp", bytes.NewReader(eventPayload))
		evReq.Header.Set("X-Hub-Signature-256", signS48(eventPayload))
		evRec := httptest.NewRecorder()
		HandleWebhookPOST(whApp, evRec, evReq)
		if evRec.Code != http.StatusOK {
			t.Fatalf("webhook POST inbound expected 200, got %d %s", evRec.Code, evRec.Body.String())
		}

		var evQueueName string
		if err := pool.QueryRow(ctx, `SELECT queue_name FROM queue_jobs.jobs WHERE queue_name = 'webhook:events' AND payload_json LIKE '%wamid.s48.in1%' LIMIT 1`).Scan(&evQueueName); err != nil || evQueueName != "webhook:events" {
			t.Fatalf("expected queued webhook:events job in PG, err=%v q=%q", err, evQueueName)
		}
	}

	// 12. /api/auth/login + /api/profile/password (bcrypt hash, session cookie, password rotation)
	{
		var staffEmail string
		if err := pool.QueryRow(ctx, `
			SELECT email FROM core_auth.users WHERE whatsapp_number = '+919800112233' LIMIT 1
		`).Scan(&staffEmail); err != nil || staffEmail == "" {
			t.Fatalf("failed to find seeded s48 staff user: %v", err)
		}
		initHash, err := bcrypt.GenerateFromPassword([]byte("InitialPass123"), 10)
		if err != nil {
			t.Fatalf("bcrypt hash failed: %v", err)
		}
		if _, err := pool.Exec(ctx, `UPDATE core_auth.users SET password_hash = $1 WHERE email = $2`, string(initHash), staffEmail); err != nil {
			t.Fatalf("failed to set bcrypt hash on staff user: %v", err)
		}

		badLoginRec := httptest.NewRecorder()
		HandleAuthLoginPOST(app, badLoginRec, httptest.NewRequest(http.MethodPost, "/api/auth/login", bytes.NewBufferString(`{"email":"`+staffEmail+`","password":"WrongPass999"}`)))
		if badLoginRec.Code != http.StatusUnauthorized {
			t.Fatalf("expected 401 on wrong password, got %d", badLoginRec.Code)
		}

		okLoginRec := httptest.NewRecorder()
		HandleAuthLoginPOST(app, okLoginRec, httptest.NewRequest(http.MethodPost, "/api/auth/login", bytes.NewBufferString(`{"email":"`+staffEmail+`","password":"InitialPass123","includeToken":true}`)))
		if okLoginRec.Code != http.StatusOK || !strings.Contains(okLoginRec.Body.String(), `"sessionToken":"ccsess_`) {
			t.Fatalf("expected 200 with ccsess_ token, got %d %s", okLoginRec.Code, okLoginRec.Body.String())
		}
		var loginJson struct {
			Ok           bool   `json:"ok"`
			SessionToken string `json:"sessionToken"`
		}
		_ = json.Unmarshal(okLoginRec.Body.Bytes(), &loginJson)
		if len(okLoginRec.Result().Cookies()) == 0 || loginJson.SessionToken == "" {
			t.Fatalf("expected Set-Cookie and sessionToken on login")
		}

		wrongPwRec := httptest.NewRecorder()
		HandleProfilePasswordPOST(app, wrongPwRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/profile/password", bytes.NewBufferString(`{"currentPassword":"NotRight","newPassword":"NewPass123!"}`)), loginJson.SessionToken))
		if wrongPwRec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 on wrong currentPassword, got %d", wrongPwRec.Code)
		}

		chgPwRec := httptest.NewRecorder()
		HandleProfilePasswordPOST(app, chgPwRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/profile/password", bytes.NewBufferString(`{"currentPassword":"InitialPass123","newPassword":"NewPass123!"}`)), loginJson.SessionToken))
		if chgPwRec.Code != http.StatusOK {
			t.Fatalf("expected 200 on password change, got %d %s", chgPwRec.Code, chgPwRec.Body.String())
		}

		// Prior sessions for the same user (old staffTok) must be revoked on password change
		revokedCheckRec := httptest.NewRecorder()
		HandleSettingsGET(app, revokedCheckRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/settings", nil), staffTok))
		if revokedCheckRec.Code != http.StatusUnauthorized {
			t.Fatalf("expected prior staffTok to return 401 after password change, got %d", revokedCheckRec.Code)
		}

		reLoginRec := httptest.NewRecorder()
		HandleAuthLoginPOST(app, reLoginRec, httptest.NewRequest(http.MethodPost, "/api/auth/login", bytes.NewBufferString(`{"email":"`+staffEmail+`","password":"NewPass123!","includeToken":true}`)))
		if reLoginRec.Code != http.StatusOK {
			t.Fatalf("expected 200 login with updated password, got %d %s", reLoginRec.Code, reLoginRec.Body.String())
		}
		var reLoginJson struct {
			SessionToken string `json:"sessionToken"`
		}
		_ = json.Unmarshal(reLoginRec.Body.Bytes(), &reLoginJson)
		if reLoginJson.SessionToken == "" {
			t.Fatalf("expected new sessionToken after password change login")
		}
		staffTok = reLoginJson.SessionToken
	}

	// 13. /api/auth/app-handoff (one-time code exchange + replay block)
	{
		var devID string
		if err := pool.QueryRow(ctx, `SELECT id FROM core_auth.users WHERE whatsapp_number = '+919800112244' LIMIT 1`).Scan(&devID); err != nil {
			t.Fatalf("failed to query dev user id: %v", err)
		}
		handoffCode := "handoff_s48_code_0123456789abcdef"
		nowISO := time.Now().UTC().Format(time.RFC3339Nano)
		expISO := time.Now().Add(5 * time.Minute).UTC().Format(time.RFC3339Nano)
		if _, err := pool.Exec(ctx, `
			INSERT INTO core_auth.app_handoff_codes (code, user_id, client, expires_at, created_at)
			VALUES ($1, $2, 'desktop', $3, $4)
			ON CONFLICT (code) DO UPDATE SET consumed_at = NULL, expires_at = EXCLUDED.expires_at
		`, handoffCode, devID, expISO, nowISO); err != nil {
			t.Fatalf("failed to seed app_handoff_codes: %v", err)
		}

		hRec := httptest.NewRecorder()
		HandleAuthAppHandoffPOST(app, hRec, httptest.NewRequest(http.MethodPost, "/api/auth/app-handoff", bytes.NewBufferString(`{"code":"`+handoffCode+`"}`)))
		if hRec.Code != http.StatusOK || !strings.Contains(hRec.Body.String(), `"sessionToken":"ccsess_`) {
			t.Fatalf("app-handoff expected 200 with sessionToken, got %d %s", hRec.Code, hRec.Body.String())
		}

		replayRec := httptest.NewRecorder()
		HandleAuthAppHandoffPOST(app, replayRec, httptest.NewRequest(http.MethodPost, "/api/auth/app-handoff", bytes.NewBufferString(`{"code":"`+handoffCode+`"}`)))
		if replayRec.Code != http.StatusUnauthorized {
			t.Fatalf("expected replayed handoff code to return 401, got %d", replayRec.Code)
		}
	}

	// 14. /api/auth/verify-email (OTP verify + promote UNVERIFIED_EMAIL -> PENDING_APPROVAL)
	{
		unverID := "usr_s48_unver"
		unverEmail := "s48unver@ccapl.cc"
		nowISO := time.Now().UTC().Format(time.RFC3339Nano)
		expISO := time.Now().Add(15 * time.Minute).UTC().Format(time.RFC3339Nano)
		_, _ = pool.Exec(ctx, `
			INSERT INTO core_auth.users (id, name, email, whatsapp_number, password_hash, role, status, created_at)
			VALUES ($1, 'S48 Unverified', $2, '+919800112255', 'hash', 'STAFF', 'UNVERIFIED_EMAIL', $3)
			ON CONFLICT (id) DO NOTHING
		`, unverID, unverEmail, nowISO)
		_, _ = pool.Exec(ctx, `
			INSERT INTO core_auth.email_verifications (id, user_id, email, otp_code, expires_at, created_at)
			VALUES ('otp_s48_1', $1, $2, '654321', $3, $4)
			ON CONFLICT (id) DO UPDATE SET verified_at = NULL, expires_at = EXCLUDED.expires_at
		`, unverID, unverEmail, expISO, nowISO)

		badOtpRec := httptest.NewRecorder()
		HandleAuthVerifyEmailPOST(app, badOtpRec, httptest.NewRequest(http.MethodPost, "/api/auth/verify-email", bytes.NewBufferString(`{"email":"`+unverEmail+`","otpCode":"000000"}`)))
		if badOtpRec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 on bad OTP, got %d", badOtpRec.Code)
		}

		okOtpRec := httptest.NewRecorder()
		HandleAuthVerifyEmailPOST(app, okOtpRec, httptest.NewRequest(http.MethodPost, "/api/auth/verify-email", bytes.NewBufferString(`{"email":"`+unverEmail+`","otpCode":"654321"}`)))
		if okOtpRec.Code != http.StatusOK || !strings.Contains(okOtpRec.Body.String(), `"PENDING_APPROVAL"`) {
			t.Fatalf("expected 200 PENDING_APPROVAL on verify-email, got %d %s", okOtpRec.Code, okOtpRec.Body.String())
		}
		if len(okOtpRec.Result().Cookies()) == 0 {
			t.Fatal("expected Set-Cookie on verify-email")
		}
	}

	// 15. /api/settings (STAFF 403 -> DEV invalid key 400 -> DEV POST/PATCH masked keys & URL -> GET)
	{
		sGetRec := httptest.NewRecorder()
		HandleSettingsGET(app, sGetRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/settings", nil), staffTok))
		if sGetRec.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for STAFF on /api/settings, got %d", sGetRec.Code)
		}

		badSttRec := httptest.NewRecorder()
		HandleSettingsSave(app, badSttRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/settings", bytes.NewBufferString(`{"voiceStt":{"groqApiKey":"bad-key"}}`)), devTok))
		if badSttRec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 on malformed groqApiKey, got %d", badSttRec.Code)
		}

		rawGroq := "gsk_s48testsyntheticgroqkey123456"
		rawOpenAi := "sk-s48testsyntheticopenaikey123456"
		saveRec := httptest.NewRecorder()
		HandleSettingsSave(app, saveRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/settings", bytes.NewBufferString(`{"ratingRedirectUrl":"g.page/r/cc-settings-s48/review","voiceStt":{"groqApiKey":"`+rawGroq+`","openaiApiKey":"`+rawOpenAi+`"}}`)), devTok))
		if saveRec.Code != http.StatusOK {
			t.Fatalf("expected 200 on DEV /api/settings POST, got %d %s", saveRec.Code, saveRec.Body.String())
		}
		saveBody := saveRec.Body.String()
		if strings.Contains(saveBody, rawGroq) || strings.Contains(saveBody, rawOpenAi) || !strings.Contains(saveBody, `"groqConnected":true`) || !strings.Contains(saveBody, `"openaiConnected":true`) {
			t.Fatalf("expected masked keys in /api/settings response, got: %s", saveBody)
		}

		patchRec := httptest.NewRecorder()
		HandleSettingsSave(app, patchRec, withCookie(httptest.NewRequest(http.MethodPatch, "/api/settings", bytes.NewBufferString(`{"ratingRedirectUrl":"https://search.google.com/local/writereview?placeid=s48"}`)), devTok))
		if patchRec.Code != http.StatusOK || !strings.Contains(patchRec.Body.String(), "placeid=s48") {
			t.Fatalf("expected PATCH /api/settings to update ratingRedirectUrl, got %d %s", patchRec.Code, patchRec.Body.String())
		}
	}

	// 16. /api/internal/ai-logs + /api/dev/ai-logs (bridge auth, DB insert/query, raw tail, clear)
	{
		aiApp := runtime.NewForTest(&config.Config{
			RepoRoot:           ".",
			DatabaseURL:        dsn,
			RedisDisabled:      true,
			EcosystemBridgeKey: "s48_bridge_key",
			NodeEnv:            "production",
			AiLogsFilePath:     filepath.Join(t.TempDir(), "ai.logs"),
		}, pool, nil, nil, sse.NewHub(nil))

		unauthLogRec := httptest.NewRecorder()
		HandleInternalAiLogsPOST(aiApp, unauthLogRec, httptest.NewRequest(http.MethodPost, "/api/internal/ai-logs", bytes.NewBufferString(`{"feature":"Test"}`)))
		if unauthLogRec.Code != http.StatusUnauthorized {
			t.Fatalf("expected 401 without bridge key, got %d", unauthLogRec.Code)
		}

		logReq := httptest.NewRequest(http.MethodPost, "/api/internal/ai-logs", bytes.NewBufferString(`{"id":"ail_s48_1","website":"WHATSAPP_HUB","feature":"S48 Go Test","question":"Quote?","response":"Clean reply","outcomeSource":"LIVE_AI","tokenUsage":{"inputTokens":150,"outputTokens":40}}`))
		logReq.Header.Set("x-cc-bridge-key", "s48_bridge_key")
		logRec := httptest.NewRecorder()
		HandleInternalAiLogsPOST(aiApp, logRec, logReq)
		if logRec.Code != http.StatusOK || !strings.Contains(logRec.Body.String(), `"count":1`) {
			t.Fatalf("expected 200 count:1 from /api/internal/ai-logs, got %d %s", logRec.Code, logRec.Body.String())
		}

		staffLogRec := httptest.NewRecorder()
		HandleDevAiLogsGET(aiApp, staffLogRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/dev/ai-logs", nil), staffTok))
		if staffLogRec.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for STAFF on /api/dev/ai-logs, got %d", staffLogRec.Code)
		}

		devLogRec := httptest.NewRecorder()
		HandleDevAiLogsGET(aiApp, devLogRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/dev/ai-logs?limit=25", nil), devTok))
		if devLogRec.Code != http.StatusOK || !strings.Contains(devLogRec.Body.String(), "ail_s48_1") {
			t.Fatalf("expected DEV /api/dev/ai-logs GET to include ail_s48_1, got %d %s", devLogRec.Code, devLogRec.Body.String())
		}

		rawLogRec := httptest.NewRecorder()
		HandleDevAiLogsGET(aiApp, rawLogRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/dev/ai-logs?format=raw", nil), devTok))
		if rawLogRec.Code != http.StatusOK || !strings.Contains(rawLogRec.Header().Get("Content-Type"), "text/plain") {
			t.Fatalf("expected 200 text/plain on ?format=raw, got %d %q", rawLogRec.Code, rawLogRec.Header().Get("Content-Type"))
		}

		delLogRec := httptest.NewRecorder()
		HandleDevAiLogsDELETE(aiApp, delLogRec, withCookie(httptest.NewRequest(http.MethodDelete, "/api/dev/ai-logs", nil), devTok))
		if delLogRec.Code != http.StatusOK {
			t.Fatalf("expected 200 on DEV /api/dev/ai-logs DELETE, got %d %s", delLogRec.Code, delLogRec.Body.String())
		}
	}

	// 17. /api/v1/justdial/leads (GET + POST JSON + POST form DND + retry dedup + parentid 403 + 405)
	{
		jdReqGet := httptest.NewRequest(http.MethodGet, "/api/v1/justdial/leads?leadid=JD_S48_1&name=Test+Lead&mobile=9848009901&category=Podium&city=Hyderabad", nil)
		jdRecGet := httptest.NewRecorder()
		HandleJustdialLeadsGET(app, jdRecGet, jdReqGet)
		if jdRecGet.Code != http.StatusOK || jdRecGet.Body.String() != "RECEIVED" {
			t.Fatalf("expected 200 RECEIVED on Justdial GET, got %d %s", jdRecGet.Code, jdRecGet.Body.String())
		}

		jdReqForm := httptest.NewRequest(http.MethodPost, "/v1/justdial/leads", bytes.NewBufferString("leadid=JD_S48_2&name=DND+Lead&mobile=9848009902&dncmobile=1&city=Pune"))
		jdReqForm.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		jdRecForm := httptest.NewRecorder()
		HandleJustdialLeadsPOST(app, jdRecForm, jdReqForm)
		if jdRecForm.Code != http.StatusOK || jdRecForm.Body.String() != "RECEIVED" {
			t.Fatalf("expected 200 RECEIVED on Justdial POST form, got %d %s", jdRecForm.Code, jdRecForm.Body.String())
		}

		var dncOptIn int64
		if err := pool.QueryRow(ctx, `SELECT opt_in_marketing FROM contacts.contacts WHERE phone = '+919848009902' LIMIT 1`).Scan(&dncOptIn); err != nil || dncOptIn != 0 {
			t.Fatalf("expected DND opt_in_marketing=0 in contacts, err=%v val=%d", err, dncOptIn)
		}
	}

	// 18. /api/v1/quotations/insert (default/seeded external API key + customer/contact sync + 201)
	{
		qtBody := `{"quotationLink":"https://classicconcepts.in/quotes/QT-S48-1.pdf","custname":"S48 Quote Buyer","custmobile":"9900199001","quotationno":"QT-S48-1","amount":"32000","salesperson":"Chandi"}`
		qtReq := httptest.NewRequest(http.MethodPost, "/v1/quotations/insert", bytes.NewBufferString(qtBody))
		qtReq.Header.Set("x-api-key", defaultExternalOrdersAPIKey)
		qtRec := httptest.NewRecorder()
		HandleQuotationsInsertPOST(app, qtRec, qtReq)
		if qtRec.Code != http.StatusCreated || !strings.Contains(qtRec.Body.String(), `"QT-S48-1"`) {
			t.Fatalf("expected 201 for /v1/quotations/insert, got %d %s", qtRec.Code, qtRec.Body.String())
		}
	}

	// 19. /api/tracking (POST upsert + GET list + DELETE)
	{
		trkPostReq := withCookie(httptest.NewRequest(http.MethodPost, "/api/tracking", bytes.NewBufferString(`{"orderId":"CC-S48-TRK1","customerName":"Track Buyer","customerPhone":"+919876500011","itemsSummary":"Acrylic Lectern","courierName":"Delhivery","awbNumber":"AWBS48001","orderstatus":"shipped","notes":"Fragile"}`)), staffTok)
		trkPostRec := httptest.NewRecorder()
		HandleTrackingPOST(app, trkPostRec, trkPostReq)
		if trkPostRec.Code != http.StatusOK || !strings.Contains(trkPostRec.Body.String(), `"AWBS48001"`) {
			t.Fatalf("expected 200 on POST /api/tracking, got %d %s", trkPostRec.Code, trkPostRec.Body.String())
		}
		var trkResp struct {
			Ok       bool                    `json:"ok"`
			Tracking trackingDashboardRecord `json:"tracking"`
		}
		_ = json.Unmarshal(trkPostRec.Body.Bytes(), &trkResp)

		trkGetRec := httptest.NewRecorder()
		HandleTrackingGET(app, trkGetRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/tracking?q=CC-S48-TRK1", nil), staffTok))
		if trkGetRec.Code != http.StatusOK || !strings.Contains(trkGetRec.Body.String(), "CC-S48-TRK1") {
			t.Fatalf("expected CC-S48-TRK1 in GET /api/tracking, got %d %s", trkGetRec.Code, trkGetRec.Body.String())
		}

		trkDelRec := httptest.NewRecorder()
		HandleTrackingDELETE(app, trkDelRec, withCookie(httptest.NewRequest(http.MethodDelete, "/api/tracking?id="+trkResp.Tracking.ID, nil), staffTok))
		if trkDelRec.Code != http.StatusOK || !strings.Contains(trkDelRec.Body.String(), `"deleted":true`) {
			t.Fatalf("expected deleted:true on DELETE /api/tracking, got %d %s", trkDelRec.Code, trkDelRec.Body.String())
		}
	}

	// 20. /api/automations (DEV create + toggle + test_rule dry run + GET + delete)
	{
		crRec := httptest.NewRecorder()
		HandleAutomationsPOST(app, crRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/automations", bytes.NewBufferString(`{"action":"create","name":"S48 Quote Rule","triggerType":"CONTAINS","triggerCondition":"quotation","actionType":"AUTO_REPLY","actionPayload":{"replyText":"Preparing your quote","stopFurtherAi":true},"priorityOrder":2}`)), devTok))
		if crRec.Code != http.StatusOK {
			t.Fatalf("expected 200 on automation create, got %d %s", crRec.Code, crRec.Body.String())
		}
		var crJson struct {
			Ok bool   `json:"ok"`
			ID string `json:"id"`
		}
		_ = json.Unmarshal(crRec.Body.Bytes(), &crJson)

		testRuleRec := httptest.NewRecorder()
		HandleAutomationsPOST(app, testRuleRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/automations", bytes.NewBufferString(`{"action":"test_rule","sampleText":"Please send quotation"}`)), devTok))
		if testRuleRec.Code != http.StatusOK || !strings.Contains(testRuleRec.Body.String(), "S48 Quote Rule") || !strings.Contains(testRuleRec.Body.String(), `"wouldInvokeAcrioAi":false`) {
			t.Fatalf("expected test_rule dry-run match for S48 Quote Rule, got %d %s", testRuleRec.Code, testRuleRec.Body.String())
		}

		aGetRec := httptest.NewRecorder()
		HandleAutomationsGET(app, aGetRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/automations", nil), staffTok))
		if aGetRec.Code != http.StatusOK || !strings.Contains(aGetRec.Body.String(), "S48 Quote Rule") {
			t.Fatalf("expected S48 Quote Rule in GET /api/automations, got %d %s", aGetRec.Code, aGetRec.Body.String())
		}

		delAutoRec := httptest.NewRecorder()
		HandleAutomationsPOST(app, delAutoRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/automations", bytes.NewBufferString(`{"action":"delete","id":"`+crJson.ID+`"}`)), devTok))
		if delAutoRec.Code != http.StatusOK {
			t.Fatalf("expected 200 on automation delete, got %d", delAutoRec.Code)
		}
	}

	// 21. /api/company-documents (POST upsert + GET list + DELETE)
	{
		websiteDocsMu.Lock()
		websiteDocsCached = []websiteDocumentRecord{}
		websiteDocsExpires = time.Now().Add(5 * time.Minute)
		websiteDocsMu.Unlock()

		cdPostRec := httptest.NewRecorder()
		HandleCompanyDocumentsPOST(app, cdPostRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/company-documents", bytes.NewBufferString(`{"title":"S48 GST Certificate","category":"COMPLIANCE","docNumber":"36AAAAA0000A1Z5","mediaUrl":"https://chat.ccapl.cc/api/media/local_gst_s48","keywords":"gst,tax"}`)), devTok))
		if cdPostRec.Code != http.StatusOK || !strings.Contains(cdPostRec.Body.String(), "S48 GST Certificate") {
			t.Fatalf("expected 200 on POST /api/company-documents, got %d %s", cdPostRec.Code, cdPostRec.Body.String())
		}
		var cdResp struct {
			Ok       bool                  `json:"ok"`
			Document companyDocumentRecord `json:"document"`
		}
		_ = json.Unmarshal(cdPostRec.Body.Bytes(), &cdResp)

		cdGetRec := httptest.NewRecorder()
		HandleCompanyDocumentsGET(app, cdGetRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/company-documents", nil), staffTok))
		if cdGetRec.Code != http.StatusOK || !strings.Contains(cdGetRec.Body.String(), "S48 GST Certificate") {
			t.Fatalf("expected S48 GST Certificate in GET /api/company-documents, got %d %s", cdGetRec.Code, cdGetRec.Body.String())
		}

		cdDelRec := httptest.NewRecorder()
		HandleCompanyDocumentsDELETE(app, cdDelRec, withCookie(httptest.NewRequest(http.MethodDelete, "/api/company-documents?id="+cdResp.Document.ID, nil), devTok))
		if cdDelRec.Code != http.StatusOK {
			t.Fatalf("expected 200 on DELETE /api/company-documents, got %d %s", cdDelRec.Code, cdDelRec.Body.String())
		}
	}

	// 22. /api/media/upload -> /api/media/[id] roundtrip (disk persist + PNG magic + sandbox waMediaId)
	{
		var mpBuf bytes.Buffer
		mw := multipart.NewWriter(&mpBuf)
		fw, err := mw.CreateFormFile("file", "quote-sample.png")
		if err != nil {
			t.Fatalf("CreateFormFile failed: %v", err)
		}
		pngBytes := []byte{0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d}
		_, _ = fw.Write(pngBytes)
		_ = mw.Close()

		upReq := withCookie(httptest.NewRequest(http.MethodPost, "/api/media/upload", &mpBuf), staffTok)
		upReq.Header.Set("Content-Type", mw.FormDataContentType())
		upRec := httptest.NewRecorder()
		HandleMediaUploadPOST(app, upRec, upReq)
		if upRec.Code != http.StatusOK || !strings.Contains(upRec.Body.String(), `"mediaType":"IMAGE"`) {
			t.Fatalf("expected 200 IMAGE upload, got %d %s", upRec.Code, upRec.Body.String())
		}
		var upJson struct {
			Ok         bool `json:"ok"`
			Attachment struct {
				MediaID string `json:"mediaId"`
			} `json:"attachment"`
		}
		_ = json.Unmarshal(upRec.Body.Bytes(), &upJson)
		if upJson.Attachment.MediaID == "" {
			t.Fatalf("expected non-empty mediaId in upload response: %s", upRec.Body.String())
		}

		dlRec := httptest.NewRecorder()
		HandleMediaGET(app, dlRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/media/"+upJson.Attachment.MediaID, nil), staffTok), upJson.Attachment.MediaID)
		if dlRec.Code != http.StatusOK || !bytes.Equal(dlRec.Body.Bytes(), pngBytes) {
			t.Fatalf("expected uploaded binary roundtrip match, got %d len=%d", dlRec.Code, dlRec.Body.Len())
		}
	}

	// 23. /api/staff (GET slim vs full + toggle_assignments + toggle_chat_filter + approve + delete_staff)
	{
		stStaffGet := httptest.NewRecorder()
		HandleStaffGET(app, stStaffGet, withCookie(httptest.NewRequest(http.MethodGet, "/api/staff", nil), staffTok))
		if stStaffGet.Code != http.StatusOK || !strings.Contains(stStaffGet.Body.String(), "S48 Go Staff") {
			t.Fatalf("expected 200 GET /api/staff for STAFF, got %d %s", stStaffGet.Code, stStaffGet.Body.String())
		}

		var pendID string
		pendEmail := "s48pending_" + randomHexID("", 3) + "@ccapl.cc"
		pendID = "usr_s48_pend_" + randomHexID("", 3)
		_, _ = pool.Exec(ctx, `
			INSERT INTO core_auth.users (id, name, email, whatsapp_number, password_hash, role, status, department, created_at)
			VALUES ($1, 'S48 Pending User', $2, '+919800112299', 'hash', 'STAFF', 'PENDING_APPROVAL', 'Sales', $3)
		`, pendID, pendEmail, time.Now().UTC().Format(time.RFC3339Nano))

		appRec := httptest.NewRecorder()
		HandleStaffPOST(app, appRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/staff", bytes.NewBufferString(`{"targetUserId":"`+pendID+`","decision":"APPROVE","assignedRole":"STAFF"}`)), devTok))
		if appRec.Code != http.StatusOK || !strings.Contains(appRec.Body.String(), `"status":"ACTIVE"`) {
			t.Fatalf("expected 200 ACTIVE on staff approve, got %d %s", appRec.Code, appRec.Body.String())
		}

		togAsgRec := httptest.NewRecorder()
		HandleStaffPOST(app, togAsgRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/staff", bytes.NewBufferString(`{"action":"toggle_assignments","targetUserId":"`+pendID+`","assignmentsEnabled":false}`)), devTok))
		if togAsgRec.Code != http.StatusOK || !strings.Contains(togAsgRec.Body.String(), `"assignmentsEnabled":false`) {
			t.Fatalf("expected assignmentsEnabled:false, got %d %s", togAsgRec.Code, togAsgRec.Body.String())
		}

		togFiltRec := httptest.NewRecorder()
		HandleStaffPOST(app, togFiltRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/staff", bytes.NewBufferString(`{"action":"toggle_chat_filter","targetUserId":"`+pendID+`","chatFilterEnabled":true}`)), devTok))
		if togFiltRec.Code != http.StatusOK || !strings.Contains(togFiltRec.Body.String(), `"chatFilterEnabled":true`) {
			t.Fatalf("expected chatFilterEnabled:true, got %d %s", togFiltRec.Code, togFiltRec.Body.String())
		}

		delStRec := httptest.NewRecorder()
		HandleStaffPOST(app, delStRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/staff", bytes.NewBufferString(`{"action":"delete_staff","targetUserId":"`+pendID+`"}`)), devTok))
		if delStRec.Code != http.StatusOK || !strings.Contains(delStRec.Body.String(), `"deletedName":"S48 Pending User"`) {
			t.Fatalf("expected 200 delete_staff, got %d %s", delStRec.Code, delStRec.Body.String())
		}
	}

	// 24. /api/setup (GET masked for staff vs unmasked for DEV + POST update_facebook 403/200 + duplicate create_dev 400)
	{
		setupApp := runtime.NewForTest(&config.Config{
			RepoRoot:             ".",
			DatabaseURL:          dsn,
			RedisDisabled:        true,
			WhatsAppVerifiedName: "Classic Concepts Acrylic Private Limited",
		}, pool, nil, nil, sse.NewHub(nil))

		stForbSetup := httptest.NewRecorder()
		HandleSetupPOST(setupApp, stForbSetup, withCookie(httptest.NewRequest(http.MethodPost, "/api/setup", bytes.NewBufferString(`{"action":"update_facebook","facebookConfig":{"verifiedName":"Hacked"}}`)), staffTok))
		if stForbSetup.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for STAFF update_facebook, got %d", stForbSetup.Code)
		}

		devUpdSetup := httptest.NewRecorder()
		HandleSetupPOST(setupApp, devUpdSetup, withCookie(httptest.NewRequest(http.MethodPost, "/api/setup", bytes.NewBufferString(`{"action":"update_facebook","facebookConfig":{"metaAppSecret":"sec_s48_secret_val","businessDisplayPhone":"+91 73372 20568"},"anthropicApiKey":"sk-ant-s48setupkey12345678"}`)), devTok))
		if devUpdSetup.Code != http.StatusOK || !strings.Contains(devUpdSetup.Body.String(), `"ok":true`) {
			t.Fatalf("expected 200 DEV update_facebook, got %d %s", devUpdSetup.Code, devUpdSetup.Body.String())
		}

		stGetSetup := httptest.NewRecorder()
		HandleSetupGET(setupApp, stGetSetup, withCookie(httptest.NewRequest(http.MethodGet, "/api/setup", nil), staffTok))
		if stGetSetup.Code != http.StatusOK || strings.Contains(stGetSetup.Body.String(), "sec_s48_secret_val") || strings.Contains(stGetSetup.Body.String(), "sk-ant-s48setupkey") {
			t.Fatalf("expected secrets masked for STAFF on GET /api/setup, got %d %s", stGetSetup.Code, stGetSetup.Body.String())
		}

		devGetSetup := httptest.NewRecorder()
		HandleSetupGET(setupApp, devGetSetup, withCookie(httptest.NewRequest(http.MethodGet, "/api/setup", nil), devTok))
		if devGetSetup.Code != http.StatusOK || !strings.Contains(devGetSetup.Body.String(), "sec_s48_secret_val") || !strings.Contains(devGetSetup.Body.String(), `"aiConnected":true`) {
			t.Fatalf("expected DEV to see unmasked setup config and aiConnected, got %d %s", devGetSetup.Code, devGetSetup.Body.String())
		}

		dupDevRec := httptest.NewRecorder()
		HandleSetupPOST(setupApp, dupDevRec, httptest.NewRequest(http.MethodPost, "/api/setup", bytes.NewBufferString(`{"action":"create_dev","name":"Dup","email":"dup@ccapl.cc","whatsappNumber":"9876543210","password":"Password123"}`)))
		if dupDevRec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 when DEV already exists, got %d", dupDevRec.Code)
		}
	}

	// 25. /api/justdial (GET + send_test_lead + claim + start_whatsapp_chat + delete)
	{
		jdTestRec := httptest.NewRecorder()
		HandleJustdialDashboardPOST(app, jdTestRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/justdial", bytes.NewBufferString(`{"action":"send_test_lead"}`)), devTok))
		if jdTestRec.Code != http.StatusOK || !strings.Contains(jdTestRec.Body.String(), `"Sample Justdial Caller"`) {
			t.Fatalf("expected 200 send_test_lead, got %d %s", jdTestRec.Code, jdTestRec.Body.String())
		}
		var jdTestJson struct {
			Ok   bool `json:"ok"`
			Lead struct {
				ID string `json:"id"`
			} `json:"lead"`
		}
		_ = json.Unmarshal(jdTestRec.Body.Bytes(), &jdTestJson)

		jdClaimRec := httptest.NewRecorder()
		HandleJustdialDashboardPOST(app, jdClaimRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/justdial", bytes.NewBufferString(`{"action":"claim","id":"`+jdTestJson.Lead.ID+`"}`)), staffTok))
		if jdClaimRec.Code != http.StatusOK || !strings.Contains(jdClaimRec.Body.String(), "S48 Go Staff") {
			t.Fatalf("expected 200 claim lead, got %d %s", jdClaimRec.Code, jdClaimRec.Body.String())
		}

		jdChatRec := httptest.NewRecorder()
		HandleJustdialDashboardPOST(app, jdChatRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/justdial", bytes.NewBufferString(`{"action":"start_whatsapp_chat","id":"`+jdTestJson.Lead.ID+`"}`)), staffTok))
		if jdChatRec.Code != http.StatusOK || !strings.Contains(jdChatRec.Body.String(), `"conversationId":"conv_`) {
			t.Fatalf("expected 200 start_whatsapp_chat, got %d %s", jdChatRec.Code, jdChatRec.Body.String())
		}

		jdGetRec := httptest.NewRecorder()
		HandleJustdialDashboardGET(app, jdGetRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/justdial?status=New", nil), staffTok))
		if jdGetRec.Code != http.StatusOK || !strings.Contains(jdGetRec.Body.String(), jdTestJson.Lead.ID) {
			t.Fatalf("expected 200 GET /api/justdial, got %d %s", jdGetRec.Code, jdGetRec.Body.String())
		}

		jdDelRec := httptest.NewRecorder()
		HandleJustdialDashboardPOST(app, jdDelRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/justdial", bytes.NewBufferString(`{"action":"delete","id":"`+jdTestJson.Lead.ID+`"}`)), devTok))
		if jdDelRec.Code != http.StatusOK {
			t.Fatalf("expected 200 delete justdial lead, got %d %s", jdDelRec.Code, jdDelRec.Body.String())
		}
	}

	// 26. /api/chats/import (JSON + ZIP upload + dedup)
	{
		chatBody := "12/08/26, 10:16 am - Priya Buyer: Interested in podium\n12/08/26, 10:18 am - Classic Concepts: Sent quote\n"
		impReq := withCookie(httptest.NewRequest(http.MethodPost, "/api/chats/import", bytes.NewBufferString(`{"customerPhone":"9849099887","customerName":"Priya Buyer","rawText":`+strconvQuote(chatBody)+`}`)), staffTok)
		impRec := httptest.NewRecorder()
		HandleChatsImportPOST(app, impRec, impReq)
		if impRec.Code != http.StatusOK || !strings.Contains(impRec.Body.String(), `"importedCount":2`) {
			t.Fatalf("expected 200 importedCount:2 on JSON chat import, got %d %s", impRec.Code, impRec.Body.String())
		}

		var zBuf bytes.Buffer
		zw := zip.NewWriter(&zBuf)
		fw, _ := zw.Create("_chat.txt")
		_, _ = fw.Write([]byte(chatBody))
		_ = zw.Close()

		var mpBuf bytes.Buffer
		mw := multipart.NewWriter(&mpBuf)
		_ = mw.WriteField("customerPhone", "9849099887")
		zf, _ := mw.CreateFormFile("file", "Export.zip")
		_, _ = zf.Write(zBuf.Bytes())
		_ = mw.Close()

		zipReq := withCookie(httptest.NewRequest(http.MethodPost, "/api/chats/import", &mpBuf), staffTok)
		zipReq.Header.Set("Content-Type", mw.FormDataContentType())
		zipRec := httptest.NewRecorder()
		HandleChatsImportPOST(app, zipRec, zipReq)
		if zipRec.Code != http.StatusOK || !strings.Contains(zipRec.Body.String(), `"skippedDuplicates":2`) {
			t.Fatalf("expected 200 skippedDuplicates:2 on ZIP re-import, got %d %s", zipRec.Code, zipRec.Body.String())
		}
	}

	// 27. /api/contacts (upsert_contact + create_group + bulk_import + bulk_action + detail GET)
	{
		grpRec := httptest.NewRecorder()
		HandleContactsPOST(app, grpRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/contacts", bytes.NewBufferString(`{"action":"create_group","name":"S48 Dealers","color":"emerald"}`)), staffTok))
		if grpRec.Code != http.StatusOK || !strings.Contains(grpRec.Body.String(), `"id":"grp_`) {
			t.Fatalf("expected 200 create_group, got %d %s", grpRec.Code, grpRec.Body.String())
		}
		var grpJson struct {
			ID string `json:"id"`
		}
		_ = json.Unmarshal(grpRec.Body.Bytes(), &grpJson)

		upRec := httptest.NewRecorder()
		HandleContactsPOST(app, upRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/contacts", bytes.NewBufferString(`{"action":"upsert_contact","phone":"9811223344","name":"S48 Contact Buyer","city":"Hyderabad","tags":["VIP","Podium"]}`)), staffTok))
		if upRec.Code != http.StatusOK || !strings.Contains(upRec.Body.String(), `"+919811223344"`) {
			t.Fatalf("expected 200 upsert_contact, got %d %s", upRec.Code, upRec.Body.String())
		}
		var upJson struct {
			ID string `json:"id"`
		}
		_ = json.Unmarshal(upRec.Body.Bytes(), &upJson)

		bulkImpRec := httptest.NewRecorder()
		csvPayload := "Customer Name,Mobile,Company,City\nBulk One,9848012345,Alpha Corp,Pune\n"
		HandleContactsPOST(app, bulkImpRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/contacts", bytes.NewBufferString(`{"action":"bulk_import","groupId":"`+grpJson.ID+`","csvText":`+strconvQuote(csvPayload)+`}`)), staffTok))
		if bulkImpRec.Code != http.StatusOK || !strings.Contains(bulkImpRec.Body.String(), `"importedCount":1`) {
			t.Fatalf("expected 200 bulk_import, got %d %s", bulkImpRec.Code, bulkImpRec.Body.String())
		}

		blkActRec := httptest.NewRecorder()
		HandleContactsPOST(app, blkActRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/contacts", bytes.NewBufferString(`{"action":"bulk_action","subAction":"add_tag","contactIds":["`+upJson.ID+`"],"tag":"S48Checked"}`)), staffTok))
		if blkActRec.Code != http.StatusOK {
			t.Fatalf("expected 200 bulk_action, got %d %s", blkActRec.Code, blkActRec.Body.String())
		}

		detRec := httptest.NewRecorder()
		HandleContactsGET(app, detRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/contacts?contactId="+upJson.ID, nil), staffTok))
		if detRec.Code != http.StatusOK || !strings.Contains(detRec.Body.String(), "S48Checked") {
			t.Fatalf("expected 200 contactId detail with S48Checked tag, got %d %s", detRec.Code, detRec.Body.String())
		}

		listRec := httptest.NewRecorder()
		HandleContactsGET(app, listRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/contacts?q=Alpha+Corp", nil), staffTok))
		if listRec.Code != http.StatusOK || !strings.Contains(listRec.Body.String(), "+919848012345") {
			t.Fatalf("expected 200 GET /api/contacts search, got %d %s", listRec.Code, listRec.Body.String())
		}
	}

	// 28. /api/v1/orders/insert + /api/v1/orders/update/[id] (mapped template dispatch + CRM tracking + billing ledger)
	{
		nowIso := time.Now().UTC().Format(time.RFC3339Nano)
		for _, tplName := range []string{"order_confirmed", "cc_production_started", "cc_order_dispatched"} {
			_, _ = pool.Exec(ctx, `
				INSERT INTO marketing.templates (id, name, language, category, body_text, approval_status, created_at)
				VALUES ($1, $2, 'en', 'UTILITY', 'Order update for {{1}}', 'APPROVED', $3)
				ON CONFLICT (name) DO UPDATE SET approval_status = 'APPROVED'
			`, "tpl_s48_"+tplName, tplName, nowIso)
		}

		extApp := runtime.NewForTest(&config.Config{
			RepoRoot:             ".",
			DatabaseURL:          dsn,
			RedisDisabled:        true,
			ExternalOrdersAPIKey: "s48_ext_orders_key",
			WhatsAppMode:         "SANDBOX_SIMULATOR",
			WhatsAppForceSandbox: true,
		}, pool, nil, nil, sse.NewHub(nil))

		insReq := httptest.NewRequest(http.MethodPost, "/api/v1/orders/insert", bytes.NewBufferString(`{"id":94801,"orderno":"CC-S48-94801","custname":"Ramesh Order","custmobile":"9849012345","itemname":"Acrylic Display Stand","qty":"3","ordamt":"15000","paidamt":"5000","dueamt":"10000","salesperson":"S48 Go Staff","dispatchdate":"2026-12-25","orderstatus":"pending"}`))
		insReq.Header.Set("x-api-key", "s48_ext_orders_key")
		insRec := httptest.NewRecorder()
		HandleOrdersInsertPOST(extApp, insRec, insReq)
		if insRec.Code != http.StatusCreated || !strings.Contains(insRec.Body.String(), `"templateName":"order_confirmed"`) || !strings.Contains(insRec.Body.String(), `"sent":true`) {
			t.Fatalf("expected 201 + order_confirmed sent on /api/v1/orders/insert, got %d %s", insRec.Code, insRec.Body.String())
		}

		var msgCnt int64
		_ = pool.QueryRow(ctx, `SELECT COUNT(*) FROM conversations.messages WHERE template_name = 'order_confirmed' AND metadata_json LIKE '%CC-S48-94801%'`).Scan(&msgCnt)
		if msgCnt == 0 {
			t.Fatal("expected order_confirmed message recorded in conversations.messages")
		}

		updReq := httptest.NewRequest(http.MethodPost, "/api/v1/orders/update/94801", bytes.NewBufferString(`{"orderstatus":"under cutting"}`))
		updReq.Header.Set("x-api-key", "s48_ext_orders_key")
		updRec := httptest.NewRecorder()
		HandleOrdersUpdatePOST(extApp, updRec, updReq, "94801")
		if updRec.Code != http.StatusOK || !strings.Contains(updRec.Body.String(), `"templateName":"cc_production_started"`) || !strings.Contains(updRec.Body.String(), `"sent":true`) {
			t.Fatalf("expected 200 + cc_production_started sent on /api/v1/orders/update/94801, got %d %s", updRec.Code, updRec.Body.String())
		}
	}

	// 29. /api/auth/register (POST new staff + unverified re-issue + duplicate block)
	{
		regReq := httptest.NewRequest(http.MethodPost, "/api/auth/register", bytes.NewBufferString(`{"name":"S48 Reg User","email":"s48_reg_user@ccapl.cc","whatsappNumber":"9876501234","password":"Password123","department":"Sales"}`))
		regRec := httptest.NewRecorder()
		HandleAuthRegisterPOST(app, regRec, regReq)
		if regRec.Code != http.StatusOK || !strings.Contains(regRec.Body.String(), `"email":"s48_reg_user@ccapl.cc"`) {
			t.Fatalf("expected 200 POST /api/auth/register, got %d %s", regRec.Code, regRec.Body.String())
		}
		var regJson struct {
			Ok             bool   `json:"ok"`
			DevPreviewCode string `json:"devPreviewCode"`
		}
		_ = json.Unmarshal(regRec.Body.Bytes(), &regJson)
		if !regJson.Ok || len(regJson.DevPreviewCode) != 6 {
			t.Fatalf("expected 6-digit OTP preview in non-SMTP test env, got %s", regRec.Body.String())
		}

		// Clean up temporary user
		_, _ = pool.Exec(ctx, `DELETE FROM core_auth.email_verifications WHERE LOWER(email) = 's48_reg_user@ccapl.cc'`)
		_, _ = pool.Exec(ctx, `DELETE FROM core_auth.users WHERE LOWER(email) = 's48_reg_user@ccapl.cc'`)
	}

	// 30. /api/profile/email (POST request + verify dual OTP flow)
	{
		var origEmail string
		_ = pool.QueryRow(ctx, `SELECT email FROM core_auth.users WHERE id IN (SELECT user_id FROM core_auth.sessions WHERE token = $1) LIMIT 1`, staffTok).Scan(&origEmail)

		reqStart := withCookie(httptest.NewRequest(http.MethodPost, "/api/profile/email", bytes.NewBufferString(`{"action":"request","newEmail":"s48_new_mail@ccapl.cc"}`)), staffTok)
		recStart := httptest.NewRecorder()
		HandleProfileEmailPOST(app, recStart, reqStart)
		if recStart.Code != http.StatusOK || !strings.Contains(recStart.Body.String(), `"requestId":"ecr_`) {
			t.Fatalf("expected 200 POST /api/profile/email request, got %d %s", recStart.Code, recStart.Body.String())
		}
		var startJson struct {
			RequestID         string `json:"requestId"`
			DevPreviewOldCode string `json:"devPreviewOldCode"`
			DevPreviewNewCode string `json:"devPreviewNewCode"`
		}
		_ = json.Unmarshal(recStart.Body.Bytes(), &startJson)
		if startJson.RequestID == "" || startJson.DevPreviewOldCode == "" || startJson.DevPreviewNewCode == "" {
			t.Fatalf("expected dual OTP codes for email change test, got %s", recStart.Body.String())
		}

		// Verify with wrong OTP fails with 400
		badVerify := withCookie(httptest.NewRequest(http.MethodPost, "/api/profile/email", bytes.NewBufferString(`{"action":"verify","requestId":"`+startJson.RequestID+`","oldOtp":"000000","newOtp":"`+startJson.DevPreviewNewCode+`"}`)), staffTok)
		badRec := httptest.NewRecorder()
		HandleProfileEmailPOST(app, badRec, badVerify)
		if badRec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 wrong old OTP, got %d", badRec.Code)
		}

		// Verify with both valid OTPs succeeds
		okVerify := withCookie(httptest.NewRequest(http.MethodPost, "/api/profile/email", bytes.NewBufferString(`{"action":"verify","requestId":"`+startJson.RequestID+`","oldOtp":"`+startJson.DevPreviewOldCode+`","newOtp":"`+startJson.DevPreviewNewCode+`"}`)), staffTok)
		okRec := httptest.NewRecorder()
		HandleProfileEmailPOST(app, okRec, okVerify)
		if okRec.Code != http.StatusOK || !strings.Contains(okRec.Body.String(), `"email":"s48_new_mail@ccapl.cc"`) {
			t.Fatalf("expected 200 verify email change, got %d %s", okRec.Code, okRec.Body.String())
		}

		// Restore original email so downstream tests stay clean
		if origEmail != "" {
			_, _ = pool.Exec(ctx, `UPDATE core_auth.users SET email = $1 WHERE LOWER(email) = 's48_new_mail@ccapl.cc'`, origEmail)
		}
	}

	// 31. /api/teams (GET + create_team + add_member + run_escalation_now + save_smtp_config + delete_team)
	{
		tGet := withCookie(httptest.NewRequest(http.MethodGet, "/api/teams", nil), devTok)
		tGetRec := httptest.NewRecorder()
		HandleTeamsGET(app, tGetRec, tGet)
		if tGetRec.Code != http.StatusOK || !strings.Contains(tGetRec.Body.String(), `"teams"`) || !strings.Contains(tGetRec.Body.String(), `"ecosystemHealth"`) {
			t.Fatalf("expected 200 GET /api/teams, got %d %s", tGetRec.Code, tGetRec.Body.String())
		}

		tcReq := withCookie(httptest.NewRequest(http.MethodPost, "/api/teams", bytes.NewBufferString(`{"action":"create_team","name":"S48 QA Team","brandScope":"CLASSIC_CONCEPTS","p0WaitMinutes":5,"p1WaitMinutes":12}`)), devTok)
		tcRec := httptest.NewRecorder()
		HandleTeamsPOST(app, tcRec, tcReq)
		if tcRec.Code != http.StatusOK || !strings.Contains(tcRec.Body.String(), `"teamId":"team_`) {
			t.Fatalf("expected 200 create_team, got %d %s", tcRec.Code, tcRec.Body.String())
		}
		var tcJson struct {
			TeamID string `json:"teamId"`
		}
		_ = json.Unmarshal(tcRec.Body.Bytes(), &tcJson)

		escReq := withCookie(httptest.NewRequest(http.MethodPost, "/api/teams", bytes.NewBufferString(`{"action":"run_escalation_now"}`)), devTok)
		escRec := httptest.NewRecorder()
		HandleTeamsPOST(app, escRec, escReq)
		if escRec.Code != http.StatusOK || !strings.Contains(escRec.Body.String(), `"escalated":`) {
			t.Fatalf("expected 200 run_escalation_now, got %d %s", escRec.Code, escRec.Body.String())
		}

		delTeamReq := withCookie(httptest.NewRequest(http.MethodPost, "/api/teams", bytes.NewBufferString(`{"action":"delete_team","teamId":"`+tcJson.TeamID+`"}`)), devTok)
		delTeamRec := httptest.NewRecorder()
		HandleTeamsPOST(app, delTeamRec, delTeamReq)
		if delTeamRec.Code != http.StatusOK {
			t.Fatalf("expected 200 delete_team, got %d", delTeamRec.Code)
		}
	}

	// 32. /api/call-queue (GET + create OPEN_POOL + pick_up + 409 second claim + resolve)
	{
		cqCreateReq := withCookie(httptest.NewRequest(http.MethodPost, "/api/call-queue", bytes.NewBufferString(`{"action":"create","customerPhone":"9849088776","customerName":"S48 Call Lead","source":"Phone Call","productTopic":"Podium Quote","assignmentMode":"OPEN_POOL"}`)), devTok)
		cqCreateRec := httptest.NewRecorder()
		HandleCallQueuePOST(app, cqCreateRec, cqCreateReq)
		if cqCreateRec.Code != http.StatusOK || !strings.Contains(cqCreateRec.Body.String(), `"id":"cq_`) {
			t.Fatalf("expected 200 create call-queue item, got %d %s", cqCreateRec.Code, cqCreateRec.Body.String())
		}
		var cqCreated struct {
			Item struct {
				ID string `json:"id"`
			} `json:"item"`
		}
		_ = json.Unmarshal(cqCreateRec.Body.Bytes(), &cqCreated)

		// Staff claims open pool item
		pick1Req := withCookie(httptest.NewRequest(http.MethodPost, "/api/call-queue", bytes.NewBufferString(`{"action":"pick_up","id":"`+cqCreated.Item.ID+`"}`)), staffTok)
		pick1Rec := httptest.NewRecorder()
		HandleCallQueuePOST(app, pick1Rec, pick1Req)
		if pick1Rec.Code != http.StatusOK || !strings.Contains(pick1Rec.Body.String(), `"IN_PROGRESS"`) {
			t.Fatalf("expected 200 pick_up by staff, got %d %s", pick1Rec.Code, pick1Rec.Body.String())
		}

		// Dev cannot steal already-claimed item -> 409
		pick2Req := withCookie(httptest.NewRequest(http.MethodPost, "/api/call-queue", bytes.NewBufferString(`{"action":"pick_up","id":"`+cqCreated.Item.ID+`"}`)), devTok)
		pick2Rec := httptest.NewRecorder()
		HandleCallQueuePOST(app, pick2Rec, pick2Req)
		if pick2Rec.Code != http.StatusConflict || !strings.Contains(pick2Rec.Body.String(), `"alreadyClaimed":true`) {
			t.Fatalf("expected 409 alreadyClaimed on second pick_up, got %d %s", pick2Rec.Code, pick2Rec.Body.String())
		}

		cqGetRec := httptest.NewRecorder()
		HandleCallQueueGET(app, cqGetRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/call-queue", nil), staffTok))
		if cqGetRec.Code != http.StatusOK || !strings.Contains(cqGetRec.Body.String(), cqCreated.Item.ID) {
			t.Fatalf("expected 200 GET /api/call-queue with created item, got %d %s", cqGetRec.Code, cqGetRec.Body.String())
		}
	}

	// 33. /api/dashboard (GET snapshot + openLeads + inboundLast7Days)
	{
		dRec := httptest.NewRecorder()
		HandleDashboardGET(app, dRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/dashboard", nil), staffTok))
		if dRec.Code != http.StatusOK || !strings.Contains(dRec.Body.String(), `"inboundLast7Days"`) || !strings.Contains(dRec.Body.String(), `"snapshot"`) {
			t.Fatalf("expected 200 GET /api/dashboard, got %d %s", dRec.Code, dRec.Body.String())
		}
	}

	// 34. /api/analytics (STAFF hidden billing vs DEV scope=dev pricing)
	{
		aStaffRec := httptest.NewRecorder()
		HandleAnalyticsGET(app, aStaffRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/analytics?range=30d", nil), staffTok))
		if aStaffRec.Code != http.StatusOK || !strings.Contains(aStaffRec.Body.String(), `"pricingMode":"hidden"`) || strings.Contains(aStaffRec.Body.String(), `"actualMetaCostInr"`) {
			t.Fatalf("expected 200 pricingMode:hidden without actualMetaCostInr for STAFF, got %d %s", aStaffRec.Code, aStaffRec.Body.String())
		}

		aDevRec := httptest.NewRecorder()
		HandleAnalyticsGET(app, aDevRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/analytics?range=30d&scope=dev", nil), devTok))
		if aDevRec.Code != http.StatusOK || !strings.Contains(aDevRec.Body.String(), `"pricingMode":"dev_actual_and_margin"`) || !strings.Contains(aDevRec.Body.String(), `"actualMetaCostInr"`) {
			t.Fatalf("expected 200 dev_actual_and_margin with actualMetaCostInr for DEV, got %d %s", aDevRec.Code, aDevRec.Body.String())
		}
	}

	// 35. /api/utm-analytics (GET JSON + ?format=csv)
	{
		uJsonRec := httptest.NewRecorder()
		HandleUtmAnalyticsGET(app, uJsonRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/utm-analytics?range=30d", nil), staffTok))
		if uJsonRec.Code != http.StatusOK || !strings.Contains(uJsonRec.Body.String(), `"brandComparison"`) || !strings.Contains(uJsonRec.Body.String(), `"facets"`) {
			t.Fatalf("expected 200 GET /api/utm-analytics, got %d %s", uJsonRec.Code, uJsonRec.Body.String())
		}

		uCsvRec := httptest.NewRecorder()
		HandleUtmAnalyticsGET(app, uCsvRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/utm-analytics?range=30d&format=csv", nil), staffTok))
		if uCsvRec.Code != http.StatusOK || !strings.Contains(uCsvRec.Header().Get("Content-Type"), "text/csv") || !strings.Contains(uCsvRec.Body.String(), "Occurred (UTC),Brand") {
			t.Fatalf("expected 200 CSV export /api/utm-analytics?format=csv, got %d ct=%q body=%s", uCsvRec.Code, uCsvRec.Header().Get("Content-Type"), uCsvRec.Body.String())
		}
	}

	// 36. /api/cache/sync (GET + POST)
	{
		csGet := httptest.NewRecorder()
		HandleCacheSyncGET(app, csGet, withCookie(httptest.NewRequest(http.MethodGet, "/api/cache/sync", nil), devTok))
		if csGet.Code != http.StatusOK || !strings.Contains(csGet.Body.String(), `"classicConceptsCount"`) {
			t.Fatalf("expected 200 GET /api/cache/sync, got %d %s", csGet.Code, csGet.Body.String())
		}

		csPost := httptest.NewRecorder()
		HandleCacheSyncPOST(app, csPost, withCookie(httptest.NewRequest(http.MethodPost, "/api/cache/sync", bytes.NewBufferString(`{"brand":"all"}`)), devTok))
		if csPost.Code != http.StatusOK || !strings.Contains(csPost.Body.String(), `"ok":true`) {
			t.Fatalf("expected 200 POST /api/cache/sync, got %d %s", csPost.Code, csPost.Body.String())
		}
	}

	// 37. /api/media/library (GET + search)
	{
		mlGet := httptest.NewRecorder()
		HandleMediaLibraryGET(app, mlGet, withCookie(httptest.NewRequest(http.MethodGet, "/api/media/library?q=acrylic", nil), staffTok))
		if mlGet.Code != http.StatusOK || !strings.Contains(mlGet.Body.String(), `"products"`) || !strings.Contains(mlGet.Body.String(), `"resources"`) {
			t.Fatalf("expected 200 GET /api/media/library, got %d %s", mlGet.Code, mlGet.Body.String())
		}
	}

	// 38. /api/dev/backups (STAFF 403, DEV GET + save_config POST)
	{
		dbStaff := httptest.NewRecorder()
		HandleDevBackupsGET(app, dbStaff, withCookie(httptest.NewRequest(http.MethodGet, "/api/dev/backups", nil), staffTok))
		if dbStaff.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for STAFF on /api/dev/backups, got %d", dbStaff.Code)
		}

		dbDev := httptest.NewRecorder()
		HandleDevBackupsGET(app, dbDev, withCookie(httptest.NewRequest(http.MethodGet, "/api/dev/backups", nil), devTok))
		if dbDev.Code != http.StatusOK || !strings.Contains(dbDev.Body.String(), `"backupConfig"`) || !strings.Contains(dbDev.Body.String(), `"databases"`) {
			t.Fatalf("expected 200 GET /api/dev/backups, got %d %s", dbDev.Code, dbDev.Body.String())
		}

		dbPost := httptest.NewRecorder()
		HandleDevBackupsPOST(app, dbPost, withCookie(httptest.NewRequest(http.MethodPost, "/api/dev/backups", bytes.NewBufferString(`{"action":"save_config","enabled":true,"retentionDays":30}`)), devTok))
		if dbPost.Code != http.StatusOK || !strings.Contains(dbPost.Body.String(), `"ok":true`) {
			t.Fatalf("expected 200 POST /api/dev/backups save_config, got %d %s", dbPost.Code, dbPost.Body.String())
		}
	}

	// 39. /api/dev/claude-usage (STAFF 403, DEV GET)
	{
		cuStaff := httptest.NewRecorder()
		HandleDevClaudeUsageGET(app, cuStaff, withCookie(httptest.NewRequest(http.MethodGet, "/api/dev/claude-usage", nil), staffTok))
		if cuStaff.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for STAFF on /api/dev/claude-usage, got %d", cuStaff.Code)
		}

		cuDev := httptest.NewRecorder()
		HandleDevClaudeUsageGET(app, cuDev, withCookie(httptest.NewRequest(http.MethodGet, "/api/dev/claude-usage?preset=7d", nil), devTok))
		if cuDev.Code != http.StatusOK || !strings.Contains(cuDev.Body.String(), `"ok":true`) || !strings.Contains(cuDev.Body.String(), `"preset"`) || !strings.Contains(cuDev.Body.String(), `"overallStatus"`) {
			t.Fatalf("expected 200 GET /api/dev/claude-usage, got %d %s", cuDev.Code, cuDev.Body.String())
		}
	}

	// 40. /api/pricing (STAFF 403, client_set_pricing omits aiCosts, DEV scope=dev includes aiCosts, POST update)
	{
		prStaff := httptest.NewRecorder()
		HandlePricingGET(app, prStaff, withCookie(httptest.NewRequest(http.MethodGet, "/api/pricing", nil), staffTok))
		if prStaff.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for STAFF on /api/pricing, got %d", prStaff.Code)
		}

		prClient := httptest.NewRecorder()
		HandlePricingGET(app, prClient, withCookie(httptest.NewRequest(http.MethodGet, "/api/pricing", nil), devTok))
		if prClient.Code != http.StatusOK || !strings.Contains(prClient.Body.String(), `"viewMode":"client_set_pricing"`) || strings.Contains(prClient.Body.String(), `"aiCosts"`) {
			t.Fatalf("expected 200 client_set_pricing without aiCosts, got %d %s", prClient.Code, prClient.Body.String())
		}

		prDev := httptest.NewRecorder()
		HandlePricingGET(app, prDev, withCookie(httptest.NewRequest(http.MethodGet, "/api/pricing?scope=dev", nil), devTok))
		if prDev.Code != http.StatusOK || !strings.Contains(prDev.Body.String(), `"viewMode":"dev_actual_and_margin"`) || !strings.Contains(prDev.Body.String(), `"aiCosts"`) {
			t.Fatalf("expected 200 dev_actual_and_margin with aiCosts, got %d %s", prDev.Code, prDev.Body.String())
		}

		prPost := httptest.NewRecorder()
		HandlePricingPOST(app, prPost, withCookie(httptest.NewRequest(http.MethodPost, "/api/pricing", bytes.NewBufferString(`{"clientMarketingRateInr":0.95,"clientOtherRateInr":0.3}`)), devTok))
		if prPost.Code != http.StatusOK || !strings.Contains(prPost.Body.String(), `"ok":true`) {
			t.Fatalf("expected 200 POST /api/pricing, got %d %s", prPost.Code, prPost.Body.String())
		}
	}

	// 41. /api/orders (GET + create_order + update_order + mark_order_message_sent)
	{
		ordCreate := httptest.NewRecorder()
		HandleOrdersDashboardPOST(app, ordCreate, withCookie(httptest.NewRequest(http.MethodPost, "/api/orders", bytes.NewBufferString(`{"action":"create_order","orderno":"PG-ORD-701","custname":"Stage7 Order Buyer","custmobile":"9848070701","itemname":"Acrylic Podium","qty":"2","orderamt":"8500"}`)), staffTok))
		if ordCreate.Code != http.StatusOK || !strings.Contains(ordCreate.Body.String(), `"PG-ORD-701"`) {
			t.Fatalf("expected 200 create_order, got %d %s", ordCreate.Code, ordCreate.Body.String())
		}
		var ordResp struct {
			Ok    bool `json:"ok"`
			Order struct {
				ID string `json:"id"`
			} `json:"order"`
		}
		_ = json.Unmarshal(ordCreate.Body.Bytes(), &ordResp)

		ordUpd := httptest.NewRecorder()
		HandleOrdersDashboardPOST(app, ordUpd, withCookie(httptest.NewRequest(http.MethodPost, "/api/orders", bytes.NewBufferString(`{"action":"update_order","orderId":"`+ordResp.Order.ID+`","orderstatus":"new"}`)), staffTok))
		if ordUpd.Code != http.StatusOK || !strings.Contains(ordUpd.Body.String(), `"ok":true`) {
			t.Fatalf("expected 200 update_order, got %d %s", ordUpd.Code, ordUpd.Body.String())
		}

		ordMark := httptest.NewRecorder()
		HandleOrdersDashboardPOST(app, ordMark, withCookie(httptest.NewRequest(http.MethodPost, "/api/orders", bytes.NewBufferString(`{"action":"mark_order_message_sent","orderId":"`+ordResp.Order.ID+`","currentOrderStatus":"pending"}`)), staffTok))
		if ordMark.Code != http.StatusOK || !strings.Contains(ordMark.Body.String(), `"msgstatus":"sent"`) {
			t.Fatalf("expected 200 mark_order_message_sent, got %d %s", ordMark.Code, ordMark.Body.String())
		}

		ordGet := httptest.NewRecorder()
		HandleOrdersDashboardGET(app, ordGet, withCookie(httptest.NewRequest(http.MethodGet, "/api/orders?q=PG-ORD-701", nil), staffTok))
		if ordGet.Code != http.StatusOK || !strings.Contains(ordGet.Body.String(), `"PG-ORD-701"`) {
			t.Fatalf("expected 200 GET /api/orders, got %d %s", ordGet.Code, ordGet.Body.String())
		}
	}

	// 42. /api/templates (GET + save_draft + delete_template)
	{
		tplSave := httptest.NewRecorder()
		HandleTemplatesPOST(app, tplSave, withCookie(httptest.NewRequest(http.MethodPost, "/api/templates", bytes.NewBufferString(`{"action":"save_draft","name":"pg_stage7_test_tpl","language":"en","category":"UTILITY","headerType":"NONE","bodyText":"Hello {{1}}, order update ready.","variablesSchema":[{"index":1,"label":"Name","sourceField":"customer.firstName","sampleValue":"Ravi"}]}`)), devTok))
		if tplSave.Code != http.StatusOK || !strings.Contains(tplSave.Body.String(), `"templateId"`) {
			t.Fatalf("expected 200 save_draft template, got %d %s", tplSave.Code, tplSave.Body.String())
		}
		var tplResp struct {
			Ok         bool   `json:"ok"`
			TemplateID string `json:"templateId"`
		}
		_ = json.Unmarshal(tplSave.Body.Bytes(), &tplResp)

		tplGet := httptest.NewRecorder()
		HandleTemplatesGET(app, tplGet, withCookie(httptest.NewRequest(http.MethodGet, "/api/templates", nil), staffTok))
		if tplGet.Code != http.StatusOK || !strings.Contains(tplGet.Body.String(), `"pg_stage7_test_tpl"`) {
			t.Fatalf("expected 200 GET /api/templates, got %d %s", tplGet.Code, tplGet.Body.String())
		}

		tplDel := httptest.NewRecorder()
		HandleTemplatesPOST(app, tplDel, withCookie(httptest.NewRequest(http.MethodPost, "/api/templates", bytes.NewBufferString(`{"action":"delete_template","templateId":"`+tplResp.TemplateID+`"}`)), devTok))
		if tplDel.Code != http.StatusOK {
			t.Fatalf("expected 200 delete_template, got %d %s", tplDel.Code, tplDel.Body.String())
		}
	}

	// 43. /api/marketing (GET + update_queue_settings POST)
	{
		mkGet := httptest.NewRecorder()
		HandleMarketingGET(app, mkGet, withCookie(httptest.NewRequest(http.MethodGet, "/api/marketing", nil), staffTok))
		if mkGet.Code != http.StatusOK || !strings.Contains(mkGet.Body.String(), `"broadcasts"` ) || !strings.Contains(mkGet.Body.String(), `"lists"` ) {
			t.Fatalf("expected 200 GET /api/marketing, got %d %s", mkGet.Code, mkGet.Body.String())
		}

		mkPost := httptest.NewRecorder()
		HandleMarketingPOST(app, mkPost, withCookie(httptest.NewRequest(http.MethodPost, "/api/marketing", bytes.NewBufferString(`{"action":"update_queue_settings","defaultPacingMode":"BALANCED","delaySeconds":4,"batchSize":25,"batchPauseSeconds":20}`)), devTok))
		if mkPost.Code != http.StatusOK || !strings.Contains(mkPost.Body.String(), `"ok":true`) {
			t.Fatalf("expected 200 POST /api/marketing update_queue_settings, got %d %s", mkPost.Code, mkPost.Body.String())
		}
	}

	// 44. /api/tasks (POST create -> GET list -> PATCH status -> DELETE)
	{
		tPost := httptest.NewRecorder()
		HandleTasksPOST(app, tPost, withCookie(httptest.NewRequest(http.MethodPost, "/api/tasks", bytes.NewBufferString(`{"title":"Follow up PG Stage 8A","customerName":"Arjun Client","customerPhone":"9848088001","dueText":"tomorrow 4pm","priority":"HIGH"}`)), staffTok))
		if tPost.Code != http.StatusOK || !strings.Contains(tPost.Body.String(), `"Follow up PG Stage 8A"`) {
			t.Fatalf("expected 200 POST /api/tasks, got %d %s", tPost.Code, tPost.Body.String())
		}
		var tResp struct {
			Ok   bool `json:"ok"`
			Task struct {
				ID string `json:"id"`
			} `json:"task"`
		}
		_ = json.Unmarshal(tPost.Body.Bytes(), &tResp)

		tGet := httptest.NewRecorder()
		HandleTasksGET(app, tGet, withCookie(httptest.NewRequest(http.MethodGet, "/api/tasks?includeStaff=1", nil), staffTok))
		if tGet.Code != http.StatusOK || !strings.Contains(tGet.Body.String(), tResp.Task.ID) || !strings.Contains(tGet.Body.String(), `"staffList"`) {
			t.Fatalf("expected 200 GET /api/tasks with task & staffList, got %d %s", tGet.Code, tGet.Body.String())
		}

		tPatch := httptest.NewRecorder()
		HandleTasksPATCH(app, tPatch, withCookie(httptest.NewRequest(http.MethodPatch, "/api/tasks", bytes.NewBufferString(`{"id":"`+tResp.Task.ID+`","status":"DONE"}`)), staffTok))
		if tPatch.Code != http.StatusOK || !strings.Contains(tPatch.Body.String(), `"status":"DONE"`) {
			t.Fatalf("expected 200 PATCH /api/tasks DONE, got %d %s", tPatch.Code, tPatch.Body.String())
		}

		tDel := httptest.NewRecorder()
		HandleTasksDELETE(app, tDel, withCookie(httptest.NewRequest(http.MethodDelete, "/api/tasks?id="+tResp.Task.ID, nil), staffTok))
		if tDel.Code != http.StatusOK {
			t.Fatalf("expected 200 DELETE /api/tasks, got %d %s", tDel.Code, tDel.Body.String())
		}
	}

	// 45. /api/ai-training (GET + upsert_example + upsert_rule + cleanup)
	{
		aitEx := httptest.NewRecorder()
		HandleAiTrainingPOST(app, aitEx, withCookie(httptest.NewRequest(http.MethodPost, "/api/ai-training", bytes.NewBufferString(`{"action":"upsert_example","title":"Stage8A Podium Q","customerQuestion":"Can you make custom podium?","idealAnswer":"Yes, we make custom podiums in Hyderabad."}`)), devTok))
		if aitEx.Code != http.StatusOK || !strings.Contains(aitEx.Body.String(), `"Stage8A Podium Q"`) {
			t.Fatalf("expected 200 upsert_example, got %d %s", aitEx.Code, aitEx.Body.String())
		}
		var exResp struct {
			Example struct {
				ID string `json:"id"`
			} `json:"example"`
		}
		_ = json.Unmarshal(aitEx.Body.Bytes(), &exResp)

		aitRule := httptest.NewRecorder()
		HandleAiTrainingPOST(app, aitRule, withCookie(httptest.NewRequest(http.MethodPost, "/api/ai-training", bytes.NewBufferString(`{"action":"upsert_rule","title":"Stage8A Rule","ruleText":"Always ask for city and quantity."}`)), devTok))
		if aitRule.Code != http.StatusOK || !strings.Contains(aitRule.Body.String(), `"Stage8A Rule"`) {
			t.Fatalf("expected 200 upsert_rule, got %d %s", aitRule.Code, aitRule.Body.String())
		}
		var rlResp struct {
			Rule struct {
				ID string `json:"id"`
			} `json:"rule"`
		}
		_ = json.Unmarshal(aitRule.Body.Bytes(), &rlResp)

		aitGet := httptest.NewRecorder()
		HandleAiTrainingGET(app, aitGet, withCookie(httptest.NewRequest(http.MethodGet, "/api/ai-training", nil), staffTok))
		if aitGet.Code != http.StatusOK || !strings.Contains(aitGet.Body.String(), `"Stage8A Podium Q"`) {
			t.Fatalf("expected 200 GET /api/ai-training, got %d %s", aitGet.Code, aitGet.Body.String())
		}

		_ = func() int {
			d1 := httptest.NewRecorder()
			HandleAiTrainingPOST(app, d1, withCookie(httptest.NewRequest(http.MethodPost, "/api/ai-training", bytes.NewBufferString(`{"action":"delete_example","id":"`+exResp.Example.ID+`"}`)), devTok))
			d2 := httptest.NewRecorder()
			HandleAiTrainingPOST(app, d2, withCookie(httptest.NewRequest(http.MethodPost, "/api/ai-training", bytes.NewBufferString(`{"action":"delete_rule","id":"`+rlResp.Rule.ID+`"}`)), devTok))
			return d1.Code + d2.Code
		}()
	}

	// 46. /api/internal/website-enquiry (GET health + POST enquiry) & 47. /api/enquiries (GET + claim + draft_ai_reply)
	{
		app.Cfg.EcosystemBridgeKey = "s48_bridge_key"
		weGet := httptest.NewRecorder()
		weGetReq := httptest.NewRequest(http.MethodGet, "/api/internal/website-enquiry", nil)
		weGetReq.Header.Set("x-cc-bridge-key", "s48_bridge_key")
		HandleWebsiteEnquiryGET(app, weGet, weGetReq)
		if weGet.Code != http.StatusOK || !strings.Contains(weGet.Body.String(), `"health"`) {
			t.Fatalf("expected 200 GET /api/internal/website-enquiry, got %d %s", weGet.Code, weGet.Body.String())
		}

		wePostReq := httptest.NewRequest(http.MethodPost, "/api/internal/website-enquiry", bytes.NewBufferString(`{"enquiryId":"s48_we_1","brand":"CLASSIC_CONCEPTS","customerName":"Meera Form","customerPhone":"9618443558","productName":"Acrylic Podium","message":"Need 2 podiums for conference"}`))
		wePostReq.Header.Set("x-cc-bridge-key", "s48_bridge_key")
		wePost := httptest.NewRecorder()
		HandleWebsiteEnquiryPOST(app, wePost, wePostReq)
		if wePost.Code != http.StatusOK || !strings.Contains(wePost.Body.String(), `"conversationId":"conv_`) {
			t.Fatalf("expected 200 POST /api/internal/website-enquiry, got %d %s", wePost.Code, wePost.Body.String())
		}

		enqGet := httptest.NewRecorder()
		HandleEnquiriesGET(app, enqGet, withCookie(httptest.NewRequest(http.MethodGet, "/api/enquiries", nil), staffTok))
		if enqGet.Code != http.StatusOK || !strings.Contains(enqGet.Body.String(), `"Meera Form"`) || !strings.Contains(enqGet.Body.String(), `"stats"`) {
			t.Fatalf("expected 200 GET /api/enquiries, got %d %s", enqGet.Code, enqGet.Body.String())
		}

		enqClaim := httptest.NewRecorder()
		HandleEnquiriesPOST(app, enqClaim, withCookie(httptest.NewRequest(http.MethodPost, "/api/enquiries", bytes.NewBufferString(`{"action":"claim","id":"cc_s48_we_1"}`)), staffTok))
		if enqClaim.Code != http.StatusOK || !strings.Contains(enqClaim.Body.String(), `"claimedByName"`) {
			t.Fatalf("expected 200 POST /api/enquiries claim, got %d %s", enqClaim.Code, enqClaim.Body.String())
		}
	}

	// 48. /api/leads/forward (POST manual forward to staff)
	{
		var s48StaffID string
		_ = pool.QueryRow(ctx, `SELECT id FROM core_auth.users WHERE status = 'ACTIVE' AND role != 'DEV' AND role != 'CLIENT' LIMIT 1`).Scan(&s48StaffID)
		fwdReq := withCookie(httptest.NewRequest(http.MethodPost, "/api/leads/forward", bytes.NewBufferString(`{"customerName":"Vikram Lead","customerPhone":"9848088003","body":"Need 10 trophy awards","targetStaffId":"`+s48StaffID+`"}`)), devTok)
		fwdRec := httptest.NewRecorder()
		HandleLeadsForwardPOST(app, fwdRec, fwdReq)
		if fwdRec.Code != http.StatusOK || !strings.Contains(fwdRec.Body.String(), `"assignedStaffName"`) {
			t.Fatalf("expected 200 POST /api/leads/forward, got %d %s", fwdRec.Code, fwdRec.Body.String())
		}
	}

	// 49. /api/dev/issues-identifier (STAFF 403, DEV GET + auto_fix POST)
	{
		issStaff := httptest.NewRecorder()
		HandleDevIssuesIdentifierGET(app, issStaff, withCookie(httptest.NewRequest(http.MethodGet, "/api/dev/issues-identifier", nil), staffTok))
		if issStaff.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for STAFF on /api/dev/issues-identifier, got %d", issStaff.Code)
		}

		issDev := httptest.NewRecorder()
		HandleDevIssuesIdentifierGET(app, issDev, withCookie(httptest.NewRequest(http.MethodGet, "/api/dev/issues-identifier", nil), devTok))
		if issDev.Code != http.StatusOK || !strings.Contains(issDev.Body.String(), `"healthScore"`) || !strings.Contains(issDev.Body.String(), `"siteSummaries"`) {
			t.Fatalf("expected 200 GET /api/dev/issues-identifier, got %d %s", issDev.Code, issDev.Body.String())
		}

		issFix := httptest.NewRecorder()
		HandleDevIssuesIdentifierPOST(app, issFix, withCookie(httptest.NewRequest(http.MethodPost, "/api/dev/issues-identifier", bytes.NewBufferString(`{"action":"auto_fix","fixType":"REFRESH_CATALOG_CACHE"}`)), devTok))
		if issFix.Code != http.StatusOK || !strings.Contains(issFix.Body.String(), `"ok":true`) {
			t.Fatalf("expected 200 POST /api/dev/issues-identifier auto_fix, got %d %s", issFix.Code, issFix.Body.String())
		}
	}

	// 50. /api/conversations (POST inbound create_or_send -> GET list + audience filter -> POST bulk_assign -> bulk_resolve)
	// 51. /api/conversations/[id] (GET detail, mode=older, mode=drawer, reopen, claim_assignment, pin/unpin, mark_unread/read, add_internal_note, update_customer_profile, add_order, save_order_tracking, send_message, smart_resolve)
	{
		cCreate := httptest.NewRecorder()
		HandleConversationsPOST(app, cCreate, withCookie(httptest.NewRequest(http.MethodPost, "/api/conversations", bytes.NewBufferString(`{"customerPhone":"9848088010","customerName":"S48 Conv Client","messageText":"Hi, need 2 acrylic podiums"}`)), staffTok))
		if cCreate.Code != http.StatusOK || !strings.Contains(cCreate.Body.String(), `"conversationId":"conv_`) {
			t.Fatalf("expected 200 POST /api/conversations create_or_send, got %d %s", cCreate.Code, cCreate.Body.String())
		}
		var createResp struct {
			ConversationID string `json:"conversationId"`
		}
		_ = json.Unmarshal(cCreate.Body.Bytes(), &createResp)
		convID := createResp.ConversationID

		cList := httptest.NewRecorder()
		HandleConversationsGET(app, cList, withCookie(httptest.NewRequest(http.MethodGet, "/api/conversations?audience=customers", nil), staffTok))
		if cList.Code != http.StatusOK || !strings.Contains(cList.Body.String(), convID) {
			t.Fatalf("expected 200 GET /api/conversations containing %s, got %d %s", convID, cList.Code, cList.Body.String())
		}

		// Detail GET
		dGet := httptest.NewRecorder()
		HandleConversationDetailGET(app, dGet, withCookie(httptest.NewRequest(http.MethodGet, "/api/conversations/"+convID, nil), staffTok), convID)
		if dGet.Code != http.StatusOK || !strings.Contains(dGet.Body.String(), `"S48 Conv Client"`) || !strings.Contains(dGet.Body.String(), `"verifiedLocation"`) {
			t.Fatalf("expected 200 GET detail, got %d %s", dGet.Code, dGet.Body.String())
		}

		dDrawer := httptest.NewRecorder()
		HandleConversationDetailGET(app, dDrawer, withCookie(httptest.NewRequest(http.MethodGet, "/api/conversations/"+convID+"?mode=drawer", nil), staffTok), convID)
		if dDrawer.Code != http.StatusOK || !strings.Contains(dDrawer.Body.String(), `"drawerHydrated":true`) {
			t.Fatalf("expected 200 GET mode=drawer, got %d %s", dDrawer.Code, dDrawer.Body.String())
		}

		dOlder := httptest.NewRecorder()
		HandleConversationDetailGET(app, dOlder, withCookie(httptest.NewRequest(http.MethodGet, "/api/conversations/"+convID+"?mode=older&before=2099-01-01T00:00:00Z", nil), staffTok), convID)
		if dOlder.Code != http.StatusOK || !strings.Contains(dOlder.Body.String(), `"Hi, need 2 acrylic podiums"`) {
			t.Fatalf("expected 200 GET mode=older, got %d %s", dOlder.Code, dOlder.Body.String())
		}

		// Claim, pin, unread/read, internal note, profile update, add order, save tracking, send outbound message, resolve, reopen
		for _, payload := range []string{
			`{"action":"claim_assignment"}`,
			`{"action":"pin_chat"}`,
			`{"action":"mark_unread"}`,
			`{"action":"mark_read"}`,
			`{"action":"add_internal_note","noteText":"Customer wants quote by 5pm @ACRIO"}`,
			`{"action":"update_customer_profile","city":"Hyderabad","notes":"VIP Stage 8B"}`,
			`{"action":"add_order","orderNumber":"CC-S48-8801","itemsSummary":"Acrylic Podium x2","quantity":2,"totalAmountInr":42000}`,
			`{"action":"save_order_tracking","orderId":"CC-S48-8801","providerCode":"DELHIVERY","awbNumber":"AWB8801"}`,
			`{"action":"send_message","text":"Thank you, we will share quotation today.","forceSandbox":true}`,
			`{"action":"polish_message","text":"pls share ur qty"}`,
			`{"action":"simulate_customer_read"}`,
			`{"action":"unpin_chat"}`,
			`{"action":"smart_resolve","resolutionSummary":"Quoted and closed in Stage 8B"}`,
			`{"action":"reopen"}`,
		} {
			pRec := httptest.NewRecorder()
			HandleConversationDetailPOST(app, pRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/conversations/"+convID, bytes.NewBufferString(payload)), staffTok), convID)
			if pRec.Code != http.StatusOK || !strings.Contains(pRec.Body.String(), `"ok":true`) {
				t.Fatalf("detail POST %s failed: %d %s", payload, pRec.Code, pRec.Body.String())
			}
			if payload == `{"action":"pin_chat"}` {
				devListRec := httptest.NewRecorder()
				HandleConversationsGET(app, devListRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/conversations?audience=customers", nil), devTok))
				var devListParsed struct {
					Conversations []struct {
						ID       string  `json:"id"`
						PinnedAt *string `json:"pinnedAt"`
					} `json:"conversations"`
				}
				_ = json.Unmarshal(devListRec.Body.Bytes(), &devListParsed)
				for _, item := range devListParsed.Conversations {
					if item.ID == convID && item.PinnedAt != nil {
						t.Fatalf("expected staff pin_chat not to pin chat for dev user, got %v", *item.PinnedAt)
					}
				}
			}
			if payload == `{"action":"mark_unread"}` {
				presRec := httptest.NewRecorder()
				HandleConversationDetailGET(app, presRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/conversations/"+convID+"?preserveUnread=1", nil), staffTok), convID)
				if presRec.Code != http.StatusOK {
					t.Fatalf("expected 200 preserveUnread=1, got %d", presRec.Code)
				}
				// Verify dev opening this chat does NOT clear unread for staff user
				devOpenRec := httptest.NewRecorder()
				HandleConversationDetailGET(app, devOpenRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/conversations/"+convID, nil), devTok), convID)
				if devOpenRec.Code != http.StatusOK {
					t.Fatalf("expected 200 GET detail for devTok, got %d", devOpenRec.Code)
				}
				staffListRec := httptest.NewRecorder()
				HandleConversationsGET(app, staffListRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/conversations?audience=customers", nil), staffTok))
				var staffListParsed struct {
					Conversations []struct {
						ID          string `json:"id"`
						UnreadCount int64  `json:"unreadCount"`
					} `json:"conversations"`
				}
				_ = json.Unmarshal(staffListRec.Body.Bytes(), &staffListParsed)
				var staffUnread int64
				for _, item := range staffListParsed.Conversations {
					if item.ID == convID {
						staffUnread = item.UnreadCount
						break
					}
				}
				if staffUnread < 1 {
					t.Fatalf("expected staff unreadCount >= 1 after dev opened chat, got %d", staffUnread)
				}
			}
		}

		// Verify @ACRIO internal note enqueued acrio:staff_note_answer job in PostgreSQL queue_jobs.jobs
		var acrioJobPayload string
		if err := pool.QueryRow(ctx, `
			SELECT payload_json
			FROM queue_jobs.jobs
			WHERE queue_name = 'acrio:staff_note_answer' AND status = 'PENDING' AND payload_json LIKE $1
			ORDER BY created_at DESC
			LIMIT 1
		`, "%"+convID+"%").Scan(&acrioJobPayload); err != nil {
			t.Fatalf("expected @ACRIO note to enqueue acrio:staff_note_answer job: %v", err)
		}
		if !strings.Contains(acrioJobPayload, `"question":"Customer wants quote by 5pm"`) {
			t.Fatalf("unexpected @ACRIO job payload: %s", acrioJobPayload)
		}

		// Bulk assign to ACRIO & bulk resolve
		bAsg := httptest.NewRecorder()
		HandleConversationsPOST(app, bAsg, withCookie(httptest.NewRequest(http.MethodPost, "/api/conversations", bytes.NewBufferString(`{"action":"bulk_assign","conversationIds":["`+convID+`"],"staffId":"ACRIO"}`)), staffTok))
		if bAsg.Code != http.StatusOK || !strings.Contains(bAsg.Body.String(), `"ok":true`) {
			t.Fatalf("expected 200 bulk_assign, got %d %s", bAsg.Code, bAsg.Body.String())
		}

		bRes := httptest.NewRecorder()
		HandleConversationsPOST(app, bRes, withCookie(httptest.NewRequest(http.MethodPost, "/api/conversations", bytes.NewBufferString(`{"action":"bulk_resolve","conversationIds":["`+convID+`"]}`)), staffTok))
		if bRes.Code != http.StatusOK || !strings.Contains(bRes.Body.String(), `"ok":true`) {
			t.Fatalf("expected 200 bulk_resolve, got %d %s", bRes.Code, bRes.Body.String())
		}
	}

	// 28. Round 4: Tracking singleflight coalescing & cooldown on unreachable bridge
	{
		var bridgeCalls int64
		slowSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			atomic.AddInt64(&bridgeCalls, 1)
			time.Sleep(150 * time.Millisecond)
			w.WriteHeader(http.StatusNotFound)
		}))
		defer slowSrv.Close()

		oldCC := app.Cfg.ClassicConceptsInternalURL
		oldCE := app.Cfg.ClassicEdgeInternalURL
		app.Cfg.ClassicConceptsInternalURL = slowSrv.URL
		app.Cfg.ClassicEdgeInternalURL = ""
		invalidateTrackingMissCache()
		defer func() {
			app.Cfg.ClassicConceptsInternalURL = oldCC
			app.Cfg.ClassicEdgeInternalURL = oldCE
			invalidateTrackingMissCache()
		}()

		const missN = 8
		var wg sync.WaitGroup
		wg.Add(missN)
		for i := 0; i < missN; i++ {
			go func() {
				defer wg.Done()
				rec := httptest.NewRecorder()
				HandleTrackingLookupGET(app, rec, httptest.NewRequest(http.MethodGet, "/api/tracking/lookup?order=COALESCE-MISS-999", nil))
				if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"found":false`) {
					t.Errorf("expected 200 NOT_FOUND during singleflight miss, got %d %s", rec.Code, rec.Body.String())
				}
			}()
		}
		wg.Wait()
		if got := atomic.LoadInt64(&bridgeCalls); got != 1 {
			t.Fatalf("expected 8 concurrent cold tracking misses to coalesce to 1 bridge call, got %d", got)
		}
	}

	// 29. Phase 1 SSR Go Endpoints: /api/inbox/bootstrap, /api/orders?limit=50, /api/teams syncInfo, /api/justdial
	{
		ibRec := httptest.NewRecorder()
		HandleInboxBootstrapGET(app, ibRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/inbox/bootstrap", nil), staffTok))
		if ibRec.Code != http.StatusOK || !strings.Contains(ibRec.Body.String(), `"ok":true`) {
			t.Fatalf("inbox bootstrap expected 200 ok, got %d %s", ibRec.Code, ibRec.Body.String())
		}
		var ibOut map[string]any
		if err := json.Unmarshal(ibRec.Body.Bytes(), &ibOut); err != nil {
			t.Fatalf("failed to parse inbox bootstrap JSON: %v", err)
		}
		for _, k := range []string{"currentUserId", "threads", "teams", "staffList", "templates", "quickReplies", "initialAudienceTab"} {
			if _, ok := ibOut[k]; !ok {
				t.Fatalf("inbox bootstrap missing required key %q", k)
			}
		}

		// Denied for unauthenticated requests (401 authRequired)
		unauthIb := httptest.NewRecorder()
		HandleInboxBootstrapGET(app, unauthIb, httptest.NewRequest(http.MethodGet, "/api/inbox/bootstrap", nil))
		if unauthIb.Code != http.StatusUnauthorized {
			t.Fatalf("expected 401 on unauthenticated inbox bootstrap, got %d", unauthIb.Code)
		}

		// /api/orders?limit=50 keeps stageCounts and returns valid payload
		ordRec := httptest.NewRecorder()
		HandleOrdersDashboardGET(app, ordRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/orders?limit=50", nil), staffTok))
		if ordRec.Code != http.StatusOK || !strings.Contains(ordRec.Body.String(), `"stageCounts"`) {
			t.Fatalf("orders ?limit=50 expected 200 with stageCounts, got %d %s", ordRec.Code, ordRec.Body.String())
		}

		// /api/teams includes syncInfo for TeamsDataBoundary
		tmRec := httptest.NewRecorder()
		HandleTeamsGET(app, tmRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/teams", nil), devTok))
		if tmRec.Code != http.StatusOK || !strings.Contains(tmRec.Body.String(), `"syncInfo"`) {
			t.Fatalf("teams GET expected 200 with syncInfo, got %d %s", tmRec.Code, tmRec.Body.String())
		}

		// /api/justdial includes leads, stats, staffList, integration
		jdRec := httptest.NewRecorder()
		HandleJustdialDashboardGET(app, jdRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/justdial?limit=300", nil), staffTok))
		if jdRec.Code != http.StatusOK || !strings.Contains(jdRec.Body.String(), `"staffList"`) || !strings.Contains(jdRec.Body.String(), `"integration"`) {
			t.Fatalf("justdial GET expected 200 with staffList and integration, got %d %s", jdRec.Code, jdRec.Body.String())
		}
	}

	// 30. Round 5 Inbox Ops, Pending Action Notes, Attach Doc, Email Clear, Teams SMTP Flag
	{
		// canManageSmtp is false for STAFF, true for DEV
		tmStaffRec := httptest.NewRecorder()
		HandleTeamsGET(app, tmStaffRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/teams", nil), staffTok))
		if tmStaffRec.Code != http.StatusOK || !strings.Contains(tmStaffRec.Body.String(), `"canManageSmtp":false`) {
			t.Fatalf("expected canManageSmtp=false for staff, got %d %s", tmStaffRec.Code, tmStaffRec.Body.String())
		}
		tmDevRec := httptest.NewRecorder()
		HandleTeamsGET(app, tmDevRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/teams", nil), devTok))
		if tmDevRec.Code != http.StatusOK || !strings.Contains(tmDevRec.Body.String(), `"canManageSmtp":true`) {
			t.Fatalf("expected canManageSmtp=true for dev, got %d %s", tmDevRec.Code, tmDevRec.Body.String())
		}

		// Seed a conversation + customer + company document + pendingAction internal note
		prevSandbox := app.Cfg.WhatsAppForceSandbox
		app.Cfg.WhatsAppForceSandbox = true
		defer func() { app.Cfg.WhatsAppForceSandbox = prevSandbox }()

		var custID string
		_ = pool.QueryRow(ctx, `SELECT id FROM crm_orders.customers WHERE phone = '+919618443558' LIMIT 1`).Scan(&custID)
		nowISO := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
		if custID == "" {
			custID = "cust_s50_pg"
			_, _ = pool.Exec(ctx, `
				INSERT INTO crm_orders.customers (id, name, phone, email, created_at, updated_at)
				VALUES ($1, 'S50 Customer', '+919618443558', 'old@example.com', $2, $2)
				ON CONFLICT (id) DO NOTHING
			`, custID, nowISO)
		}
		var convID string
		_ = pool.QueryRow(ctx, `SELECT id FROM conversations.conversations WHERE customer_phone = '+919618443558' LIMIT 1`).Scan(&convID)
		winOpenBlock30 := time.Now().UTC().Add(12 * time.Hour).Format("2006-01-02T15:04:05.000Z")
		if convID == "" {
			convID = "conv_s50_pg"
			_, _ = pool.Exec(ctx, `
				INSERT INTO conversations.conversations (
					id, customer_phone, customer_name, customer_id, status, priority, smart_category,
					last_message_preview, last_message_at, window_expires_at, created_at
				) VALUES ($1, '+919618443558', 'S50 Customer', $2, 'OPEN', 'NORMAL', 'General Enquiry', 'Hi', $3, $4, $3)
				ON CONFLICT (id) DO NOTHING
			`, convID, custID, nowISO, winOpenBlock30)
		}
		_, _ = pool.Exec(ctx, `UPDATE conversations.conversations SET window_expires_at = $1 WHERE id = $2`, winOpenBlock30, convID)
		invalidateConversationDetailCachePG(app, convID)
		noteID := "msg_s50_note"
		docID := "doc_s50_gst"
		_, _ = pool.Exec(ctx, `
			INSERT INTO conversations.company_documents (
				id, slug, title, category, doc_number, media_id, wa_media_id, media_url, media_type, file_name, mime_type, keywords, is_enabled, uploaded_by, created_at, updated_at
			) VALUES ($1, 's50-gst', 'S50 GST Certificate', 'COMPLIANCE', 'GST-50', 'med_s50', 'wa_s50', '/api/media/med_s50', 'DOCUMENT', 'gst.pdf', 'application/pdf', 'gst', 1, 'Dev', $2, $2)
			ON CONFLICT (id) DO NOTHING
		`, docID, nowISO)
		noteMeta := `{"missingCompanyDoc":{"requestedSlug":"s50-gst","status":"MISSING"},"pendingAction":{"actionType":"SEND_DOCUMENT","status":"PENDING_CONFIRMATION"}}`
		_, _ = pool.Exec(ctx, `
			INSERT INTO conversations.messages (
				id, conversation_id, direction, sender_type, sender_name, message_type, billing_category, body, metadata_json, delivery_status, created_at
			) VALUES ($1, $2, 'INTERNAL', 'ACRIO', 'ACRIO', 'INTERNAL_NOTE', 'INTERNAL', 'Please attach GST certificate', $3, 'SAVED', $4)
			ON CONFLICT (id) DO NOTHING
		`, noteID, convID, noteMeta, nowISO)

		// attach_company_doc_to_acrio_note populates nested pendingAction.attachment and resolves missingCompanyDoc
		attRec := httptest.NewRecorder()
		HandleConversationDetailPOST(app, attRec, withCookie(httptest.NewRequest(http.MethodPatch, "/api/conversations/"+convID, bytes.NewBufferString(`{"action":"attach_company_doc_to_acrio_note","noteMessageId":"`+noteID+`","companyDocId":"`+docID+`"}`)), staffTok), convID)
		if attRec.Code != http.StatusOK || !strings.Contains(attRec.Body.String(), `"pendingAction"`) {
			t.Fatalf("attach_company_doc_to_acrio_note expected 200 + pendingAction, got %d %s", attRec.Code, attRec.Body.String())
		}
		var storedMeta string
		_ = pool.QueryRow(ctx, `SELECT metadata_json FROM conversations.messages WHERE id = $1`, noteID).Scan(&storedMeta)
		if !strings.Contains(storedMeta, `"RESOLVED"`) || !strings.Contains(storedMeta, `"attachment"`) {
			t.Fatalf("expected attached doc and RESOLVED status in note metadata, got %s", storedMeta)
		}

		// confirm_acrio_note_action CONFIRM settles note and returns CONFIRMED actionStatus
		confRec := httptest.NewRecorder()
		HandleConversationDetailPOST(app, confRec, withCookie(httptest.NewRequest(http.MethodPatch, "/api/conversations/"+convID, bytes.NewBufferString(`{"action":"confirm_acrio_note_action","noteMessageId":"`+noteID+`","decision":"CONFIRM"}`)), staffTok), convID)
		if confRec.Code != http.StatusOK || !strings.Contains(confRec.Body.String(), `"actionStatus":"CONFIRMED"`) {
			t.Fatalf("confirm_acrio_note_action CONFIRM expected 200 + actionStatus=CONFIRMED, got %d %s", confRec.Code, confRec.Body.String())
		}

		// update_customer_profile allows clearing email with empty string
		clrRec := httptest.NewRecorder()
		HandleConversationDetailPOST(app, clrRec, withCookie(httptest.NewRequest(http.MethodPatch, "/api/conversations/"+convID, bytes.NewBufferString(`{"action":"update_customer_profile","name":"S50 Customer","email":""}`)), staffTok), convID)
		if clrRec.Code != http.StatusOK {
			t.Fatalf("update_customer_profile clear email expected 200, got %d %s", clrRec.Code, clrRec.Body.String())
		}
		var clearedEmail *string
		_ = pool.QueryRow(ctx, `SELECT email FROM crm_orders.customers WHERE id = $1`, custID).Scan(&clearedEmail)
		if clearedEmail != nil && *clearedEmail != "" {
			t.Fatalf("expected cleared email (NULL or ''), got %q", *clearedEmail)
		}

		// return_to_acrio rejects non-owner STAFF (403), then succeeds for the assigned owner (200) and enqueues acrio:inbound_turn
		_, _ = pool.Exec(ctx, `
			UPDATE conversations.conversations
			SET status = 'ASSIGNED', assigned_staff_id = 'usr_s48_staff', assigned_staff_name = 'Staff S48', assigned_team_name = 'Sales Team'
			WHERE id = $1
		`, convID)
		_, _ = pool.Exec(ctx, `
			INSERT INTO conversations.messages (
				id, conversation_id, direction, sender_type, sender_name, message_type, billing_category, body, delivery_status, created_at
			) VALUES ('msg_s50_reopen_in', $1, 'INBOUND', 'CUSTOMER', 'S50 Customer', 'TEXT', 'FREE_CHAT', 'Need acrylic podium CCP058 quote', 'DELIVERED', $2)
			ON CONFLICT (id) DO NOTHING
		`, convID, time.Now().UTC().Format("2006-01-02T15:04:05.000Z"))
		retForbiddenRec := httptest.NewRecorder()
		HandleConversationDetailPOST(app, retForbiddenRec, withCookie(httptest.NewRequest(http.MethodPatch, "/api/conversations/"+convID, bytes.NewBufferString(`{"action":"return_to_acrio"}`)), staffTok), convID)
		if retForbiddenRec.Code != http.StatusForbidden {
			t.Fatalf("return_to_acrio for non-owner expected 403, got %d %s", retForbiddenRec.Code, retForbiddenRec.Body.String())
		}
		staffUser, _ := app.Sessions.GetSessionUserByToken(ctx, staffTok)
		if staffUser == nil || staffUser.ID == "" {
			t.Fatalf("expected valid staff session user for return_to_acrio test")
		}
		_, _ = pool.Exec(ctx, `
			UPDATE conversations.conversations
			SET assigned_staff_id = $1, assigned_staff_name = $2
			WHERE id = $3
		`, staffUser.ID, staffUser.Name, convID)
		retRec := httptest.NewRecorder()
		HandleConversationDetailPOST(app, retRec, withCookie(httptest.NewRequest(http.MethodPatch, "/api/conversations/"+convID, bytes.NewBufferString(`{"action":"return_to_acrio"}`)), staffTok), convID)
		if retRec.Code != http.StatusOK {
			t.Fatalf("return_to_acrio expected 200, got %d %s", retRec.Code, retRec.Body.String())
		}
		var turnQueueName string
		if err := pool.QueryRow(ctx, `
			SELECT queue_name
			FROM queue_jobs.jobs
			WHERE queue_name = 'acrio:inbound_turn' AND status = 'PENDING' AND payload_json LIKE $1
			LIMIT 1
		`, "%"+convID+"%").Scan(&turnQueueName); err != nil || turnQueueName != "acrio:inbound_turn" {
			t.Fatalf("expected return_to_acrio to enqueue acrio:inbound_turn job, err=%v q=%q", err, turnQueueName)
		}

		// Live worker/queue health in dev/issues-identifier + RETRY_FAILED_JOBS & RECOVER_STUCK_JOBS
		staleCreated := time.Now().UTC().Add(-5 * time.Minute).Format(pgQueueISOLayout)
		_, _ = pool.Exec(ctx, `
			INSERT INTO queue_jobs.worker_heartbeats (worker_name, status, last_beat_at, processed_count, info_json)
			VALUES ('queue-worker-test', 'ONLINE', $1, 12, '{}')
			ON CONFLICT (worker_name) DO UPDATE SET last_beat_at = excluded.last_beat_at, processed_count = excluded.processed_count
		`, time.Now().UTC().Format(pgQueueISOLayout))
		_, _ = pool.Exec(ctx, `
			INSERT INTO queue_jobs.jobs (id, queue_name, payload_json, status, attempts, max_attempts, run_after, error_text, created_at)
			VALUES ('job_s50_fail', 'acrio:inbound_turn', '{}', 'FAILED', 2, 3, $1, 'simulated error', $1)
			ON CONFLICT (id) DO UPDATE SET status = 'FAILED', error_text = 'simulated error'
		`, staleCreated)
		_, _ = pool.Exec(ctx, `
			INSERT INTO queue_jobs.jobs (id, queue_name, payload_json, status, attempts, max_attempts, run_after, processed_at, created_at)
			VALUES ('job_s50_stuck', 'acrio:inbound_turn', '{}', 'PROCESSING', 1, 3, $1, $1, $1)
			ON CONFLICT (id) DO UPDATE SET status = 'PROCESSING', processed_at = $1
		`, staleCreated)

		issGetRec := httptest.NewRecorder()
		HandleDevIssuesIdentifierGET(app, issGetRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/dev/issues-identifier", nil), devTok))
		if issGetRec.Code != http.StatusOK || !strings.Contains(issGetRec.Body.String(), `"systemHealth"`) || !strings.Contains(issGetRec.Body.String(), `"job_s50_fail"`) {
			t.Fatalf("expected issues-identifier GET 200 with systemHealth and failed job, got %d %s", issGetRec.Code, issGetRec.Body.String())
		}

		retryRec := httptest.NewRecorder()
		HandleDevIssuesIdentifierPOST(app, retryRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/dev/issues-identifier", bytes.NewBufferString(`{"action":"auto_fix","fixType":"RETRY_FAILED_JOBS"}`)), devTok))
		if retryRec.Code != http.StatusOK || !strings.Contains(retryRec.Body.String(), `"ok":true`) {
			t.Fatalf("RETRY_FAILED_JOBS expected 200, got %d %s", retryRec.Code, retryRec.Body.String())
		}
		var failStatusAfter string
		_ = pool.QueryRow(ctx, `SELECT status FROM queue_jobs.jobs WHERE id = 'job_s50_fail'`).Scan(&failStatusAfter)
		if failStatusAfter != "PENDING" {
			t.Fatalf("expected job_s50_fail to reset to PENDING, got %q", failStatusAfter)
		}

		recoverRec := httptest.NewRecorder()
		HandleDevIssuesIdentifierPOST(app, recoverRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/dev/issues-identifier", bytes.NewBufferString(`{"action":"auto_fix","fixType":"RECOVER_STUCK_JOBS"}`)), devTok))
		if recoverRec.Code != http.StatusOK || !strings.Contains(recoverRec.Body.String(), `"ok":true`) {
			t.Fatalf("RECOVER_STUCK_JOBS expected 200, got %d %s", recoverRec.Code, recoverRec.Body.String())
		}
		var stuckStatusAfter string
		_ = pool.QueryRow(ctx, `SELECT status FROM queue_jobs.jobs WHERE id = 'job_s50_stuck'`).Scan(&stuckStatusAfter)
		if stuckStatusAfter != "PENDING" {
			t.Fatalf("expected job_s50_stuck to reset to PENDING, got %q", stuckStatusAfter)
		}

		// CTWA Ad-to-Product mapping CRUD in /api/ai-training
		upMapRec := httptest.NewRecorder()
		HandleAiTrainingPOST(app, upMapRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/ai-training", bytes.NewBufferString(`{"action":"upsert_ad_mapping","adSourceId":"120299887766","adHeadline":"Acrylic Podium Ad","productSlug":"acrylic-podium-ccp058","productSku":"CCP058","productName":"Acrylic Podium CCP058","customPitch":"10 year warranty"}`)), devTok))
		if upMapRec.Code != http.StatusOK || !strings.Contains(upMapRec.Body.String(), `"120299887766"`) {
			t.Fatalf("upsert_ad_mapping expected 200 with mapped adSourceId, got %d %s", upMapRec.Code, upMapRec.Body.String())
		}
		getTrainRec := httptest.NewRecorder()
		HandleAiTrainingGET(app, getTrainRec, withCookie(httptest.NewRequest(http.MethodGet, "/api/ai-training", nil), staffTok))
		if getTrainRec.Code != http.StatusOK || !strings.Contains(getTrainRec.Body.String(), `"adMappings"`) || !strings.Contains(getTrainRec.Body.String(), `"120299887766"`) {
			t.Fatalf("GET /api/ai-training expected adMappings list, got %d %s", getTrainRec.Code, getTrainRec.Body.String())
		}
		var mapRowID string
		_ = pool.QueryRow(ctx, `SELECT id FROM conversations.ctwa_ad_mappings WHERE ad_source_id = '120299887766' LIMIT 1`).Scan(&mapRowID)
		if mapRowID == "" {
			t.Fatalf("expected ctwa_ad_mappings row in PostgreSQL")
		}
		delMapRec := httptest.NewRecorder()
		HandleAiTrainingPOST(app, delMapRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/ai-training", bytes.NewBufferString(`{"action":"delete_ad_mapping","id":"`+mapRowID+`"}`)), devTok))
		if delMapRec.Code != http.StatusOK {
			t.Fatalf("delete_ad_mapping expected 200, got %d %s", delMapRec.Code, delMapRec.Body.String())
		}
	}

	// 31. Failed Messages Tab, NULL whatsapp_number Session Scan & Sliding Renewal, Enquiries CustomerID
	{
		// Session with NULL whatsapp_number + near-threshold expiry triggers clean scan & sliding renewal
		nullTok := "s50_null_wa_tok_" + strconv.FormatInt(time.Now().UnixNano(), 10)
		shortExp := time.Now().UTC().Add(10 * 24 * time.Hour).Format("2006-01-02T15:04:05.000Z")
		_, err := pool.Exec(ctx, `
			INSERT INTO core_auth.users (id, name, email, password_hash, role, status, whatsapp_number, department, created_at)
			VALUES ('usr_s50_nullwa', 'Null Dept Staff', 'nullwa_s50@ccapl.cc', 'hash', 'STAFF', 'ACTIVE', '+919800112200', NULL, $1)
			ON CONFLICT (id) DO UPDATE SET department = NULL
		`, shortExp)
		if err != nil {
			t.Fatalf("insert nullwa user failed: %v", err)
		}
		_, err = pool.Exec(ctx, `
			INSERT INTO core_auth.sessions (id, token, user_id, expires_at, created_at)
			VALUES ($1, $2, 'usr_s50_nullwa', $3, $3)
		`, "sess_s50_"+strconv.FormatInt(time.Now().UnixNano(), 10), nullTok, shortExp)
		if err != nil {
			t.Fatalf("insert nullwa session failed: %v", err)
		}
		defer func() {
			_, _ = pool.Exec(ctx, `DELETE FROM core_auth.sessions WHERE token = $1`, nullTok)
		}()

		reqWithNullTok := withCookie(httptest.NewRequest(http.MethodGet, "/api/shell-badges", nil), nullTok)
		uNull, uErr, rTok := app.CurrentUserWithStatus(ctx, reqWithNullTok, false)
		if uErr != nil || uNull == nil || uNull.ID != "usr_s50_nullwa" {
			t.Fatalf("expected valid session for NULL whatsapp_number user, got user=%v err=%v", uNull, uErr)
		}
		if rTok != nullTok {
			t.Fatalf("expected sliding renewal for session expiring in 10 days, got renewed=%q", rTok)
		}

		// Failed message list & retry in sandbox mode (+919618443558)
		prevSandbox := app.Cfg.WhatsAppForceSandbox
		app.Cfg.WhatsAppForceSandbox = true
		defer func() { app.Cfg.WhatsAppForceSandbox = prevSandbox }()
		nowISO := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
		winOpen := time.Now().UTC().Add(12 * time.Hour).Format("2006-01-02T15:04:05.000Z")
		var fmCustID string
		_ = pool.QueryRow(ctx, `SELECT id FROM crm_orders.customers WHERE phone = '+919618443558' LIMIT 1`).Scan(&fmCustID)
		if fmCustID == "" {
			fmCustID = "cust_s50_fm"
			_, err = pool.Exec(ctx, `
				INSERT INTO crm_orders.customers (id, name, phone, created_at)
				VALUES ($1, 'Test Retry Customer', '+919618443558', $2)
				ON CONFLICT (id) DO NOTHING
			`, fmCustID, nowISO)
			if err != nil {
				t.Fatalf("insert failed msg customer failed: %v", err)
			}
		}
		var fmConvID string
		_ = pool.QueryRow(ctx, `SELECT id FROM conversations.conversations WHERE customer_phone = '+919618443558' LIMIT 1`).Scan(&fmConvID)
		if fmConvID == "" {
			fmConvID = "conv_s50_fm"
			_, err = pool.Exec(ctx, `
				INSERT INTO conversations.conversations (id, customer_id, customer_phone, customer_name, status, priority, smart_category, last_message_preview, last_message_at, window_expires_at, created_at)
				VALUES ($1, $2, '+919618443558', 'Test Retry Customer', 'OPEN', 'NORMAL', 'General Enquiry', 'Retry test message', $3, $4, $3)
			`, fmConvID, fmCustID, nowISO, winOpen)
			if err != nil {
				t.Fatalf("insert failed msg conversation failed: %v", err)
			}
		} else {
			_, err = pool.Exec(ctx, `
				UPDATE conversations.conversations SET window_expires_at = $1 WHERE id = $2
			`, winOpen, fmConvID)
			if err != nil {
				t.Fatalf("update failed msg conversation window failed: %v", err)
			}
		}
		invalidateConversationDetailCachePG(app, fmConvID)
		failMsgID := "msg_s50_fail_" + strconv.FormatInt(time.Now().UnixNano(), 10)
		_, err = pool.Exec(ctx, `
			INSERT INTO conversations.messages (id, conversation_id, direction, sender_type, sender_name, message_type, billing_category, body, delivery_status, metadata_json, created_at)
			VALUES ($1, $2, 'OUTBOUND', 'STAFF', 'Lalitha', 'TEXT', 'SERVICE', 'Retry test message', 'FAILED', '{"errorCode":"131053","errorMessage":"Media upload failed"}', $3)
		`, failMsgID, fmConvID, nowISO)
		if err != nil {
			t.Fatalf("insert failed msg failed: %v", err)
		}
		defer func() {
			_, _ = pool.Exec(ctx, `DELETE FROM conversations.messages WHERE id = $1`, failMsgID)
		}()

		fmGet := httptest.NewRecorder()
		HandleFailedMessagesGET(app, fmGet, withCookie(httptest.NewRequest(http.MethodGet, "/api/failed-messages?range=30d&reason=ALL", nil), devTok))
		if fmGet.Code != http.StatusOK || !strings.Contains(fmGet.Body.String(), failMsgID) {
			t.Fatalf("GET /api/failed-messages expected 200 with %s, got %d %s", failMsgID, fmGet.Code, fmGet.Body.String())
		}

		fmBulk := httptest.NewRecorder()
		HandleFailedMessagesPOST(app, fmBulk, withCookie(httptest.NewRequest(http.MethodPost, "/api/failed-messages", bytes.NewBufferString(`{"action":"bulk_retry","messageIds":["`+failMsgID+`"],"forceSandbox":true}`)), devTok))
		if fmBulk.Code != http.StatusOK || !strings.Contains(fmBulk.Body.String(), `"succeededCount":1`) {
			t.Fatalf("POST /api/failed-messages bulk_retry expected succeededCount:1, got %d %s", fmBulk.Code, fmBulk.Body.String())
		}
	}

	// 38. Wave 1 P0 hardening checks against PostgreSQL
	{
		// 38a. NODE_ENV=production omits devPreviewCode from POST /api/auth/register even if SMTP fails
		origNodeEnv := app.Cfg.NodeEnv
		app.Cfg.NodeEnv = "production"
		prodEmail := "w1_prod_" + strconv.FormatInt(time.Now().UnixNano(), 10) + "@ccapl.cc"
		regProdReq := httptest.NewRequest(http.MethodPost, "/api/auth/register", bytes.NewBufferString(`{"name":"W1 Prod User","email":"`+prodEmail+`","whatsappNumber":"9876501299","password":"Password123","department":"Sales"}`))
		regProdRec := httptest.NewRecorder()
		HandleAuthRegisterPOST(app, regProdRec, regProdReq)
		app.Cfg.NodeEnv = origNodeEnv
		_, _ = pool.Exec(ctx, `DELETE FROM core_auth.email_verifications WHERE LOWER(email) = $1`, strings.ToLower(prodEmail))
		_, _ = pool.Exec(ctx, `DELETE FROM core_auth.users WHERE LOWER(email) = $1`, strings.ToLower(prodEmail))
		if regProdRec.Code != http.StatusOK || strings.Contains(regProdRec.Body.String(), `"devPreviewCode"`) {
			t.Fatalf("expected production register response without devPreviewCode leak, got %d %s", regProdRec.Code, regProdRec.Body.String())
		}

		// 38b. Unauthenticated / non-DEV GET /api/setup strips Facebook IDs, tokens, and AI key sources when DEV exists
		setupUnauthRec := httptest.NewRecorder()
		HandleSetupGET(app, setupUnauthRec, httptest.NewRequest(http.MethodGet, "/api/setup", nil))
		if setupUnauthRec.Code != http.StatusOK {
			t.Fatalf("expected 200 GET /api/setup, got %d", setupUnauthRec.Code)
		}
		var setupBody struct {
			HasDevAccount  bool           `json:"hasDevAccount"`
			FacebookConfig map[string]any `json:"facebookConfig"`
			AiKeys         map[string]any `json:"aiKeys"`
		}
		_ = json.Unmarshal(setupUnauthRec.Body.Bytes(), &setupBody)
		if setupBody.HasDevAccount {
			if setupBody.FacebookConfig["webhookVerifyToken"] != "" || setupBody.FacebookConfig["businessDisplayPhone"] != "" || setupBody.FacebookConfig["metaAppId"] != "" {
				t.Fatalf("expected redacted facebookConfig fields for unauthenticated caller, got %#v", setupBody.FacebookConfig)
			}
			if setupBody.AiKeys["clientSource"] != "" || setupBody.AiKeys["adminSource"] != "" {
				t.Fatalf("expected redacted aiKeys sources for unauthenticated caller, got %#v", setupBody.AiKeys)
			}
		}

		// 38c. draft_ai_reply accepts nested enquiry object + toneInstruction and returns `draft` key
		draftReq := withCookie(httptest.NewRequest(http.MethodPost, "/api/enquiries", bytes.NewBufferString(`{"action":"draft_ai_reply","toneInstruction":"Friendly concise reply","enquiry":{"brand":"CLASSIC_CONCEPTS","customerName":"S56 Lead","customerPhone":"+919618443558","productName":"Acrylic Podium","message":"Need quote for 2 podiums"}}`)), devTok)
		draftRec := httptest.NewRecorder()
		HandleEnquiriesPOST(app, draftRec, draftReq)
		if draftRec.Code != http.StatusOK || !strings.Contains(draftRec.Body.String(), `"draft":`) || !strings.Contains(draftRec.Body.String(), `"draftEmailReply":`) {
			t.Fatalf("expected draft_ai_reply to return draft + draftEmailReply, got %d %s", draftRec.Code, draftRec.Body.String())
		}

		// 38d. Rotated external orders DB key overrides cfg env var
		var origExtVal string
		hasOrigExt := pool.QueryRow(ctx, `SELECT value_json FROM core_auth.setup_state WHERE key = $1 LIMIT 1`, externalOrdersSetupKey).Scan(&origExtVal) == nil
		rotatedBytes, _ := json.Marshal(map[string]any{"apiKey": "cc_ord_rotated_test_key_56"})
		_, _ = pool.Exec(ctx, `
			INSERT INTO core_auth.setup_state (key, value_json, updated_at)
			VALUES ($1, $2, $3)
			ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = EXCLUDED.updated_at
		`, externalOrdersSetupKey, string(rotatedBytes), time.Now().UTC().Format(time.RFC3339Nano))
		origEnvExt := app.Cfg.ExternalOrdersAPIKey
		app.Cfg.ExternalOrdersAPIKey = "env_should_not_override_rotated"
		resolvedExt := resolveExternalOrdersAPIKeyPG(ctx, app)
		app.Cfg.ExternalOrdersAPIKey = origEnvExt
		if hasOrigExt {
			_, _ = pool.Exec(ctx, `UPDATE core_auth.setup_state SET value_json = $1 WHERE key = $2`, origExtVal, externalOrdersSetupKey)
		} else {
			_, _ = pool.Exec(ctx, `DELETE FROM core_auth.setup_state WHERE key = $1`, externalOrdersSetupKey)
		}
		if resolvedExt != "cc_ord_rotated_test_key_56" {
			t.Fatalf("expected rotated DB key to override env var, got %q", resolvedExt)
		}
	}

	// 39. Wave 4B validation and workflow state guards against PostgreSQL
	{
		devUser, _ := app.Sessions.GetSessionUserByToken(ctx, devTok)
		if devUser != nil {
			badDecRec := httptest.NewRecorder()
			HandleStaffPOST(app, badDecRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/staff", bytes.NewBufferString(`{"targetUserId":"`+devUser.ID+`","decision":"NOPE"}`)), devTok))
			if badDecRec.Code != http.StatusBadRequest {
				t.Fatalf("expected 400 for invalid staff decision, got %d %s", badDecRec.Code, badDecRec.Body.String())
			}

			selfSuspRec := httptest.NewRecorder()
			HandleStaffPOST(app, selfSuspRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/staff", bytes.NewBufferString(`{"targetUserId":"`+devUser.ID+`","decision":"SUSPEND"}`)), devTok))
			if selfSuspRec.Code != http.StatusBadRequest {
				t.Fatalf("expected 400 for self-suspension, got %d %s", selfSuspRec.Code, selfSuspRec.Body.String())
			}

			badRoleRec := httptest.NewRecorder()
			HandleStaffPOST(app, badRoleRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/staff", bytes.NewBufferString(`{"targetUserId":"`+devUser.ID+`","decision":"APPROVE","assignedRole":"GODMODE"}`)), devTok))
			if badRoleRec.Code != http.StatusBadRequest {
				t.Fatalf("expected 400 for invalid assignedRole, got %d %s", badRoleRec.Code, badRoleRec.Body.String())
			}
		}

		draftTplID := "tpl_w4b_draft_" + strconv.FormatInt(time.Now().UnixNano(), 10)
		nowW4B := time.Now().UTC().Format(time.RFC3339Nano)
		_, _ = pool.Exec(ctx, `
			INSERT INTO marketing.templates (id, name, category, language, header_type, body_text, approval_status, created_at, updated_at)
			VALUES ($1, $2, 'UTILITY', 'en', 'NONE', 'Hello {{1}}', 'DRAFT', $3, $3)
		`, draftTplID, draftTplID, nowW4B)
		defer func() {
			_, _ = pool.Exec(ctx, `DELETE FROM marketing.templates WHERE id = $1`, draftTplID)
		}()
		tplRec := httptest.NewRecorder()
		HandleTemplatesPOST(app, tplRec, withCookie(httptest.NewRequest(http.MethodPost, "/api/templates", bytes.NewBufferString(`{"action":"toggle_pause","templateId":"`+draftTplID+`"}`)), devTok))
		if tplRec.Code != http.StatusBadRequest {
			t.Fatalf("expected 400 toggling pause on DRAFT template, got %d %s", tplRec.Code, tplRec.Body.String())
		}
	}
}

func strconvQuote(s string) string {
	b, _ := json.Marshal(s)
	return string(b)
}
