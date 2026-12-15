package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"ccwhatsapp-web/internal/runtime"
)

type sendWhatsAppLocationInput struct {
	Name      string
	Address   string
	Latitude  float64
	Longitude float64
}

type sendWhatsAppCTAButtonInput struct {
	DisplayText string
	URL         string
	HeaderText  string
	FooterText  string
}

type sendWhatsAppCloudMessageInput struct {
	ToPhone        string
	BodyText       string
	MediaType      string // IMAGE | DOCUMENT | VIDEO | AUDIO
	MediaID        string
	MediaURL       string
	FileName       string
	MimeType       string
	ReplyToWaMsgID string
	Location       *sendWhatsAppLocationInput
	CTAButton      *sendWhatsAppCTAButtonInput
	ForceSandbox   bool
}

type sendWhatsAppCloudMessageResult struct {
	Ok                   bool
	WaMessageID          string
	Mode                 string
	DeliveryStatus       string
	Error                string
	MetaErrorCode        int
	UsedDocumentFallback bool
}

func isWhatsAppServiceWindowOpenGo(windowExpiresAt *string, now time.Time) bool {
	if windowExpiresAt == nil || strings.TrimSpace(*windowExpiresAt) == "" {
		return false
	}
	dt, err := parseISOAny(strings.TrimSpace(*windowExpiresAt))
	if err != nil {
		return false
	}
	return dt.After(now)
}

func sendWhatsAppCloudMessagePG(ctx context.Context, a *runtime.App, in sendWhatsAppCloudMessageInput) sendWhatsAppCloudMessageResult {
	fbCfg := a.GetFacebookConfig(ctx)
	useSandbox := in.ForceSandbox ||
		testing.Testing() ||
		os.Getenv("WHATSAPP_FORCE_SANDBOX") == "1" ||
		os.Getenv("WHATSAPP_FORCE_SANDBOX_FOR_TESTS") == "1" ||
		(a != nil && a.Cfg != nil && (a.Cfg.WhatsAppForceSandbox || a.Cfg.NodeEnv == "test"))
	mode := fbCfg.Mode
	if useSandbox || mode == "" {
		mode = "SANDBOX_SIMULATOR"
	}

	normalizedPhone := normalizeWhatsAppPhoneGo(in.ToPhone)
	recipientDigits := digitsOnlyGo(normalizedPhone)
	if recipientDigits == "" {
		recipientDigits = digitsOnlyGo(in.ToPhone)
	}
	if len(recipientDigits) < 10 {
		outMode := "SANDBOX_SIMULATOR"
		if mode == "LIVE_META_CLOUD" {
			outMode = "LIVE_META_CLOUD"
		}
		return sendWhatsAppCloudMessageResult{
			Ok:             false,
			Mode:           outMode,
			DeliveryStatus: "FAILED",
			Error:          "Invalid WhatsApp phone number.",
		}
	}

	phoneNumID := strings.TrimSpace(fbCfg.PhoneNumberID)
	accessToken := strings.TrimSpace(fbCfg.SystemUserAccessToken)

	if mode == "LIVE_META_CLOUD" && phoneNumID != "" && accessToken != "" {
		payload := map[string]any{
			"messaging_product": "whatsapp",
			"recipient_type":    "individual",
			"to":                recipientDigits,
		}
		replyWa := strings.TrimSpace(in.ReplyToWaMsgID)
		if replyWa != "" &&
			!strings.HasPrefix(replyWa, "wamid.sandbox") &&
			!strings.HasPrefix(replyWa, "wamid.sim_") &&
			!strings.HasPrefix(replyWa, "sim_") {
			payload["context"] = map[string]any{
				"message_id": replyWa,
			}
		}

		mt := strings.ToUpper(strings.TrimSpace(in.MediaType))
		usedDocFallback := false
		cleanMediaID := strings.TrimSpace(in.MediaID)
		if strings.HasPrefix(cleanMediaID, "sim_") || strings.HasPrefix(cleanMediaID, "local_") {
			cleanMediaID = ""
		}
		cleanMediaURL := strings.TrimSpace(in.MediaURL)
		lowURL := strings.ToLower(cleanMediaURL)
		hasPublicURL := (strings.HasPrefix(lowURL, "https://") || strings.HasPrefix(lowURL, "http://")) &&
			!strings.Contains(lowURL, "localhost") && !strings.Contains(lowURL, "127.0.0.1")

		switch {
		case in.Location != nil:
			payload["type"] = "location"
			payload["location"] = map[string]any{
				"latitude":  in.Location.Latitude,
				"longitude": in.Location.Longitude,
				"name":      firstNonEmptyStr(strings.TrimSpace(in.Location.Name), "Shared Location"),
				"address":   strings.TrimSpace(in.Location.Address),
			}
		case mt != "" && (cleanMediaID != "" || hasPublicURL):
			if mt == "AUDIO" && !resolveAudioContainerSupportsWhatsAppGo(in.MimeType, in.FileName) {
				mt = "DOCUMENT"
				usedDocFallback = true
			}
			mediaField := strings.ToLower(mt)
			mediaObj := map[string]any{}
			if cleanMediaID != "" {
				mediaObj["id"] = cleanMediaID
			} else if hasPublicURL {
				mediaObj["link"] = cleanMediaURL
			}
			if mt != "AUDIO" && strings.TrimSpace(in.BodyText) != "" {
				capText := strings.TrimSpace(in.BodyText)
				if len(capText) > 1024 {
					capText = capText[:1024]
				}
				mediaObj["caption"] = capText
			}
			if mt == "DOCUMENT" {
				fn := firstNonEmptyStr(strings.TrimSpace(in.FileName), "attachment")
				if len(fn) > 240 {
					fn = fn[:240]
				}
				mediaObj["filename"] = fn
			}
			payload["type"] = mediaField
			payload[mediaField] = mediaObj
		case mt != "":
			return sendWhatsAppCloudMessageResult{
				Ok:             false,
				Mode:           "LIVE_META_CLOUD",
				DeliveryStatus: "FAILED",
				Error:          "Media attachment could not be uploaded to WhatsApp.",
			}
		case in.CTAButton != nil && strings.TrimSpace(in.CTAButton.URL) != "":
			ctaLabel := firstNonEmptyStr(strings.TrimSpace(in.CTAButton.DisplayText), "Track Order")
			if len(ctaLabel) > 20 {
				ctaLabel = ctaLabel[:20]
			}
			interactiveObj := map[string]any{
				"type": "cta_url",
				"body": map[string]any{
					"text": firstNonEmptyStr(strings.TrimSpace(in.BodyText), "Hello"),
				},
				"action": map[string]any{
					"name": "cta_url",
					"parameters": map[string]any{
						"display_text": ctaLabel,
						"url":          strings.TrimSpace(in.CTAButton.URL),
					},
				},
			}
			if hdr := strings.TrimSpace(in.CTAButton.HeaderText); hdr != "" {
				if len(hdr) > 60 {
					hdr = hdr[:60]
				}
				interactiveObj["header"] = map[string]any{
					"type": "text",
					"text": hdr,
				}
			}
			if ftr := strings.TrimSpace(in.CTAButton.FooterText); ftr != "" {
				if len(ftr) > 60 {
					ftr = ftr[:60]
				}
				interactiveObj["footer"] = map[string]any{
					"text": ftr,
				}
			}
			payload["type"] = "interactive"
			payload["interactive"] = interactiveObj
		default:
			payload["type"] = "text"
			payload["text"] = map[string]any{
				"preview_url": true,
				"body":        firstNonEmptyStr(strings.TrimSpace(in.BodyText), "Hello"),
			}
		}

		bodyBytes, _ := json.Marshal(payload)
		graphURL := "https://graph.facebook.com/v21.0/" + url.PathEscape(phoneNumID) + "/messages"
		reqCtx, cancel := context.WithTimeout(ctx, 18*time.Second)
		defer cancel()

		req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, graphURL, bytes.NewReader(bodyBytes))
		if err != nil {
			return sendWhatsAppCloudMessageResult{
				Ok:             false,
				Mode:           "LIVE_META_CLOUD",
				DeliveryStatus: "FAILED",
				Error:          err.Error(),
			}
		}
		req.Header.Set("Authorization", "Bearer "+accessToken)
		req.Header.Set("Content-Type", "application/json")

		client := sharedHTTPClient(18 * time.Second)
		resp, err := client.Do(req)
		if err != nil {
			return sendWhatsAppCloudMessageResult{
				Ok:             false,
				Mode:           "LIVE_META_CLOUD",
				DeliveryStatus: "FAILED",
				Error:          err.Error(),
			}
		}
		respBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 512*1024))
		_ = resp.Body.Close()

		var parsed map[string]any
		_ = json.Unmarshal(respBytes, &parsed)

		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			metaCode := 0
			metaMsg := fmt.Sprintf("Meta HTTP %d", resp.StatusCode)
			metaDetail := ""
			if errObj, ok := parsed["error"].(map[string]any); ok {
				if c, ok := errObj["code"].(float64); ok {
					metaCode = int(c)
				}
				if m, ok := errObj["message"].(string); ok && strings.TrimSpace(m) != "" {
					metaMsg = strings.TrimSpace(m)
				}
				if um, ok := errObj["error_user_msg"].(string); ok && strings.TrimSpace(um) != "" {
					metaDetail = strings.TrimSpace(um)
				} else if ed, ok := errObj["error_data"].(map[string]any); ok {
					if d, ok := ed["details"].(string); ok && strings.TrimSpace(d) != "" {
						metaDetail = strings.TrimSpace(d)
					}
				}
			}
			combinedMetaErr := metaMsg
			if metaDetail != "" && !strings.Contains(metaMsg, metaDetail) {
				combinedMetaErr = metaMsg + " (" + metaDetail + ")"
			}

			// Automatic 131053 media format guardrail: resend once as a standard WhatsApp document
			if metaCode == 131053 && mt != "" && mt != "DOCUMENT" && (cleanMediaID != "" || hasPublicURL) {
				docObj := map[string]any{}
				if cleanMediaID != "" {
					docObj["id"] = cleanMediaID
				} else if hasPublicURL {
					docObj["link"] = cleanMediaURL
				}
				if capText := strings.TrimSpace(in.BodyText); capText != "" {
					if len(capText) > 1024 {
						capText = capText[:1024]
					}
					docObj["caption"] = capText
				}
				fn := firstNonEmptyStr(strings.TrimSpace(in.FileName), "attachment")
				if len(fn) > 240 {
					fn = fn[:240]
				}
				docObj["filename"] = fn

				retryPayload := map[string]any{
					"messaging_product": "whatsapp",
					"recipient_type":    "individual",
					"to":                recipientDigits,
					"type":              "document",
					"document":          docObj,
				}
				if ctxVal, hasCtx := payload["context"]; hasCtx {
					retryPayload["context"] = ctxVal
				}
				retryBytes, _ := json.Marshal(retryPayload)
				retryReq, retryReqErr := http.NewRequestWithContext(reqCtx, http.MethodPost, graphURL, bytes.NewReader(retryBytes))
				if retryReqErr == nil {
					retryReq.Header.Set("Authorization", "Bearer "+accessToken)
					retryReq.Header.Set("Content-Type", "application/json")
					if retryResp, retryErr := client.Do(retryReq); retryErr == nil {
						retryRespBytes, _ := io.ReadAll(io.LimitReader(retryResp.Body, 512*1024))
						_ = retryResp.Body.Close()
						var retryParsed map[string]any
						_ = json.Unmarshal(retryRespBytes, &retryParsed)
						if retryResp.StatusCode >= 200 && retryResp.StatusCode < 300 {
							retryWaID := ""
							if msgs, ok := retryParsed["messages"].([]any); ok && len(msgs) > 0 {
								if m0, ok := msgs[0].(map[string]any); ok {
									if idStr, ok := m0["id"].(string); ok {
										retryWaID = strings.TrimSpace(idStr)
									}
								}
							}
							if retryWaID == "" {
								retryWaID = randomHexID("wamid.live_", 6)
							}
							return sendWhatsAppCloudMessageResult{
								Ok:                   true,
								WaMessageID:          retryWaID,
								Mode:                 "LIVE_META_CLOUD",
								DeliveryStatus:       "SENT",
								UsedDocumentFallback: true,
							}
						}
					}
				}
			}

			return sendWhatsAppCloudMessageResult{
				Ok:             false,
				Mode:           "LIVE_META_CLOUD",
				DeliveryStatus: "FAILED",
				Error:          combinedMetaErr,
				MetaErrorCode:  metaCode,
			}
		}

		waID := ""
		if msgs, ok := parsed["messages"].([]any); ok && len(msgs) > 0 {
			if m0, ok := msgs[0].(map[string]any); ok {
				if idStr, ok := m0["id"].(string); ok {
					waID = strings.TrimSpace(idStr)
				}
			}
		}
		if waID == "" {
			waID = randomHexID("wamid.live_", 6)
		}

		return sendWhatsAppCloudMessageResult{
			Ok:                   true,
			WaMessageID:          waID,
			Mode:                 "LIVE_META_CLOUD",
			DeliveryStatus:       "SENT",
			UsedDocumentFallback: usedDocFallback,
		}
	}

	if a != nil && a.Cfg != nil && a.Cfg.NodeEnv == "production" && !useSandbox {
		return sendWhatsAppCloudMessageResult{
			Ok:             false,
			Mode:           "LIVE_META_CLOUD",
			DeliveryStatus: "FAILED",
			Error:          "Meta WhatsApp Cloud API credentials are missing.",
		}
	}

	return sendWhatsAppCloudMessageResult{
		Ok:             true,
		WaMessageID:    randomHexID("wamid.sandbox_", 6),
		Mode:           "SANDBOX_SIMULATOR",
		DeliveryStatus: "SENT",
	}
}

func sendWebsiteEnquiryReceivedTemplatePG(ctx context.Context, a *runtime.App, toPhone, customerName string) sendWhatsAppTemplateResult {
	cleanName := sanitizeMetaParamGo(customerName, 80, "Customer")
	tplName := "cc_website_enquiry_received"
	langCode := "en"
	if a != nil && a.Pool != nil {
		var dbName, dbLang string
		if a.Pool.QueryRow(ctx, `
			SELECT name, COALESCE(language, 'en')
			FROM marketing.templates
			WHERE name = 'cc_website_enquiry_received' AND approval_status = 'APPROVED'
			LIMIT 1
		`).Scan(&dbName, &dbLang) == nil && dbName != "" {
			tplName = dbName
			langCode = firstNonEmptyStr(dbLang, "en")
		}
	}

	bodyText := fmt.Sprintf(
		"Hello %s, thank you for your website enquiry with Classic Concepts. Our team has received your message and will get back to you shortly.",
		cleanName,
	)
	comps := []map[string]any{
		{
			"type": "body",
			"parameters": []map[string]any{
				{"type": "text", "text": cleanName},
			},
		},
	}

	return sendWhatsAppCloudTemplatePG(ctx, a, sendWhatsAppTemplateInput{
		ToPhone:            toPhone,
		TemplateName:       tplName,
		LanguageCode:       langCode,
		TemplateComponents: comps,
		BodyText:           bodyText,
		SkipAutoChatRecord: true,
	})
}

func sendStaffClientAssignmentTemplatePG(ctx context.Context, a *runtime.App, toPhone, staffName, customerName, customerPhone string) sendWhatsAppTemplateResult {
	cleanStaff := sanitizeMetaParamGo(staffName, 60, "Team")
	cleanCust := sanitizeMetaParamGo(customerName, 80, "New Client Enquiry")
	cleanPhone := sanitizeMetaParamGo(customerPhone, 60, "Reply Hi to view in Hub")

	tplName := "cc_staff_assignment_notice"
	langCode := "en"
	if a != nil && a.Pool != nil {
		var dbName, dbLang string
		if a.Pool.QueryRow(ctx, `
			SELECT name, COALESCE(language, 'en')
			FROM marketing.templates
			WHERE name IN ('cc_staff_assignment_notice', 'cc_lead_assigned')
			  AND approval_status = 'APPROVED'
			ORDER BY CASE WHEN name = 'cc_staff_assignment_notice' THEN 0 ELSE 1 END
			LIMIT 1
		`).Scan(&dbName, &dbLang) == nil && dbName != "" {
			tplName = dbName
			langCode = firstNonEmptyStr(dbLang, "en")
		}
	}

	bodyText := fmt.Sprintf(
		"Hello %s, a new client enquiry (%s, %s) has been assigned to you. Please check the Classic Concepts CRM Hub or reply Hi here.",
		cleanStaff, cleanCust, cleanPhone,
	)
	comps := []map[string]any{
		{
			"type": "body",
			"parameters": []map[string]any{
				{"type": "text", "text": cleanStaff},
				{"type": "text", "text": cleanCust},
				{"type": "text", "text": cleanPhone},
			},
		},
	}

	return sendWhatsAppCloudTemplatePG(ctx, a, sendWhatsAppTemplateInput{
		ToPhone:            toPhone,
		TemplateName:       tplName,
		LanguageCode:       langCode,
		TemplateComponents: comps,
		BodyText:           bodyText,
		SkipAutoChatRecord: true,
	})
}

// resolveAudioContainerSupportsWhatsAppGo checks whether an audio file uses a container Meta reliably
// accepts via type="audio" (excluding .webm, .wav, and .m4a/audio/mp4 which Meta routinely rejects with 131053).
func resolveAudioContainerSupportsWhatsAppGo(mimeType, fileName string) bool {
	base := strings.ToLower(strings.TrimSpace(strings.Split(mimeType, ";")[0]))
	ext := strings.ToLower(strings.TrimPrefix(filepath.Ext(strings.TrimSpace(fileName)), "."))

	if base == "audio/webm" || base == "video/webm" || base == "audio/wav" || base == "audio/x-wav" || base == "audio/mp4" || base == "audio/x-m4a" {
		return false
	}
	if ext == "webm" || ext == "wav" || ext == "m4a" {
		return false
	}
	switch base {
	case "audio/ogg", "audio/opus", "audio/mpeg", "audio/mp3", "audio/amr", "audio/aac":
		return true
	}
	switch ext {
	case "ogg", "opus", "mp3", "amr", "aac":
		return true
	}
	// If MIME is missing or ambiguous, only trust known safe audio extensions above.
	return false
}

func hasExistingChatOrCustomerHistoryPG(ctx context.Context, a *runtime.App, conversationID, customerPhone string) bool {
	if a == nil || a.Pool == nil {
		return false
	}
	convID := strings.TrimSpace(conversationID)
	if convID != "" {
		var cnt int64
		if a.Pool.QueryRow(ctx, `SELECT COUNT(*) FROM conversations.messages WHERE conversation_id = $1 AND message_type != 'INTERNAL_NOTE'`, convID).Scan(&cnt) == nil && cnt > 0 {
			return true
		}
	}
	rawPhone := strings.TrimSpace(customerPhone)
	if rawPhone != "" {
		digits := digitsOnlyGo(rawPhone)
		suffix := phoneSuffix10(rawPhone)
		variants := make([]string, 0, 3)
		seen := map[string]bool{}
		for _, v := range []string{rawPhone, func() string {
			if digits != "" {
				return "+" + digits
			}
			return ""
		}(), digits} {
			if v != "" && !seen[v] {
				seen[v] = true
				variants = append(variants, v)
			}
		}
		if len(variants) > 0 {
			var ordCnt int64
			if a.Pool.QueryRow(ctx, `SELECT COALESCE(MAX(total_orders_count), 0) FROM crm_orders.customers WHERE phone = ANY($1)`, variants).Scan(&ordCnt) == nil && ordCnt > 0 {
				return true
			}
			var msgCnt int64
			if len(suffix) == 10 {
				_ = a.Pool.QueryRow(ctx, `
					SELECT COUNT(*)
					FROM conversations.messages m
					INNER JOIN conversations.conversations c ON c.id = m.conversation_id
					WHERE (c.customer_phone = ANY($1) OR c.customer_phone LIKE $2)
					  AND m.message_type != 'INTERNAL_NOTE'
				`, variants, "%"+suffix).Scan(&msgCnt)
			} else {
				_ = a.Pool.QueryRow(ctx, `
					SELECT COUNT(*)
					FROM conversations.messages m
					INNER JOIN conversations.conversations c ON c.id = m.conversation_id
					WHERE c.customer_phone = ANY($1)
					  AND m.message_type != 'INTERNAL_NOTE'
				`, variants).Scan(&msgCnt)
			}
			if msgCnt > 0 {
				return true
			}
		}
	}
	return false
}

func explainMetaWhatsAppErrorGo(metaCode int, rawMsg string) (summary, suggestion string) {
	low := strings.ToLower(strings.TrimSpace(rawMsg))
	switch {
	case metaCode == 131049 || strings.Contains(low, "healthy ecosystem engagement"):
		return "WhatsApp blocked this Marketing template on the customer's phone (too many promotional messages recently).", "Send a Utility template instead, or call the customer directly."
	case metaCode == 131048:
		return "WhatsApp paused promotional templates for this customer temporarily.", "Send a Utility template instead, or wait before retrying."
	case metaCode == 131050:
		return "This customer stopped promotional WhatsApp messages on their phone.", "Use a Utility update template only if needed, or contact them by phone."
	case metaCode == 131047:
		return "The 24-hour free chat window expired before this message went out.", "Choose an approved WhatsApp template to restart the chat."
	case metaCode == 131026:
		return "This number could not receive the WhatsApp message (not on WhatsApp, outdated app, or blocked).", "Verify the phone number or reach out via phone call."
	case metaCode == 131053 || strings.Contains(low, "media upload error") || strings.Contains(low, "on processing it is of type"):
		return "WhatsApp could not process this media file format as an inline voice note, photo, or video.", "Send it as a regular File / Document attachment, or re-save the audio as MP3 or OGG."
	case metaCode == 132000:
		return "Template fields did not match the approved WhatsApp template layout.", "Check that every {{1}} variable, header image/file, or button link is filled, then re-sync templates."
	case metaCode == 132001:
		return "This template or language is not active on Meta right now.", "Open Templates and click Sync from Meta, then try another approved template."
	case metaCode == 132005:
		return "The filled message was too long for this WhatsApp template.", "Shorten the filled values and try sending again."
	case metaCode == 132012 || metaCode == 132018 || metaCode == 132007:
		return "One of the filled values or header links has an invalid format for WhatsApp.", "Remove line breaks, tabs, or 4+ spaces from filled fields and make sure any header file link is public HTTPS."
	case metaCode == 132015 || metaCode == 132016:
		return "Meta temporarily paused or disabled this template due to customer feedback.", "Pick a different approved Utility or greeting template."
	case metaCode == 131008 || metaCode == 131009:
		return "A required template value or header photo/PDF link is missing or invalid.", "Fill all required fields and verify the template header link before resending."
	case metaCode == 130429 || metaCode == 80007 || metaCode == 4:
		return "WhatsApp messaging limit reached briefly.", "Wait a few seconds and send again."
	default:
		if strings.TrimSpace(rawMsg) != "" {
			return strings.TrimSpace(rawMsg), ""
		}
		return "WhatsApp could not deliver this message.", ""
	}
}
