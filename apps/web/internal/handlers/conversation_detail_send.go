package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

type detailConvRow struct {
	ID                  string
	CustomerPhone       string
	CustomerName        string
	CustomerID          *string
	Status              string
	Priority            string
	SmartCategory       string
	AssignedStaffID     *string
	AssignedStaffName   *string
	AssignedTeamID      *string
	AssignedTeamName    *string
	EscalationLevel     string
	WaitingSince        *string
	LastResponseSeconds *int64
	LastMessagePreview  string
	WindowExpiresAt     *string
	CollaboratorsJSON   *string
	PinnedAt            *string
	ResolvedAt          *string
}

type convActionCtx struct {
	ID     string
	User   *auth.AuthenticatedUser
	Body   map[string]any
	Conv   detailConvRow
	NowMs  int64
	NowISO string
}

type outboundAttachmentSpec struct {
	MediaID     string
	WaMediaID   string
	MediaType   string // IMAGE | VIDEO | DOCUMENT | AUDIO
	URL         string
	FileName    string
	MimeType    string
	SizeBytes   int64
	ProductName string
	VariantName string
}

type outboundLocationPinSpec struct {
	Latitude  float64 `json:"latitude"`
	Longitude float64 `json:"longitude"`
	Name      string  `json:"name"`
	Address   string  `json:"address"`
	MapsURL   string  `json:"mapsUrl"`
}

var (
	reDetailMultiSpaces = regexp.MustCompile(` {4,}`)
	reDetailCRLFTab     = regexp.MustCompile(`[\r\n\t]+`)
	reDetailDynBtn      = regexp.MustCompile(`\{\{1\}\}`)
)

func loadDetailConvRowPG(ctx context.Context, a *runtime.App, id string) (detailConvRow, bool) {
	var c detailConvRow
	if a == nil || a.Pool == nil || id == "" {
		return c, false
	}
	err := a.Pool.QueryRow(ctx, `
		SELECT id, customer_phone, customer_name, customer_id,
		       COALESCE(status, 'OPEN'), COALESCE(priority, 'NORMAL'),
		       COALESCE(smart_category, 'General Enquiry'),
		       assigned_staff_id, assigned_staff_name,
		       assigned_team_id, assigned_team_name,
		       COALESCE(escalation_level, 'P0'), waiting_since,
		       last_response_seconds, COALESCE(last_message_preview, ''),
		       window_expires_at, collaborators_json, pinned_at, resolved_at
		FROM conversations.conversations
		WHERE id = $1
		LIMIT 1
	`, id).Scan(
		&c.ID, &c.CustomerPhone, &c.CustomerName, &c.CustomerID,
		&c.Status, &c.Priority, &c.SmartCategory,
		&c.AssignedStaffID, &c.AssignedStaffName,
		&c.AssignedTeamID, &c.AssignedTeamName,
		&c.EscalationLevel, &c.WaitingSince,
		&c.LastResponseSeconds, &c.LastMessagePreview,
		&c.WindowExpiresAt, &c.CollaboratorsJSON, &c.PinnedAt, &c.ResolvedAt,
	)
	if err != nil || c.ID == "" {
		return c, false
	}
	return c, true
}

func HandleConversationDetailPOST(a *runtime.App, w http.ResponseWriter, r *http.Request, id string) {
	ctx := r.Context()
	user, ok := requirePermission(a, w, r, "inbox:reply")
	if !ok {
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Conversation not found."})
		return
	}
	defer func() {
		invalidateConversationDetailCachePG(a, id)
		invalidateOperationalReadCachesPG(a)
		invalidateConversationDrawerCachePG(a)
		invalidateBadgesCachePG(a)
	}()

	rawBytes, err := runtime.ReadLimitedBody(r, 4<<20)
	if err != nil {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Invalid JSON body"})
		return
	}
	var body map[string]any
	if json.Unmarshal(rawBytes, &body) != nil || body == nil {
		body = map[string]any{}
	}

	cRow, ok := loadDetailConvRowPG(ctx, a, id)
	if !ok {
		runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Conversation not found."})
		return
	}

	now := time.Now().UTC()
	ac := &convActionCtx{
		ID:     id,
		User:   user,
		Body:   body,
		Conv:   cRow,
		NowMs:  now.UnixMilli(),
		NowISO: now.Format(time.RFC3339Nano),
	}

	action := firstNonEmptyStr(anyToStr(body["action"]), "send_message")
	switch action {
	case "polish_message":
		handleConvPolishMessagePG(ctx, a, w, ac)
	case "translate_messages":
		handleConvTranslateMessagesPG(ctx, a, w, ac)
	case "translate_draft":
		handleConvTranslateDraftPG(ctx, a, w, ac)
	case "transcribe_voice_note":
		handleConvTranscribeVoiceNotePG(ctx, a, w, ac)
	case "extract_media_specs":
		handleConvExtractMediaSpecsPG(ctx, a, w, ac)
	case "send_message":
		handleConvSendMessagePG(ctx, a, w, ac)
	case "retry_message":
		handleConvRetryMessagePG(ctx, a, w, ac)
	case "simulate_customer_read":
		handleConvSimulateCustomerReadPG(ctx, a, w, ac)
	case "add_internal_note":
		handleConvAddInternalNotePG(ctx, a, w, ac)
	case "send_note_in_chat":
		handleConvSendNoteInChatPG(ctx, a, w, ac)
	case "confirm_acrio_note_action":
		handleConvConfirmAcrioNoteActionPG(ctx, a, w, ac)
	case "attach_company_doc_to_acrio_note":
		handleConvAttachCompanyDocToNotePG(ctx, a, w, ac)
	case "claim_assignment", "take_over_from_acrio", "take_over_chat":
		handleConvClaimOrTakeOverPG(ctx, a, w, ac, action)
	case "add_collaborator":
		handleConvAddCollaboratorPG(ctx, a, w, ac)
	case "remove_collaborator":
		handleConvRemoveCollaboratorPG(ctx, a, w, ac)
	case "generate_summary":
		handleConvGenerateSummaryPG(ctx, a, w, ac)
	case "return_to_acrio":
		handleConvReturnToAcrioPG(ctx, a, w, ac)
	case "smart_assign":
		handleConvSmartAssignPG(ctx, a, w, ac)
	case "assign_staff":
		if anyToStr(body["staffId"]) == "ACRIO" {
			handleConvReturnToAcrioPG(ctx, a, w, ac)
		} else {
			handleConvAssignStaffPG(ctx, a, w, ac)
		}
	case "smart_resolve":
		handleConvSmartResolvePG(ctx, a, w, ac)
	case "reopen":
		handleConvReopenPG(ctx, a, w, ac)
	case "pin_chat":
		handleConvTogglePinPG(ctx, a, w, ac, true)
	case "unpin_chat":
		handleConvTogglePinPG(ctx, a, w, ac, false)
	case "mark_unread":
		handleConvSetUnreadPG(ctx, a, w, ac, true)
	case "mark_read":
		handleConvSetUnreadPG(ctx, a, w, ac, false)
	case "update_customer_profile":
		handleConvUpdateCustomerProfilePG(ctx, a, w, ac)
	case "add_order":
		handleConvAddOrderPG(ctx, a, w, ac)
	case "save_order_tracking", "send_order_tracking":
		handleConvOrderTrackingPG(ctx, a, w, ac, action)
	default:
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Unsupported action",
		})
	}
}

func parseOutboundAttachmentGo(body map[string]any) *outboundAttachmentSpec {
	rawAtt, ok := body["attachment"].(map[string]any)
	if !ok || rawAtt == nil {
		return nil
	}
	rawURL := strings.TrimSpace(anyToStr(rawAtt["url"]))
	if rawURL == "" {
		return nil
	}
	mt := strings.ToUpper(strings.TrimSpace(anyToStr(rawAtt["mediaType"])))
	switch mt {
	case "IMAGE", "VIDEO", "DOCUMENT", "AUDIO":
	default:
		mt = "DOCUMENT"
	}
	mimeType := strings.TrimSpace(anyToStr(rawAtt["mimeType"]))
	fileName := strings.TrimSpace(anyToStr(rawAtt["fileName"]))
	if mt == "AUDIO" && !resolveAudioContainerSupportsWhatsAppGo(mimeType, fileName) {
		mt = "DOCUMENT"
	}
	var sz int64
	if f, ok := rawAtt["sizeBytes"].(float64); ok && f > 0 {
		sz = int64(f)
	}
	return &outboundAttachmentSpec{
		MediaID:     strings.TrimSpace(anyToStr(rawAtt["mediaId"])),
		WaMediaID:   strings.TrimSpace(anyToStr(rawAtt["waMediaId"])),
		MediaType:   mt,
		URL:         rawURL,
		FileName:    fileName,
		MimeType:    mimeType,
		SizeBytes:   sz,
		ProductName: strings.TrimSpace(anyToStr(rawAtt["productName"])),
		VariantName: strings.TrimSpace(anyToStr(rawAtt["variantName"])),
	}
}

func parseLocationPinGo(body map[string]any) *outboundLocationPinSpec {
	rawLoc, ok := body["locationPin"].(map[string]any)
	if !ok || rawLoc == nil {
		return nil
	}
	latF, okLat := anyToFloat64(rawLoc["latitude"])
	lngF, okLng := anyToFloat64(rawLoc["longitude"])
	if !okLat || !okLng {
		return nil
	}
	return &outboundLocationPinSpec{
		Latitude:  latF,
		Longitude: lngF,
		Name:      firstNonEmptyStr(strings.TrimSpace(anyToStr(rawLoc["name"])), "Classic Concepts Acrylic Private Limited"),
		Address:   firstNonEmptyStr(strings.TrimSpace(anyToStr(rawLoc["address"])), "1-6-44/2 Muthyam Reddy Estate, Yadamma Nagar, Kanajiguda, Alwal, Secunderabad, Telangana 500015"),
		MapsURL:   firstNonEmptyStr(strings.TrimSpace(anyToStr(rawLoc["mapsUrl"])), fmt.Sprintf("https://maps.google.com/?q=%v,%v", latF, lngF)),
	}
}

func anyToFloat64(v any) (float64, bool) {
	switch x := v.(type) {
	case float64:
		return x, true
	case int64:
		return float64(x), true
	case int:
		return float64(x), true
	case string:
		f, err := strconv.ParseFloat(strings.TrimSpace(x), 64)
		return f, err == nil
	default:
		return 0, false
	}
}

func resolveQuotedReplyPG(ctx context.Context, a *runtime.App, conversationID string, body map[string]any) map[string]any {
	rawReplyObj, _ := body["replyTo"].(map[string]any)
	reqMsgID := firstNonEmptyStr(strings.TrimSpace(anyToStr(body["replyToMessageId"])), strings.TrimSpace(anyToStr(rawReplyObj["messageId"])))

	if reqMsgID != "" && !strings.HasPrefix(reqMsgID, "optimistic_") && a != nil && a.Pool != nil {
		var (
			id, senderNm, senderTyp, dir, msgTyp, msgBody string
			waID, metaRaw                                 *string
		)
		err := a.Pool.QueryRow(ctx, `
			SELECT id, wa_message_id, COALESCE(sender_name, ''), COALESCE(sender_type, ''),
			       COALESCE(direction, ''), COALESCE(message_type, 'TEXT'), COALESCE(body, ''), metadata_json
			FROM conversations.messages
			WHERE id = $1 AND conversation_id = $2
			LIMIT 1
		`, reqMsgID, conversationID).Scan(&id, &waID, &senderNm, &senderTyp, &dir, &msgTyp, &msgBody, &metaRaw)
		if err == nil && id != "" {
			var mediaType, mediaURL, fileName, mimeType *string
			metaMap := map[string]any{}
			if metaRaw != nil && strings.TrimSpace(*metaRaw) != "" {
				_ = json.Unmarshal([]byte(*metaRaw), &metaMap)
			}
			nestedMedia, _ := metaMap["media"].(map[string]any)
			switch msgTyp {
			case "IMAGE", "VIDEO", "AUDIO", "DOCUMENT":
				mt := msgTyp
				mediaType = &mt
			default:
				mtStr := strings.ToUpper(strings.TrimSpace(anyToStr(metaMap["mediaType"])))
				if mtStr == "IMAGE" || mtStr == "VIDEO" || mtStr == "AUDIO" || mtStr == "DOCUMENT" {
					mediaType = &mtStr
				}
			}
			mURL := firstNonEmptyStr(anyToStr(metaMap["mediaUrl"]), anyToStr(metaMap["imageUrl"]), anyToStr(nestedMedia["downloadUrl"]))
			if mURL == "" {
				mID := firstNonEmptyStr(anyToStr(metaMap["mediaId"]), anyToStr(nestedMedia["mediaId"]))
				if mID != "" {
					mURL = "/api/media/" + mID
				}
			}
			if mURL != "" {
				mediaURL = &mURL
			}
			fn := firstNonEmptyStr(anyToStr(metaMap["fileName"]), anyToStr(metaMap["filename"]), anyToStr(nestedMedia["filename"]))
			if fn != "" {
				fileName = &fn
			}
			mm := firstNonEmptyStr(anyToStr(metaMap["mimeType"]), anyToStr(nestedMedia["mimeType"]))
			if mm != "" {
				mimeType = &mm
			}
			snippet := msgBody
			if len(snippet) > 280 {
				snippet = snippet[:280]
			}
			var waIDStr any
			if waID != nil && strings.TrimSpace(*waID) != "" {
				waIDStr = strings.TrimSpace(*waID)
			}
			return map[string]any{
				"messageId":   id,
				"waMessageId": waIDStr,
				"senderName": senderNm,
				"senderType": senderTyp,
				"direction":  dir,
				"body":       snippet,
				"mediaType":  mediaType,
				"mediaUrl":   mediaURL,
				"fileName":   fileName,
				"mimeType":   mimeType,
			}
		}
	}

	if rawReplyObj != nil && (strings.TrimSpace(anyToStr(rawReplyObj["body"])) != "" || rawReplyObj["mediaUrl"] != nil || rawReplyObj["mediaType"] != nil) {
		var mIDVal any
		if reqMsgID != "" {
			mIDVal = reqMsgID
		}
		var waVal any
		if w := strings.TrimSpace(anyToStr(rawReplyObj["waMessageId"])); w != "" {
			waVal = w
		}
		mt := strings.ToUpper(strings.TrimSpace(anyToStr(rawReplyObj["mediaType"])))
		var mtVal any
		if mt == "IMAGE" || mt == "VIDEO" || mt == "AUDIO" || mt == "DOCUMENT" {
			mtVal = mt
		}
		snippet := anyToStr(rawReplyObj["body"])
		if len(snippet) > 280 {
			snippet = snippet[:280]
		}
		return map[string]any{
			"messageId":   mIDVal,
			"waMessageId": waVal,
			"senderName":  firstNonEmptyStr(anyToStr(rawReplyObj["senderName"]), "Message"),
			"senderType":  anyToStr(rawReplyObj["senderType"]),
			"direction":   anyToStr(rawReplyObj["direction"]),
			"body":        snippet,
			"mediaType":   mtVal,
			"mediaUrl":    rawReplyObj["mediaUrl"],
			"fileName":    rawReplyObj["fileName"],
			"mimeType":    rawReplyObj["mimeType"],
		}
	}
	return nil
}

func cleanDetailTemplateParamText(v any) string {
	s := reDetailCRLFTab.ReplaceAllString(anyToStr(v), " ")
	s = reDetailMultiSpaces.ReplaceAllString(s, " ")
	return strings.TrimSpace(s)
}

func sanitizeTemplateComponentsGo(rawComps []map[string]any) []map[string]any {
	if len(rawComps) == 0 {
		return nil
	}
	out := make([]map[string]any, 0, len(rawComps))
	for _, m := range rawComps {
		if m == nil {
			continue
		}
		if params, hasP := m["parameters"].([]any); hasP {
			cleaned := make([]map[string]any, 0, len(params))
			for _, p := range params {
				if pm, ok := p.(map[string]any); ok {
					cp := map[string]any{}
					for k, v := range pm {
						cp[k] = v
					}
					if strings.EqualFold(anyToStr(cp["type"]), "text") {
						cp["text"] = cleanDetailTemplateParamText(cp["text"])
					}
					cleaned = append(cleaned, cp)
				}
			}
			mc := map[string]any{}
			for k, v := range m {
				mc[k] = v
			}
			mc["parameters"] = cleaned
			out = append(out, mc)
		} else {
			out = append(out, m)
		}
	}
	return out
}

func handleConvSendMessagePG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx) {
	body := ac.Body
	cRow := ac.Conv
	rawText := strings.TrimSpace(anyToStr(body["text"]))
	attachment := parseOutboundAttachmentGo(body)
	locationPin := parseLocationPinGo(body)

	if rawText == "" && attachment == nil && locationPin == nil {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Message or attachment cannot be empty.",
		})
		return
	}

	text := rawText
	if text == "" {
		switch {
		case locationPin != nil:
			text = fmt.Sprintf("*%s*\n%s\n\n*Google Maps:* %s", locationPin.Name, locationPin.Address, locationPin.MapsURL)
		case attachment != nil && attachment.MediaType == "DOCUMENT" && attachment.FileName != "":
			text = "[Document] " + attachment.FileName
		case attachment != nil && attachment.MediaType == "VIDEO":
			text = "[Video] " + firstNonEmptyStr(attachment.FileName, "Video")
		case attachment != nil && attachment.MediaType == "AUDIO":
			text = "[Audio] " + firstNonEmptyStr(attachment.FileName, "Audio")
		case attachment != nil && attachment.ProductName != "":
			text = "*" + attachment.ProductName + "*"
			if attachment.VariantName != "" {
				text += " (" + attachment.VariantName + ")"
			}
		case attachment != nil:
			text = "[" + attachment.MediaType + "]"
		}
	}

	templateName := strings.TrimSpace(anyToStr(body["templateName"]))
	isTemplate := anyToStr(body["messageType"]) == "TEMPLATE" || templateName != ""
	if anyToStr(body["messageType"]) == "TEMPLATE" && templateName == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Select an approved WhatsApp template.",
		})
		return
	}
	if !isTemplate && !isWhatsAppServiceWindowOpenGo(cRow.WindowExpiresAt, time.UnixMilli(ac.NowMs).UTC()) {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":           false,
			"windowClosed": true,
			"error":        "24-hour customer service window is closed. Choose an approved WhatsApp template instead.",
		})
		return
	}

	var (
		tplLang, tplHdrType, tplHdrMedia, tplHdrLocJSON, tplButtonsJSON, tplCategory string
		hasTpl                                                                       bool
	)
	if isTemplate && templateName != "" {
		var appStatus, bodyTxt string
		var hdrTxt *string
		if a.Pool.QueryRow(ctx, `
			SELECT COALESCE(approval_status, 'APPROVED'), COALESCE(language, 'en'),
			       COALESCE(header_type, 'NONE'), header_text,
			       COALESCE(header_media_url, ''), COALESCE(header_location_json, ''),
			       COALESCE(buttons_json, '[]'), COALESCE(body_text, ''),
			       COALESCE(category, 'UTILITY')
			FROM marketing.templates
			WHERE name = $1
			LIMIT 1
		`, templateName).Scan(&appStatus, &tplLang, &tplHdrType, &hdrTxt, &tplHdrMedia, &tplHdrLocJSON, &tplButtonsJSON, &bodyTxt, &tplCategory) == nil {
			hasTpl = true
			if appStatus != "APPROVED" {
				runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
					"ok":    false,
					"error": fmt.Sprintf(`Only official Meta-APPROVED templates can be sent on WhatsApp ("%s" is %s).`, templateName, appStatus),
				})
				return
			}
		} else {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": fmt.Sprintf(`Approved WhatsApp template "%s" was not found.`, templateName),
			})
			return
		}
		if isFirstContactGreetingTemplateGo(templateName) {
			if hasExistingChatOrCustomerHistoryPG(ctx, a, ac.ID, cRow.CustomerPhone) {
				runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
					"ok":    false,
					"error": "Intro and Greeting templates can only be sent to first-time contacts. Choose an ongoing follow-up or update template for an existing customer or chat.",
				})
				return
			}
		}
	}

	tplBillCat := "UTILITY"
	switch strings.ToUpper(strings.TrimSpace(tplCategory)) {
	case "MARKETING":
		tplBillCat = "MARKETING"
	case "AUTHENTICATION":
		tplBillCat = "AUTHENTICATION"
	}

	replyMeta := resolveQuotedReplyPG(ctx, a, ac.ID, body)
	var ctaButtonMeta map[string]any
	if rawCta, ok := body["ctaButton"].(map[string]any); ok && strings.TrimSpace(anyToStr(rawCta["url"])) != "" {
		lbl := firstNonEmptyStr(strings.TrimSpace(anyToStr(rawCta["label"])), "Track Order")
		if len(lbl) > 20 {
			lbl = lbl[:20]
		}
		ctaButtonMeta = map[string]any{
			"label":        lbl,
			"url":          strings.TrimSpace(anyToStr(rawCta["url"])),
			"orderId":      anyToStr(rawCta["orderId"]),
			"providerName": anyToStr(rawCta["providerName"]),
			"awbNumber":    anyToStr(rawCta["awbNumber"]),
		}
	}

	// Build template components + validate header media
	var templateComponents []map[string]any
	if rawComps, ok := body["templateComponents"].([]any); ok {
		for _, item := range rawComps {
			if m, ok := item.(map[string]any); ok {
				if params, hasP := m["parameters"].([]any); hasP {
					cleaned := make([]map[string]any, 0, len(params))
					for _, p := range params {
						if pm, ok := p.(map[string]any); ok {
							cp := map[string]any{}
							for k, v := range pm {
								cp[k] = v
							}
							if anyToStr(cp["type"]) == "text" {
								cp["text"] = cleanDetailTemplateParamText(cp["text"])
							}
							cleaned = append(cleaned, cp)
						}
					}
					mc := map[string]any{}
					for k, v := range m {
						mc[k] = v
					}
					mc["parameters"] = cleaned
					templateComponents = append(templateComponents, mc)
				} else {
					templateComponents = append(templateComponents, m)
				}
			}
		}
	}
	if len(templateComponents) == 0 {
		var rawVars []any
		if tv, ok := body["templateVariables"].([]any); ok {
			rawVars = tv
		} else if v, ok := body["variables"].([]any); ok {
			rawVars = v
		}
		if len(rawVars) > 0 {
			params := make([]map[string]any, 0, len(rawVars))
			for _, rv := range rawVars {
				params = append(params, map[string]any{
					"type": "text",
					"text": cleanDetailTemplateParamText(rv),
				})
			}
			templateComponents = append(templateComponents, map[string]any{
				"type":       "body",
				"parameters": params,
			})
		}
	}

	if isTemplate {
		hType := strings.ToUpper(strings.TrimSpace(tplHdrType))
		rawHdrMedia := firstNonEmptyStr(strings.TrimSpace(anyToStr(body["headerMediaUrl"])), strings.TrimSpace(tplHdrMedia))
		lowHdr := strings.ToLower(rawHdrMedia)
		validHdrURL := (strings.HasPrefix(lowHdr, "http://") || strings.HasPrefix(lowHdr, "https://")) &&
			!strings.Contains(lowHdr, "localhost") && !strings.Contains(lowHdr, "127.0.0.1")
		hasHeader := false
		for _, c := range templateComponents {
			if strings.EqualFold(anyToStr(c["type"]), "header") {
				hasHeader = true
				break
			}
		}
		if !hasHeader && (hType == "IMAGE" || hType == "VIDEO" || hType == "DOCUMENT") {
			if !validHdrURL {
				runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
					"ok":    false,
					"error": fmt.Sprintf("This template requires a public HTTPS %s link in its header before WhatsApp can send it.", strings.ToLower(hType)),
				})
				return
			}
			mk := strings.ToLower(hType)
			templateComponents = append([]map[string]any{{
				"type":       "header",
				"parameters": []map[string]any{{"type": mk, mk: map[string]any{"link": rawHdrMedia}}},
			}}, templateComponents...)
		} else if !hasHeader && hType == "LOCATION" {
			locMap := map[string]any{}
			if strings.TrimSpace(tplHdrLocJSON) != "" {
				_ = json.Unmarshal([]byte(tplHdrLocJSON), &locMap)
			}
			templateComponents = append([]map[string]any{{
				"type": "header",
				"parameters": []map[string]any{{
					"type": "location",
					"location": map[string]any{
						"name":      firstNonEmptyStr(anyToStr(locMap["name"]), "Classic Concepts"),
						"address":   firstNonEmptyStr(anyToStr(locMap["address"]), "1-6-44/2 Muthyam Reddy Estate, Kanajiguda, Alwal, Secunderabad 500015"),
						"latitude":  firstNonEmptyStr(anyToStr(locMap["latitude"]), "17.4947378"),
						"longitude": firstNonEmptyStr(anyToStr(locMap["longitude"]), "78.496725"),
					},
				}},
			}}, templateComponents...)
		}
		if hasTpl && tplButtonsJSON != "" {
			var btns []map[string]any
			if json.Unmarshal([]byte(tplButtonsJSON), &btns) == nil {
				for idx, btn := range btns {
					btnType := strings.ToUpper(strings.TrimSpace(anyToStr(btn["type"])))
					idxStr := strconv.Itoa(idx)
					hasBtn := false
					for _, c := range templateComponents {
						if strings.EqualFold(anyToStr(c["type"]), "button") && anyToStr(c["index"]) == idxStr {
							hasBtn = true
							break
						}
					}
					if hasBtn {
						continue
					}
					if btnType == "COPY_CODE" {
						templateComponents = append(templateComponents, map[string]any{
							"type":       "button",
							"sub_type":   "copy_code",
							"index":      idxStr,
							"parameters": []map[string]any{{"type": "coupon_code", "coupon_code": firstNonEmptyStr(strings.TrimSpace(anyToStr(btn["exampleCode"])), "CLASSIC10")}},
						})
					} else if btnType == "URL" && (anyToStr(btn["urlType"]) == "DYNAMIC" || reDetailDynBtn.MatchString(anyToStr(btn["url"]))) {
						sfx := firstNonEmptyStr(
							anyToStr(body["buttonUrlSuffix"]),
							anyToStr(body["orderno"]),
							anyToStr(body["orderNumber"]),
							anyToStr(btn["exampleSuffix"]),
							"CC-2026",
						)
						templateComponents = append(templateComponents, map[string]any{
							"type":       "button",
							"sub_type":   "url",
							"index":      idxStr,
							"parameters": []map[string]any{{"type": "text", "text": cleanDetailTemplateParamText(sfx)}},
						})
					}
				}
			}
		}
	}

	rawSandboxFlag, _ := body["forceSandbox"].(bool)
	forceSandbox := rawSandboxFlag && (auth.IsDevRole(ac.User.Role) || (a != nil && a.Cfg != nil && a.Cfg.WhatsAppForceSandbox))
	locationOnly := locationPin != nil && rawText == "" && attachment == nil && templateName == "" && ctaButtonMeta == nil
	var pinSend *sendWhatsAppCloudMessageResult
	var pinMsgID *string
	if locationPin != nil && templateName == "" {
		res := sendWhatsAppCloudMessagePG(ctx, a, sendWhatsAppCloudMessageInput{
			ToPhone:  cRow.CustomerPhone,
			BodyText: fmt.Sprintf("%s\n%s\n%s", locationPin.Name, locationPin.Address, locationPin.MapsURL),
			Location: &sendWhatsAppLocationInput{
				Name:      locationPin.Name,
				Address:   locationPin.Address,
				Latitude:  locationPin.Latitude,
				Longitude: locationPin.Longitude,
			},
			ForceSandbox: forceSandbox,
		})
		pinSend = &res

		// Persist/upgrade the location row immediately before any follow-up send so early Meta status webhooks never spawn a placeholder bubble.
		pID := randomHexID("msg_loc_", 4)
		pinMetaMap := map[string]any{"locationPin": locationPin}
		if !pinSend.Ok {
			pSum, pSug := explainMetaWhatsAppErrorGo(pinSend.MetaErrorCode, pinSend.Error)
			if pinSend.MetaErrorCode > 0 {
				pinMetaMap["errorCode"] = strconv.Itoa(pinSend.MetaErrorCode)
			}
			pinMetaMap["errorMessage"] = firstNonEmptyStr(pSum, pinSend.Error, "Location failed to send.")
			if pSug != "" {
				pinMetaMap["errorDetails"] = pSug
			}
		}
		pinBody := fmt.Sprintf("Location: %s (%s)", locationPin.Name, locationPin.MapsURL)
		upgradedPin := false
		if pinSend.WaMessageID != "" {
			var exPinID string
			var exPinMeta *string
			if a.Pool.QueryRow(ctx, `SELECT id, metadata_json FROM conversations.messages WHERE wa_message_id = $1 LIMIT 1`, pinSend.WaMessageID).Scan(&exPinID, &exPinMeta) == nil && exPinID != "" {
				pID = exPinID
				merged := map[string]any{}
				if exPinMeta != nil && strings.TrimSpace(*exPinMeta) != "" {
					_ = json.Unmarshal([]byte(*exPinMeta), &merged)
				}
				for k, v := range pinMetaMap {
					merged[k] = v
				}
				merged["syncedFromMetaStatus"] = false
				merged["externalOutbound"] = false
				pinMetaMap = merged
				upgradedPin = true
			}
		}
		pinMetaBytes, _ := json.Marshal(pinMetaMap)
		if upgradedPin {
			_, _ = a.Pool.Exec(ctx, `
				UPDATE conversations.messages
				SET sender_type = 'STAFF',
				    sender_staff_id = $1,
				    sender_name = $2,
				    message_type = 'LOCATION',
				    billing_category = 'FREE_CHAT',
				    body = $3,
				    metadata_json = $4
				WHERE id = $5
			`, ac.User.ID, ac.User.Name, pinBody, string(pinMetaBytes), pID)
		} else {
			var pinWaArg *string
			if pinSend.WaMessageID != "" {
				wID := pinSend.WaMessageID
				pinWaArg = &wID
			}
			_, _ = a.Pool.Exec(ctx, `
				INSERT INTO conversations.messages (
					id, conversation_id, direction, sender_type, sender_staff_id, sender_name, message_type,
					billing_category, body, metadata_json, wa_message_id, delivery_status, created_at
				) VALUES ($1, $2, 'OUTBOUND', 'STAFF', $3, $4, 'LOCATION', 'FREE_CHAT', $5, $6, $7, $8, $9)
			`, pID, ac.ID, ac.User.ID, ac.User.Name, pinBody, string(pinMetaBytes), pinWaArg, pinSend.DeliveryStatus, ac.NowISO)
		}
		if pinSend.WaMessageID != "" {
			_, _ = a.Pool.Exec(ctx, `
				DELETE FROM conversations.messages
				WHERE conversation_id = $1 AND wa_message_id = $2 AND id != $3 AND metadata_json LIKE '%"externalOutbound":true%'
			`, ac.ID, pinSend.WaMessageID, pID)
		}
		pinMsgID = &pID
		if a.Hub != nil {
			a.Hub.Emit("message:new", map[string]any{
				"conversationId": ac.ID,
				"messageId":      pID,
				"waMessageId":    pinSend.WaMessageID,
				"deliveryStatus": pinSend.DeliveryStatus,
				"senderName":     ac.User.Name,
				"text":           "Location: " + locationPin.Name,
			})
		}
	}

	if attachment != nil && !forceSandbox && templateName == "" {
		resolvedWaID, canLive := ensureMetaWaMediaIDForLocalPG(ctx, a, attachment.WaMediaID, attachment.MediaID, attachment.URL, attachment.MimeType, attachment.FileName)
		if !canLive {
			runtime.WriteJSON(w, http.StatusBadGateway, map[string]any{
				"ok":    false,
				"error": "Could not upload attachment to WhatsApp. Please try uploading again.",
			})
			return
		}
		if resolvedWaID != "" {
			attachment.WaMediaID = resolvedWaID
		}
	}

	var sendRes sendWhatsAppCloudMessageResult
	if locationOnly && pinSend != nil {
		sendRes = *pinSend
	} else if templateName != "" {
		langCode := firstNonEmptyStr(strings.TrimSpace(anyToStr(body["languageCode"])), strings.TrimSpace(tplLang), "en")
		tplRes := sendWhatsAppCloudTemplatePG(ctx, a, sendWhatsAppTemplateInput{
			ToPhone:            cRow.CustomerPhone,
			BodyText:           text,
			TemplateName:       templateName,
			LanguageCode:       langCode,
			TemplateComponents: templateComponents,
			ForceSandbox:       forceSandbox,
			SkipAutoChatRecord: true,
		})
		sendRes = sendWhatsAppCloudMessageResult{
			Ok:             tplRes.Ok,
			WaMessageID:    tplRes.WaMessageID,
			Mode:           tplRes.Mode,
			DeliveryStatus: tplRes.DeliveryStatus,
			Error:          tplRes.Error,
			MetaErrorCode:  tplRes.MetaErrorCode,
		}
	} else {
		inMsg := sendWhatsAppCloudMessageInput{
			ToPhone:        cRow.CustomerPhone,
			BodyText:       formatWhatsAppOutboundTextGo(text),
			ReplyToWaMsgID: anyToStr(replyMeta["waMessageId"]),
			ForceSandbox:   forceSandbox,
		}
		if attachment != nil {
			inMsg.MediaType = attachment.MediaType
			inMsg.MediaID = attachment.WaMediaID
			inMsg.MediaURL = attachment.URL
			inMsg.FileName = attachment.FileName
			inMsg.MimeType = attachment.MimeType
			inMsg.BodyText = formatWhatsAppOutboundTextGo(rawText)
		}
		if ctaButtonMeta != nil {
			inMsg.CTAButton = &sendWhatsAppCTAButtonInput{
				DisplayText: anyToStr(ctaButtonMeta["label"]),
				URL:         anyToStr(ctaButtonMeta["url"]),
				FooterText:  "Classic Concepts & Classic Edge 53",
			}
		}
		sendRes = sendWhatsAppCloudMessagePG(ctx, a, inMsg)
	}

	if sendRes.UsedDocumentFallback && attachment != nil {
		attachment.MediaType = "DOCUMENT"
	}

	friendlyErrSum, friendlyErrSug := "", ""
	if !sendRes.Ok {
		friendlyErrSum, friendlyErrSug = explainMetaWhatsAppErrorGo(sendRes.MetaErrorCode, sendRes.Error)
	}

	metaMap := map[string]any{}
	if replyMeta != nil {
		metaMap["replyTo"] = replyMeta
	}
	if ctaButtonMeta != nil {
		metaMap["ctaButton"] = ctaButtonMeta
	}
	// Only store locationPin on the standalone follow-up message if there wasn't already a dedicated LOCATION pin bubble sent.
	if locationPin != nil && (locationOnly || pinMsgID == nil) {
		metaMap["locationPin"] = locationPin
	}
	if isTemplate && templateName != "" {
		metaMap["languageCode"] = firstNonEmptyStr(strings.TrimSpace(anyToStr(body["languageCode"])), strings.TrimSpace(tplLang), "en")
		if len(templateComponents) > 0 {
			metaMap["templateComponents"] = templateComponents
		}
		if tp := loadTemplatePreviewMetaPG(ctx, a, templateName); len(tp) > 0 {
			metaMap["templatePreview"] = tp
		}
	}
	if !sendRes.Ok {
		if sendRes.MetaErrorCode > 0 {
			metaMap["errorCode"] = strconv.Itoa(sendRes.MetaErrorCode)
		}
		metaMap["errorMessage"] = firstNonEmptyStr(friendlyErrSum, sendRes.Error, "Message failed to send.")
		if friendlyErrSug != "" {
			metaMap["errorDetails"] = friendlyErrSug
		}
	}
	if attachment != nil {
		metaMap["mediaType"] = attachment.MediaType
		metaMap["mediaUrl"] = attachment.URL
		if attachment.MediaType == "IMAGE" {
			metaMap["imageUrl"] = attachment.URL
		}
		if attachment.MediaID != "" {
			metaMap["mediaId"] = attachment.MediaID
		}
		if attachment.WaMediaID != "" {
			metaMap["waMediaId"] = attachment.WaMediaID
		}
		if attachment.FileName != "" {
			metaMap["fileName"] = attachment.FileName
			metaMap["filename"] = attachment.FileName
		}
		if attachment.MimeType != "" {
			metaMap["mimeType"] = attachment.MimeType
		}
		if attachment.SizeBytes > 0 {
			metaMap["sizeBytes"] = attachment.SizeBytes
		}
		if attachment.ProductName != "" {
			metaMap["productName"] = attachment.ProductName
		}
		if attachment.VariantName != "" {
			metaMap["variantName"] = attachment.VariantName
		}
		var capVal any
		if rawText != "" {
			capVal = rawText
		}
		metaMap["media"] = map[string]any{
			"mediaId":     firstNonEmptyStr(attachment.MediaID, attachment.WaMediaID),
			"waMediaId":   attachment.WaMediaID,
			"mimeType":    attachment.MimeType,
			"filename":    attachment.FileName,
			"caption":     capVal,
			"downloadUrl": attachment.URL,
		}
	}

	if rawAiTr, ok := body["aiTranslation"].(map[string]any); ok && rawAiTr != nil {
		if suppliedEn := strings.TrimSpace(anyToStr(rawAiTr["englishText"])); suppliedEn != "" {
			if len(suppliedEn) > 1200 {
				suppliedEn = suppliedEn[:1200]
			}
			dir := "OUTBOUND_NATIVE"
			if anyToStr(rawAiTr["direction"]) == "INBOUND_TO_EN" {
				dir = "INBOUND_TO_EN"
			}
			metaMap["aiTranslation"] = map[string]any{
				"sourceLanguage":     firstNonEmptyStr(strings.TrimSpace(anyToStr(rawAiTr["sourceLanguage"])), "Customer Language"),
				"sourceLanguageCode": strings.ToLower(firstNonEmptyStr(strings.TrimSpace(anyToStr(rawAiTr["sourceLanguageCode"])), "und")),
				"englishText":        suppliedEn,
				"translatedAt":       ac.NowISO,
				"direction":          dir,
			}
		}
	}

	var responseSeconds *int64
	if cRow.LastResponseSeconds != nil {
		responseSeconds = cRow.LastResponseSeconds
	}
	if cRow.WaitingSince != nil && strings.TrimSpace(*cRow.WaitingSince) != "" {
		if tWait, err := parseISOAny(*cRow.WaitingSince); err == nil {
			diff := (ac.NowMs - tWait.UnixMilli()) / 1000
			if diff < 1 {
				diff = 1
			}
			responseSeconds = &diff
		}
	}

	curStaff := ""
	if cRow.AssignedStaffID != nil {
		curStaff = *cRow.AssignedStaffID
	}
	wasAcrio := curStaff == "" || curStaff == "ACRIO"
	shouldAutoAssign := wasAcrio || (auth.IsDevRole(ac.User.Role) && curStaff != ac.User.ID)

	storedBody := text
	if !isTemplate {
		storedBody = formatWhatsAppOutboundTextGo(text)
	}
	previewBody := reConvNewlineSplit.ReplaceAllString(storedBody, " ")
	if !isTemplate && attachment != nil && rawText == "" {
		switch attachment.MediaType {
		case "AUDIO":
			previewBody = "Sent a voice message"
		case "IMAGE":
			previewBody = "Sent an image"
		case "VIDEO":
			previewBody = "Sent a video"
		case "DOCUMENT":
			if attachment.FileName != "" {
				previewBody = "Sent a document: " + attachment.FileName
			} else {
				previewBody = "Sent a document"
			}
		default:
			previewBody = "Sent an attachment"
		}
	} else if locationPin != nil && rawText == "" {
		previewBody = "Shared location: " + locationPin.Name
	}
	if len(previewBody) > 140 {
		previewBody = previewBody[:140]
	}

	msgType := "TEXT"
	billCat := "FREE_CHAT"
	if isTemplate {
		msgType = "TEMPLATE"
		billCat = tplBillCat
	} else if attachment != nil {
		msgType = attachment.MediaType
	}
	var tplNameArg *string
	if templateName != "" {
		tplNameArg = &templateName
	}
	var waIDArg *string
	if sendRes.WaMessageID != "" {
		wID := sendRes.WaMessageID
		waIDArg = &wID
	}

	msgID := randomHexID("msg_", 4)
	if locationOnly && pinMsgID != nil {
		msgID = *pinMsgID
	} else {
		if waIDArg != nil {
			var exMeta *string
			if a.Pool.QueryRow(ctx, `SELECT metadata_json FROM conversations.messages WHERE wa_message_id = $1 LIMIT 1`, *waIDArg).Scan(&exMeta) == nil && exMeta != nil && strings.TrimSpace(*exMeta) != "" {
				merged := map[string]any{}
				if json.Unmarshal([]byte(*exMeta), &merged) == nil {
					for k, v := range metaMap {
						merged[k] = v
					}
					merged["syncedFromMetaStatus"] = false
					merged["externalOutbound"] = false
					metaMap = merged
				}
			}
		}

		metaBytes, _ := json.Marshal(metaMap)
		metaJSONStr := string(metaBytes)

		msgID = upsertOutboundMessagePG(ctx, a, outboundMsgUpsertInput{
			ID:              msgID,
			ConversationID:  ac.ID,
			Direction:       "OUTBOUND",
			SenderType:      "STAFF",
			SenderStaffID:   &ac.User.ID,
			SenderName:      ac.User.Name,
			MessageType:     msgType,
			BillingCategory: billCat,
			Body:            storedBody,
			TemplateName:    tplNameArg,
			MetadataJSON:    &metaJSONStr,
			WaMessageID:     waIDArg,
			DeliveryStatus:  sendRes.DeliveryStatus,
			CreatedAt:       ac.NowISO,
		})
	}

	autoAsgInt := 0
	if shouldAutoAssign {
		autoAsgInt = 1
	}
	if sendRes.Ok {
		preserveAssignedStaffUnreadBeforeAnswerPG(ctx, a, ac.ID, ac.User.ID, ac.NowISO)
		_, _ = a.Pool.Exec(ctx, `
			UPDATE conversations.conversations
			SET status = 'ASSIGNED',
			    assigned_staff_id = CASE WHEN $1 = 1 THEN $2 ELSE assigned_staff_id END,
			    assigned_staff_name = CASE WHEN $3 = 1 THEN $4 ELSE assigned_staff_name END,
			    assigned_team_id = CASE WHEN $5 = 1 THEN COALESCE(assigned_team_id, 'team_sales') ELSE assigned_team_id END,
			    assigned_team_name = CASE
			      WHEN $6 = 1 AND (assigned_team_id IS NULL OR assigned_team_name = 'System (ACRIO)') THEN 'Sales Team'
			      ELSE assigned_team_name
			    END,
			    waiting_since = NULL,
			    unread_count = 0,
			    last_response_seconds = $7,
			    escalation_level = 'P0',
			    last_message_preview = $8,
			    last_message_at = $9,
			    last_message_direction = 'OUTBOUND',
			    last_message_status = $10
			WHERE id = $11
		`, autoAsgInt, ac.User.ID, autoAsgInt, ac.User.Name, autoAsgInt, autoAsgInt,
			responseSeconds, previewBody, ac.NowISO, sendRes.DeliveryStatus, ac.ID)

		if isTemplate && templateName != "" {
			_, _ = a.Pool.Exec(ctx, `UPDATE marketing.templates SET sent_count = COALESCE(sent_count, 0) + 1 WHERE name = $1`, templateName)
		}

		curTeamID := "team_sales"
		if cRow.AssignedTeamID != nil && *cRow.AssignedTeamID != "" {
			curTeamID = *cRow.AssignedTeamID
		}
		curTeamName := "Sales Team"
		if cRow.AssignedTeamName != nil && *cRow.AssignedTeamName != "" && *cRow.AssignedTeamName != "System (ACRIO)" {
			curTeamName = *cRow.AssignedTeamName
		}

		if shouldAutoAssign {
			fromID := "ACRIO"
			if curStaff != "" {
				fromID = curStaff
			}
			fromNm := "ACRIO"
			if cRow.AssignedStaffName != nil && *cRow.AssignedStaffName != "" {
				fromNm = *cRow.AssignedStaffName
			}
			fromTeam := "System (ACRIO)"
			if cRow.AssignedTeamName != nil && *cRow.AssignedTeamName != "" {
				fromTeam = *cRow.AssignedTeamName
			}
			logConversationAssignmentPG(ctx, a, logAssignmentInput{
				ConversationID:   ac.ID,
				CustomerPhone:    cRow.CustomerPhone,
				CustomerName:     cRow.CustomerName,
				FromStaffID:      &fromID,
				FromStaffName:    &fromNm,
				FromTeamName:     &fromTeam,
				ToStaffID:        &ac.User.ID,
				ToStaffName:      ac.User.Name,
				ToTeamID:         &curTeamID,
				ToTeamName:       curTeamName,
				EscalationLevel:  "P0",
				AssignmentSource: "STAFF_TAKEOVER",
				AssignedByName:   ac.User.Name,
				Reason:           fmt.Sprintf("%s replied in chat and took ownership", ac.User.Name),
				AssignedAt:       ac.NowISO,
			})
		}

		frSecs := recordAssignedFirstResponseConvPG(ctx, a, ac.ID, ac.User.ID, ac.User.Name, curTeamID, curTeamName, msgID, ac.NowISO, responseSeconds)
		if responseSeconds == nil && frSecs != nil {
			_, _ = a.Pool.Exec(ctx, `UPDATE conversations.conversations SET last_response_seconds = $1 WHERE id = $2`, *frSecs, ac.ID)
		}

		ledgerCat := "SERVICE"
		if isTemplate {
			ledgerCat = tplBillCat
		}
		recordDualPricingLedgerEntryPG(ctx, a, billingLedgerInput{
			MessageID:      msgID,
			ConversationID: ac.ID,
			CustomerPhone:  cRow.CustomerPhone,
			Category:       ledgerCat,
			StaffName:      ac.User.Name,
			DeliveryMode:   sendRes.Mode,
		})

		if cRow.SmartCategory != "Internal Team" {
			if attachment != nil && !isTemplate {
				mediaIDArg := optStrPtr(firstNonEmptyStr(attachment.MediaID, attachment.WaMediaID))
				var waMedArg *string
				if attachment.WaMediaID != "" {
					waMedArg = &attachment.WaMediaID
				}
				var szArg *int64
				if attachment.SizeBytes > 0 {
					szArg = &attachment.SizeBytes
				}
				_, _ = a.Pool.Exec(ctx, `
					INSERT INTO conversations.customer_shared_media (
						id, customer_phone, conversation_id, message_id, wa_media_id, local_media_id,
						item_kind, title, caption, mime_type, file_size_bytes,
						source_type, source_label, received_via_name, assigned_staff_id, assigned_staff_name, created_at
					) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'STAFF_SHARED', $12, $13, $14, $15, $16)
				`, randomHexID("csm_", 5), cRow.CustomerPhone, ac.ID, msgID, waMedArg, mediaIDArg,
					attachment.MediaType, firstNonEmptyStr(attachment.FileName, attachment.ProductName, attachment.MediaType),
					rawText, attachment.MimeType, szArg,
					"Shared by "+ac.User.Name, ac.User.Name, ac.User.ID, ac.User.Name, ac.NowISO)
			}
			if locationPin != nil {
				locMsgID := msgID
				if pinMsgID != nil {
					locMsgID = *pinMsgID
				}
				_, _ = a.Pool.Exec(ctx, `
					INSERT INTO conversations.customer_shared_media (
						id, customer_phone, conversation_id, message_id, item_kind, title, caption,
						latitude, longitude, location_address, maps_url,
						source_type, source_label, received_via_name, assigned_staff_id, assigned_staff_name, created_at
					) VALUES ($1, $2, $3, $4, 'LOCATION', $5, $6, $7, $8, $9, $10, 'STAFF_SHARED', $11, $12, $13, $14, $15)
				`, randomHexID("csm_", 5), cRow.CustomerPhone, ac.ID, locMsgID, locationPin.Name, rawText,
					locationPin.Latitude, locationPin.Longitude, locationPin.Address, locationPin.MapsURL,
					"Location shared by "+ac.User.Name, ac.User.Name, ac.User.ID, ac.User.Name, ac.NowISO)
			}
			invalidateConversationDrawerCachePG(a)
		}
	} else {
		_, _ = a.Pool.Exec(ctx, `UPDATE conversations.conversations SET last_message_status = $1 WHERE id = $2`, sendRes.DeliveryStatus, ac.ID)
		invalidateConversationDrawerCachePG(a)
	}

	var metaCodeVal any
	if sendRes.MetaErrorCode > 0 {
		metaCodeVal = sendRes.MetaErrorCode
	}
	errOut := sendRes.Error
	if friendlyErrSum != "" {
		errOut = friendlyErrSum
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":             sendRes.Ok,
		"messageId":      msgID,
		"pinMessageId":   pinMsgID,
		"waMessageId":    waIDArg,
		"deliveryStatus": sendRes.DeliveryStatus,
		"mode":           sendRes.Mode,
		"billed":         sendRes.Ok && isTemplate,
		"replyTo":        replyMeta,
		"metaErrorCode":  metaCodeVal,
		"error":          errOut,
	})
	if !locationOnly && a.Hub != nil {
		a.Hub.Emit("message:new", map[string]any{
			"conversationId": ac.ID,
			"messageId":      msgID,
			"waMessageId":    waIDArg,
			"deliveryStatus": sendRes.DeliveryStatus,
			"senderName":     ac.User.Name,
			"text":           text,
		})
	}
}

type retryOutboundResult struct {
	HTTPStatus     int
	Ok             bool
	WindowClosed   bool
	NotFound       bool
	MessageID      string
	ConversationID string
	MessageType    string
	WaMessageID    *string
	DeliveryStatus string
	ErrorCode      any
	Error          string
}

func retryOutboundMessagePG(ctx context.Context, a *runtime.App, conv detailConvRow, msgID string, asDoc bool, forceSandbox bool) retryOutboundResult {
	if a == nil || a.Pool == nil || conv.ID == "" || strings.TrimSpace(msgID) == "" {
		return retryOutboundResult{HTTPStatus: http.StatusNotFound, NotFound: true, Error: "Outbound message not found."}
	}

	var (
		rowID, msgType, msgBody, billCategory string
		tplName, metaRaw                      *string
	)
	claimErr := a.Pool.QueryRow(ctx, `
		UPDATE conversations.messages
		SET delivery_status = 'SENDING'
		WHERE id = $1 AND conversation_id = $2 AND direction = 'OUTBOUND'
		  AND UPPER(TRIM(COALESCE(delivery_status, ''))) = 'FAILED'
		RETURNING id, message_type, COALESCE(body, ''), template_name, metadata_json, COALESCE(billing_category, '')
	`, msgID, conv.ID).Scan(&rowID, &msgType, &msgBody, &tplName, &metaRaw, &billCategory)
	if claimErr != nil || rowID == "" {
		var curDir, curStatus string
		if a.Pool.QueryRow(ctx, `
			SELECT direction, COALESCE(delivery_status, '')
			FROM conversations.messages
			WHERE id = $1 AND conversation_id = $2
			LIMIT 1
		`, msgID, conv.ID).Scan(&curDir, &curStatus) == nil && curDir == "OUTBOUND" {
			return retryOutboundResult{HTTPStatus: http.StatusConflict, Error: "Only failed messages can be retried."}
		}
		return retryOutboundResult{HTTPStatus: http.StatusNotFound, NotFound: true, Error: "Outbound message not found."}
	}

	meta := map[string]any{}
	if metaRaw != nil && strings.TrimSpace(*metaRaw) != "" {
		_ = json.Unmarshal([]byte(*metaRaw), &meta)
	}

	tplStr := ""
	if tplName != nil {
		tplStr = strings.TrimSpace(*tplName)
	}
	isTemplate := msgType == "TEMPLATE" || tplStr != ""
	if !isTemplate && !isWhatsAppServiceWindowOpenGo(conv.WindowExpiresAt, time.Now().UTC()) {
		_, _ = a.Pool.Exec(ctx, `UPDATE conversations.messages SET delivery_status = 'FAILED' WHERE id = $1 AND delivery_status = 'SENDING'`, msgID)
		return retryOutboundResult{
			HTTPStatus:   http.StatusBadRequest,
			WindowClosed: true,
			Error:        "24-hour WhatsApp chat window is closed. Send an approved template instead.",
		}
	}

	rawMedia, _ := meta["media"].(map[string]any)
	mediaURL := firstNonEmptyStr(strings.TrimSpace(anyToStr(meta["mediaUrl"])), strings.TrimSpace(anyToStr(meta["imageUrl"])), strings.TrimSpace(anyToStr(rawMedia["downloadUrl"])))
	origType := strings.ToUpper(strings.TrimSpace(firstNonEmptyStr(anyToStr(meta["mediaType"]), func() string {
		if msgType != "TEXT" && msgType != "TEMPLATE" && msgType != "CUSTOM_LINK" && msgType != "LOCATION" {
			return msgType
		}
		return ""
	}())))

	resolvedMediaType := origType
	if asDoc {
		resolvedMediaType = "DOCUMENT"
	} else if resolvedMediaType != "IMAGE" && resolvedMediaType != "VIDEO" && resolvedMediaType != "AUDIO" && resolvedMediaType != "DOCUMENT" {
		resolvedMediaType = "DOCUMENT"
	}

	replyMeta, _ := meta["replyTo"].(map[string]any)
	ctaMeta, _ := meta["ctaButton"].(map[string]any)

	var sendRes sendWhatsAppCloudMessageResult
	if tplStr != "" {
		retryLang := strings.TrimSpace(anyToStr(meta["languageCode"]))
		if retryLang == "" {
			_ = a.Pool.QueryRow(ctx, `SELECT COALESCE(language, 'en') FROM marketing.templates WHERE name = $1 LIMIT 1`, tplStr).Scan(&retryLang)
		}
		var rawCompsSlice []map[string]any
		if rawComps, ok := meta["templateComponents"].([]any); ok {
			for _, item := range rawComps {
				if cm, ok := item.(map[string]any); ok {
					rawCompsSlice = append(rawCompsSlice, cm)
				}
			}
		}
		retryComps := sanitizeTemplateComponentsGo(rawCompsSlice)
		tplRes := sendWhatsAppCloudTemplatePG(ctx, a, sendWhatsAppTemplateInput{
			ToPhone:            conv.CustomerPhone,
			BodyText:           strings.TrimSpace(msgBody),
			TemplateName:       tplStr,
			LanguageCode:       firstNonEmptyStr(retryLang, "en"),
			TemplateComponents: retryComps,
			ForceSandbox:       forceSandbox,
			SkipAutoChatRecord: true,
		})
		sendRes = sendWhatsAppCloudMessageResult{
			Ok:             tplRes.Ok,
			WaMessageID:    tplRes.WaMessageID,
			Mode:           tplRes.Mode,
			DeliveryStatus: tplRes.DeliveryStatus,
			Error:          tplRes.Error,
			MetaErrorCode:  tplRes.MetaErrorCode,
		}
	} else {
		hasMediaAttachment := mediaURL != "" && (origType != "" || rawMedia != nil)
		in := sendWhatsAppCloudMessageInput{
			ToPhone:        conv.CustomerPhone,
			BodyText:       formatWhatsAppOutboundTextGo(strings.TrimSpace(msgBody)),
			ReplyToWaMsgID: anyToStr(replyMeta["waMessageId"]),
			ForceSandbox:   forceSandbox,
		}
		mediaUploadFailed := false
		if hasMediaAttachment {
			in.MediaType = resolvedMediaType
			rawLocalID := firstNonEmptyStr(anyToStr(meta["mediaId"]), anyToStr(rawMedia["mediaId"]))
			rawWaID := firstNonEmptyStr(anyToStr(meta["waMediaId"]), anyToStr(rawMedia["waMediaId"]), anyToStr(rawMedia["mediaId"]))
			retryFile := firstNonEmptyStr(anyToStr(meta["fileName"]), anyToStr(meta["filename"]), anyToStr(rawMedia["filename"]), "attachment")
			retryMime := firstNonEmptyStr(anyToStr(meta["mimeType"]), anyToStr(rawMedia["mimeType"]))
			resolvedWaID, canLive := ensureMetaWaMediaIDForLocalPG(ctx, a, rawWaID, rawLocalID, mediaURL, retryMime, retryFile)
			if !forceSandbox && !canLive {
				mediaUploadFailed = true
				sendRes = sendWhatsAppCloudMessageResult{
					Ok:             false,
					Mode:           "LIVE_META_CLOUD",
					DeliveryStatus: "FAILED",
					Error:          "Could not upload attachment to WhatsApp. Please re-upload the file and try again.",
				}
			} else {
				if resolvedWaID != "" {
					in.MediaID = resolvedWaID
					meta["waMediaId"] = resolvedWaID
					if rawMedia != nil {
						rawMedia["waMediaId"] = resolvedWaID
					}
				} else {
					in.MediaID = rawWaID
				}
				in.MediaURL = mediaURL
				in.FileName = retryFile
				in.MimeType = retryMime
				in.BodyText = formatWhatsAppOutboundTextGo(anyToStr(rawMedia["caption"]))
			}
		}
		if !mediaUploadFailed {
			if msgType == "LOCATION" {
				if locMap, ok := meta["locationPin"].(map[string]any); ok {
					latVal, latOk := locMap["latitude"].(float64)
					lonVal, lonOk := locMap["longitude"].(float64)
					if latOk && lonOk {
						in.Location = &sendWhatsAppLocationInput{
							Name:      anyToStr(locMap["name"]),
							Address:   anyToStr(locMap["address"]),
							Latitude:  latVal,
							Longitude: lonVal,
						}
					}
				}
			}
			if ctaMeta != nil && anyToStr(ctaMeta["url"]) != "" {
				in.CTAButton = &sendWhatsAppCTAButtonInput{
					DisplayText: firstNonEmptyStr(anyToStr(ctaMeta["label"]), "Track Order"),
					URL:         anyToStr(ctaMeta["url"]),
					FooterText:  "Classic Concepts & Classic Edge 53",
				}
			}
			sendRes = sendWhatsAppCloudMessagePG(ctx, a, in)
		}
	}

	errSum, errSug := "", ""
	if !sendRes.Ok {
		errSum, errSug = explainMetaWhatsAppErrorGo(sendRes.MetaErrorCode, sendRes.Error)
		if sendRes.MetaErrorCode > 0 {
			meta["errorCode"] = strconv.Itoa(sendRes.MetaErrorCode)
		} else {
			delete(meta, "errorCode")
		}
		meta["errorMessage"] = firstNonEmptyStr(errSum, sendRes.Error, "Message failed to send.")
		meta["errorDetails"] = firstNonEmptyStr(errSug, sendRes.Error)
	} else {
		delete(meta, "errorCode")
		delete(meta, "errorMessage")
		delete(meta, "errorDetails")
		if (asDoc || sendRes.UsedDocumentFallback) && mediaURL != "" {
			meta["mediaType"] = "DOCUMENT"
		}
	}

	nextMsgType := msgType
	if (asDoc || sendRes.UsedDocumentFallback) && mediaURL != "" {
		nextMsgType = "DOCUMENT"
	}
	metaBytes, _ := json.Marshal(meta)
	var waArg *string
	if sendRes.WaMessageID != "" {
		wID := sendRes.WaMessageID
		waArg = &wID
	}

	_, _ = a.Pool.Exec(ctx, `
		UPDATE conversations.messages
		SET message_type = $1, delivery_status = $2, wa_message_id = $3, metadata_json = $4
		WHERE id = $5
	`, nextMsgType, sendRes.DeliveryStatus, waArg, string(metaBytes), msgID)

	if sendRes.Ok && isTemplate {
		if tplStr != "" {
			_, _ = a.Pool.Exec(ctx, `UPDATE marketing.templates SET sent_count = COALESCE(sent_count, 0) + 1 WHERE name = $1`, tplStr)
		}
		ledgerCat := strings.ToUpper(strings.TrimSpace(billCategory))
		if ledgerCat != "MARKETING" && ledgerCat != "UTILITY" && ledgerCat != "AUTHENTICATION" {
			ledgerCat = "UTILITY"
		}
		recordDualPricingLedgerEntryPG(ctx, a, billingLedgerInput{
			MessageID:      msgID,
			ConversationID: conv.ID,
			CustomerPhone:  conv.CustomerPhone,
			Category:       ledgerCat,
			DeliveryMode:   sendRes.Mode,
		})
	}

	var latestMsgID string
	if a.Pool.QueryRow(ctx, `SELECT id FROM conversations.messages WHERE conversation_id = $1 AND direction IN ('INBOUND', 'OUTBOUND') ORDER BY created_at DESC LIMIT 1`, conv.ID).Scan(&latestMsgID) == nil && latestMsgID == msgID {
		_, _ = a.Pool.Exec(ctx, `UPDATE conversations.conversations SET last_message_status = $1 WHERE id = $2`, sendRes.DeliveryStatus, conv.ID)
	}

	invalidateConversationDetailCachePG(a, conv.ID)
	invalidateConversationDrawerCachePG(a)
	invalidateOperationalReadCachesPG(a)
	invalidateBadgesCachePG(a)

	if a.Hub != nil {
		ev := map[string]any{
			"conversationId": conv.ID,
			"messageId":      msgID,
			"waMessageId":    waArg,
			"status":         sendRes.DeliveryStatus,
		}
		if !sendRes.Ok {
			ev["errorCode"] = meta["errorCode"]
			ev["errorMessage"] = meta["errorMessage"]
			ev["errorDetails"] = meta["errorDetails"]
		}
		a.Hub.Emit("message:status", ev)
		a.Hub.Emit("conversation:updated", map[string]any{"conversationId": conv.ID})
	}

	errOut := ""
	if !sendRes.Ok {
		errOut = firstNonEmptyStr(anyToStr(meta["errorMessage"]), "Retry failed.")
	}
	var errCodeVal any
	if !sendRes.Ok {
		errCodeVal = meta["errorCode"]
	}
	return retryOutboundResult{
		HTTPStatus:     http.StatusOK,
		Ok:             sendRes.Ok,
		MessageID:      msgID,
		ConversationID: conv.ID,
		MessageType:    nextMsgType,
		WaMessageID:    waArg,
		DeliveryStatus: sendRes.DeliveryStatus,
		ErrorCode:      errCodeVal,
		Error:          errOut,
	}
}

func handleConvRetryMessagePG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx) {
	msgID := strings.TrimSpace(anyToStr(ac.Body["messageId"]))
	asDoc, _ := ac.Body["asDocument"].(bool)
	rawSandboxFlag, _ := ac.Body["forceSandbox"].(bool)
	forceSandbox := rawSandboxFlag && (auth.IsDevRole(ac.User.Role) || (a != nil && a.Cfg != nil && a.Cfg.WhatsAppForceSandbox))
	if msgID == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "messageId is required."})
		return
	}

	res := retryOutboundMessagePG(ctx, a, ac.Conv, msgID, asDoc, forceSandbox)
	if res.HTTPStatus != http.StatusOK {
		payload := map[string]any{
			"ok":    false,
			"error": res.Error,
		}
		if res.WindowClosed {
			payload["windowClosed"] = true
		}
		runtime.WriteJSON(w, res.HTTPStatus, payload)
		return
	}
	var errVal any
	if !res.Ok && res.Error != "" {
		errVal = res.Error
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":             res.Ok,
		"messageId":      res.MessageID,
		"messageType":    res.MessageType,
		"waMessageId":    res.WaMessageID,
		"deliveryStatus": res.DeliveryStatus,
		"errorCode":      res.ErrorCode,
		"error":          errVal,
	})
}

func handleConvSimulateCustomerReadPG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx) {
	if !auth.IsDevRole(ac.User.Role) && (a == nil || a.Cfg == nil || !a.Cfg.WhatsAppForceSandbox) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "Customer read simulation is restricted to Dev/Sandbox mode.",
		})
		return
	}
	tag, _ := a.Pool.Exec(ctx, `
		UPDATE conversations.messages
		SET delivery_status = 'READ'
		WHERE conversation_id = $1 AND direction = 'OUTBOUND' AND delivery_status != 'FAILED' AND delivery_status != 'READ'
	`, ac.ID)
	_, _ = a.Pool.Exec(ctx, `
		UPDATE conversations.conversations
		SET last_message_status = 'READ'
		WHERE id = $1 AND last_message_direction = 'OUTBOUND' AND last_message_status != 'FAILED'
	`, ac.ID)
	if a.Hub != nil {
		a.Hub.Emit("message:status", map[string]any{
			"conversationId":      ac.ID,
			"status":              "READ",
			"markAllOutboundRead": true,
		})
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":           true,
		"updatedCount": tag.RowsAffected(),
	})
}

func handleConvOrderTrackingPG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx, action string) {
	if action == "send_order_tracking" && !isWhatsAppServiceWindowOpenGo(ac.Conv.WindowExpiresAt, time.UnixMilli(ac.NowMs).UTC()) {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":           false,
			"windowClosed": true,
			"error":        "24-hour customer service window is closed. Save tracking or send an approved WhatsApp template instead.",
		})
		return
	}

	body := ac.Body
	orderID := strings.TrimSpace(anyToStr(body["orderId"]))
	brand := strings.TrimSpace(anyToStr(body["brand"]))
	if brand != "CLASSIC_EDGE_53" {
		brand = "CLASSIC_CONCEPTS"
	}
	custName := firstNonEmptyStr(strings.TrimSpace(anyToStr(body["customerName"])), ac.Conv.CustomerName)
	itemsSum := strings.TrimSpace(anyToStr(body["itemsSummary"]))
	shipStatus := firstNonEmptyStr(strings.TrimSpace(anyToStr(body["shipmentStatus"])), "DISPATCHED")

	rec, ok := upsertOrderTrackingPG(
		ctx, a, orderID, nil, brand,
		custName, ac.Conv.CustomerPhone, itemsSum,
		"1", "0", "0", "0", ac.User.Name,
		strings.TrimSpace(anyToStr(body["estimatedDelivery"])), "", "pending",
		strings.TrimSpace(anyToStr(body["providerCode"])),
		strings.TrimSpace(anyToStr(body["providerName"])),
		strings.TrimSpace(anyToStr(body["awbNumber"])),
		strings.TrimSpace(anyToStr(body["providerTrackingUrl"])),
		shipStatus, ac.User.Name,
	)
	if !ok {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Could not create tracking link.",
		})
		return
	}
	trkMap := toPublicTrackingMap(rec)
	if action == "save_order_tracking" {
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "tracking": trkMap})
		return
	}

	btnLabel := firstNonEmptyStr(strings.TrimSpace(anyToStr(body["buttonLabel"])), "Track Order")
	if len(btnLabel) > 20 {
		btnLabel = btnLabel[:20]
	}
	firstName := "there"
	if fields := strings.Fields(ac.Conv.CustomerName); len(fields) > 0 {
		firstName = fields[0]
	}
	customText := strings.TrimSpace(anyToStr(body["text"]))
	messageBody := customText
	if messageBody == "" {
		via := ""
		if rec.ProviderName != "" {
			via = " via " + rec.ProviderName
		}
		awb := ""
		if rec.AwbNumber != "" {
			awb = fmt.Sprintf(" (AWB: %s)", rec.AwbNumber)
		}
		messageBody = fmt.Sprintf("Hello %s, your %s order %s is dispatched%s%s. Tap the button below to track live delivery.", firstName, rec.BrandLabel, rec.OrderID, via, awb)
	}

	replyMeta := resolveQuotedReplyPG(ctx, a, ac.ID, body)
	ctaButtonMeta := map[string]any{
		"label":        btnLabel,
		"url":          rec.PublicTrackingURL,
		"orderId":      rec.OrderID,
		"providerName": rec.ProviderName,
		"awbNumber":    rec.AwbNumber,
	}
	metaObj := map[string]any{"ctaButton": ctaButtonMeta}
	if replyMeta != nil {
		metaObj["replyTo"] = replyMeta
	}

	rawSandboxFlag, _ := body["forceSandbox"].(bool)
	forceSandbox := rawSandboxFlag && (auth.IsDevRole(ac.User.Role) || (a != nil && a.Cfg != nil && a.Cfg.WhatsAppForceSandbox))
	sendRes := sendWhatsAppCloudMessagePG(ctx, a, sendWhatsAppCloudMessageInput{
		ToPhone:        ac.Conv.CustomerPhone,
		BodyText:       messageBody,
		ReplyToWaMsgID: anyToStr(replyMeta["waMessageId"]),
		CTAButton: &sendWhatsAppCTAButtonInput{
			DisplayText: btnLabel,
			URL:         rec.PublicTrackingURL,
			FooterText:  rec.BrandLabel + " Dispatch",
		},
		ForceSandbox: forceSandbox,
	})
	if !sendRes.Ok {
		errSum, errSug := explainMetaWhatsAppErrorGo(sendRes.MetaErrorCode, sendRes.Error)
		if sendRes.MetaErrorCode > 0 {
			metaObj["errorCode"] = strconv.Itoa(sendRes.MetaErrorCode)
		}
		metaObj["errorMessage"] = firstNonEmptyStr(errSum, sendRes.Error, "Order tracking failed to send.")
		if errSug != "" {
			metaObj["errorDetails"] = errSug
		}
	}
	metaBytes, _ := json.Marshal(metaObj)

	var responseSeconds *int64
	if ac.Conv.LastResponseSeconds != nil {
		responseSeconds = ac.Conv.LastResponseSeconds
	}
	if ac.Conv.WaitingSince != nil && strings.TrimSpace(*ac.Conv.WaitingSince) != "" {
		if tWait, err := parseISOAny(*ac.Conv.WaitingSince); err == nil {
			diff := (ac.NowMs - tWait.UnixMilli()) / 1000
			if diff < 1 {
				diff = 1
			}
			responseSeconds = &diff
		}
	}

	curStaff := ""
	if ac.Conv.AssignedStaffID != nil {
		curStaff = *ac.Conv.AssignedStaffID
	}
	shouldAutoAssign := curStaff == "" || curStaff == "ACRIO" || (auth.IsDevRole(ac.User.Role) && curStaff != ac.User.ID)
	autoAsgInt := 0
	if shouldAutoAssign {
		autoAsgInt = 1
	}

	msgID := randomHexID("msg_", 4)
	var waArg *string
	if sendRes.WaMessageID != "" {
		wID := sendRes.WaMessageID
		waArg = &wID
	}

	metaStr := string(metaBytes)
	msgID = upsertOutboundMessagePG(ctx, a, outboundMsgUpsertInput{
		ID:              msgID,
		ConversationID:  ac.ID,
		Direction:       "OUTBOUND",
		SenderType:      "STAFF",
		SenderStaffID:   &ac.User.ID,
		SenderName:      ac.User.Name,
		MessageType:     "CUSTOM_LINK",
		BillingCategory: "FREE_CHAT",
		Body:            messageBody,
		MetadataJSON:    &metaStr,
		WaMessageID:     waArg,
		DeliveryStatus:  sendRes.DeliveryStatus,
		CreatedAt:       ac.NowISO,
	})

	preview := fmt.Sprintf("[%s] %s", btnLabel, reConvNewlineSplit.ReplaceAllString(messageBody, " "))
	if len(preview) > 140 {
		preview = preview[:140]
	}
	if sendRes.Ok {
		preserveAssignedStaffUnreadBeforeAnswerPG(ctx, a, ac.ID, ac.User.ID, ac.NowISO)
		_, _ = a.Pool.Exec(ctx, `
			UPDATE conversations.conversations
			SET status = 'ASSIGNED',
			    assigned_staff_id = CASE WHEN $1 = 1 THEN $2 ELSE assigned_staff_id END,
			    assigned_staff_name = CASE WHEN $3 = 1 THEN $4 ELSE assigned_staff_name END,
			    assigned_team_id = CASE WHEN $5 = 1 THEN COALESCE(assigned_team_id, 'team_sales') ELSE assigned_team_id END,
			    assigned_team_name = CASE
			      WHEN $6 = 1 AND (assigned_team_id IS NULL OR assigned_team_name = 'System (ACRIO)') THEN 'Sales Team'
			      ELSE assigned_team_name
			    END,
			    waiting_since = NULL,
			    unread_count = 0,
			    last_response_seconds = $7,
			    escalation_level = 'P0',
			    last_message_preview = $8,
			    last_message_at = $9,
			    last_message_direction = 'OUTBOUND',
			    last_message_status = $10
			WHERE id = $11
		`, autoAsgInt, ac.User.ID, autoAsgInt, ac.User.Name, autoAsgInt, autoAsgInt,
			responseSeconds, preview, ac.NowISO, sendRes.DeliveryStatus, ac.ID)
		invalidateConversationDrawerCachePG(a)

		curTeamID := "team_sales"
		if ac.Conv.AssignedTeamID != nil && *ac.Conv.AssignedTeamID != "" {
			curTeamID = *ac.Conv.AssignedTeamID
		}
		curTeamName := "Sales Team"
		if ac.Conv.AssignedTeamName != nil && *ac.Conv.AssignedTeamName != "" && *ac.Conv.AssignedTeamName != "System (ACRIO)" {
			curTeamName = *ac.Conv.AssignedTeamName
		}
		recordAssignedFirstResponseConvPG(ctx, a, ac.ID, ac.User.ID, ac.User.Name, curTeamID, curTeamName, msgID, ac.NowISO, responseSeconds)
	} else {
		_, _ = a.Pool.Exec(ctx, `UPDATE conversations.conversations SET last_message_status = $1 WHERE id = $2`, sendRes.DeliveryStatus, ac.ID)
		invalidateConversationDrawerCachePG(a)
	}

	if a.Hub != nil {
		a.Hub.Emit("message:new", map[string]any{
			"conversationId": ac.ID,
			"messageId":      msgID,
			"waMessageId":    waArg,
			"deliveryStatus": sendRes.DeliveryStatus,
			"senderName":     ac.User.Name,
			"text":           messageBody,
		})
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":             sendRes.Ok,
		"tracking":       trkMap,
		"messageId":      msgID,
		"waMessageId":    waArg,
		"deliveryStatus": sendRes.DeliveryStatus,
		"mode":           sendRes.Mode,
		"ctaButton":      ctaButtonMeta,
		"error":          sendRes.Error,
	})
}

type outboundMsgUpsertInput struct {
	ID              string
	ConversationID  string
	Direction       string
	SenderType      string
	SenderStaffID   *string
	SenderName      string
	MessageType     string
	BillingCategory string
	Body            string
	TemplateName    *string
	MetadataJSON    *string
	WaMessageID     *string
	DeliveryStatus  string
	CreatedAt       string
}

func upsertOutboundMessagePG(ctx context.Context, a *runtime.App, in outboundMsgUpsertInput) string {
	if a == nil || a.Pool == nil {
		return in.ID
	}
	dir := firstNonEmptyStr(in.Direction, "OUTBOUND")
	sType := firstNonEmptyStr(in.SenderType, "STAFF")
	if in.WaMessageID != nil && strings.TrimSpace(*in.WaMessageID) != "" && dir == "OUTBOUND" {
		waID := strings.TrimSpace(*in.WaMessageID)
		var outID string
		err := a.Pool.QueryRow(ctx, `
			INSERT INTO conversations.messages (
				id, conversation_id, direction, sender_type, sender_staff_id, sender_name, message_type,
				billing_category, body, template_name, metadata_json, wa_message_id, delivery_status, created_at
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
			ON CONFLICT (wa_message_id) WHERE wa_message_id IS NOT NULL AND TRIM(wa_message_id) != '' DO UPDATE SET
				sender_type = EXCLUDED.sender_type,
				sender_staff_id = EXCLUDED.sender_staff_id,
				sender_name = EXCLUDED.sender_name,
				message_type = EXCLUDED.message_type,
				billing_category = EXCLUDED.billing_category,
				body = EXCLUDED.body,
				template_name = COALESCE(NULLIF(EXCLUDED.template_name, ''), conversations.messages.template_name),
				metadata_json = COALESCE(EXCLUDED.metadata_json, conversations.messages.metadata_json),
				delivery_status = CASE
					WHEN UPPER(COALESCE(conversations.messages.delivery_status, '')) IN ('DELIVERED', 'READ') THEN conversations.messages.delivery_status
					ELSE EXCLUDED.delivery_status
				END
			RETURNING id
		`, in.ID, in.ConversationID, dir, sType, in.SenderStaffID, in.SenderName, in.MessageType,
			in.BillingCategory, in.Body, in.TemplateName, in.MetadataJSON, waID, in.DeliveryStatus, in.CreatedAt).Scan(&outID)
		if err == nil && outID != "" {
			return outID
		}
	}
	_, _ = a.Pool.Exec(ctx, `
		INSERT INTO conversations.messages (
			id, conversation_id, direction, sender_type, sender_staff_id, sender_name, message_type,
			billing_category, body, template_name, metadata_json, wa_message_id, delivery_status, created_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
	`, in.ID, in.ConversationID, dir, sType, in.SenderStaffID, in.SenderName, in.MessageType,
		in.BillingCategory, in.Body, in.TemplateName, in.MetadataJSON, in.WaMessageID, in.DeliveryStatus, in.CreatedAt)
	return in.ID
}
