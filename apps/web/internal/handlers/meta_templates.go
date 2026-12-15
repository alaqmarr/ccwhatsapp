package handlers

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"ccwhatsapp-web/internal/runtime"
)

type waTemplateLocationDTO struct {
	Name      string  `json:"name"`
	Address   string  `json:"address"`
	Latitude  float64 `json:"latitude"`
	Longitude float64 `json:"longitude"`
}

type waTemplateFlowActionDTO struct {
	ActionType    string `json:"actionType"`
	ReplyText     string `json:"replyText,omitempty"`
	TeamID        string `json:"teamId,omitempty"`
	SmartCategory string `json:"smartCategory,omitempty"`
	Priority      string `json:"priority,omitempty"`
}

type waTemplateButtonDTO struct {
	ID            string                   `json:"id"`
	Type          string                   `json:"type"`
	Text          string                   `json:"text"`
	URL           string                   `json:"url,omitempty"`
	URLType       string                   `json:"urlType,omitempty"`
	ExampleSuffix string                   `json:"exampleSuffix,omitempty"`
	PhoneNumber   string                   `json:"phoneNumber,omitempty"`
	ExampleCode   string                   `json:"exampleCode,omitempty"`
	OtpType       string                   `json:"otpType,omitempty"`
	FlowAction    *waTemplateFlowActionDTO `json:"flowAction,omitempty"`
}

type waTemplateVarSpecDTO struct {
	Index       int    `json:"index"`
	Label       string `json:"label"`
	SourceField string `json:"sourceField"`
	SampleValue string `json:"sampleValue"`
}

type waTemplateDefDTO struct {
	ID                    string                 `json:"id,omitempty"`
	Name                  string                 `json:"name"`
	Language              string                 `json:"language"`
	Category              string                 `json:"category"`
	HeaderType            string                 `json:"headerType"`
	HeaderText            *string                `json:"headerText"`
	HeaderMediaURL        *string                `json:"headerMediaUrl"`
	HeaderLocation        *waTemplateLocationDTO `json:"headerLocation"`
	BodyText              string                 `json:"bodyText"`
	FooterText            *string                `json:"footerText"`
	Buttons               []waTemplateButtonDTO  `json:"buttons"`
	VariablesSchema       []waTemplateVarSpecDTO `json:"variablesSchema"`
	AllowCategoryChange   bool                   `json:"allowCategoryChange"`
	CodeExpirationMinutes *int64                 `json:"codeExpirationMinutes"`
}

var (
	reTplSlugClean       = regexp.MustCompile(`^[a-z0-9_]{3,512}$`)
	reTplVarToken        = regexp.MustCompile(`\{\{(\d+)\}\}`)
	reTplStartsWithVar   = regexp.MustCompile(`^[*_~` + "`" + `]*\{\{\d+\}\}`)
	reTplEndsWithVar     = regexp.MustCompile(`\{\{\d+\}\}[*_~` + "`" + `]*$`)
	reTplAdjacentVars    = regexp.MustCompile(`\{\{\d+\}\}\s*\{\{\d+\}\}`)
	reTplPublicShortener = regexp.MustCompile(`(?i)\b(bit\.ly|tinyurl\.com|t\.co)\b`)
	reTplStopOptOut      = regexp.MustCompile(`(?i)stop|opt\s*out|unsubscribe`)
	reTplSlugNonAlnum    = regexp.MustCompile(`[^a-z0-9_]+`)
	reTplMultiUScore     = regexp.MustCompile(`_+`)
	reTplDigitsAppID     = regexp.MustCompile(`^\d{8,25}$`)
)

func normalizeTemplateSlugGo(raw string) string {
	s := strings.ToLower(strings.TrimSpace(raw))
	s = reTplSlugNonAlnum.ReplaceAllString(s, "_")
	s = reTplMultiUScore.ReplaceAllString(s, "_")
	s = strings.Trim(s, "_")
	if len(s) > 512 {
		s = s[:512]
	}
	return s
}

func extractUniqueVarNumsGo(text string) []int {
	matches := reTplVarToken.FindAllStringSubmatch(text, -1)
	seen := make(map[int]bool, len(matches))
	out := make([]int, 0, len(matches))
	for _, m := range matches {
		if len(m) > 1 {
			if n, err := strconv.Atoi(m[1]); err == nil && !seen[n] {
				seen[n] = true
				out = append(out, n)
			}
		}
	}
	sort.Ints(out)
	return out
}

func validateWhatsAppTemplateRulesGo(tpl waTemplateDefDTO) (valid bool, errorsList []string, warnings []string) {
	errorsList = []string{}
	warnings = []string{}

	cleanName := strings.TrimSpace(tpl.Name)
	if cleanName == "" || !reTplSlugClean.MatchString(cleanName) {
		errorsList = append(errorsList, "Template name must be at least 3 characters and use only lowercase letters, numbers, and underscores (for example: podium_offer_2026).")
	}

	body := strings.TrimSpace(tpl.BodyText)
	if body == "" {
		errorsList = append(errorsList, "Message body cannot be empty.")
	} else if len([]rune(body)) > 1024 {
		errorsList = append(errorsList, "Message body must be 1,024 characters or shorter.")
	}

	uniqueVars := extractUniqueVarNumsGo(body)
	for i, n := range uniqueVars {
		if n != i+1 {
			parts := make([]string, len(uniqueVars))
			for j, v := range uniqueVars {
				parts[j] = strconv.Itoa(v)
			}
			errorsList = append(errorsList, fmt.Sprintf("Variables must be numbered in order starting from {{1}} with no skipped numbers (found {{%s}}).", strings.Join(parts, "}}, {{")))
			break
		}
	}

	if tpl.Category != "AUTHENTICATION" && body != "" {
		if reTplStartsWithVar.MatchString(body) || reTplEndsWithVar.MatchString(body) {
			errorsList = append(errorsList, "Meta rejects templates that start or end directly with a {{variable}}. Add a greeting word before {{1}} or punctuation/words at the end.")
		}
		if reTplAdjacentVars.MatchString(body) {
			warnings = append(warnings, "Avoid placing two variables side by side ({{1}} {{2}}). Add a word between them so Meta approves the template smoothly.")
		}
	}

	for _, num := range uniqueVars {
		foundSample := false
		for _, spec := range tpl.VariablesSchema {
			if spec.Index == num && strings.TrimSpace(spec.SampleValue) != "" {
				foundSample = true
				break
			}
		}
		if !foundSample {
			errorsList = append(errorsList, fmt.Sprintf("Please enter a sample value for {{%d}} so Meta reviewers can see an example message.", num))
		}
	}

	switch tpl.HeaderType {
	case "TEXT":
		h := ""
		if tpl.HeaderText != nil {
			h = strings.TrimSpace(*tpl.HeaderText)
		}
		if h == "" {
			errorsList = append(errorsList, "Enter header text or switch Header to None.")
		} else if len([]rune(h)) > 60 {
			errorsList = append(errorsList, "Header text must be 60 characters or shorter.")
		}
	case "IMAGE", "VIDEO", "DOCUMENT":
		u := ""
		if tpl.HeaderMediaURL != nil {
			u = strings.TrimSpace(*tpl.HeaderMediaURL)
		}
		if u == "" {
			errorsList = append(errorsList, fmt.Sprintf("Provide a sample %s link or pick an item from the catalog.", strings.ToLower(tpl.HeaderType)))
		}
	case "LOCATION":
		if tpl.HeaderLocation == nil || strings.TrimSpace(tpl.HeaderLocation.Name) == "" || strings.TrimSpace(tpl.HeaderLocation.Address) == "" {
			errorsList = append(errorsList, "Enter location name and address for the map header.")
		}
	}

	if tpl.FooterText != nil && len([]rune(*tpl.FooterText)) > 60 {
		errorsList = append(errorsList, "Footer text must be 60 characters or shorter.")
	}

	if len(tpl.Buttons) > 10 {
		errorsList = append(errorsList, "WhatsApp allows at most 10 buttons per template.")
	}

	urlCount, phoneCount, copyCount := 0, 0, 0
	var btnTexts []string
	for _, b := range tpl.Buttons {
		btnTexts = append(btnTexts, b.Text)
		switch b.Type {
		case "URL":
			urlCount++
		case "PHONE_NUMBER":
			phoneCount++
		case "COPY_CODE":
			copyCount++
		}
	}
	if urlCount > 2 {
		errorsList = append(errorsList, "WhatsApp allows at most 2 website link buttons per template.")
	}
	if phoneCount > 1 {
		errorsList = append(errorsList, "WhatsApp allows at most 1 phone call button per template.")
	}
	if copyCount > 1 {
		errorsList = append(errorsList, "WhatsApp allows at most 1 copy-code button per template.")
	}
	if tpl.Category == "UTILITY" && copyCount > 0 {
		errorsList = append(errorsList, "WhatsApp does not allow Copy Code buttons on Utility templates. Switch Category to Marketing for offer codes, or Authentication for OTP codes.")
	}

	for _, b := range tpl.Buttons {
		lbl := strings.TrimSpace(b.Text)
		if lbl == "" && b.Type != "OTP" {
			errorsList = append(errorsList, "Every button must have a button label.")
		}
		if len([]rune(lbl)) > 25 {
			errorsList = append(errorsList, fmt.Sprintf("Button label %q must be 25 characters or shorter.", b.Text))
		}
		if b.Type == "URL" {
			u := strings.TrimSpace(b.URL)
			uLow := strings.ToLower(u)
			if u == "" || (!strings.HasPrefix(uLow, "http://") && !strings.HasPrefix(uLow, "https://")) {
				errorsList = append(errorsList, fmt.Sprintf("Website button %q needs a full https:// link.", b.Text))
			}
			if u != "" && reTplPublicShortener.MatchString(u) {
				warnings = append(warnings, "Meta often rejects public URL shorteners like bit.ly. Use https://ccapl.cc/... short links instead.")
			}
		}
		if b.Type == "PHONE_NUMBER" && strings.TrimSpace(b.PhoneNumber) == "" {
			errorsList = append(errorsList, fmt.Sprintf("Phone button %q needs a phone number.", b.Text))
		}
		if b.Type == "COPY_CODE" && strings.TrimSpace(b.ExampleCode) == "" {
			errorsList = append(errorsList, fmt.Sprintf("Copy-code button %q needs a sample code.", b.Text))
		}
	}

	if tpl.Category == "MARKETING" {
		ft := ""
		if tpl.FooterText != nil {
			ft = *tpl.FooterText
		}
		combined := ft + " " + tpl.BodyText + " " + strings.Join(btnTexts, " ")
		if !reTplStopOptOut.MatchString(combined) {
			warnings = append(warnings, "Tip: Adding 'Reply STOP to opt out' in the footer or a quick reply button lowers spam reports and keeps your WhatsApp quality rating green.")
		}
	}

	return len(errorsList) == 0, errorsList, warnings
}

func buildMetaGraphTemplatePayloadGo(tpl waTemplateDefDTO, resolvedHeaderHandle string) map[string]any {
	lang := firstNonEmptyStr(tpl.Language, "en")
	if tpl.Category == "AUTHENTICATION" {
		comps := []map[string]any{
			{"type": "BODY", "add_security_recommendation": true},
		}
		if tpl.CodeExpirationMinutes != nil && *tpl.CodeExpirationMinutes > 0 {
			exp := *tpl.CodeExpirationMinutes
			if exp < 1 {
				exp = 1
			} else if exp > 90 {
				exp = 90
			}
			comps = append(comps, map[string]any{
				"type":                    "FOOTER",
				"code_expiration_minutes": exp,
			})
		}
		comps = append(comps, map[string]any{
			"type": "BUTTONS",
			"buttons": []map[string]any{
				{"type": "OTP", "otp_type": "COPY_CODE"},
			},
		})
		return map[string]any{
			"name":       tpl.Name,
			"language":   lang,
			"category":   "AUTHENTICATION",
			"components": comps,
		}
	}

	comps := make([]map[string]any, 0, 4)
	if tpl.HeaderType == "TEXT" && tpl.HeaderText != nil && strings.TrimSpace(*tpl.HeaderText) != "" {
		hText := strings.TrimSpace(*tpl.HeaderText)
		hdr := map[string]any{
			"type":   "HEADER",
			"format": "TEXT",
			"text":   hText,
		}
		if strings.Contains(hText, "{{1}}") {
			sample := "Customer"
			for _, v := range tpl.VariablesSchema {
				if v.Index == 1 && strings.TrimSpace(v.SampleValue) != "" {
					sample = strings.TrimSpace(v.SampleValue)
					break
				}
			}
			hdr["example"] = map[string]any{"header_text": []string{sample}}
		}
		comps = append(comps, hdr)
	} else if (tpl.HeaderType == "IMAGE" || tpl.HeaderType == "VIDEO" || tpl.HeaderType == "DOCUMENT") &&
		tpl.HeaderMediaURL != nil && strings.TrimSpace(*tpl.HeaderMediaURL) != "" {
		handle := firstNonEmptyStr(resolvedHeaderHandle, strings.TrimSpace(*tpl.HeaderMediaURL))
		comps = append(comps, map[string]any{
			"type":    "HEADER",
			"format":  tpl.HeaderType,
			"example": map[string]any{"header_handle": []string{handle}},
		})
	} else if tpl.HeaderType == "LOCATION" {
		comps = append(comps, map[string]any{
			"type":   "HEADER",
			"format": "LOCATION",
		})
	}

	body := strings.TrimSpace(tpl.BodyText)
	varNums := extractUniqueVarNumsGo(body)
	bodyComp := map[string]any{
		"type": "BODY",
		"text": body,
	}
	if len(varNums) > 0 {
		samples := make([]string, len(varNums))
		for i, num := range varNums {
			s := fmt.Sprintf("Sample%d", num)
			for _, v := range tpl.VariablesSchema {
				if v.Index == num && strings.TrimSpace(v.SampleValue) != "" {
					s = strings.TrimSpace(v.SampleValue)
					break
				}
			}
			samples[i] = s
		}
		bodyComp["example"] = map[string]any{"body_text": [][]string{samples}}
	}
	comps = append(comps, bodyComp)

	if tpl.FooterText != nil && strings.TrimSpace(*tpl.FooterText) != "" {
		comps = append(comps, map[string]any{
			"type": "FOOTER",
			"text": strings.TrimSpace(*tpl.FooterText),
		})
	}

	if len(tpl.Buttons) > 0 {
		btns := make([]map[string]any, 0, len(tpl.Buttons))
		for _, b := range tpl.Buttons {
			switch b.Type {
			case "URL":
				isDyn := b.URLType == "DYNAMIC" || strings.Contains(b.URL, "{{1}}")
				finalURL := strings.TrimSpace(b.URL)
				if isDyn && !strings.HasSuffix(finalURL, "{{1}}") {
					finalURL = strings.TrimRight(finalURL, "/") + "/{{1}}"
				}
				btnObj := map[string]any{
					"type": "URL",
					"text": strings.TrimSpace(b.Text),
					"url":  finalURL,
				}
				if isDyn {
					btnObj["example"] = []string{firstNonEmptyStr(b.ExampleSuffix, "CC-2026")}
				}
				btns = append(btns, btnObj)
			case "PHONE_NUMBER":
				btns = append(btns, map[string]any{
					"type":         "PHONE_NUMBER",
					"text":         strings.TrimSpace(b.Text),
					"phone_number": strings.TrimSpace(b.PhoneNumber),
				})
			case "COPY_CODE":
				btns = append(btns, map[string]any{
					"type":    "COPY_CODE",
					"example": firstNonEmptyStr(b.ExampleCode, "CLASSIC10"),
				})
			default:
				btns = append(btns, map[string]any{
					"type": "QUICK_REPLY",
					"text": strings.TrimSpace(b.Text),
				})
			}
		}
		comps = append(comps, map[string]any{
			"type":    "BUTTONS",
			"buttons": btns,
		})
	}

	return map[string]any{
		"name":                  tpl.Name,
		"language":              lang,
		"category":              tpl.Category,
		"allow_category_change": tpl.AllowCategoryChange,
		"components":            comps,
	}
}

func resolveFullMetaSetupConfigPG(ctx context.Context, a *runtime.App) (mode, wabaID, accessToken, metaAppID string) {
	fbCfg := a.GetFacebookConfig(ctx)
	mode = fbCfg.Mode
	accessToken = strings.TrimSpace(fbCfg.SystemUserAccessToken)
	if a != nil && a.Cfg != nil {
		wabaID = strings.TrimSpace(a.Cfg.WhatsAppWabaID)
		metaAppID = strings.TrimSpace(a.Cfg.MetaAppID)
	}
	if a != nil && a.Pool != nil {
		var rawJSON string
		for _, k := range []string{"facebook_whatsapp_config", "facebook_config"} {
			if a.Pool.QueryRow(ctx, `SELECT value_json FROM core_auth.setup_state WHERE key = $1 LIMIT 1`, k).Scan(&rawJSON) == nil && rawJSON != "" {
				var parsed map[string]any
				if json.Unmarshal([]byte(rawJSON), &parsed) == nil {
					if w := strings.TrimSpace(jdCleanStr(parsed["wabaId"], 120)); w != "" {
						wabaID = w
					}
					if aid := strings.TrimSpace(jdCleanStr(parsed["metaAppId"], 120)); aid != "" {
						metaAppID = aid
					}
					if m := strings.TrimSpace(jdCleanStr(parsed["mode"], 60)); m != "" && mode == "" {
						mode = m
					}
				}
				break
			}
		}
	}
	if mode == "" {
		mode = "SANDBOX_SIMULATOR"
	}
	if a != nil && a.Cfg != nil && a.Cfg.WhatsAppForceSandbox {
		mode = "SANDBOX_SIMULATOR"
	}
	return mode, wabaID, accessToken, metaAppID
}

const samplePngBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

func uploadSampleMediaForHeaderGo(ctx context.Context, mediaURL, headerType, accessToken, metaAppID string) string {
	raw := strings.TrimSpace(mediaURL)
	if raw == "" || strings.HasPrefix(raw, "4:") {
		return raw
	}
	appID := strings.TrimSpace(metaAppID)
	client := sharedHTTPClient(12 * time.Second)
	if !reTplDigitsAppID.MatchString(appID) {
		debugURL := fmt.Sprintf("https://graph.facebook.com/v21.0/debug_token?input_token=%s&access_token=%s", url.QueryEscape(accessToken), url.QueryEscape(accessToken))
		if req, err := http.NewRequestWithContext(ctx, http.MethodGet, debugURL, nil); err == nil {
			if resp, err := client.Do(req); err == nil {
				b, _ := io.ReadAll(io.LimitReader(resp.Body, 256*1024))
				_ = resp.Body.Close()
				var dbg struct {
					Data struct {
						AppID string `json:"app_id"`
					} `json:"data"`
				}
				_ = json.Unmarshal(b, &dbg)
				if reTplDigitsAppID.MatchString(strings.TrimSpace(dbg.Data.AppID)) {
					appID = strings.TrimSpace(dbg.Data.AppID)
				}
			}
		}
	}
	if appID == "" {
		return raw
	}

	var fileBuf []byte
	fileType := "image/png"
	fileName := "sample.png"
	if headerType == "DOCUMENT" {
		fileType = "application/pdf"
		fileName = "sample.pdf"
	} else if headerType == "VIDEO" {
		fileType = "video/mp4"
		fileName = "sample.mp4"
	}

	if strings.HasPrefix(strings.ToLower(raw), "http") {
		if _, err := validateSafeExternalURL(raw); err == nil {
			dlCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
			dlClient := safeExternalHTTPClient(8 * time.Second)
			if req, err := http.NewRequestWithContext(dlCtx, http.MethodGet, raw, nil); err == nil {
				if dl, err := dlClient.Do(req); err == nil {
					if dl.StatusCode >= 200 && dl.StatusCode < 300 {
						b, _ := io.ReadAll(io.LimitReader(dl.Body, 15<<20))
						if len(b) > 0 {
							fileBuf = b
						}
					}
					_ = dl.Body.Close()
				}
			}
			cancel()
		}
	}
	if len(fileBuf) == 0 {
		switch headerType {
		case "IMAGE":
			fileBuf, _ = base64.StdEncoding.DecodeString(samplePngBase64)
		case "DOCUMENT":
			fileBuf = []byte("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n3 0 obj<</Type/Page/MediaBox[0 0 200 200]/Parent 2 0 R>>endobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000052 00000 n \n0000000101 00000 n \ntrailer<</Size 4/Root 1 0 R>>\nstartxref\n168\n%%EOF\n")
		default:
			fileBuf = []byte{0x00, 0x00, 0x00, 0x18, 'f', 't', 'y', 'p', 'm', 'p', '4', '2'}
		}
	}

	sessURL := fmt.Sprintf(
		"https://graph.facebook.com/v21.0/%s/uploads?file_name=%s&file_length=%d&file_type=%s",
		url.PathEscape(appID), url.QueryEscape(fileName), len(fileBuf), url.QueryEscape(fileType),
	)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, sessURL, nil)
	if err != nil {
		return raw
	}
	req.Header.Set("Authorization", "Bearer "+accessToken)
	resp, err := client.Do(req)
	if err != nil {
		return raw
	}
	b, _ := io.ReadAll(io.LimitReader(resp.Body, 256*1024))
	_ = resp.Body.Close()
	var sess struct {
		ID string `json:"id"`
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 || json.Unmarshal(b, &sess) != nil || strings.TrimSpace(sess.ID) == "" {
		return raw
	}

	upReq, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://graph.facebook.com/v21.0/"+strings.TrimSpace(sess.ID), bytes.NewReader(fileBuf))
	if err != nil {
		return raw
	}
	upReq.Header.Set("Authorization", "OAuth "+accessToken)
	upReq.Header.Set("file_offset", "0")
	upReq.Header.Set("Content-Type", "application/octet-stream")
	upResp, err := client.Do(upReq)
	if err != nil {
		return raw
	}
	upBytes, _ := io.ReadAll(io.LimitReader(upResp.Body, 256*1024))
	_ = upResp.Body.Close()
	var upOut struct {
		H string `json:"h"`
	}
	if upResp.StatusCode >= 200 && upResp.StatusCode < 300 && json.Unmarshal(upBytes, &upOut) == nil && strings.TrimSpace(upOut.H) != "" {
		return strings.TrimSpace(upOut.H)
	}
	return raw
}

type submitMetaTemplateResult struct {
	Ok             bool
	Mode           string
	MetaTemplateID string
	ApprovalStatus string
	Message        string
	Error          string
}

func submitTemplateToMetaCloudPG(ctx context.Context, a *runtime.App, tpl waTemplateDefDTO) submitMetaTemplateResult {
	valid, errs, _ := validateWhatsAppTemplateRulesGo(tpl)
	if !valid {
		return submitMetaTemplateResult{
			Ok:             false,
			Mode:           "SANDBOX_SIMULATOR",
			ApprovalStatus: "REJECTED",
			Message:        errs[0],
			Error:          strings.Join(errs, " "),
		}
	}

	mode, wabaID, accessToken, metaAppID := resolveFullMetaSetupConfigPG(ctx, a)
	if mode == "LIVE_META_CLOUD" && wabaID != "" && accessToken != "" {
		var hdrHandle string
		if (tpl.HeaderType == "IMAGE" || tpl.HeaderType == "VIDEO" || tpl.HeaderType == "DOCUMENT") &&
			tpl.HeaderMediaURL != nil && strings.TrimSpace(*tpl.HeaderMediaURL) != "" {
			hdrHandle = uploadSampleMediaForHeaderGo(ctx, strings.TrimSpace(*tpl.HeaderMediaURL), tpl.HeaderType, accessToken, metaAppID)
		}
		payload := buildMetaGraphTemplatePayloadGo(tpl, hdrHandle)
		pBytes, _ := json.Marshal(payload)

		reqCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
		defer cancel()
		graphURL := fmt.Sprintf("https://graph.facebook.com/v21.0/%s/message_templates", url.PathEscape(wabaID))
		req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, graphURL, bytes.NewReader(pBytes))
		if err != nil {
			return submitMetaTemplateResult{Ok: false, Mode: "LIVE_META_CLOUD", ApprovalStatus: "REJECTED", Message: err.Error(), Error: err.Error()}
		}
		req.Header.Set("Authorization", "Bearer "+accessToken)
		req.Header.Set("Content-Type", "application/json")

		client := sharedHTTPClient(20 * time.Second)
		resp, err := client.Do(req)
		if err != nil {
			return submitMetaTemplateResult{Ok: false, Mode: "LIVE_META_CLOUD", ApprovalStatus: "REJECTED", Message: err.Error(), Error: err.Error()}
		}
		respBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
		_ = resp.Body.Close()

		var data map[string]any
		_ = json.Unmarshal(respBytes, &data)
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			var subcode int64
			rawErr := fmt.Sprintf("Meta Graph HTTP %d", resp.StatusCode)
			if errObj, ok := data["error"].(map[string]any); ok {
				if sc, ok := errObj["error_subcode"].(float64); ok {
					subcode = int64(sc)
				}
				rawErr = firstNonEmptyStr(jdCleanStr(errObj["error_user_msg"], 400), jdCleanStr(errObj["message"], 400), rawErr)
			}
			if tpl.Category == "AUTHENTICATION" && (subcode == 2388185 || strings.Contains(strings.ToLower(rawErr), "permission to create message template")) {
				return submitMetaTemplateResult{
					Ok:             true,
					Mode:           "LIVE_META_CLOUD",
					ApprovalStatus: "DRAFT",
					Message:        "Saved as Draft: Meta has temporarily paused Authentication (OTP) template creation on this WhatsApp Business Account until display name approval completes. Marketing and Utility templates submit normally right now.",
				}
			}
			friendly := rawErr
			if subcode == 2388185 {
				friendly = rawErr + ". Check in Meta Business Settings that your System User token has Full Control on WhatsApp Business Account " + wabaID + "."
			}
			return submitMetaTemplateResult{Ok: false, Mode: "LIVE_META_CLOUD", ApprovalStatus: "REJECTED", Message: friendly, Error: friendly}
		}

		rawStatus := strings.ToUpper(strings.TrimSpace(jdCleanStr(data["status"], 40)))
		mapped := "PENDING_APPROVAL"
		msg := "Submitted to Meta for review. Only Meta-approved templates can be sent."
		if rawStatus == "APPROVED" {
			mapped = "APPROVED"
			msg = "Template approved immediately by Meta!"
		} else if rawStatus == "REJECTED" {
			mapped = "REJECTED"
		}
		metaID := firstNonEmptyStr(jdCleanStr(data["id"], 120), fmt.Sprintf("meta_%d", time.Now().UnixMilli()))
		return submitMetaTemplateResult{
			Ok:             true,
			Mode:           "LIVE_META_CLOUD",
			MetaTemplateID: metaID,
			ApprovalStatus: mapped,
			Message:        msg,
		}
	}

	return submitMetaTemplateResult{
		Ok:             true,
		Mode:           "SANDBOX_SIMULATOR",
		MetaTemplateID: "",
		ApprovalStatus: "DRAFT",
		Message:        "Template saved as a verified Draft (with button flows). Connect your live Meta WABA ID & System Access Token in Facebook Setup to submit for official Meta approval before sending.",
	}
}

var canonicalOrderVarSpecs = map[string]map[int]waTemplateVarSpecDTO{
	"order_confirmed": {
		1:  {Index: 1, Label: "Customer First Name", SourceField: "customer.firstName", SampleValue: "Vikram"},
		2:  {Index: 2, Label: "Order No.", SourceField: "order.latestNumber", SampleValue: "CC-2026-1089"},
		3:  {Index: 3, Label: "Product", SourceField: "order.itemname", SampleValue: "Podium"},
		4:  {Index: 4, Label: "Quantity", SourceField: "order.qty", SampleValue: "1 nos"},
		5:  {Index: 5, Label: "Order Value (\u20b9)", SourceField: "order.ordamt", SampleValue: "5,000"},
		6:  {Index: 6, Label: "Advance Received (\u20b9)", SourceField: "order.paidamt", SampleValue: "1,000"},
		7:  {Index: 7, Label: "Balance (\u20b9)", SourceField: "order.dueamt", SampleValue: "4,000"},
		8:  {Index: 8, Label: "Expected Dispatch", SourceField: "order.dispatchdate", SampleValue: "13 Dec 2026"},
		9:  {Index: 9, Label: "Relationship Manager", SourceField: "order.salesperson", SampleValue: "Shilpa"},
		10: {Index: 10, Label: "Manager Phone", SourceField: "order.salespersonPhone", SampleValue: "+91 8977765662"},
	},
	"cc_production_started": {
		1: {Index: 1, Label: "Customer First Name", SourceField: "customer.firstName", SampleValue: "Vikram"},
		2: {Index: 2, Label: "Order No.", SourceField: "order.latestNumber", SampleValue: "CC-2026-1089"},
	},
	"cc_ready_for_dispatch": {
		1: {Index: 1, Label: "Customer First Name", SourceField: "customer.firstName", SampleValue: "Vikram"},
		2: {Index: 2, Label: "Product", SourceField: "order.itemname", SampleValue: "Podium"},
		3: {Index: 3, Label: "Quantity", SourceField: "order.qty", SampleValue: "1"},
		4: {Index: 4, Label: "Balance Amount (\u20b9)", SourceField: "order.dueamt", SampleValue: "4,000"},
	},
	"cc_order_dispatched": {
		1: {Index: 1, Label: "Customer First Name", SourceField: "customer.firstName", SampleValue: "Vikram"},
		2: {Index: 2, Label: "Courier / Transport", SourceField: "order.courierName", SampleValue: "Delhivery"},
		3: {Index: 3, Label: "Tracking / LR No.", SourceField: "order.awbNo", SampleValue: "AWB5498498498"},
		4: {Index: 4, Label: "Dispatch Date", SourceField: "order.dispatchdate", SampleValue: "12 Dec 2026"},
		5: {Index: 5, Label: "Tracking Link", SourceField: "order.trackingUrl", SampleValue: "https://track.ccapl.cc/CC-2026-1089"},
	},
	"cc_delivery_review": {
		1: {Index: 1, Label: "Customer First Name", SourceField: "customer.firstName", SampleValue: "Vikram"},
	},
}

func syncTemplatesFromMetaCloudPG(ctx context.Context, a *runtime.App) map[string]any {
	mode, wabaID, accessToken, _ := resolveFullMetaSetupConfigPG(ctx, a)
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)

	if mode == "LIVE_META_CLOUD" && wabaID != "" && accessToken != "" {
		nextURL := fmt.Sprintf("https://graph.facebook.com/v21.0/%s/message_templates?fields=id,name,language,category,status,quality_score,rejected_reason,components&limit=100", url.PathEscape(wabaID))
		var allItems []map[string]any
		client := sharedHTTPClient(20 * time.Second)
		for page := 1; nextURL != "" && page <= 10; page++ {
			reqCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
			req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, nextURL, nil)
			if err != nil {
				cancel()
				break
			}
			req.Header.Set("Authorization", "Bearer "+accessToken)
			resp, err := client.Do(req)
			if err != nil {
				cancel()
				if page == 1 {
					return map[string]any{"ok": false, "mode": "LIVE_META_CLOUD", "syncedCount": 0, "message": err.Error()}
				}
				break
			}
			body, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
			_ = resp.Body.Close()
			cancel()

			var jsonResp map[string]any
			_ = json.Unmarshal(body, &jsonResp)
			if resp.StatusCode < 200 || resp.StatusCode >= 300 {
				if page == 1 {
					msg := fmt.Sprintf("Meta template sync failed (HTTP %d).", resp.StatusCode)
					if errObj, ok := jsonResp["error"].(map[string]any); ok {
						msg = firstNonEmptyStr(jdCleanStr(errObj["message"], 300), msg)
					}
					return map[string]any{"ok": false, "mode": "LIVE_META_CLOUD", "syncedCount": 0, "message": msg}
				}
				break
			}
			if itemsRaw, ok := jsonResp["data"].([]any); ok {
				for _, it := range itemsRaw {
					if m, ok := it.(map[string]any); ok {
						allItems = append(allItems, m)
					}
				}
			}
			nextURL = ""
			if paging, ok := jsonResp["paging"].(map[string]any); ok {
				if nu, ok := paging["next"].(string); ok && strings.TrimSpace(nu) != "" {
					nextURL = strings.TrimSpace(nu)
				}
			}
		}

		synced := 0
		for _, item := range allItems {
			name := strings.TrimSpace(jdCleanStr(item["name"], 256))
			if name == "" {
				continue
			}
			metaID := strings.TrimSpace(jdCleanStr(item["id"], 120))
			rawStatus := strings.ToUpper(firstNonEmptyStr(jdCleanStr(item["status"], 40), "APPROVED"))
			approvalStatus := "PENDING_APPROVAL"
			switch rawStatus {
			case "APPROVED":
				approvalStatus = "APPROVED"
			case "REJECTED":
				approvalStatus = "REJECTED"
			case "PAUSED":
				approvalStatus = "PAUSED"
			}
			quality := "GREEN"
			if qObj, ok := item["quality_score"].(map[string]any); ok {
				quality = strings.ToUpper(firstNonEmptyStr(jdCleanStr(qObj["score"], 40), "GREEN"))
			}
			var rejReason *string
			if rr := strings.TrimSpace(jdCleanStr(item["rejected_reason"], 400)); rr != "" && rr != "NONE" {
				rejReason = &rr
			}

			var headerComp, bodyComp, footerComp, btnComp map[string]any
			if comps, ok := item["components"].([]any); ok {
				for _, rc := range comps {
					c, ok := rc.(map[string]any)
					if !ok {
						continue
					}
					switch strings.ToUpper(jdCleanStr(c["type"], 30)) {
					case "HEADER":
						headerComp = c
					case "BODY":
						bodyComp = c
					case "FOOTER":
						footerComp = c
					case "BUTTONS":
						btnComp = c
					}
				}
			}

			bodyText := firstNonEmptyStr(jdCleanStr(bodyComp["text"], 4000), name)
			uniqueVars := extractUniqueVarNumsGo(bodyText)
			lowerName := strings.ToLower(name)
			var exampleVals []string
			if exObj, ok := bodyComp["example"].(map[string]any); ok {
				if bt, ok := exObj["body_text"].([]any); ok && len(bt) > 0 {
					if row0, ok := bt[0].([]any); ok {
						for _, val := range row0 {
							exampleVals = append(exampleVals, strings.TrimSpace(jdCleanStr(val, 200)))
						}
					}
				}
			}
			category := strings.ToUpper(firstNonEmptyStr(jdCleanStr(item["category"], 40), "MARKETING"))
			language := firstNonEmptyStr(jdCleanStr(item["language"], 20), "en")

			varSpecs := make([]waTemplateVarSpecDTO, 0, len(uniqueVars))
			for _, num := range uniqueVars {
				exVal := ""
				if num-1 >= 0 && num-1 < len(exampleVals) {
					exVal = exampleVals[num-1]
				}
				if specMap, ok := canonicalOrderVarSpecs[lowerName]; ok {
					if cs, ok := specMap[num]; ok {
						if exVal != "" {
							cs.SampleValue = exVal
						}
						varSpecs = append(varSpecs, cs)
						continue
					}
				}
				if category == "AUTHENTICATION" && num == 1 {
					varSpecs = append(varSpecs, waTemplateVarSpecDTO{Index: 1, Label: "Verification Code", SourceField: "custom", SampleValue: firstNonEmptyStr(exVal, "482910")})
					continue
				}
				if num == 1 {
					varSpecs = append(varSpecs, waTemplateVarSpecDTO{Index: 1, Label: "Customer First Name", SourceField: "customer.firstName", SampleValue: firstNonEmptyStr(exVal, "Rahul")})
					continue
				}
				lbl := fmt.Sprintf("Detail %d", num)
				if num == 2 {
					lbl = "Custom Message"
				}
				varSpecs = append(varSpecs, waTemplateVarSpecDTO{Index: num, Label: lbl, SourceField: "custom", SampleValue: firstNonEmptyStr(exVal, "Enter value")})
			}
			varSchemaBytes, _ := json.Marshal(varSpecs)

			headerType := "NONE"
			var headerText, headerMediaURL, footerText *string
			if headerComp != nil {
				headerType = strings.ToUpper(firstNonEmptyStr(jdCleanStr(headerComp["format"], 30), "NONE"))
				headerText = strPtrNonEmpty(jdCleanStr(headerComp["text"], 400))
				if exObj, ok := headerComp["example"].(map[string]any); ok {
					if hh, ok := exObj["header_handle"].([]any); ok && len(hh) > 0 {
						hStr := strings.TrimSpace(jdCleanStr(hh[0], 1000))
						hLow := strings.ToLower(hStr)
						if strings.HasPrefix(hLow, "http://") || strings.HasPrefix(hLow, "https://") {
							headerMediaURL = &hStr
						}
					}
				}
			}
			if footerComp != nil {
				footerText = strPtrNonEmpty(jdCleanStr(footerComp["text"], 400))
			}

			var existingID, existingBtnsJSON string
			_ = a.Pool.QueryRow(ctx, `SELECT id, COALESCE(buttons_json, '[]') FROM marketing.templates WHERE name = $1 LIMIT 1`, name).Scan(&existingID, &existingBtnsJSON)
			var prevButtons []waTemplateButtonDTO
			_ = json.Unmarshal([]byte(existingBtnsJSON), &prevButtons)

			var buttons []waTemplateButtonDTO
			if btnComp != nil {
				if rawBtns, ok := btnComp["buttons"].([]any); ok {
					for idx, rb := range rawBtns {
						bm, ok := rb.(map[string]any)
						if !ok {
							continue
						}
						btnText := firstNonEmptyStr(jdCleanStr(bm["text"], 60), "Open")
						btnType := "QUICK_REPLY"
						switch strings.ToUpper(jdCleanStr(bm["type"], 30)) {
						case "URL":
							btnType = "URL"
						case "PHONE_NUMBER":
							btnType = "PHONE_NUMBER"
						case "COPY_CODE":
							btnType = "COPY_CODE"
						}
						var matchedPrev *waTemplateButtonDTO
						for i := range prevButtons {
							if strings.EqualFold(strings.TrimSpace(prevButtons[i].Text), strings.TrimSpace(btnText)) {
								matchedPrev = &prevButtons[i]
								break
							}
						}
						btnID := fmt.Sprintf("btn_meta_%d", idx)
						var flow *waTemplateFlowActionDTO
						btnURL := strings.TrimSpace(jdCleanStr(bm["url"], 600))
						btnPhone := strings.TrimSpace(jdCleanStr(bm["phone_number"], 60))
						if matchedPrev != nil {
							if matchedPrev.ID != "" {
								btnID = matchedPrev.ID
							}
							flow = matchedPrev.FlowAction
							if btnURL == "" {
								btnURL = matchedPrev.URL
							}
							if btnPhone == "" {
								btnPhone = matchedPrev.PhoneNumber
							}
						}
						buttons = append(buttons, waTemplateButtonDTO{
							ID:          btnID,
							Type:        btnType,
							Text:        btnText,
							URL:         btnURL,
							PhoneNumber: btnPhone,
							FlowAction:  flow,
						})
					}
				}
			} else {
				buttons = prevButtons
			}
			if buttons == nil {
				buttons = []waTemplateButtonDTO{}
			}
			btnsBytes, _ := json.Marshal(buttons)

			var ctaLabel, ctaURL *string
			for _, b := range buttons {
				if b.Type == "URL" {
					ctaLabel = strPtrNonEmpty(b.Text)
					ctaURL = strPtrNonEmpty(b.URL)
					break
				}
			}

			if existingID != "" {
				_, err := a.Pool.Exec(ctx, `
					UPDATE marketing.templates
					SET meta_template_id = $1,
					    language = $2,
					    category = $3,
					    approval_status = $4,
					    meta_quality_score = $5,
					    rejection_reason = $6,
					    header_type = $7,
					    header_text = COALESCE($8, header_text),
					    header_media_url = COALESCE($9, header_media_url),
					    body_text = COALESCE($10, body_text),
					    footer_text = COALESCE($11, footer_text),
					    cta_label = COALESCE($12, cta_label),
					    cta_url = COALESCE($13, cta_url),
					    buttons_json = $14,
					    variables_schema_json = $15,
					    updated_at = $16
					WHERE id = $17
				`, metaID, language, category, approvalStatus, quality, rejReason,
					headerType, headerText, headerMediaURL, strPtrNonEmpty(jdCleanStr(bodyComp["text"], 4000)),
					footerText, ctaLabel, ctaURL, string(btnsBytes), string(varSchemaBytes), nowISO, existingID)
				if err == nil {
					synced++
				}
			} else {
				_, err := a.Pool.Exec(ctx, `
					INSERT INTO marketing.templates (
						id, name, language, category, header_type, header_text, body_text,
						header_media_url, footer_text, cta_label, cta_url, buttons_json,
						variables_schema_json, meta_template_id, meta_quality_score,
						approval_status, rejection_reason, created_by_name, updated_at, created_at
					) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, 'Meta Sync', $18, $19)
				`, randomHexID("tpl_", 4), name, language, category, headerType, headerText, bodyText,
					headerMediaURL, footerText, ctaLabel, ctaURL, string(btnsBytes),
					string(varSchemaBytes), metaID, quality, approvalStatus, rejReason, nowISO, nowISO)
				if err == nil {
					synced++
				}
			}
		}

		return map[string]any{
			"ok":          true,
			"mode":        "LIVE_META_CLOUD",
			"syncedCount": synced,
			"message":     fmt.Sprintf("Synced %d official WhatsApp templates from Meta (preserving button flow mappings).", synced),
		}
	}

	var cnt int64
	if a != nil && a.Pool != nil {
		_ = a.Pool.QueryRow(ctx, `SELECT COUNT(*) FROM marketing.templates`).Scan(&cnt)
	}
	return map[string]any{
		"ok":          true,
		"mode":        "SANDBOX_SIMULATOR",
		"syncedCount": cnt,
		"message":     "Checked local templates (Sandbox mode active. Connect live WABA ID in Facebook Setup to pull templates from Meta).",
	}
}

var tplSlugStopwords = map[string]bool{
	"a": true, "an": true, "and": true, "are": true, "as": true, "at": true, "be": true, "by": true,
	"can": true, "create": true, "customers": true, "customer": true, "draft": true, "for": true,
	"from": true, "future": true, "generate": true, "in": true, "into": true, "is": true, "it": true,
	"make": true, "message": true, "messages": true, "of": true, "on": true, "or": true, "our": true,
	"please": true, "send": true, "sending": true, "template": true, "that": true, "the": true,
	"their": true, "them": true, "this": true, "to": true, "use": true, "usecase": true,
	"usecases": true, "we": true, "which": true, "with": true, "write": true,
}

func buildCleanTemplateSlugGo(rawInput, brandPrefix string) string {
	cleaned := strings.ToLower(strings.TrimSpace(rawInput))
	cleaned = strings.TrimPrefix(cleaned, brandPrefix+"_")
	cleaned = strings.TrimSpace(reNonAlnumLower.ReplaceAllString(cleaned, " "))
	var words []string
	for _, w := range strings.Fields(cleaned) {
		if len(w) >= 2 && !tplSlugStopwords[w] {
			words = append(words, w)
			if len(words) == 4 {
				break
			}
		}
	}
	if len(words) == 0 {
		words = []string{"official", "update"}
	}
	res := brandPrefix + "_" + strings.Join(words, "_")
	if len(res) > 42 {
		res = res[:42]
	}
	return res
}

var (
	reGenAnnouncement = regexp.MustCompile(`(?i)\b(new\s+whatsapp|new\s+number|official\s+number|save\s+this\s+number|introduce\s+our|future\s+use|contact\s+number|helpline|office\s+hours|holiday|address\s+change)\b`)
	reProdMention     = regexp.MustCompile(`(?i)\b(podium|pulpit|lectern|trophy|award|machine|polisher|bender|router|tray|stand|box|price\s+list)\b`)
)

func draftMetaCompliantTemplateWithAiPG(ctx context.Context, a *runtime.App, prompt, rawCategory, rawBrand string) map[string]any {
	started := time.Now()
	category := "MARKETING"
	if rawCategory == "UTILITY" || rawCategory == "AUTHENTICATION" {
		category = rawCategory
	}
	brand := "CLASSIC_CONCEPTS"
	brandPrefix := "cc"
	brandName := "Classic Concepts"
	if rawBrand == "CLASSIC_EDGE_53" {
		brand = "CLASSIC_EDGE_53"
		brandPrefix = "ce53"
		brandName = "Classic Edge 53"
	}
	cleanPrompt := strings.TrimSpace(prompt)
	snap := getCachedEcosystemCatalogGo(ctx, a)

	isGeneral := reGenAnnouncement.MatchString(cleanPrompt) && !reProdMention.MatchString(cleanPrompt)
	var matches []ecosystemCatalogItem
	if !isGeneral {
		matches = searchEcosystemCatalogGo(snap.AllItems, cleanPrompt, 3)
	}
	topLink := ""
	if len(matches) > 0 {
		topLink = firstNonEmptyStr(matches[0].ShortURL, matches[0].URL)
	}

	adminKey, _ := resolveSharedAnthropicAPIKeyPG(ctx, a, "admin")
	if adminKey == "" {
		adminKey, _ = resolveSharedAnthropicAPIKeyPG(ctx, a, "client")
	}

	var lastErr string
	var lastUsage *aiTokenUsage
	if adminKey != "" {
		sysPrompt := `You design executive, high-converting, Meta WhatsApp Cloud API compliant templates for Classic Concepts & Classic Edge 53 using the Brand Name, Brand Prefix, and Category provided in the user turn.

STRICT TEMPLATE DESIGN & META APPROVAL RULES:
1. TAILOR DIRECTLY TO THE ADMIN'S GOAL:
   - Write the exact message the admin asked for! Never fall back to generic copy if the admin asked for something specific.
2. SHORT, MEANINGFUL TEMPLATE NAME (CRITICAL):
   - "name" MUST be a short 2 to 4 word descriptive identifier in lowercase_snake_case prefixed with "<Brand Prefix>_".
3. EXECUTIVE WHATSAPP FORMATTING & META VARIABLE RULES:
   - Body text MUST NOT start or end with a {{variable}} and MUST NOT place {{1}} {{2}} side by side.
   - Number variables sequentially starting at {{1}} (usually {{1}} = Customer First Name).
   - Format cleanly with *single-asterisk bold* and plain everyday English. Zero em-dashes, zero double-hyphens, zero robotic buzzwords.
4. FOOTER & QUICK REPLY BUTTONS:
   - For MARKETING: footerText MUST include opt-out ("<Brand Name> • Reply STOP to opt out"). For UTILITY: "<Brand Name>".
   - Include 2 or 3 relevant QUICK_REPLY buttons (<= 22 chars each) mapped to deterministic flowAction.

Return ONLY valid JSON:
{
  "name": "<brandPrefix>_short_topic_slug",
  "category": "MARKETING | UTILITY",
  "headerText": "Clean Title <= 55 chars",
  "bodyText": "Hello {{1}},\n\nBody...",
  "footerText": "Footer",
  "variablesSchema": [{ "index": 1, "label": "Customer First Name", "sourceField": "customer.firstName", "sampleValue": "Rahul" }],
  "buttons": [{ "type": "QUICK_REPLY", "text": "Talk to Team", "flowAction": { "actionType": "ASSIGN_TEAM", "teamId": "team_sales", "replyText": "Connecting you now." } }]
}`
		userMsg := fmt.Sprintf("Admin Prompt: %s\nCategory: %s\nBrand Name: %s\nBrand Prefix: %s", cleanPrompt, category, brandName, brandPrefix)
		if topLink != "" {
			userMsg += "\nOptional catalog shortlink (include ONLY if relevant to the prompt): " + topLink
		} else {
			userMsg += "\nDo NOT insert random product catalog links unless requested."
		}

		res := callClaudeHaikuMessagesGo(ctx, claudeCallParams{
			APIKey:          adminKey,
			System:          sysPrompt,
			Messages:        []claudeMessageInput{{Role: "user", Content: userMsg}},
			MaxTokens:       900,
			Effort:          "low",
			DisableThinking: true,
			TimeoutMs:       24000,
		})
		lastUsage = res.Usage
		if res.Ok {
			var parsed struct {
				Name            string                 `json:"name"`
				HeaderText      string                 `json:"headerText"`
				BodyText        string                 `json:"bodyText"`
				FooterText      string                 `json:"footerText"`
				VariablesSchema []waTemplateVarSpecDTO `json:"variablesSchema"`
				Buttons         []waTemplateButtonDTO  `json:"buttons"`
			}
			if parseClaudeJSONGo(res.Text, &parsed) && strings.TrimSpace(parsed.BodyText) != "" {
				rawName := normalizeTemplateSlugGo(parsed.Name)
				words := strings.Split(strings.Trim(rawName, "_"), "_")
				if rawName == "" || len(words) > 6 || strings.Contains(rawName, "create_a_message") || strings.Contains(rawName, "write_a_message") {
					rawName = buildCleanTemplateSlugGo(firstNonEmptyStr(rawName, cleanPrompt), brandPrefix)
				} else if !strings.HasPrefix(rawName, brandPrefix+"_") {
					rawName = brandPrefix + "_" + rawName
					if len(rawName) > 48 {
						rawName = rawName[:48]
					}
				}
				cleanBody := formatWhatsAppOutboundTextGo(parsed.BodyText)
				if reTplStartsWithVar.MatchString(cleanBody) {
					cleanBody = "Hello " + cleanBody
				}
				if reTplEndsWithVar.MatchString(cleanBody) {
					cleanBody += "."
				}
				varNums := extractUniqueVarNumsGo(cleanBody)
				vars := make([]waTemplateVarSpecDTO, 0, len(varNums))
				for _, num := range varNums {
					v := waTemplateVarSpecDTO{Index: num, Label: fmt.Sprintf("Variable %d", num), SourceField: "customer.firstName", SampleValue: "Rahul"}
					if num != 1 {
						v.SampleValue = "CC-2026"
					}
					for _, pv := range parsed.VariablesSchema {
						if pv.Index == num {
							if pv.Label != "" {
								v.Label = pv.Label
							}
							if pv.SourceField != "" {
								v.SourceField = pv.SourceField
							}
							if pv.SampleValue != "" {
								v.SampleValue = pv.SampleValue
							}
							break
						}
					}
					vars = append(vars, v)
				}
				btns := parsed.Buttons
				if len(btns) > 4 {
					btns = btns[:4]
				}
				for i := range btns {
					btns[i].ID = fmt.Sprintf("btn_ai_%d_%d", i, time.Now().UnixMilli())
					if btns[i].Type != "URL" {
						btns[i].Type = "QUICK_REPLY"
					}
					btns[i].Text = strings.ReplaceAll(sanitizePlainEnglishGo(firstNonEmptyStr(btns[i].Text, "Learn More")), "*", "")
					if len(btns[i].Text) > 24 {
						btns[i].Text = btns[i].Text[:24]
					}
				}
				hdr := strings.ReplaceAll(sanitizePlainEnglishGo(parsed.HeaderText), "*", "")
				if len(hdr) > 58 {
					hdr = hdr[:58]
				}
				hdrType := "NONE"
				if hdr != "" {
					hdrType = "TEXT"
				}
				defFoot := brandName
				if category == "MARKETING" {
					defFoot = brandName + " \u2022 Reply STOP to opt out"
				}
				foot := strings.ReplaceAll(sanitizePlainEnglishGo(firstNonEmptyStr(parsed.FooterText, defFoot)), "*", "")
				if len(foot) > 58 {
					foot = foot[:58]
				}
				recordAndBroadcastAiLogPG(ctx, a, aiTraceLogEntry{
					Website:                "WHATSAPP_HUB",
					WebsiteLabel:           "Classic Concepts WhatsApp Hub",
					Feature:                "Meta Template AI Drafter",
					Actor:                  "Templates Studio Admin",
					Question:               cleanPrompt,
					Model:                  lockedClaudeModel,
					Effort:                 "medium",
					OutcomeSource:          "LIVE_AI",
					ResponseCacheStatus:    "BYPASS",
					CatalogCacheStatus:     snap.CCCacheTier,
					ProductLookupTriggered: !isGeneral,
					ProductLookupQuery:     cleanPrompt,
					Response:               fmt.Sprintf("[%s] Header: %s\n\n%s", rawName, hdr, cleanBody),
					DurationMs:             time.Since(started).Milliseconds(),
					TokenUsage:             res.Usage,
				})
				return map[string]any{
					"name":            rawName,
					"category":        category,
					"headerType":      hdrType,
					"headerText":      hdr,
					"bodyText":        cleanBody,
					"footerText":      foot,
					"variablesSchema": vars,
					"buttons":         btns,
					"complianceNotes": []string{
						"Drafted by Claude Haiku 5.5 with sequential Meta variables.",
						"Quick Reply buttons pre-mapped to deterministic Flow Actions so AI credits are protected.",
					},
				}
			}
			lastErr = "Claude output could not be parsed as template JSON."
		} else {
			lastErr = res.Error
		}
	} else {
		lastErr = "Anthropic API key is not configured."
	}

	_ = brand
	cleanSlug := buildCleanTemplateSlugGo(cleanPrompt, brandPrefix)
	isUtility := category == "UTILITY"
	fbLink := topLink
	if fbLink == "" {
		if brand == "CLASSIC_EDGE_53" {
			fbLink = "https://ccapl.cc/ce53mc"
		} else {
			fbLink = "https://ccapl.cc/podium"
		}
	}

	fbHeader := brandName + " Updates"
	if isGeneral {
		fbHeader = "Official " + brandName + " WhatsApp"
	} else if isUtility {
		fbHeader = brandName + " Service Update"
	}

	var fbBody string
	var fbVars []waTemplateVarSpecDTO
	if isGeneral {
		fbBody = fmt.Sprintf("Hello {{1}},\n\nPlease save this number as our *official %s WhatsApp desk* for all future enquiries, custom quotes, and live order updates.\n\nTap an option below anytime you need assistance from our team.", brandName)
		fbVars = []waTemplateVarSpecDTO{{Index: 1, Label: "Customer First Name", SourceField: "customer.firstName", SampleValue: "Rahul"}}
	} else if isUtility {
		fbBody = fmt.Sprintf("Hello {{1}}, we have reviewed your request with *%s* (Ref {{2}}). Tap an option below to check status or connect directly with our team.", brandName)
		fbVars = []waTemplateVarSpecDTO{
			{Index: 1, Label: "Customer First Name", SourceField: "customer.firstName", SampleValue: "Rahul"},
			{Index: 2, Label: "Order or Reference ID", SourceField: "order.latestNumber", SampleValue: "CC-2026"},
		}
	} else {
		mid := "\n\n"
		if topLink != "" {
			mid = fmt.Sprintf(" Explore matching options here:\n%s\n\n", fbLink)
		}
		fbBody = fmt.Sprintf("Hello {{1}}, thank you for connecting with *%s*.%sTap a button below for pricing details or to speak directly with our Sales Team.", brandName, mid)
		fbVars = []waTemplateVarSpecDTO{{Index: 1, Label: "Customer First Name", SourceField: "customer.firstName", SampleValue: "Rahul"}}
	}

	fbFooter := brandName + " \u2022 Reply STOP to opt out"
	if isUtility {
		fbFooter = brandName
	}

	btns := []waTemplateButtonDTO{
		{
			ID:   "btn_qr_1",
			Type: "QUICK_REPLY",
			Text: func() string {
				if isGeneral {
					return "Save & Say Hi"
				}
				if isUtility {
					return "Track Order"
				}
				return "Get Price List"
			}(),
			FlowAction: &waTemplateFlowActionDTO{
				ActionType: "AUTO_REPLY",
				ReplyText:  fmt.Sprintf("Here is the direct link to view models and specifications:\n%s\n\nLet us know the quantity you need!", fbLink),
			},
		},
		{
			ID:   "btn_qr_2",
			Type: "QUICK_REPLY",
			Text: "Talk to Sales",
			FlowAction: &waTemplateFlowActionDTO{
				ActionType: "ASSIGN_TEAM",
				TeamID:     "team_sales",
				ReplyText:  "Connecting you to our *Sales Team* right away. A specialist will reply here shortly.",
			},
		},
	}
	if !isUtility {
		btns = append(btns, waTemplateButtonDTO{
			ID:         "btn_qr_3",
			Type:       "QUICK_REPLY",
			Text:       "Stop Updates",
			FlowAction: &waTemplateFlowActionDTO{ActionType: "OPT_OUT_DND"},
		})
	}

	errPtr := &lastErr
	recordAndBroadcastAiLogPG(ctx, a, aiTraceLogEntry{
		Website:             "WHATSAPP_HUB",
		WebsiteLabel:        "Classic Concepts WhatsApp Hub",
		Feature:             "Meta Template AI Drafter",
		Actor:               "Templates Studio Admin",
		Question:            cleanPrompt,
		Model:               lockedClaudeModel + " -> local-fallback",
		Effort:              "medium",
		OutcomeSource:       "LOCAL_FALLBACK",
		ResponseCacheStatus: "BYPASS",
		CatalogCacheStatus:  snap.CCCacheTier,
		Response:            fmt.Sprintf("[%s] Header: %s\n\n%s", cleanSlug, fbHeader, fbBody),
		DurationMs:          time.Since(started).Milliseconds(),
		TokenUsage:          lastUsage,
		Error:               errPtr,
	})

	return map[string]any{
		"name":            cleanSlug,
		"category":        category,
		"headerType":      "TEXT",
		"headerText":      fbHeader,
		"bodyText":        fbBody,
		"footerText":      fbFooter,
		"variablesSchema": fbVars,
		"buttons":         btns,
		"complianceNotes": []string{
			"Follows strict Meta Utility/Marketing rules (no leading/trailing variables, sequential placeholders).",
			"Quick Reply buttons pre-mapped to Flow Manager actions.",
		},
	}
}
