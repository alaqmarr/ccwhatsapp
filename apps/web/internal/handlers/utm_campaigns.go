package handlers

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

const (
	shortOuterAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789"
	shortInnerAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz0123456789_-"
)

var reCustomCodeStrip = regexp.MustCompile(`[\s/?#"'<>\\` + "`" + `^*]`)

type SavedUtmCampaignDTO struct {
	ID             string  `json:"id"`
	Name           string  `json:"name"`
	Brand          string  `json:"brand"`
	DestinationURL string  `json:"destinationUrl"`
	FinalUtmURL    string  `json:"finalUtmUrl"`
	ShortCode      *string `json:"shortCode"`
	ShortURL       *string `json:"shortUrl"`
	UtmSource      string  `json:"utmSource"`
	UtmMedium      string  `json:"utmMedium"`
	UtmCampaign    string  `json:"utmCampaign"`
	UtmContent     *string `json:"utmContent"`
	UtmTerm        *string `json:"utmTerm"`
	UtmID          *string `json:"utmId"`
	Notes          string  `json:"notes"`
	CreatedByName  string  `json:"createdByName"`
	CreatedAt      string  `json:"createdAt"`
	UpdatedAt      string  `json:"updatedAt"`
}

func resolveShortLinkDomainOrigin() string {
	raw := strings.TrimSpace(os.Getenv("SHORTLINK_PUBLIC_ORIGIN"))
	if raw == "" {
		raw = strings.TrimSpace(os.Getenv("NEXT_PUBLIC_SHORTLINK_ORIGIN"))
	}
	if raw == "" {
		raw = "https://ccapl.cc"
	}
	return strings.TrimRight(raw, "/")
}

func generateSixCharShortCode(seed string, salt int) string {
	var sum [8]byte
	if seed != "" {
		h := sha256.Sum256([]byte(seed + "#" + string(rune('0'+salt))))
		copy(sum[:], h[:8])
	} else {
		_, _ = rand.Read(sum[:])
	}
	var out [6]byte
	out[0] = shortOuterAlphabet[int(sum[0])%len(shortOuterAlphabet)]
	out[1] = shortInnerAlphabet[int(sum[1])%len(shortInnerAlphabet)]
	out[2] = shortInnerAlphabet[int(sum[2])%len(shortInnerAlphabet)]
	out[3] = shortInnerAlphabet[int(sum[3])%len(shortInnerAlphabet)]
	out[4] = shortInnerAlphabet[int(sum[4])%len(shortInnerAlphabet)]
	out[5] = shortOuterAlphabet[int(sum[5])%len(shortOuterAlphabet)]
	return string(out[:])
}

func buildStandardizedUtmURL(destRaw, src, med, camp, cont, term, uid string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(destRaw))
	if err != nil || u.Scheme == "" || u.Host == "" {
		return "", http.ErrNotSupported
	}
	q := u.Query()
	setOrDel := func(k, v string) {
		clean := strings.TrimSpace(v)
		if clean != "" {
			q.Set(k, clean)
		} else {
			q.Del(k)
		}
	}
	setOrDel("utm_source", src)
	setOrDel("utm_medium", med)
	setOrDel("utm_campaign", camp)
	setOrDel("utm_content", cont)
	setOrDel("utm_term", term)
	setOrDel("utm_id", uid)
	u.RawQuery = q.Encode()
	return u.String(), nil
}

func scanSavedCampaign(row pgx.Row) (*SavedUtmCampaignDTO, error) {
	var c SavedUtmCampaignDTO
	var rawBrand string
	err := row.Scan(
		&c.ID, &c.Name, &rawBrand, &c.DestinationURL, &c.FinalUtmURL,
		&c.ShortCode, &c.ShortURL, &c.UtmSource, &c.UtmMedium, &c.UtmCampaign,
		&c.UtmContent, &c.UtmTerm, &c.UtmID, &c.Notes, &c.CreatedByName,
		&c.CreatedAt, &c.UpdatedAt,
	)
	if err != nil {
		return nil, err
	}
	norm := normalizeUtmBrand(rawBrand)
	if norm == "" {
		norm = "CLASSIC_CONCEPTS"
	}
	c.Brand = norm
	return &c, nil
}

func invalidateShortLinkCache(a *runtime.App, ctx context.Context) {
	invalidateCustomLinksCachePG(a)
	invalidateUtmAnalyticsCachePG(a)
	if a.Redis == nil {
		return
	}
	rctx, cancel := context.WithTimeout(ctx, 500*time.Millisecond)
	defer cancel()
	_ = a.Redis.Del(rctx, "ccwa:cache:custom-links:all").Err()
}

func HandleUtmCampaignsGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user := a.CurrentUser(r.Context(), r, false)
	if user == nil || !auth.HasPermission(user.Role, "analytics:view", user.Status) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Forbidden"})
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "campaigns": []SavedUtmCampaignDTO{}})
		return
	}

	rawBrand := strings.ToUpper(strings.TrimSpace(r.URL.Query().Get("brand")))
	brand := ""
	if rawBrand != "" && rawBrand != "ALL" {
		brand = normalizeUtmBrand(rawBrand)
	}

	const cols = `id, COALESCE(name, ''), COALESCE(brand, 'CLASSIC_CONCEPTS'),
	              COALESCE(destination_url, ''), COALESCE(final_utm_url, ''),
	              short_code, short_url, COALESCE(utm_source, ''), COALESCE(utm_medium, ''),
	              COALESCE(utm_campaign, ''), utm_content, utm_term, utm_id,
	              COALESCE(notes, ''), COALESCE(created_by_name, 'Staff'),
	              COALESCE(created_at, ''), COALESCE(updated_at, '')`
	var (
		rows pgx.Rows
		err  error
	)
	if brand != "" {
		rows, err = a.Pool.Query(r.Context(),
			`SELECT `+cols+` FROM marketing.utm_saved_campaigns WHERE brand = $1 ORDER BY created_at DESC LIMIT 200`,
			brand)
	} else {
		rows, err = a.Pool.Query(r.Context(),
			`SELECT `+cols+` FROM marketing.utm_saved_campaigns ORDER BY created_at DESC LIMIT 200`)
	}
	if err != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to load saved campaigns."})
		return
	}
	defer rows.Close()

	campaigns := make([]SavedUtmCampaignDTO, 0)
	for rows.Next() {
		if c, sErr := scanSavedCampaign(rows); sErr == nil && c != nil {
			campaigns = append(campaigns, *c)
		}
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "campaigns": campaigns})
}

func HandleUtmCampaignsPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user := a.CurrentUser(r.Context(), r, false)
	if user == nil || !auth.HasPermission(user.Role, "links:use_custom_links", user.Status) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "Active staff access required to create UTM links.",
		})
		return
	}

	raw, _ := runtime.ReadLimitedBody(r, 128*1024)
	var body struct {
		Name            string  `json:"name"`
		Brand           string  `json:"brand"`
		DestinationURL  string  `json:"destinationUrl"`
		UtmSource       string  `json:"utmSource"`
		UtmMedium       string  `json:"utmMedium"`
		UtmCampaign     string  `json:"utmCampaign"`
		UtmContent      *string `json:"utmContent"`
		UtmTerm         *string `json:"utmTerm"`
		UtmID           *string `json:"utmId"`
		Notes           string  `json:"notes"`
		CreateShortLink *bool   `json:"createShortLink"`
		CustomCode      string  `json:"customCode"`
	}
	_ = json.Unmarshal(raw, &body)

	name := strings.TrimSpace(body.Name)
	destURL := strings.TrimSpace(body.DestinationURL)
	utmSrc := strings.TrimSpace(body.UtmSource)
	utmMed := strings.TrimSpace(body.UtmMedium)
	utmCamp := strings.TrimSpace(body.UtmCampaign)

	if name == "" || destURL == "" || utmSrc == "" || utmMed == "" || utmCamp == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Campaign name, destination URL, source, medium, and campaign are required.",
		})
		return
	}

	lowerDest := strings.ToLower(destURL)
	if !strings.HasPrefix(lowerDest, "https://") && !strings.HasPrefix(lowerDest, "http://") {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Destination URL must start with https:// or http://.",
		})
		return
	}

	strVal := func(p *string) string {
		if p == nil {
			return ""
		}
		return *p
	}
	finalUtmURL, err := buildStandardizedUtmURL(
		destURL,
		strings.ToLower(utmSrc),
		strings.ToLower(utmMed),
		strings.ToLower(utmCamp),
		strings.ToLower(strVal(body.UtmContent)),
		strings.ToLower(strVal(body.UtmTerm)),
		strVal(body.UtmID),
	)
	if err != nil {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Invalid destination URL.",
		})
		return
	}

	detectedBrand := normalizeUtmBrand(body.Brand)
	if detectedBrand == "" {
		detectedBrand = detectBrandFromURL(destURL, "")
	}
	brand := detectedBrand
	if brand == "OTHER" || brand == "" {
		brand = "CLASSIC_CONCEPTS"
	}

	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "Database unavailable"})
		return
	}

	var shortCodePtr, shortURLPtr *string
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)
	wantShort := body.CreateShortLink == nil || *body.CreateShortLink
	if wantShort {
		rawRequested := strings.TrimLeft(strings.TrimSpace(body.CustomCode), "/")
		var finalCode string
		if rawRequested != "" {
			sanitized := reCustomCodeStrip.ReplaceAllString(rawRequested, "")
			if len(sanitized) > 6 {
				sanitized = sanitized[:6]
			}
			if sanitized == "" {
				runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
					"ok":    false,
					"error": "Short ID must use URL-safe characters (up to 6 characters).",
				})
				return
			}
			var existingID string
			if err := a.Pool.QueryRow(r.Context(), `SELECT id FROM conversations.custom_links WHERE LOWER(code) = LOWER($1) LIMIT 1`, sanitized).Scan(&existingID); err == nil && existingID != "" {
				runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
					"ok":    false,
					"error": `Short ID "` + sanitized + `" is already in use. Leave blank for an instant 6-character ID or pick another.`,
				})
				return
			}
			finalCode = sanitized
		} else {
			for attempt := 0; attempt < 25; attempt++ {
				cand := generateSixCharShortCode("", attempt)
				var existingID string
				err := a.Pool.QueryRow(r.Context(), `SELECT id FROM conversations.custom_links WHERE LOWER(code) = LOWER($1) LIMIT 1`, cand).Scan(&existingID)
				if err == pgx.ErrNoRows {
					finalCode = cand
					break
				}
			}
			if finalCode == "" {
				finalCode = generateSixCharShortCode(nowISO, 0)
			}
		}

		prodSlug := "cc:utm:" + strings.ToLower(utmCamp)
		if brand == "CLASSIC_EDGE_53" {
			prodSlug = "ce53:utm:" + strings.ToLower(utmCamp)
		}
		linkID := randomHexID("lnk_", 4)
		campLower := strings.ToLower(utmCamp)
		_, lErr := a.Pool.Exec(r.Context(), `
			INSERT INTO conversations.custom_links (
				id, code, title, target_url, link_type, product_slug, utm_campaign, created_by_name, clicks_count, created_at
			) VALUES ($1, $2, $3, $4, 'CUSTOM_ADMIN', $5, $6, $7, 0, $8)
		`, linkID, finalCode, trimMax(name, 200), finalUtmURL, prodSlug, campLower, user.Name, nowISO)
		if lErr != nil {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "Could not create short link for this UTM URL.",
			})
			return
		}
		invalidateShortLinkCache(a, r.Context())
		shortCodePtr = &finalCode
		fullShort := resolveShortLinkDomainOrigin() + "/" + finalCode
		shortURLPtr = &fullShort
	}

	campID := randomHexID("cmp_", 6)
	var contPtr, termPtr, idPtr *string
	if c := trimLowerMax(strVal(body.UtmContent), 160); c != "" {
		contPtr = &c
	}
	if t := trimLowerMax(strVal(body.UtmTerm), 160); t != "" {
		termPtr = &t
	}
	if u := trimMax(strVal(body.UtmID), 120); u != "" {
		idPtr = &u
	}
	createdBy := trimMax(user.Name, 120)
	if createdBy == "" {
		createdBy = "Staff"
	}

	_, iErr := a.Pool.Exec(r.Context(), `
		INSERT INTO marketing.utm_saved_campaigns (
			id, name, brand, destination_url, final_utm_url, short_code, short_url,
			utm_source, utm_medium, utm_campaign, utm_content, utm_term, utm_id,
			notes, created_by_name, created_at, updated_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
	`,
		campID, trimMax(name, 160), brand, trimMax(destURL, 1200), trimMax(finalUtmURL, 1500),
		shortCodePtr, shortURLPtr, trimLowerMax(utmSrc, 120), trimLowerMax(utmMed, 120),
		trimLowerMax(utmCamp, 160), contPtr, termPtr, idPtr,
		trimMax(body.Notes, 400), createdBy, nowISO, nowISO,
	)
	if iErr != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to save campaign."})
		return
	}

	saved, sErr := scanSavedCampaign(a.Pool.QueryRow(r.Context(), `
		SELECT id, COALESCE(name, ''), COALESCE(brand, 'CLASSIC_CONCEPTS'),
		       COALESCE(destination_url, ''), COALESCE(final_utm_url, ''),
		       short_code, short_url, COALESCE(utm_source, ''), COALESCE(utm_medium, ''),
		       COALESCE(utm_campaign, ''), utm_content, utm_term, utm_id,
		       COALESCE(notes, ''), COALESCE(created_by_name, 'Staff'),
		       COALESCE(created_at, ''), COALESCE(updated_at, '')
		FROM marketing.utm_saved_campaigns WHERE id = $1 LIMIT 1
	`, campID))
	invalidateUtmAnalyticsCachePG(a)
	if sErr != nil || saved == nil {
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok": true,
			"campaign": SavedUtmCampaignDTO{
				ID:             campID,
				Name:           trimMax(name, 160),
				Brand:          brand,
				DestinationURL: trimMax(destURL, 1200),
				FinalUtmURL:    trimMax(finalUtmURL, 1500),
				ShortCode:      shortCodePtr,
				ShortURL:       shortURLPtr,
				UtmSource:      trimLowerMax(utmSrc, 120),
				UtmMedium:      trimLowerMax(utmMed, 120),
				UtmCampaign:    trimLowerMax(utmCamp, 160),
				UtmContent:     contPtr,
				UtmTerm:        termPtr,
				UtmID:          idPtr,
				Notes:          trimMax(body.Notes, 400),
				CreatedByName:  createdBy,
				CreatedAt:      nowISO,
				UpdatedAt:      nowISO,
			},
		})
		return
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "campaign": saved})
}

func HandleUtmCampaignsDELETE(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user := a.CurrentUser(r.Context(), r, false)
	if user == nil || !auth.HasPermission(user.Role, "links:manage_custom_links", user.Status) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Forbidden"})
		return
	}
	id := strings.TrimSpace(r.URL.Query().Get("id"))
	if id == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Campaign id is required."})
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "deleted": false})
		return
	}
	tag, err := a.Pool.Exec(r.Context(), `DELETE FROM marketing.utm_saved_campaigns WHERE id = $1`, id)
	deleted := err == nil && tag.RowsAffected() > 0
	invalidateUtmAnalyticsCachePG(a)
	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "deleted": deleted})
}
