package server

import (
	"context"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"ccwhatsapp-go-api/internal/ratelimit"
)

var (
	reEdgePort         = regexp.MustCompile(`(?i):3002\b`)
	reEdgePathPrefix   = regexp.MustCompile(`(?i)^/?(?:products|consumables)/`)
	reProtoHost        = regexp.MustCompile(`(?i)^https?://[^/]+`)
	reLocalhostOrigin  = regexp.MustCompile(`(?i)^https?://(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::\d+)?`)
	reLocalhostFullURL = regexp.MustCompile(`(?i)^https?://(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::\d+)?(/.*|$)`)
)

func NormalizePublicEcosystemUrl(rawURL string, brandHint string) string {
	clean := strings.TrimSpace(rawURL)
	if clean == "" {
		return "https://classicconcepts.in/shop"
	}

	lowerClean := strings.ToLower(clean)
	strippedPath := reProtoHost.ReplaceAllString(clean, "")
	isEdge := brandHint == "CLASSIC_EDGE_53" ||
		reEdgePort.MatchString(clean) ||
		strings.Contains(lowerClean, "classicedge53.com") ||
		strings.Contains(lowerClean, "auto_classicedge53") ||
		reEdgePathPrefix.MatchString(strippedPath)

	prodOrigin := "https://classicconcepts.in"
	if isEdge {
		prodOrigin = "https://classicedge53.com"
	}

	if strings.HasPrefix(clean, "/") {
		return prodOrigin + clean
	}
	if reLocalhostFullURL.MatchString(clean) {
		return reLocalhostOrigin.ReplaceAllString(clean, prodOrigin)
	}
	return clean
}

func mergeIncomingQueryParams(targetURL string, incoming url.Values) string {
	if len(incoming) == 0 {
		return targetURL
	}
	dest, err := url.Parse(targetURL)
	if err != nil {
		return targetURL
	}
	q := dest.Query()
	for key, vals := range incoming {
		cleanKey := strings.TrimSpace(key)
		if cleanKey == "" {
			continue
		}
		val := ""
		if len(vals) > 0 {
			val = vals[0]
		}
		if strings.HasPrefix(strings.ToLower(cleanKey), "utm_") || !q.Has(cleanKey) {
			q.Set(cleanKey, val)
		}
	}
	dest.RawQuery = q.Encode()
	return dest.String()
}

type customLinkRow struct {
	ID            string
	Code          string
	Title         string
	TargetURL     string
	ProductSlug   string
	UtmCampaign   string
	CreatedByName string
	ClicksCount   int64
}

func (a *App) lookupCustomLink(ctx context.Context, decoded string) (*customLinkRow, error) {
	const cols = `id, code, title, target_url, COALESCE(product_slug, ''), COALESCE(utm_campaign, ''), COALESCE(created_by_name, 'Admin'), COALESCE(clicks_count, 0)`
	scan := func(row pgx.Row) (*customLinkRow, error) {
		var r customLinkRow
		err := row.Scan(&r.ID, &r.Code, &r.Title, &r.TargetURL, &r.ProductSlug, &r.UtmCampaign, &r.CreatedByName, &r.ClicksCount)
		if err != nil {
			if err == pgx.ErrNoRows {
				return nil, nil
			}
			return nil, err
		}
		return &r, nil
	}

	if r, err := scan(a.Pool.QueryRow(ctx, `SELECT `+cols+` FROM conversations.custom_links WHERE code = $1 LIMIT 1`, decoded)); err != nil || r != nil {
		return r, err
	}
	if r, err := scan(a.Pool.QueryRow(ctx, `SELECT `+cols+` FROM conversations.custom_links WHERE LOWER(code) = LOWER($1) LIMIT 1`, decoded)); err != nil || r != nil {
		return r, err
	}
	if r, err := scan(a.Pool.QueryRow(ctx, `SELECT `+cols+` FROM conversations.custom_links WHERE LOWER(product_slug) IN (LOWER($1), LOWER($2), LOWER($3)) LIMIT 1`, decoded, "cc:product:"+decoded, "ce53:machine:"+decoded)); err != nil || r != nil {
		return r, err
	}
	if r, err := scan(a.Pool.QueryRow(ctx, `SELECT `+cols+` FROM conversations.custom_links WHERE LOWER(target_url) LIKE LOWER($1) LIMIT 1`, "%/"+decoded+"%")); err != nil || r != nil {
		return r, err
	}
	return nil, nil
}

func (a *App) handleShortLinkRedirect(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "Method not allowed"})
		return
	}
	ip := ratelimit.ExtractClientIP(r)
	if allowed, retryAfter := a.Limiter.Allow("shortlink-resolve", ip, 180, time.Minute); !allowed {
		writeJSONWithHeaders(w, http.StatusTooManyRequests, map[string]string{
			"Retry-After": strconv.Itoa(retryAfter),
		}, map[string]any{
			"ok":    false,
			"error": "Too many requests. Please wait a moment and try again.",
		})
		return
	}

	rawCode := strings.TrimPrefix(r.URL.Path, "/l/")
	decoded, err := url.PathUnescape(rawCode)
	if err != nil {
		decoded = rawCode
	}
	decoded = strings.TrimSpace(decoded)
	if decoded == "" || a.Pool == nil {
		http.Redirect(w, r, "https://classicconcepts.in/shop", http.StatusTemporaryRedirect)
		return
	}

	link, err := a.lookupCustomLink(r.Context(), decoded)
	if err != nil || link == nil {
		http.Redirect(w, r, "https://classicconcepts.in/shop", http.StatusTemporaryRedirect)
		return
	}

	brandHint := ""
	if strings.HasPrefix(link.ProductSlug, "ce53:") {
		brandHint = "CLASSIC_EDGE_53"
	} else if strings.HasPrefix(link.ProductSlug, "cc:") {
		brandHint = "CLASSIC_CONCEPTS"
	}
	baseTarget := NormalizePublicEcosystemUrl(link.TargetURL, brandHint)
	target := mergeIncomingQueryParams(baseTarget, r.URL.Query())

	nowISO := time.Now().UTC().Format(time.RFC3339Nano)
	_, _ = a.Pool.Exec(r.Context(), `
		UPDATE conversations.custom_links
		SET clicks_count = clicks_count + 1,
		    last_clicked_at = $1,
		    target_url = CASE WHEN target_url != $2 THEN $2 ELSE target_url END
		WHERE id = $3
	`, nowISO, baseTarget, link.ID)

	utmSource := ""
	utmMedium := ""
	utmCampaign := ""
	if link.UtmCampaign != "" {
		utmSource = "whatsapp"
		utmMedium = "shortlink"
		utmCampaign = link.UtmCampaign
	}
	geo := extractGeoFromHTTPHeaders(r.Header)
	acceptLang := ""
	if al := r.Header.Get("Accept-Language"); al != "" {
		first := strings.TrimSpace(strings.Split(al, ",")[0])
		if len(first) > 32 {
			first = first[:32]
		}
		acceptLang = first
	}

	_, _ = a.recordUtmEventPG(r.Context(), utmRecordInput{
		EventType:       "SHORTLINK_CLICK",
		Brand:           brandHint,
		ShortCode:       link.Code,
		ShortLinkID:     link.ID,
		ShortLinkTitle:  link.Title,
		URL:             target,
		ProductSlugHint: link.ProductSlug,
		UtmSource:       utmSource,
		UtmMedium:       utmMedium,
		UtmCampaign:     utmCampaign,
		Referrer:        r.Header.Get("Referer"),
		UserAgent:       r.Header.Get("User-Agent"),
		IP:              ip,
		Language:        acceptLang,
		CountryCode:     geo.CountryCode,
		RegionName:      geo.RegionName,
		CityName:        geo.CityName,
		CreatedByStaff:  link.CreatedByName,
		EventLabel:      link.Title,
		OccurredAt:      nowISO,
	})

	http.Redirect(w, r, target, http.StatusTemporaryRedirect)
}
