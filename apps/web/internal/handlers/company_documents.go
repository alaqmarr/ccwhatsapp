package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

type companyDocumentRecord struct {
	ID         string `json:"id"`
	Slug       string `json:"slug"`
	Title      string `json:"title"`
	Category   string `json:"category"`
	DocNumber  string `json:"docNumber"`
	Description string `json:"description"`
	MediaID    string `json:"mediaId"`
	WaMediaID  string `json:"waMediaId"`
	MediaURL   string `json:"mediaUrl"`
	MediaType  string `json:"mediaType"`
	FileName   string `json:"fileName"`
	MimeType   string `json:"mimeType"`
	Keywords   string `json:"keywords"`
	IsEnabled  bool   `json:"isEnabled"`
	UploadedBy string `json:"uploadedBy"`
	CreatedAt  string `json:"createdAt"`
	UpdatedAt  string `json:"updatedAt"`
}

type websiteDocumentRecord struct {
	ID          string `json:"id"`
	Slug        string `json:"slug"`
	Title       string `json:"title"`
	Source      string `json:"source"`
	SourceLabel string `json:"sourceLabel"`
	Category    string `json:"category"`
	DocNumber   string `json:"docNumber,omitempty"`
	MediaURL    string `json:"mediaUrl"`
	MediaType   string `json:"mediaType"`
	MediaID     string `json:"mediaId,omitempty"`
	WaMediaID   string `json:"waMediaId,omitempty"`
	FileName    string `json:"fileName"`
	MimeType    string `json:"mimeType"`
	Keywords    string `json:"keywords"`
}

var (
	websiteDocsMu      sync.RWMutex
	websiteDocsCached  []websiteDocumentRecord
	websiteDocsExpires time.Time

	reNonAlnumSlug  = regexp.MustCompile(`[^a-z0-9]+`)
	reMultiHyphen   = regexp.MustCompile(`-+`)
	reAssetFileExt  = regexp.MustCompile(`(?i)\.(pdf|png|jpe?g|webp|doc|docx|xls|xlsx|ppt|pptx)$`)
	rePdfMediaToken = regexp.MustCompile(`(?i)/api/media/pdf_`)
	reTokenSplit    = regexp.MustCompile(`[^a-z0-9]+`)
	reNonSafeID     = regexp.MustCompile(`[^a-zA-Z0-9_-]+`)
)

func listCompanyDocumentsPG(ctx context.Context, a *runtime.App) []companyDocumentRecord {
	if a == nil || a.Pool == nil {
		return []companyDocumentRecord{}
	}
	rows, err := a.Pool.Query(ctx, `
		SELECT id, slug, title, COALESCE(category, 'COMPLIANCE'), COALESCE(doc_number, ''),
		       COALESCE(description, ''), COALESCE(media_id, ''), COALESCE(wa_media_id, ''),
		       COALESCE(media_url, ''), COALESCE(media_type, 'DOCUMENT'), COALESCE(file_name, ''),
		       COALESCE(mime_type, 'application/pdf'), COALESCE(keywords, ''),
		       COALESCE(is_enabled, 1), COALESCE(uploaded_by, ''),
		       COALESCE(created_at, ''), COALESCE(updated_at, '')
		FROM conversations.company_documents
		ORDER BY updated_at DESC
	`)
	if err != nil {
		return []companyDocumentRecord{}
	}
	defer rows.Close()

	out := make([]companyDocumentRecord, 0)
	for rows.Next() {
		var (
			d         companyDocumentRecord
			isEnabled int64
		)
		if sErr := rows.Scan(
			&d.ID, &d.Slug, &d.Title, &d.Category, &d.DocNumber,
			&d.Description, &d.MediaID, &d.WaMediaID,
			&d.MediaURL, &d.MediaType, &d.FileName,
			&d.MimeType, &d.Keywords,
			&isEnabled, &d.UploadedBy, &d.CreatedAt, &d.UpdatedAt,
		); sErr == nil {
			d.IsEnabled = isEnabled == 1
			mt := strings.ToUpper(d.MediaType)
			switch mt {
			case "DOCUMENT", "IMAGE", "VIDEO", "AUDIO":
				d.MediaType = mt
			default:
				d.MediaType = "DOCUMENT"
			}
			cat := strings.ToUpper(d.Category)
			switch cat {
			case "COMPLIANCE", "CATALOGUE", "BANKING", "COMPANY_PROFILE":
				d.Category = cat
			default:
				d.Category = "COMPLIANCE"
			}
			out = append(out, d)
		}
	}
	return out
}

func cleanWebsiteDocTitle(raw string) string {
	s := strings.ReplaceAll(raw, "\u2014", " ")
	s = strings.ReplaceAll(s, "\u2013", " ")
	s = strings.TrimSpace(strings.Join(strings.Fields(s), " "))
	return s
}

func makeDocSlug(raw, fallback string) string {
	s := reNonAlnumSlug.ReplaceAllString(strings.ToLower(strings.TrimSpace(raw)), "-")
	s = reMultiHyphen.ReplaceAllString(s, "-")
	s = strings.Trim(s, "-")
	if s == "" {
		return fallback
	}
	if len(s) > 80 {
		s = s[:80]
	}
	return s
}

func inferRemoteDocMeta(mediaURL, title string) (mediaType, fileName, mimeType string) {
	pathOnly := strings.ToLower(strings.SplitN(mediaURL, "?", 2)[0])
	base := makeDocSlug(firstNonEmptyStr(title, "document"), "document")
	switch {
	case strings.HasSuffix(pathOnly, ".png"):
		return "IMAGE", base + ".png", "image/png"
	case strings.HasSuffix(pathOnly, ".jpg") || strings.HasSuffix(pathOnly, ".jpeg"):
		return "IMAGE", base + ".jpg", "image/jpeg"
	case strings.HasSuffix(pathOnly, ".webp"):
		return "IMAGE", base + ".webp", "image/webp"
	default:
		return "DOCUMENT", base + ".pdf", "application/pdf"
	}
}

func isRealAssetFileURL(rawURL, resourceType string) bool {
	clean := strings.TrimSpace(rawURL)
	if clean == "" || rePdfMediaToken.MatchString(clean) {
		return false
	}
	lower := strings.ToLower(clean)
	if !strings.HasPrefix(lower, "http://") && !strings.HasPrefix(lower, "https://") {
		return false
	}
	upperType := strings.ToUpper(strings.TrimSpace(resourceType))
	if upperType == "VIDEO" || upperType == "LINK" {
		return false
	}
	pathOnly := strings.SplitN(strings.SplitN(clean, "?", 2)[0], "#", 2)[0]
	return reAssetFileExt.MatchString(pathOnly)
}

func buildSmartDocKeywords(title, extra string) string {
	combined := strings.ToLower(title + " " + extra)
	seen := make(map[string]struct{})
	out := make([]string, 0)
	addWord := func(w string) {
		if w == "" {
			return
		}
		if _, ok := seen[w]; !ok {
			seen[w] = struct{}{}
			out = append(out, w)
		}
	}
	for _, w := range reTokenSplit.Split(combined, -1) {
		if len(w) >= 2 {
			addWord(w)
		}
	}
	if strings.Contains(combined, "gst") {
		addWord("gst")
		addWord("gstin")
		addWord("gst certificate")
		addWord("tax certificate")
	}
	if strings.Contains(combined, "udyam") || strings.Contains(combined, "msme") {
		addWord("msme")
		addWord("udyam")
		addWord("ssi")
	}
	if strings.Contains(combined, "iso") || strings.Contains(combined, "hym") || strings.Contains(combined, "ascb") {
		addWord("iso")
		addWord("iso certificate")
		addWord("quality certificate")
	}
	if strings.Contains(combined, "incorporation") {
		addWord("coi")
		addWord("incorporation")
		addWord("registration certificate")
	}
	if strings.Contains(combined, "importer") || strings.Contains(combined, "exporter") || strings.Contains(combined, "iec") {
		addWord("iec")
		addWord("importer")
		addWord("exporter")
	}
	if strings.Contains(combined, "labour") || strings.Contains(combined, "labor") {
		addWord("labour")
		addWord("labor")
		addWord("licence")
		addWord("license")
	}
	if strings.Contains(combined, "catalog") || strings.Contains(combined, "brochure") || strings.Contains(combined, "podium") || strings.Contains(combined, "furniture") || strings.Contains(combined, "momento") || strings.Contains(combined, "memento") || strings.Contains(combined, "machine") {
		addWord("catalogue")
		addWord("catalog")
		addWord("brochure")
		addWord("pdf")
	}
	return strings.Join(out, ", ")
}

func fetchRemoteEcosystemDocuments(a *runtime.App) []websiteDocumentRecord {
	websiteDocsMu.RLock()
	if time.Now().Before(websiteDocsExpires) && websiteDocsCached != nil {
		copied := make([]websiteDocumentRecord, len(websiteDocsCached))
		copy(copied, websiteDocsCached)
		websiteDocsMu.RUnlock()
		return copied
	}
	websiteDocsMu.RUnlock()

	collected := make([]websiteDocumentRecord, 0, 16)
	seenURLs := make(map[string]struct{})
	pushRemote := func(id, slug, title, source, sourceLabel, category, mediaURL, extraKeywords string) {
		cleanURL := strings.TrimSpace(mediaURL)
		if cleanURL == "" || !isRealAssetFileURL(cleanURL, "") {
			return
		}
		if _, exists := seenURLs[cleanURL]; exists {
			return
		}
		seenURLs[cleanURL] = struct{}{}
		cleanTitle := cleanWebsiteDocTitle(title)
		mt, fn, mime := inferRemoteDocMeta(cleanURL, cleanTitle)
		collected = append(collected, websiteDocumentRecord{
			ID:          id,
			Slug:        slug,
			Title:       cleanTitle,
			Source:      source,
			SourceLabel: sourceLabel,
			Category:    category,
			MediaURL:    cleanURL,
			MediaType:   mt,
			FileName:    fn,
			MimeType:    mime,
			Keywords:    buildSmartDocKeywords(cleanTitle, extraKeywords+" "+sourceLabel),
		})
	}

	httpClient := sharedHTTPClient(1500 * time.Millisecond)
	fetchJSON := func(endpoint string) map[string]any {
		req, err := http.NewRequest(http.MethodGet, endpoint, nil)
		if err != nil {
			return nil
		}
		resp, err := httpClient.Do(req)
		if err != nil {
			return nil
		}
		defer resp.Body.Close()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			return nil
		}
		var data map[string]any
		if json.NewDecoder(resp.Body).Decode(&data) != nil {
			return nil
		}
		return data
	}

	var ccBases []string
	ccSeen := map[string]struct{}{}
	addCCBase := func(u string) {
		u = strings.TrimRight(strings.TrimSpace(u), "/")
		if u == "" {
			return
		}
		if _, ok := ccSeen[u]; !ok {
			ccSeen[u] = struct{}{}
			ccBases = append(ccBases, u)
		}
	}
	addCCBase("https://classicconcepts.in")
	if a != nil && a.Cfg != nil {
		addCCBase(a.Cfg.ClassicConceptsInternalURL)
	}

	var ceBases []string
	ceSeen := map[string]struct{}{}
	addCEBase := func(u string) {
		u = strings.TrimRight(strings.TrimSpace(u), "/")
		if u == "" {
			return
		}
		if _, ok := ceSeen[u]; !ok {
			ceSeen[u] = struct{}{}
			ceBases = append(ceBases, u)
		}
	}
	addCEBase("https://www.classicedge53.com")
	addCEBase("https://classicedge53.com")
	if a != nil && a.Cfg != nil {
		addCEBase(a.Cfg.ClassicEdgeInternalURL)
	}

	type rawRemote struct {
		id, slug, title, source, sourceLabel, category, mediaURL, extra string
	}
	var mu sync.Mutex
	var remoteItems []rawRemote
	appendItem := func(item rawRemote) {
		mu.Lock()
		remoteItems = append(remoteItems, item)
		mu.Unlock()
	}

	var wg sync.WaitGroup
	wg.Add(3)

	go func() {
		defer wg.Done()
		for _, base := range ccBases {
			data := fetchJSON(base + "/api/brand-info")
			if data == nil {
				continue
			}
			if ok, _ := data["success"].(bool); !ok {
				continue
			}
			brand, _ := data["brand"].(map[string]any)
			certs, _ := brand["certifications"].(map[string]any)
			if allCerts, ok := certs["allCertificates"].([]any); ok {
				for _, item := range allCerts {
					c, _ := item.(map[string]any)
					if c == nil {
						continue
					}
					fURL := jdCleanStr(c["fileUrl"], 1000)
					title := jdCleanStr(c["title"], 255)
					if fURL == "" || title == "" {
						continue
					}
					rawID := firstNonEmptyStr(jdCleanStr(c["id"], 100), title)
					appendItem(rawRemote{
						id:          "cc_cert_" + reNonSafeID.ReplaceAllString(rawID, ""),
						slug:        makeDocSlug(title, "cert"),
						title:       title,
						source:      "CLASSIC_CONCEPTS",
						sourceLabel: "classicconcepts.in",
						category:    "CERTIFICATE",
						mediaURL:    fURL,
						extra:       firstNonEmptyStr(jdCleanStr(c["issuedBy"], 255), "certificate company compliance"),
					})
				}
			}
			badges := [][2]string{
				{"ISO Certificate (Badge)", jdCleanStr(certs["iso"], 1000)},
				{"HYM Certificate", jdCleanStr(certs["hym"], 1000)},
				{"GA Certificate", jdCleanStr(certs["ga"], 1000)},
				{"ASCB Certificate", jdCleanStr(certs["ascb"], 1000)},
			}
			for _, pair := range badges {
				if strings.HasPrefix(strings.ToLower(pair[1]), "http://") || strings.HasPrefix(strings.ToLower(pair[1]), "https://") {
					appendItem(rawRemote{
						id:          "cc_badge_" + strings.ReplaceAll(makeDocSlug(pair[0], "badge"), "-", "_"),
						slug:        makeDocSlug(pair[0], "badge"),
						title:       pair[0],
						source:      "CLASSIC_CONCEPTS",
						sourceLabel: "classicconcepts.in",
						category:    "CERTIFICATE",
						mediaURL:    pair[1],
						extra:       "certificate iso quality",
					})
				}
			}
			break
		}
	}()

	go func() {
		defer wg.Done()
		for _, base := range ccBases {
			data := fetchJSON(base + "/api/whatsapp-catalog?limit=25")
			if data == nil {
				continue
			}
			foundAny := false
			if topRes, ok := data["resources"].([]any); ok {
				for _, item := range topRes {
					rMap, _ := item.(map[string]any)
					if rMap == nil {
						continue
					}
					urlStr := firstNonEmptyStr(jdCleanStr(rMap["url"], 1000), jdCleanStr(rMap["fileUrl"], 1000))
					titleStr := firstNonEmptyStr(jdCleanStr(rMap["name"], 255), jdCleanStr(rMap["title"], 255))
					if titleStr == "" || !isRealAssetFileURL(urlStr, jdCleanStr(rMap["type"], 32)) {
						continue
					}
					foundAny = true
					appendItem(rawRemote{
						id:          "cc_res_" + strings.ReplaceAll(makeDocSlug(titleStr, "res"), "-", "_"),
						slug:        makeDocSlug(titleStr, "res"),
						title:       titleStr,
						source:      "CLASSIC_CONCEPTS",
						sourceLabel: "classicconcepts.in",
						category:    "CATALOGUE",
						mediaURL:    urlStr,
						extra:       jdCleanStr(rMap["description"], 500) + " classic concepts catalogue brochure pdf",
					})
				}
			}
			if products, ok := data["products"].([]any); ok {
				catCount := 0
				for _, pItem := range products {
					pMap, _ := pItem.(map[string]any)
					if pMap == nil {
						continue
					}
					resArr, _ := pMap["resources"].([]any)
					for _, rItem := range resArr {
						rMap, _ := rItem.(map[string]any)
						if rMap == nil {
							continue
						}
						urlStr := jdCleanStr(rMap["url"], 1000)
						titleStr := firstNonEmptyStr(jdCleanStr(rMap["name"], 255), jdCleanStr(rMap["title"], 255))
						if titleStr == "" || !isRealAssetFileURL(urlStr, "") {
							continue
						}
						foundAny = true
						catCount++
						appendItem(rawRemote{
							id:          "cc_cat_" + strings.ReplaceAll(makeDocSlug(titleStr, "cat"), "-", "_"),
							slug:        makeDocSlug(titleStr, "cat"),
							title:       titleStr,
							source:      "CLASSIC_CONCEPTS",
							sourceLabel: "classicconcepts.in",
							category:    "CATALOGUE",
							mediaURL:    urlStr,
							extra:       "classic concepts catalogue brochure pdf",
						})
					}
					if foundAny && catCount >= 20 {
						break
					}
				}
			}
			if foundAny {
				break
			}
		}
	}()

	go func() {
		defer wg.Done()
		for _, base := range ceBases {
			data := fetchJSON(base + "/api/whatsapp-catalog")
			if data == nil {
				continue
			}
			if ok, _ := data["ok"].(bool); !ok {
				continue
			}
			ceItems := make([]any, 0)
			if machines, ok := data["machines"].([]any); ok {
				ceItems = append(ceItems, machines...)
			}
			if consumables, ok := data["consumables"].([]any); ok {
				ceItems = append(ceItems, consumables...)
			}
			for _, mItem := range ceItems {
				mMap, _ := mItem.(map[string]any)
				if mMap == nil {
					continue
				}
				mName := jdCleanStr(mMap["name"], 255)
				if resArr, ok := mMap["resources"].([]any); ok {
					for _, rItem := range resArr {
						rMap, _ := rItem.(map[string]any)
						if rMap == nil {
							continue
						}
						u := jdCleanStr(rMap["url"], 1000)
						if u == "" {
							continue
						}
						rTitle := firstNonEmptyStr(jdCleanStr(rMap["name"], 255), jdCleanStr(rMap["title"], 255), mName+" Brochure")
						appendItem(rawRemote{
							id:          "ce_res_" + makeDocSlug(rTitle, "res"),
							slug:        makeDocSlug(rTitle, "res"),
							title:       rTitle,
							source:      "CLASSIC_EDGE_53",
							sourceLabel: "classicedge53.com",
							category:    "MACHINE_DOCUMENT",
							mediaURL:    u,
							extra:       "classic edge 53 " + mName + " machine manual brochure",
						})
					}
				}
				if models, ok := mMap["models"].([]any); ok {
					for _, mdItem := range models {
						mdMap, _ := mdItem.(map[string]any)
						if mdMap == nil {
							continue
						}
						mdName := jdCleanStr(mdMap["modelName"], 255)
						resArr, _ := mdMap["resources"].([]any)
						for _, rItem := range resArr {
							rMap, _ := rItem.(map[string]any)
							if rMap == nil {
								continue
							}
							u := jdCleanStr(rMap["url"], 1000)
							if u == "" {
								continue
							}
							rTitle := firstNonEmptyStr(jdCleanStr(rMap["name"], 255), jdCleanStr(rMap["title"], 255), firstNonEmptyStr(mdName, mName)+" Spec")
							appendItem(rawRemote{
								id:          "ce_md_" + makeDocSlug(rTitle, "spec"),
								slug:        makeDocSlug(rTitle, "spec"),
								title:       rTitle,
								source:      "CLASSIC_EDGE_53",
								sourceLabel: "classicedge53.com",
								category:    "MACHINE_DOCUMENT",
								mediaURL:    u,
								extra:       "classic edge 53 " + mdName + " " + mName + " machine spec",
							})
						}
					}
				}
			}
			break
		}
	}()

	wg.Wait()

	for _, it := range remoteItems {
		pushRemote(it.id, it.slug, it.title, it.source, it.sourceLabel, it.category, it.mediaURL, it.extra)
	}
	pushRemote(
		"ce_official_machinery_catalogue",
		"classic-edge-53-machinery-catalogue",
		"Classic Edge 53 Machinery Catalogue (PDF)",
		"CLASSIC_EDGE_53",
		"classicedge53.com",
		"CATALOGUE",
		"https://www.classicedge53.com/Machinery%20Catalogue.pdf",
		"classic edge 53 diamond polishing bending flame machine machinery catalogue brochure",
	)

	websiteDocsMu.Lock()
	websiteDocsCached = collected
	websiteDocsExpires = time.Now().Add(5 * time.Minute)
	websiteDocsMu.Unlock()

	return collected
}

func HandleCompanyDocumentsGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user := a.CurrentUser(r.Context(), r, false)
	if user == nil || !auth.HasPermission(user.Role, "inbox:view", user.Status) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Forbidden"})
		return
	}

	ctx := r.Context()
	documents := listCompanyDocumentsPG(ctx, a)
	remoteDocs := fetchRemoteEcosystemDocuments(a)

	seenURLs := make(map[string]struct{}, len(documents))
	seenTitles := make(map[string]struct{}, len(documents))
	normTitle := func(t string) string {
		return strings.TrimSpace(reNonAlnumSlug.ReplaceAllString(strings.ToLower(t), " "))
	}
	for _, d := range documents {
		if !d.IsEnabled || d.MediaURL == "" {
			continue
		}
		seenURLs[d.MediaURL] = struct{}{}
		if tk := normTitle(d.Title); tk != "" {
			seenTitles[tk] = struct{}{}
		}
	}

	websiteDocuments := make([]websiteDocumentRecord, 0, len(remoteDocs))
	for _, rd := range remoteDocs {
		if rd.Source == "HUB_UPLOAD" {
			continue
		}
		if _, dup := seenURLs[rd.MediaURL]; dup {
			continue
		}
		tk := normTitle(rd.Title)
		if tk != "" {
			if _, dup := seenTitles[tk]; dup {
				continue
			}
			seenTitles[tk] = struct{}{}
		}
		seenURLs[rd.MediaURL] = struct{}{}
		websiteDocuments = append(websiteDocuments, rd)
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":               true,
		"documents":        documents,
		"websiteDocuments": websiteDocuments,
	})
}

func HandleCompanyDocumentsPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user := a.CurrentUser(r.Context(), r, false)
	if user == nil || (!auth.HasPermission(user.Role, "acrio:manage_training", user.Status) && !auth.HasPermission(user.Role, "inbox:reply", user.Status)) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Forbidden"})
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Database unavailable"})
		return
	}

	rawBytes, _ := runtime.ReadLimitedBody(r, 1<<20)
	var body map[string]any
	if err := json.Unmarshal(rawBytes, &body); err != nil || body == nil {
		body = map[string]any{}
	}

	title := strings.TrimSpace(jdCleanStr(body["title"], 255))
	mediaURL := strings.TrimSpace(jdCleanStr(jdMapGet(body, "mediaUrl", "url"), 2000))
	if title == "" || mediaURL == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Document title and uploaded file are required.",
		})
		return
	}

	inputID := strings.TrimSpace(jdCleanStr(body["id"], 255))
	inputSlug := strings.TrimSpace(jdCleanStr(body["slug"], 255))
	normalizedSlug := makeDocSlug(firstNonEmptyStr(inputSlug, title), randomHexID("doc-", 4))

	cat := strings.ToUpper(strings.TrimSpace(jdCleanStr(body["category"], 64)))
	switch cat {
	case "COMPLIANCE", "CATALOGUE", "BANKING", "COMPANY_PROFILE":
	default:
		cat = "COMPLIANCE"
	}

	mt := strings.ToUpper(strings.TrimSpace(jdCleanStr(body["mediaType"], 32)))
	switch mt {
	case "DOCUMENT", "IMAGE", "VIDEO", "AUDIO":
	default:
		mt = "DOCUMENT"
	}

	docNumber := strings.TrimSpace(jdCleanStr(body["docNumber"], 255))
	description := strings.TrimSpace(jdCleanStr(body["description"], 2000))
	mediaID := strings.TrimSpace(jdCleanStr(body["mediaId"], 255))
	waMediaID := strings.TrimSpace(jdCleanStr(body["waMediaId"], 255))
	fileName := firstNonEmptyStr(jdCleanStr(body["fileName"], 255), normalizedSlug+".pdf")
	mimeType := firstNonEmptyStr(jdCleanStr(body["mimeType"], 128), "application/pdf")
	keywords := strings.ToLower(strings.TrimSpace(jdCleanStr(body["keywords"], 1000)))
	isEnabled := int64(1)
	if b, ok := body["isEnabled"].(bool); ok && !b {
		isEnabled = 0
	}

	ctx := r.Context()
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)

	var existingID, existingCreatedAt string
	err := a.Pool.QueryRow(ctx, `SELECT id, COALESCE(created_at, '') FROM conversations.company_documents WHERE id = $1 OR slug = $2 LIMIT 1`, inputID, normalizedSlug).Scan(&existingID, &existingCreatedAt)
	if err != nil && err != pgx.ErrNoRows {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to lookup company document"})
		return
	}

	docID := firstNonEmptyStr(existingID, inputID, randomHexID("cdoc_", 4))
	createdAt := firstNonEmptyStr(existingCreatedAt, nowISO)

	_, err = a.Pool.Exec(ctx, `
		INSERT INTO conversations.company_documents (
			id, slug, title, category, doc_number, description, media_id, wa_media_id,
			media_url, media_type, file_name, mime_type, keywords, is_enabled, uploaded_by,
			created_at, updated_at
		) VALUES (
			$1, $2, $3, $4, $5, $6, $7, $8,
			$9, $10, $11, $12, $13, $14, $15,
			$16, $17
		)
		ON CONFLICT (id) DO UPDATE SET
			slug = EXCLUDED.slug,
			title = EXCLUDED.title,
			category = EXCLUDED.category,
			doc_number = EXCLUDED.doc_number,
			description = EXCLUDED.description,
			media_id = EXCLUDED.media_id,
			wa_media_id = EXCLUDED.wa_media_id,
			media_url = EXCLUDED.media_url,
			media_type = EXCLUDED.media_type,
			file_name = EXCLUDED.file_name,
			mime_type = EXCLUDED.mime_type,
			keywords = EXCLUDED.keywords,
			is_enabled = EXCLUDED.is_enabled,
			uploaded_by = EXCLUDED.uploaded_by,
			updated_at = EXCLUDED.updated_at
	`,
		docID, normalizedSlug, title, cat, docNumber, description, mediaID, waMediaID,
		mediaURL, mt, fileName, mimeType, keywords, isEnabled, strings.TrimSpace(user.Name),
		createdAt, nowISO,
	)
	if err != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to save company document"})
		return
	}

	docs := listCompanyDocumentsPG(ctx, a)
	var saved *companyDocumentRecord
	for i := range docs {
		if docs[i].ID == docID {
			saved = &docs[i]
			break
		}
	}
	if saved == nil {
		enabledBool := isEnabled == 1
		saved = &companyDocumentRecord{
			ID: docID, Slug: normalizedSlug, Title: title, Category: cat, DocNumber: docNumber,
			Description: description, MediaID: mediaID, WaMediaID: waMediaID, MediaURL: mediaURL,
			MediaType: mt, FileName: fileName, MimeType: mimeType, Keywords: keywords,
			IsEnabled: enabledBool, UploadedBy: strings.TrimSpace(user.Name),
			CreatedAt: createdAt, UpdatedAt: nowISO,
		}
	}

	invalidateMediaLibraryCache()
	if a.Hub != nil {
		a.Hub.Emit("ai:training_updated", map[string]any{
			"type": "company_document",
			"id":   saved.ID,
		})
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":       true,
		"document": saved,
	})
}

func HandleCompanyDocumentsDELETE(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user := a.CurrentUser(r.Context(), r, false)
	if user == nil || (!auth.HasPermission(user.Role, "acrio:manage_training", user.Status) && !auth.HasPermission(user.Role, "automations:manage", user.Status)) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Forbidden"})
		return
	}
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	if id == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Document id is required."})
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Database unavailable"})
		return
	}

	_, err := a.Pool.Exec(r.Context(), `DELETE FROM conversations.company_documents WHERE id = $1`, id)
	if err != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to delete company document"})
		return
	}

	invalidateMediaLibraryCache()
	if a.Hub != nil {
		a.Hub.Emit("ai:training_updated", map[string]any{
			"type": "company_document_deleted",
			"id":   id,
		})
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}
