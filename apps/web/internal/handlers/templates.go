package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"math/rand"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"golang.org/x/sync/errgroup"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

func listCustomLinksSlicePG(a *runtime.App, r *http.Request) []map[string]any {
	out := make([]map[string]any, 0)
	if a == nil || a.Pool == nil {
		return out
	}
	cKey := poolCacheKeyPrefix(a) + "custom-links:200"
	if cached, ok := customLinksCache.Get(cKey); ok {
		return cached
	}
	baseCtx := context.Background()
	if r != nil {
		baseCtx = r.Context()
	}
	v, _, _ := customLinksSF.Do(cKey, func() (any, error) {
		if cachedInner, ok := customLinksCache.Get(cKey); ok {
			return cachedInner, nil
		}
		bgCtx, cancel := context.WithTimeout(context.WithoutCancel(baseCtx), 10*time.Second)
		defer cancel()
		rows, err := a.Pool.Query(bgCtx, `
			SELECT id, code, COALESCE(title, ''), target_url, COALESCE(link_type, 'CUSTOM_ADMIN'),
			       COALESCE(product_slug, ''), COALESCE(utm_campaign, ''), COALESCE(clicks_count, 0),
			       COALESCE(created_by_name, 'Staff'), created_at
			FROM conversations.custom_links
			ORDER BY created_at DESC
			LIMIT 200
		`)
		if err != nil {
			return out, nil
		}
		defer rows.Close()
		resOut := make([]map[string]any, 0)
		origin := resolveShortLinkDomainOrigin()
		for rows.Next() {
			var id, code, title, tURL, lType, pSlug, utm, by, cAt string
			var clicks int64
			if rows.Scan(&id, &code, &title, &tURL, &lType, &pSlug, &utm, &clicks, &by, &cAt) == nil {
				resOut = append(resOut, map[string]any{
					"id":            id,
					"code":          code,
					"shortUrl":      origin + "/" + code,
					"title":         title,
					"targetUrl":     tURL,
					"linkType":      lType,
					"productSlug":   pSlug,
					"utmCampaign":   utm,
					"clicksCount":   clicks,
					"createdByName": by,
					"createdAt":     cAt,
				})
			}
		}
		customLinksCache.Set(cKey, resOut, 30*time.Second)
		return resOut, nil
	})
	if res, ok := v.([]map[string]any); ok {
		return res
	}
	return out
}

func HandleTemplatesGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, ok := requirePermission(a, w, r, "inbox:view")
	if !ok {
		return
	}

	canManage := auth.HasPermission(user.Role, "templates:manage", user.Status)
	isDev := auth.IsDevRole(user.Role)
	isSuper := auth.IsSuperAdminCapable(user.Role)
	cKey := fmt.Sprintf("templates:%s%s|%v|%v|%v", poolCacheKeyPrefix(a), user.Role, canManage, isDev, isSuper)
	_ = getOrComputeJSONCache(ctx, w, cKey, 10*time.Second, func(ctx context.Context) (any, error) {

	catalog := getCachedEcosystemCatalogGo(ctx, a)
	mktRate, otherRate := 0.95, 0.30
	templates := make([]map[string]any, 0)
	var teams []map[string]any
	var customLinks []map[string]any

	eg, egCtx := errgroup.WithContext(ctx)
	eg.Go(func() error {
		teams = listCachedTeamsSimplePG(egCtx, a)
		return nil
	})
	eg.Go(func() error {
		customLinks = listCustomLinksSlicePG(a, r)
		return nil
	})

	if a != nil && a.Pool != nil {
		eg.Go(func() error {
			var mR, oR *float64
			if a.Pool.QueryRow(egCtx, `SELECT client_marketing_rate_inr, client_other_rate_inr FROM billing_ops.pricing_config WHERE id = 'default' LIMIT 1`).Scan(&mR, &oR) == nil {
				if mR != nil {
					mktRate = *mR
				}
				if oR != nil {
					otherRate = *oR
				}
			}
			return nil
		})

		eg.Go(func() error {
			tRows, err := a.Pool.Query(egCtx, `
				SELECT id, name, COALESCE(language, 'en'), category, COALESCE(header_type, 'NONE'),
				       header_text, header_media_url, header_location_json, body_text, footer_text,
				       cta_label, cta_url, COALESCE(buttons_json, '[]'), COALESCE(variables_schema_json, '[]'),
				       meta_template_id, COALESCE(meta_quality_score, 'GREEN'), COALESCE(approval_status, 'APPROVED'),
				       rejection_reason, COALESCE(allow_category_change, 1), code_expiration_minutes,
				       COALESCE(sent_count, 0), COALESCE(created_by_name, 'System'),
				       COALESCE(created_at, ''), COALESCE(updated_at, '')
				FROM marketing.templates
				ORDER BY COALESCE(updated_at, created_at) DESC
			`)
			if err == nil {
				defer tRows.Close()
				for tRows.Next() {
					var (
						id, name, lang, cat, hType, bodyText, btnsJSON, varsJSON, quality, appStatus, byName, cAt, uAt string
						hText, hMedia, hLocJSON, fText, cLabel, cURL, metaID, rejReason                               *string
						allowCat, sentCnt                                                                             int64
						codeExp                                                                                       *int64
					)
					if tRows.Scan(
						&id, &name, &lang, &cat, &hType, &hText, &hMedia, &hLocJSON, &bodyText, &fText,
						&cLabel, &cURL, &btnsJSON, &varsJSON, &metaID, &quality, &appStatus, &rejReason,
						&allowCat, &codeExp, &sentCnt, &byName, &cAt, &uAt,
					) == nil {
						if hType == "NONE" && hText != nil && *hText != "" {
							hType = "TEXT"
						}
						var buttons []waTemplateButtonDTO
						_ = json.Unmarshal([]byte(btnsJSON), &buttons)
						if buttons == nil {
							buttons = []waTemplateButtonDTO{}
						}
						var varsSchema []waTemplateVarSpecDTO
						_ = json.Unmarshal([]byte(varsJSON), &varsSchema)
						if varsSchema == nil {
							varsSchema = []waTemplateVarSpecDTO{}
						}
						var hdrLoc *waTemplateLocationDTO
						if hLocJSON != nil && *hLocJSON != "" {
							var l waTemplateLocationDTO
							if json.Unmarshal([]byte(*hLocJSON), &l) == nil {
								hdrLoc = &l
							}
						}
						def := waTemplateDefDTO{
							ID:                    id,
							Name:                  name,
							Language:              lang,
							Category:              cat,
							HeaderType:            hType,
							HeaderText:            hText,
							HeaderMediaURL:        hMedia,
							HeaderLocation:        hdrLoc,
							BodyText:              bodyText,
							FooterText:            fText,
							Buttons:               buttons,
							VariablesSchema:       varsSchema,
							AllowCategoryChange:   allowCat == 1,
							CodeExpirationMinutes: codeExp,
						}
						templates = append(templates, map[string]any{
							"id":                    id,
							"name":                  name,
							"language":              lang,
							"category":              cat,
							"headerType":            hType,
							"headerText":            hText,
							"headerMediaUrl":        hMedia,
							"headerLocation":        hdrLoc,
							"bodyText":              bodyText,
							"footerText":            fText,
							"buttons":               buttons,
							"variablesSchema":       varsSchema,
							"allowCategoryChange":   allowCat == 1,
							"codeExpirationMinutes": codeExp,
							"ctaLabel":              cLabel,
							"ctaUrl":                cURL,
							"approvalStatus":        appStatus,
							"metaTemplateId":        metaID,
							"metaQualityScore":      quality,
							"rejectionReason":       rejReason,
							"sentCount":             sentCnt,
							"createdByName":         byName,
							"createdAt":             cAt,
							"updatedAt":             firstNonEmptyStr(uAt, cAt),
							"metaPayloadPreview":    buildMetaGraphTemplatePayloadGo(def, ""),
						})
					}
				}
			}
			return nil
		})
	}

	_ = eg.Wait()

	catalogMediaItems := make([]map[string]any, 0, 24)
	for _, it := range catalog.AllItems {
		if it.MainImage == nil || strings.TrimSpace(*it.MainImage) == "" {
			continue
		}
		rawImg := strings.TrimSpace(*it.MainImage)
		origin := "https://www.classicconcepts.in"
		if it.Brand == "CLASSIC_EDGE_53" {
			origin = "https://www.classicedge53.com"
		}
		imgURL := rawImg
		if !strings.HasPrefix(strings.ToLower(rawImg), "http") {
			if !strings.HasPrefix(rawImg, "/") {
				rawImg = "/" + rawImg
			}
			imgURL = origin + rawImg
		}
		catalogMediaItems = append(catalogMediaItems, map[string]any{
			"name":       it.Name,
			"brandLabel": it.BrandLabel,
			"url":        it.URL,
			"imageUrl":   imgURL,
		})
		if len(catalogMediaItems) >= 24 {
			break
		}
	}

		return map[string]any{
			"ok":                true,
			"canManage":         canManage,
			"isDev":             isDev,
			"isSuperAdmin":      isSuper,
			"currentUserRole":   user.Role,
			"rates": map[string]any{
				"marketingRateInr": mktRate,
				"otherRateInr":     otherRate,
			},
			"templates":         templates,
			"customLinks":       customLinks,
			"catalogMediaItems": catalogMediaItems,
			"teams":             teams,
		}, nil
	})
}

func HandleTemplatesPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, ok := requirePermission(a, w, r, "templates:manage")
	if !ok {
		return
	}
	if a == nil || a.Pool == nil {
		runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "Database unavailable."})
		return
	}

	rawBytes, _ := runtime.ReadLimitedBody(r, 2<<20)
	var body map[string]any
	_ = json.Unmarshal(rawBytes, &body)
	if body == nil {
		body = map[string]any{}
	}
	action := strings.TrimSpace(jdCleanStr(body["action"], 80))
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)

	switch action {
	case "sync_meta":
		res := syncTemplatesFromMetaCloudPG(ctx, a)
		invalidateMarketingCachePG(a)
		if a.Hub != nil {
			a.Hub.Emit("template:updated", map[string]any{"syncedCount": res["syncedCount"]})
		}
		st := http.StatusOK
		if ok, _ := res["ok"].(bool); !ok {
			st = http.StatusBadRequest
		}
		runtime.WriteJSON(w, st, res)

	case "ai_draft_template":
		goal := strings.TrimSpace(firstNonEmptyStr(jdCleanStr(body["goal"], 1200), jdCleanStr(body["prompt"], 1200)))
		if goal == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Describe what this template should communicate."})
			return
		}
		drafted := draftMetaCompliantTemplateWithAiPG(ctx, a, goal, jdCleanStr(body["category"], 40), jdCleanStr(body["brand"], 40))
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "draft": drafted})

	case "save_button_flows":
		tplID := strings.TrimSpace(jdCleanStr(body["templateId"], 120))
		var btnsJSON string
		if a.Pool.QueryRow(ctx, `SELECT COALESCE(buttons_json, '[]') FROM marketing.templates WHERE id = $1 LIMIT 1`, tplID).Scan(&btnsJSON) != nil {
			runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Template not found."})
			return
		}
		var existingBtns []waTemplateButtonDTO
		_ = json.Unmarshal([]byte(btnsJSON), &existingBtns)
		flowsMap, _ := body["flowsByButtonId"].(map[string]any)
		for i := range existingBtns {
			if flowsMap != nil {
				if rawFlow, ok := flowsMap[existingBtns[i].ID]; ok && rawFlow != nil {
					fb, _ := json.Marshal(rawFlow)
					var fa waTemplateFlowActionDTO
					if json.Unmarshal(fb, &fa) == nil {
						existingBtns[i].FlowAction = &fa
					}
				}
			}
		}
		if existingBtns == nil {
			existingBtns = []waTemplateButtonDTO{}
		}
		upBytes, _ := json.Marshal(existingBtns)
		_, _ = a.Pool.Exec(ctx, `UPDATE marketing.templates SET buttons_json = $1, updated_at = $2 WHERE id = $3`, string(upBytes), nowISO, tplID)
		invalidateMarketingCachePG(a)
		if a.Hub != nil {
			a.Hub.Emit("template:updated", map[string]any{"templateId": tplID})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":      true,
			"buttons": existingBtns,
			"message": "Quick-reply button flow actions saved! Incoming button taps will execute these exact flows before AI.",
		})

	case "save_draft", "submit_to_meta":
		existingID := strings.TrimSpace(jdCleanStr(body["id"], 120))
		slugName := normalizeTemplateSlugGo(firstNonEmptyStr(jdCleanStr(body["name"], 256), "classic_concepts_template"))
		cat := "MARKETING"
		if body["category"] == "UTILITY" || body["category"] == "AUTHENTICATION" {
			cat = fmt.Sprintf("%v", body["category"])
		}
		hType := "NONE"
		switch fmt.Sprintf("%v", body["headerType"]) {
		case "TEXT", "IMAGE", "VIDEO", "DOCUMENT", "LOCATION":
			hType = fmt.Sprintf("%v", body["headerType"])
		}

		var buttons []waTemplateButtonDTO
		if rawBtns, ok := body["buttons"].([]any); ok {
			bBytes, _ := json.Marshal(rawBtns)
			_ = json.Unmarshal(bBytes, &buttons)
			for i := range buttons {
				if buttons[i].ID == "" {
					buttons[i].ID = fmt.Sprintf("btn_%d", i+1)
				}
				if buttons[i].Type == "" {
					buttons[i].Type = "QUICK_REPLY"
				}
				buttons[i].Text = strings.TrimSpace(buttons[i].Text)
			}
		}
		if buttons == nil {
			buttons = []waTemplateButtonDTO{}
		}

		var varsSchema []waTemplateVarSpecDTO
		if rawVars, ok := body["variablesSchema"].([]any); ok {
			vBytes, _ := json.Marshal(rawVars)
			_ = json.Unmarshal(vBytes, &varsSchema)
			for i := range varsSchema {
				if varsSchema[i].Index == 0 {
					varsSchema[i].Index = i + 1
				}
				if varsSchema[i].SourceField == "" {
					varsSchema[i].SourceField = "custom"
				}
			}
		}
		if varsSchema == nil {
			varsSchema = []waTemplateVarSpecDTO{}
		}

		var hdrLoc *waTemplateLocationDTO
		if hType == "LOCATION" {
			if rawLoc, ok := body["headerLocation"].(map[string]any); ok {
				hdrLoc = &waTemplateLocationDTO{
					Name:      firstNonEmptyStr(jdCleanStr(rawLoc["name"], 200), "Classic Concepts"),
					Address:   firstNonEmptyStr(jdCleanStr(rawLoc["address"], 400), "Secunderabad, Hyderabad"),
					Latitude:  17.4399,
					Longitude: 78.4983,
				}
				if lat, ok := rawLoc["latitude"].(float64); ok {
					hdrLoc.Latitude = lat
				}
				if lng, ok := rawLoc["longitude"].(float64); ok {
					hdrLoc.Longitude = lng
				}
			}
		}

		allowCat := true
		if b, ok := body["allowCategoryChange"].(bool); ok && !b {
			allowCat = false
		}
		var codeExp *int64
		if cat == "AUTHENTICATION" {
			v := int64(10)
			if rawE, ok := body["codeExpirationMinutes"].(float64); ok && rawE > 0 {
				v = int64(rawE)
			}
			codeExp = &v
		}

		var hdrTextPtr, hdrMediaPtr *string
		if hType == "TEXT" {
			hdrTextPtr = strPtrNonEmpty(jdCleanStr(body["headerText"], 400))
		}
		if hType == "IMAGE" || hType == "VIDEO" || hType == "DOCUMENT" {
			hdrMediaPtr = strPtrNonEmpty(jdCleanStr(body["headerMediaUrl"], 1000))
		}

		tplDef := waTemplateDefDTO{
			ID:                    existingID,
			Name:                  slugName,
			Language:              firstNonEmptyStr(jdCleanStr(body["language"], 30), "en"),
			Category:              cat,
			HeaderType:            hType,
			HeaderText:            hdrTextPtr,
			HeaderMediaURL:        hdrMediaPtr,
			HeaderLocation:        hdrLoc,
			BodyText:              strings.TrimSpace(jdCleanStr(body["bodyText"], 4000)),
			FooterText:            strPtrNonEmpty(jdCleanStr(body["footerText"], 400)),
			Buttons:               buttons,
			VariablesSchema:       varsSchema,
			AllowCategoryChange:   allowCat,
			CodeExpirationMinutes: codeExp,
		}

		valid, errs, warns := validateWhatsAppTemplateRulesGo(tplDef)
		if action == "submit_to_meta" && !valid {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":       false,
				"error":    errs[0],
				"errors":   errs,
				"warnings": warns,
			})
			return
		}
		if tplDef.Name == "" || tplDef.BodyText == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Template name and message body are required."})
			return
		}

		var dupID string
		if a.Pool.QueryRow(ctx, `SELECT id FROM marketing.templates WHERE name = $1 LIMIT 1`, tplDef.Name).Scan(&dupID) == nil && dupID != "" && dupID != existingID {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": fmt.Sprintf(`A template named "%s" already exists. Choose a different template name.`, tplDef.Name),
			})
			return
		}

		approvalStatus := "DRAFT"
		var metaTplID *string
		feedbackMsg := "Template saved as Draft."
		if action == "submit_to_meta" {
			sub := submitTemplateToMetaCloudPG(ctx, a, tplDef)
			if !sub.Ok {
				runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": firstNonEmptyStr(sub.Error, sub.Message)})
				return
			}
			approvalStatus = sub.ApprovalStatus
			if sub.MetaTemplateID != "" {
				metaTplID = &sub.MetaTemplateID
			}
			feedbackMsg = sub.Message
		}

		var ctaLabel, ctaURL *string
		for _, b := range tplDef.Buttons {
			if b.Type == "URL" {
				ctaLabel = strPtrNonEmpty(b.Text)
				ctaURL = strPtrNonEmpty(b.URL)
				break
			}
		}
		var hLocStr *string
		if hdrLoc != nil {
			b, _ := json.Marshal(hdrLoc)
			s := string(b)
			hLocStr = &s
		}
		btnsBytes, _ := json.Marshal(tplDef.Buttons)
		varsBytes, _ := json.Marshal(tplDef.VariablesSchema)
		allowInt := 0
		if tplDef.AllowCategoryChange {
			allowInt = 1
		}

		targetID := existingID
		if existingID != "" {
			_, _ = a.Pool.Exec(ctx, `
				UPDATE marketing.templates
				SET name = $1, language = $2, category = $3, header_type = $4, header_text = $5,
				    header_media_url = $6, header_location_json = $7, body_text = $8, footer_text = $9,
				    cta_label = $10, cta_url = $11, buttons_json = $12, variables_schema_json = $13,
				    meta_template_id = COALESCE($14, meta_template_id), approval_status = $15,
				    rejection_reason = NULL, allow_category_change = $16, code_expiration_minutes = $17,
				    updated_at = $18
				WHERE id = $19
			`, tplDef.Name, tplDef.Language, tplDef.Category, tplDef.HeaderType, tplDef.HeaderText,
				tplDef.HeaderMediaURL, hLocStr, tplDef.BodyText, tplDef.FooterText,
				ctaLabel, ctaURL, string(btnsBytes), string(varsBytes), metaTplID,
				approvalStatus, allowInt, tplDef.CodeExpirationMinutes, nowISO, existingID)
		} else {
			targetID = randomHexID("tpl_", 4)
			_, _ = a.Pool.Exec(ctx, `
				INSERT INTO marketing.templates (
					id, name, language, category, header_type, header_text, header_media_url,
					header_location_json, body_text, footer_text, cta_label, cta_url, buttons_json,
					variables_schema_json, meta_template_id, meta_quality_score, approval_status,
					rejection_reason, allow_category_change, code_expiration_minutes, created_by_name,
					updated_at, created_at
				) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 'GREEN', $16, NULL, $17, $18, $19, $20, $21)
			`, targetID, tplDef.Name, tplDef.Language, tplDef.Category, tplDef.HeaderType, tplDef.HeaderText,
				tplDef.HeaderMediaURL, hLocStr, tplDef.BodyText, tplDef.FooterText, ctaLabel, ctaURL,
				string(btnsBytes), string(varsBytes), metaTplID, approvalStatus, allowInt,
				tplDef.CodeExpirationMinutes, user.Name, nowISO, nowISO)
		}

		invalidateMarketingCachePG(a)
		if a.Hub != nil {
			a.Hub.Emit("template:updated", map[string]any{"templateId": targetID, "status": approvalStatus})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":                  true,
			"templateId":          targetID,
			"approvalStatus":      approvalStatus,
			"effectiveCategory":   tplDef.Category,
			"effectiveBodyText":   tplDef.BodyText,
			"effectiveFooterText": tplDef.FooterText,
			"effectiveButtons":    tplDef.Buttons,
			"warnings":            warns,
			"message":             feedbackMsg,
		})

	case "duplicate_template":
		srcID := strings.TrimSpace(jdCleanStr(body["templateId"], 120))
		var (
			name, lang, cat, hType, bodyText, btnsJSON, varsJSON string
			hText, hMedia, hLocJSON, fText, cLabel, cURL         *string
			allowCat                                             int64
			codeExp                                              *int64
		)
		err := a.Pool.QueryRow(ctx, `
			SELECT name, COALESCE(language, 'en'), category, COALESCE(header_type, 'NONE'),
			       header_text, header_media_url, header_location_json, body_text, footer_text,
			       cta_label, cta_url, COALESCE(buttons_json, '[]'), COALESCE(variables_schema_json, '[]'),
			       COALESCE(allow_category_change, 1), code_expiration_minutes
			FROM marketing.templates WHERE id = $1 LIMIT 1
		`, srcID).Scan(
			&name, &lang, &cat, &hType, &hText, &hMedia, &hLocJSON, &bodyText, &fText,
			&cLabel, &cURL, &btnsJSON, &varsJSON, &allowCat, &codeExp,
		)
		if err != nil {
			runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Template not found."})
			return
		}
		newID := randomHexID("tpl_", 4)
		cloneName := normalizeTemplateSlugGo(fmt.Sprintf("%s_copy_%d", name, 10+rand.Intn(89)))
		if _, err := a.Pool.Exec(ctx, `
			INSERT INTO marketing.templates (
				id, name, language, category, header_type, header_text, header_media_url,
				header_location_json, body_text, footer_text, cta_label, cta_url, buttons_json,
				variables_schema_json, meta_quality_score, approval_status, allow_category_change,
				code_expiration_minutes, sent_count, created_by_name, updated_at, created_at
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 'GREEN', 'DRAFT', $15, $16, 0, $17, $18, $19)
		`, newID, cloneName, lang, cat, hType, hText, hMedia, hLocJSON, bodyText, fText,
			cLabel, cURL, btnsJSON, varsJSON, allowCat, codeExp, user.Name, nowISO, nowISO); err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to duplicate template."})
			return
		}
		invalidateMarketingCachePG(a)
		if a.Hub != nil {
			a.Hub.Emit("template:updated", map[string]any{"templateId": newID, "status": "DRAFT"})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":         true,
			"templateId": newID,
			"name":       cloneName,
			"message":    fmt.Sprintf(`Cloned as "%s" (Draft).`, cloneName),
		})

	case "toggle_pause":
		tplID := strings.TrimSpace(jdCleanStr(body["templateId"], 120))
		var curStatus string
		if a.Pool.QueryRow(ctx, `SELECT COALESCE(approval_status, 'APPROVED') FROM marketing.templates WHERE id = $1 LIMIT 1`, tplID).Scan(&curStatus) != nil {
			runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Template not found."})
			return
		}
		curUpper := strings.ToUpper(strings.TrimSpace(curStatus))
		if curUpper != "APPROVED" && curUpper != "PAUSED" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "Only APPROVED or PAUSED templates can be paused or resumed.",
			})
			return
		}
		next := "PAUSED"
		msg := "Template paused. Staff and broadcasts will not use it until resumed."
		if curUpper == "PAUSED" {
			next = "APPROVED"
			msg = "Template resumed and active again."
		}
		_, _ = a.Pool.Exec(ctx, `UPDATE marketing.templates SET approval_status = $1, updated_at = $2 WHERE id = $3`, next, nowISO, tplID)
		invalidateMarketingCachePG(a)
		if a.Hub != nil {
			a.Hub.Emit("template:updated", map[string]any{"templateId": tplID, "status": next})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "approvalStatus": next, "message": msg})

	case "delete_template":
		tplID := strings.TrimSpace(jdCleanStr(body["templateId"], 120))
		_, _ = a.Pool.Exec(ctx, `DELETE FROM marketing.templates WHERE id = $1`, tplID)
		invalidateMarketingCachePG(a)
		if a.Hub != nil {
			a.Hub.Emit("template:updated", map[string]any{"templateId": tplID, "status": "DELETED"})
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "message": "Template deleted."})

	case "send_test_template":
		tplID := strings.TrimSpace(jdCleanStr(body["templateId"], 120))
		toPhone := strings.TrimSpace(jdCleanStr(body["toPhone"], 60))
		if toPhone == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Enter a WhatsApp number to receive the test message."})
			return
		}
		var (
			tName, tLang, tCat, tHType, tBody, tAppStatus, btnsJSON, varsJSON string
			tHMedia, tHLocJSON                                                *string
		)
		if a.Pool.QueryRow(ctx, `
			SELECT name, COALESCE(language, 'en'), COALESCE(category, 'MARKETING'),
			       COALESCE(header_type, 'NONE'), header_media_url, header_location_json,
			       COALESCE(body_text, ''), COALESCE(approval_status, 'DRAFT'),
			       COALESCE(buttons_json, '[]'), COALESCE(variables_schema_json, '[]')
			FROM marketing.templates WHERE id = $1 LIMIT 1
		`, tplID).Scan(&tName, &tLang, &tCat, &tHType, &tHMedia, &tHLocJSON, &tBody, &tAppStatus, &btnsJSON, &varsJSON) != nil {
			runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Template not found."})
			return
		}
		if tAppStatus != "APPROVED" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": fmt.Sprintf("Only official Meta-APPROVED templates can be sent on WhatsApp (current status: %s). Submit this template to Meta for review first.", tAppStatus),
			})
			return
		}
		var varSpecs []waTemplateVarSpecDTO
		_ = json.Unmarshal([]byte(varsJSON), &varSpecs)
		sort.Slice(varSpecs, func(i, j int) bool { return varSpecs[i].Index < varSpecs[j].Index })

		rendered := tBody
		for _, v := range varSpecs {
			rendered = strings.ReplaceAll(rendered, "{{"+strconv.Itoa(v.Index)+"}}", firstNonEmptyStr(v.SampleValue, "Sample"))
		}

		var comps []map[string]any
		if (tHType == "IMAGE" || tHType == "VIDEO" || tHType == "DOCUMENT") && tHMedia != nil && *tHMedia != "" {
			mk := strings.ToLower(tHType)
			comps = append(comps, map[string]any{
				"type":       "header",
				"parameters": []map[string]any{{"type": mk, mk: map[string]any{"link": *tHMedia}}},
			})
		} else if tHType == "LOCATION" {
			locName, locAddr, latStr, lngStr := "Classic Concepts", "Rani Gunj, Secunderabad, Hyderabad", "17.4326", "78.4913"
			if tHLocJSON != nil && *tHLocJSON != "" {
				var l waTemplateLocationDTO
				if json.Unmarshal([]byte(*tHLocJSON), &l) == nil {
					locName = firstNonEmptyStr(l.Name, locName)
					locAddr = firstNonEmptyStr(l.Address, locAddr)
					if l.Latitude != 0 {
						latStr = strconv.FormatFloat(l.Latitude, 'f', -1, 64)
					}
					if l.Longitude != 0 {
						lngStr = strconv.FormatFloat(l.Longitude, 'f', -1, 64)
					}
				}
			}
			comps = append(comps, map[string]any{
				"type": "header",
				"parameters": []map[string]any{{
					"type": "location",
					"location": map[string]any{
						"name": locName, "address": locAddr, "latitude": latStr, "longitude": lngStr,
					},
				}},
			})
		}
		if len(varSpecs) > 0 {
			params := make([]map[string]any, 0, len(varSpecs))
			for _, v := range varSpecs {
				params = append(params, map[string]any{"type": "text", "text": firstNonEmptyStr(v.SampleValue, "Sample")})
			}
			comps = append(comps, map[string]any{"type": "body", "parameters": params})
		}
		var btns []waTemplateButtonDTO
		_ = json.Unmarshal([]byte(btnsJSON), &btns)
		for idx, b := range btns {
			if b.Type == "COPY_CODE" {
				comps = append(comps, map[string]any{
					"type": "button", "sub_type": "copy_code", "index": strconv.Itoa(idx),
					"parameters": []map[string]any{{"type": "coupon_code", "coupon_code": firstNonEmptyStr(b.ExampleCode, "CLASSIC10")}},
				})
			} else if b.Type == "URL" && (b.URLType == "DYNAMIC" || strings.Contains(b.URL, "{{1}}")) {
				comps = append(comps, map[string]any{
					"type": "button", "sub_type": "url", "index": strconv.Itoa(idx),
					"parameters": []map[string]any{{"type": "text", "text": firstNonEmptyStr(b.ExampleSuffix, "CC-2026")}},
				})
			}
		}

		billCat := "MARKETING"
		if strings.ToUpper(tCat) == "UTILITY" || strings.ToUpper(tCat) == "AUTHENTICATION" {
			billCat = strings.ToUpper(tCat)
		}
		senderLbl := fmt.Sprintf("Template Test (%s)", user.Name)
		sendRes := sendWhatsAppCloudTemplatePG(ctx, a, sendWhatsAppTemplateInput{
			ToPhone:               toPhone,
			BodyText:              rendered,
			TemplateName:          tName,
			LanguageCode:          tLang,
			TemplateComponents:    comps,
			RecordSenderName:      senderLbl,
			RecordBillingCategory: billCat,
		})
		if !sendRes.Ok {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": firstNonEmptyStr(sendRes.Error, "Test send failed.")})
			return
		}
		recordDualPricingLedgerEntryPG(ctx, a, billingLedgerInput{
			MessageID:      sendRes.RecordedMessageID,
			ConversationID: sendRes.RecordedConversationID,
			CustomerPhone:  toPhone,
			Category:       strings.ToUpper(tCat),
			StaffName:      senderLbl,
			DeliveryMode:   sendRes.Mode,
		})
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":      true,
			"mode":    sendRes.Mode,
			"message": fmt.Sprintf(`Sent test message of "%s" to %s.`, tName, toPhone),
		})

	default:
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Unsupported template action."})
	}
}
