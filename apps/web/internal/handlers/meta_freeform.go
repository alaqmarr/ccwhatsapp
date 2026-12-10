package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"ccwhatsapp-web/internal/runtime"
)

type sendWhatsAppLocationInput struct {
	Name      string
	Address   string
	Latitude  float64
	Longitude float64
}

type sendWhatsAppCloudMessageInput struct {
	ToPhone          string
	BodyText         string
	MediaType        string // IMAGE | DOCUMENT | VIDEO | AUDIO
	MediaID          string
	MediaURL         string
	FileName         string
	MimeType         string
	ReplyToWaMsgID   string
	Location         *sendWhatsAppLocationInput
	ForceSandbox     bool
}

type sendWhatsAppCloudMessageResult struct {
	Ok             bool
	WaMessageID    string
	Mode           string
	DeliveryStatus string
	Error          string
	MetaErrorCode  int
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
	useSandbox := in.ForceSandbox || (a != nil && a.Cfg != nil && a.Cfg.WhatsAppForceSandbox)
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
		if strings.TrimSpace(in.ReplyToWaMsgID) != "" {
			payload["context"] = map[string]any{
				"message_id": strings.TrimSpace(in.ReplyToWaMsgID),
			}
		}

		mt := strings.ToUpper(strings.TrimSpace(in.MediaType))
		cleanMediaID := strings.TrimSpace(in.MediaID)
		cleanMediaURL := strings.TrimSpace(in.MediaURL)

		switch {
		case in.Location != nil:
			payload["type"] = "location"
			payload["location"] = map[string]any{
				"latitude":  in.Location.Latitude,
				"longitude": in.Location.Longitude,
				"name":      firstNonEmptyStr(strings.TrimSpace(in.Location.Name), "Shared Location"),
				"address":   strings.TrimSpace(in.Location.Address),
			}
		case mt != "" && (cleanMediaID != "" || strings.HasPrefix(strings.ToLower(cleanMediaURL), "https://")):
			mediaField := strings.ToLower(mt)
			mediaObj := map[string]any{}
			if cleanMediaID != "" && !strings.HasPrefix(cleanMediaID, "local_") {
				mediaObj["id"] = cleanMediaID
			} else if strings.HasPrefix(strings.ToLower(cleanMediaURL), "https://") {
				mediaObj["link"] = cleanMediaURL
			}
			if mt != "AUDIO" && strings.TrimSpace(in.BodyText) != "" {
				mediaObj["caption"] = strings.TrimSpace(in.BodyText)
			}
			if mt == "DOCUMENT" && strings.TrimSpace(in.FileName) != "" {
				mediaObj["filename"] = strings.TrimSpace(in.FileName)
			}
			payload["type"] = mediaField
			payload[mediaField] = mediaObj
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

		client := &http.Client{Timeout: 18 * time.Second}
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
			if errObj, ok := parsed["error"].(map[string]any); ok {
				if c, ok := errObj["code"].(float64); ok {
					metaCode = int(c)
				}
				if m, ok := errObj["message"].(string); ok && strings.TrimSpace(m) != "" {
					metaMsg = strings.TrimSpace(m)
				}
			}
			return sendWhatsAppCloudMessageResult{
				Ok:             false,
				Mode:           "LIVE_META_CLOUD",
				DeliveryStatus: "FAILED",
				Error:          metaMsg,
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
			Ok:             true,
			WaMessageID:    waID,
			Mode:           "LIVE_META_CLOUD",
			DeliveryStatus: "SENT",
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
