package handlers

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"ccwhatsapp-web/internal/ratelimit"
	"ccwhatsapp-web/internal/runtime"
)

var (
	shortLinkTrackSem  = make(chan struct{}, 64)
	reEdgePort         = regexp.MustCompile(`(?i):3002\b`)
	reEdgePathPrefix   = regexp.MustCompile(`(?i)^/?(?:products|consumables)/`)
	reProtoHost        = regexp.MustCompile(`(?i)^https?://[^/]+`)
	reLocalhostOrigin  = regexp.MustCompile(`(?i)^https?://(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::\d+)?`)
	reLocalhostFullURL = regexp.MustCompile(`(?i)^https?://(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?::\d+)?(/.*|$)`)
)

func NormalizePublicEcosystemURL(rawURL string, brandHint string) string {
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

func escapeLikePatternGo(s string) string {
	r := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return r.Replace(s)
}

func lookupCustomLink(a *runtime.App, ctx context.Context, decoded string) (*customLinkRow, error) {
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
	if r, err := scan(a.Pool.QueryRow(ctx, `SELECT `+cols+` FROM conversations.custom_links WHERE LOWER(target_url) LIKE LOWER($1) ESCAPE '\' LIMIT 1`, "%/"+escapeLikePatternGo(decoded)+"%")); err != nil || r != nil {
		return r, err
	}
	return nil, nil
}

func HandleShortLinkRedirectGET(a *runtime.App, w http.ResponseWriter, r *http.Request, codeParam string) {
	ip := ratelimit.ExtractClientIP(r)
	if allowed, retryAfter := a.Limiter.Allow("shortlink-resolve", ip, 180, time.Minute); !allowed {
		runtime.WriteJSONWithHeaders(w, http.StatusTooManyRequests, map[string]string{
			"Retry-After": strconv.Itoa(retryAfter),
		}, map[string]any{
			"ok":    false,
			"error": "Too many requests. Please wait a moment and try again.",
		})
		return
	}

	rawCode := strings.TrimSpace(codeParam)
	if rawCode == "" {
		rawCode = strings.TrimPrefix(r.URL.Path, "/l/")
	}
	decoded, err := url.PathUnescape(rawCode)
	if err != nil {
		decoded = rawCode
	}
	decoded = strings.TrimSpace(decoded)
	if decoded == "" || a.Pool == nil {
		http.Redirect(w, r, "https://classicconcepts.in/shop", http.StatusTemporaryRedirect)
		return
	}

	link, err := lookupCustomLink(a, r.Context(), decoded)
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
	baseTarget := NormalizePublicEcosystemURL(link.TargetURL, brandHint)
	target := mergeIncomingQueryParams(baseTarget, r.URL.Query())

	nowISO := time.Now().UTC().Format(time.RFC3339Nano)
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
	utmIn := utmRecordInput{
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
	}

	select {
	case shortLinkTrackSem <- struct{}{}:
		go func(app *runtime.App, linkRow *customLinkRow, bt, ts string, evIn utmRecordInput) {
			defer func() { <-shortLinkTrackSem }()
			bgCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			_, _ = app.Pool.Exec(bgCtx, `
				UPDATE conversations.custom_links
				SET clicks_count = clicks_count + 1,
				    last_clicked_at = $1,
				    target_url = CASE WHEN target_url != $2 THEN $2 ELSE target_url END
				WHERE id = $3
			`, ts, bt, linkRow.ID)
			_, _ = recordUtmEventPG(app, bgCtx, evIn)
		}(a, link, baseTarget, nowISO, utmIn)
	default:
	}

	http.Redirect(w, r, target, http.StatusTemporaryRedirect)
}

var allowedCollectOrigins = map[string]bool{
	"https://classicconcepts.in":     true,
	"https://www.classicconcepts.in": true,
	"https://classicedge53.com":      true,
	"https://www.classicedge53.com":  true,
	"https://chat.ccapl.cc":          true,
	"https://whatsapp.ccapl.cc":      true,
	"https://ccapl.cc":               true,
	"https://www.ccapl.cc":           true,
}

func buildCollectCorsHeaders(r *http.Request) map[string]string {
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	resolved := "https://classicconcepts.in"
	if origin != "" {
		lower := strings.ToLower(origin)
		if allowedCollectOrigins[lower] ||
			strings.HasPrefix(lower, "http://localhost:") ||
			strings.HasPrefix(lower, "http://127.0.0.1:") {
			resolved = origin
		}
	}
	return map[string]string{
		"Access-Control-Allow-Origin":  resolved,
		"Access-Control-Allow-Methods": "POST, OPTIONS",
		"Access-Control-Allow-Headers": "Content-Type",
		"Access-Control-Max-Age":       "86400",
		"Vary":                         "Origin",
	}
}

type geoHeaders struct {
	CountryCode string
	RegionName  string
	CityName    string
}

func trimMax(s string, maxLen int) string {
	c := strings.TrimSpace(s)
	if len(c) > maxLen {
		return c[:maxLen]
	}
	return c
}

func trimLowerMax(s string, maxLen int) string {
	return strings.ToLower(trimMax(s, maxLen))
}

func nullIfEmpty(s string) *string {
	if s == "" {
		return nil
	}
	v := s
	return &v
}

func extractGeoFromHTTPHeaders(h http.Header) geoHeaders {
	cc := h.Get("cf-ipcountry")
	if cc == "" {
		cc = h.Get("x-vercel-ip-country")
	}
	if cc == "" {
		cc = h.Get("x-geo-country")
	}
	if cc == "" {
		cc = h.Get("cloudfront-viewer-country")
	}
	reg := h.Get("x-vercel-ip-country-region")
	if reg == "" {
		reg = h.Get("cf-region")
	}
	if reg == "" {
		reg = h.Get("x-geo-region")
	}
	rawCity := h.Get("x-vercel-ip-city")
	if rawCity == "" {
		rawCity = h.Get("cf-ipcity")
	}
	if rawCity == "" {
		rawCity = h.Get("x-geo-city")
	}
	if dec, err := url.QueryUnescape(rawCity); err == nil && dec != "" {
		rawCity = dec
	}
	return geoHeaders{
		CountryCode: strings.ToUpper(trimMax(cc, 8)),
		RegionName:  trimMax(reg, 80),
		CityName:    trimMax(rawCity, 80),
	}
}

var (
	clickIDKeys        = []string{"gclid", "fbclid", "wbraid", "gbraid", "msclkid", "ttclid", "li_fat_id", "ref"}
	knownUtmKeySet     = map[string]bool{"utm_source": true, "utm_medium": true, "utm_campaign": true, "utm_content": true, "utm_term": true, "utm_id": true, "cc_sl": true, "gclid": true, "fbclid": true, "wbraid": true, "gbraid": true, "msclkid": true, "ttclid": true, "li_fat_id": true, "ref": true}
	sensitiveParamKeys = map[string]bool{"email": true, "phone": true, "mobile": true, "whatsapp": true, "password": true, "pass": true, "token": true, "auth": true, "otp": true, "secret": true, "key": true}
	validEventTypes    = map[string]bool{"SHORTLINK_CLICK": true, "PAGE_VIEW": true, "PRODUCT_VIEW": true, "WHATSAPP_CLICK": true, "CALL_CLICK": true, "ENQUIRY_SUBMIT": true, "QUOTE_CLICK": true, "CUSTOM": true}

	rePaidSearchMed  = regexp.MustCompile(`(?i)(cpc|ppc|paidsearch|sem|adwords|search_ad)`)
	rePaidSocialMed  = regexp.MustCompile(`(?i)(paid_social|paidsocial|social_ad|meta_ad|ig_ad)`)
	rePaidSocialSrc  = regexp.MustCompile(`(?i)(meta|facebook|instagram|linkedin)`)
	rePaidSocialKind = regexp.MustCompile(`(?i)(cpc|paid|ads)`)
	reOrgSocialSrc   = regexp.MustCompile(`(?i)(instagram|facebook|fb|youtube|yt|linkedin|twitter|x\.com|pinterest|threads)`)
	reOrgSocialRef   = regexp.MustCompile(`(?i)(instagram\.com|facebook\.com|l\.instagram\.com|lm\.facebook\.com|m\.facebook\.com|youtube\.com|youtu\.be|linkedin\.com|t\.co|x\.com)`)
	reOrgSearchSrc   = regexp.MustCompile(`(?i)(google|bing|yahoo|duckduckgo|yandex|baidu)`)
	reOrgSearchRef   = regexp.MustCompile(`(?i)(google\.|bing\.com|search\.yahoo\.com|duckduckgo\.com)`)
	reBotUA          = regexp.MustCompile(`(?i)(bot|crawler|spider|headless|puppeteer|playwright|curl/|wget/|python-requests|go-http-client|uptime|pingdom)`)
	reWaBotUA        = regexp.MustCompile(`(?i)whatsapp/\d`)
	reTabletUA       = regexp.MustCompile(`(?i)ipad|tablet|playbook|silk`)
	reAndroidMobiUA  = regexp.MustCompile(`(?i)android`)
	reMobiUA         = regexp.MustCompile(`(?i)mobi`)
	reMobileUA       = regexp.MustCompile(`(?i)mobile|iphone|ipod|windows phone|blackberry|bb10|opera mini|iemobile`)
	reIosUA          = regexp.MustCompile(`(?i)iphone|ipad|ipod`)
)

func parseSafeUtmURL(rawURL string) *url.URL {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return nil
	}
	if strings.HasPrefix(trimmed, "/") {
		u, err := url.Parse("https://classicconcepts.in" + trimmed)
		if err == nil {
			return u
		}
		return nil
	}
	lower := strings.ToLower(trimmed)
	if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") {
		u, err := url.Parse(trimmed)
		if err == nil {
			return u
		}
		return nil
	}
	u, err := url.Parse("https://" + trimmed)
	if err == nil {
		return u
	}
	return nil
}

func normalizeUtmBrand(raw string) string {
	switch strings.ToUpper(strings.TrimSpace(raw)) {
	case "CLASSIC_CONCEPTS", "CC", "CLASSICCONCEPTS":
		return "CLASSIC_CONCEPTS"
	case "CLASSIC_EDGE_53", "CE53", "CE", "CLASSICEDGE", "CLASSICEDGE53":
		return "CLASSIC_EDGE_53"
	case "CCAPL":
		return "CCAPL"
	case "OTHER":
		return "OTHER"
	default:
		return ""
	}
}

func detectBrandFromURL(rawURL string, hint string) string {
	lh := strings.ToLower(strings.TrimSpace(hint))
	if strings.HasPrefix(lh, "ce53:") {
		return "CLASSIC_EDGE_53"
	}
	if strings.HasPrefix(lh, "cc:") {
		return "CLASSIC_CONCEPTS"
	}
	if u := parseSafeUtmURL(rawURL); u != nil {
		h := strings.ToLower(u.Hostname())
		if strings.Contains(h, "classicedge") {
			return "CLASSIC_EDGE_53"
		}
		if strings.Contains(h, "classicconcepts") {
			return "CLASSIC_CONCEPTS"
		}
		if strings.Contains(h, "ccapl.") {
			return "CCAPL"
		}
	}
	lu := strings.ToLower(rawURL)
	if strings.Contains(lu, "auto_classicedge53") || strings.Contains(lu, "ce53") {
		return "CLASSIC_EDGE_53"
	}
	if strings.Contains(lu, "auto_classicconcepts") {
		return "CLASSIC_CONCEPTS"
	}
	return "OTHER"
}

func extractProductMeta(rawURL string, hint string) (slug string, category string) {
	u := parseSafeUtmURL(rawURL)
	p := "/"
	if u != nil && u.Path != "" {
		p = strings.TrimRight(u.Path, "/")
		if p == "" {
			p = "/"
		}
	}
	var segs, lowerSegs []string
	for _, s := range strings.Split(p, "/") {
		if s != "" {
			segs = append(segs, s)
			lowerSegs = append(lowerSegs, strings.ToLower(s))
		}
	}
	has := func(idx int, val string) bool { return idx < len(lowerSegs) && lowerSegs[idx] == val }

	switch {
	case has(0, "shop") && has(1, "p") && len(segs) > 2:
		slug = segs[2]
		category = "Shop Products"
	case has(0, "podiums") && len(segs) > 1:
		slug = segs[1]
		category = "Podiums"
	case has(0, "podiums"):
		category = "Podiums"
	case has(0, "machines") && len(segs) > 1:
		slug = segs[1]
		category = "Machines"
	case has(0, "machines"):
		category = "Machines"
	case has(0, "consumables") && len(segs) > 1:
		slug = segs[1]
		category = "Consumables"
	case has(0, "consumables"):
		category = "Consumables"
	case has(0, "products") && len(segs) > 1:
		slug = segs[1]
		category = "Products"
	case has(0, "shop"):
		category = "Shop Catalog"
	case has(0, "contact"):
		category = "Contact & Quotes"
	case has(0, "tracking"):
		category = "Order Tracking"
	case p == "/":
		category = "Homepage"
	default:
		category = "Website Page"
	}

	h := strings.TrimSpace(hint)
	if slug == "" && h != "" {
		parts := strings.Split(h, ":")
		if len(parts) >= 3 {
			slug = strings.Join(parts[2:], ":")
		} else {
			slug = h
		}
		if category == "" {
			if strings.Contains(h, ":machine:") {
				category = "Machines"
			} else if strings.Contains(h, ":consumable:") {
				category = "Consumables"
			} else {
				category = "Products"
			}
		}
	}
	return slug, category
}

func classifyChannelGroup(utmSource, utmMedium, refDomain, clickIDType, shortCode string) string {
	src := strings.ToLower(utmSource)
	med := strings.ToLower(utmMedium)
	ref := strings.ToLower(refDomain)
	cid := strings.ToLower(clickIDType)

	if strings.Contains(src, "whatsapp") || strings.Contains(med, "shortlink") || strings.Contains(med, "whatsapp") || strings.Contains(ref, "wa.me") || strings.Contains(ref, "whatsapp.com") {
		return "WhatsApp"
	}
	if med == "qr" || src == "qr" || strings.Contains(med, "offline") || strings.Contains(med, "expo") {
		return "QR / Offline"
	}
	if cid == "gclid" || cid == "wbraid" || cid == "gbraid" || cid == "msclkid" || (med != "" && rePaidSearchMed.MatchString(med)) {
		return "Paid Search"
	}
	if cid == "fbclid" || cid == "ttclid" || cid == "li_fat_id" || (med != "" && rePaidSocialMed.MatchString(med)) || (src != "" && rePaidSocialSrc.MatchString(src) && rePaidSocialKind.MatchString(med)) {
		return "Paid Social"
	}
	if src == "email" || med == "email" || med == "newsletter" {
		return "Email"
	}
	if src != "" && reOrgSocialSrc.MatchString(src) {
		return "Organic Social"
	}
	if ref != "" && reOrgSocialRef.MatchString(ref) {
		return "Organic Social"
	}
	if src != "" && reOrgSearchSrc.MatchString(src) {
		return "Organic Search"
	}
	if ref != "" && reOrgSearchRef.MatchString(ref) {
		return "Organic Search"
	}
	if shortCode != "" {
		return "WhatsApp"
	}
	if ref != "" {
		return "Referral"
	}
	if src == "" && med == "" && cid == "" {
		return "Direct"
	}
	return "Other"
}

func parseUserAgentDetails(rawUA string) (deviceType, osName, browserName, botName string, isBot bool) {
	ua := strings.TrimSpace(rawUA)
	lower := strings.ToLower(ua)

	switch {
	case ua == "":
		botName = ""
	case strings.Contains(lower, "whatsapp"):
		if (reWaBotUA.MatchString(ua) && !strings.Contains(lower, "mozilla/5.0")) || strings.Contains(lower, "whatsappbot") {
			botName = "WhatsApp Link Preview"
		}
	case strings.Contains(lower, "facebookexternalhit") || strings.Contains(lower, "facebot"):
		botName = "Facebook Crawler"
	case strings.Contains(lower, "googlebot") || strings.Contains(lower, "adsbot-google"):
		botName = "Googlebot"
	case strings.Contains(lower, "bingbot") || strings.Contains(lower, "bingpreview"):
		botName = "Bingbot"
	case strings.Contains(lower, "slackbot"):
		botName = "Slackbot"
	case strings.Contains(lower, "telegrambot"):
		botName = "TelegramBot"
	case strings.Contains(lower, "twitterbot"):
		botName = "Twitterbot"
	case strings.Contains(lower, "linkedinbot"):
		botName = "LinkedInBot"
	case reBotUA.MatchString(lower):
		botName = "Automated Crawler / Script"
	}
	isBot = botName != ""

	switch {
	case isBot:
		deviceType = "Bot"
	case reTabletUA.MatchString(ua) || (reAndroidMobiUA.MatchString(lower) && !reMobiUA.MatchString(lower)):
		deviceType = "Tablet"
	case reMobileUA.MatchString(lower):
		deviceType = "Mobile"
	default:
		deviceType = "Desktop"
	}

	switch {
	case strings.Contains(lower, "android"):
		osName = "Android"
	case reIosUA.MatchString(lower):
		osName = "iOS"
	case strings.Contains(lower, "windows"):
		osName = "Windows"
	case strings.Contains(lower, "mac os x") || strings.Contains(lower, "macintosh"):
		osName = "macOS"
	case strings.Contains(lower, "linux"):
		osName = "Linux"
	default:
		osName = "Unknown"
	}

	switch {
	case strings.Contains(lower, "whatsapp") && strings.Contains(lower, "mozilla/5.0"):
		browserName = "WhatsApp In-App"
	case strings.Contains(lower, "instagram"):
		browserName = "Instagram In-App"
	case strings.Contains(lower, "fban") || strings.Contains(lower, "fbav") || strings.Contains(lower, "fb_iab"):
		browserName = "Facebook In-App"
	case strings.Contains(lower, "samsungbrowser"):
		browserName = "Samsung Internet"
	case strings.Contains(lower, "edg/") || strings.Contains(lower, "edga/") || strings.Contains(lower, "edgios/"):
		browserName = "Edge"
	case strings.Contains(lower, "firefox/") || strings.Contains(lower, "fxios/"):
		browserName = "Firefox"
	case strings.Contains(lower, "chrome/") || strings.Contains(lower, "crios/"):
		browserName = "Chrome"
	case strings.Contains(lower, "safari/"):
		browserName = "Safari"
	default:
		browserName = "Other"
	}
	return
}

func hashVisitorKey(rawIP, userAgent, explicitVisitorID string) string {
	cleanVid := strings.TrimSpace(explicitVisitorID)
	src := strings.TrimSpace(rawIP)
	if src == "" {
		src = "0.0.0.0"
	}
	ua := strings.TrimSpace(userAgent)
	if ua == "" {
		ua = "unknown"
	}
	input := src + "|" + ua
	if len(cleanVid) >= 6 {
		input = "vid:" + cleanVid
	}
	sum := sha256.Sum256([]byte(input))
	return hex.EncodeToString(sum[:])[:24]
}

type utmRecordInput struct {
	EventType          string
	Brand              string
	ShortCode          string
	ShortLinkID        string
	ShortLinkTitle     string
	URL                string
	ProductSlugHint    string
	UtmSource          string
	UtmMedium          string
	UtmCampaign        string
	UtmContent         string
	UtmTerm            string
	UtmID              string
	ClickIDType        string
	ClickIDValue       string
	UtmShortCode       string
	Referrer           string
	UserAgent          string
	IP                 string
	VisitorID          string
	SessionID          string
	ViewportWidth      *int64
	ViewportHeight     *int64
	Language           string
	Timezone           string
	CountryCode        string
	RegionName         string
	CityName           string
	ConversionValueInr *float64
	PageTitle          string
	EventLabel         string
	DurationMs         *int64
	CreatedByStaff     string
	OccurredAt         string
}

func recordUtmEventPG(a *runtime.App, ctx context.Context, in utmRecordInput) (string, error) {
	if a.Pool == nil {
		return "", nil
	}
	u := parseSafeUtmURL(in.URL)
	var host, pathname, pUtmSrc, pUtmMed, pUtmCamp, pUtmCont, pUtmTerm, pUtmID, pSl, clickType, clickVal string
	pathname = "/"
	extraParams := map[string]string{}
	if u != nil {
		host = strings.ToLower(u.Hostname())
		if u.Path != "" {
			pathname = u.Path
		}
		q := u.Query()
		pUtmSrc = trimLowerMax(q.Get("utm_source"), 120)
		pUtmMed = trimLowerMax(q.Get("utm_medium"), 120)
		pUtmCamp = trimLowerMax(q.Get("utm_campaign"), 160)
		pUtmCont = trimLowerMax(q.Get("utm_content"), 160)
		pUtmTerm = trimLowerMax(q.Get("utm_term"), 160)
		pUtmID = trimMax(q.Get("utm_id"), 120)
		pSl = trimMax(q.Get("cc_sl"), 24)
		for _, k := range clickIDKeys {
			if v := trimMax(q.Get(k), 240); v != "" {
				clickType = k
				clickVal = v
				break
			}
		}
		extraCount := 0
		for k, vals := range q {
			ck := strings.TrimSpace(k)
			lk := strings.ToLower(ck)
			if ck == "" || knownUtmKeySet[lk] || sensitiveParamKeys[lk] {
				continue
			}
			if extraCount >= 12 {
				break
			}
			if len(ck) > 64 {
				ck = ck[:64]
			}
			val := ""
			if len(vals) > 0 {
				val = vals[0]
			}
			if len(val) > 160 {
				val = val[:160]
			}
			extraParams[ck] = val
			extraCount++
		}
	}

	utmSource := firstNonEmptyStr(pUtmSrc, trimLowerMax(in.UtmSource, 120))
	utmMedium := firstNonEmptyStr(pUtmMed, trimLowerMax(in.UtmMedium, 120))
	utmCampaign := firstNonEmptyStr(pUtmCamp, trimLowerMax(in.UtmCampaign, 160))
	utmContent := firstNonEmptyStr(pUtmCont, trimLowerMax(in.UtmContent, 160))
	utmTerm := firstNonEmptyStr(pUtmTerm, trimLowerMax(in.UtmTerm, 160))
	utmID := firstNonEmptyStr(pUtmID, trimMax(in.UtmID, 120))
	clickIDType := firstNonEmptyStr(clickType, trimLowerMax(in.ClickIDType, 32))
	clickIDValue := firstNonEmptyStr(clickVal, trimMax(in.ClickIDValue, 240))
	shortCode := trimMax(in.ShortCode, 24)
	if shortCode == "" {
		shortCode = pSl
	}
	if shortCode == "" {
		shortCode = trimMax(in.UtmShortCode, 24)
	}

	brand := normalizeUtmBrand(in.Brand)
	if brand == "" || brand == "OTHER" {
		brand = detectBrandFromURL(in.URL, in.ProductSlugHint)
	}
	prodSlug, prodCat := extractProductMeta(in.URL, in.ProductSlugHint)

	evType := strings.ToUpper(strings.TrimSpace(in.EventType))
	if !validEventTypes[evType] {
		evType = "PAGE_VIEW"
	}

	devType, osName, browserName, botName, isBot := parseUserAgentDetails(in.UserAgent)
	var refDomain string
	if cleanRef := strings.TrimSpace(in.Referrer); cleanRef != "" {
		if ru, err := url.Parse(cleanRef); err == nil {
			refDomain = strings.TrimPrefix(strings.ToLower(ru.Hostname()), "www.")
		}
	}
	channelGroup := classifyChannelGroup(utmSource, utmMedium, refDomain, clickIDType, shortCode)

	visitorHash := hashVisitorKey(in.IP, in.UserAgent, in.VisitorID)
	occurredAt := trimMax(in.OccurredAt, 40)
	if occurredAt == "" {
		occurredAt = time.Now().UTC().Format(time.RFC3339Nano)
	}
	datePart := occurredAt
	if len(datePart) > 10 {
		datePart = datePart[:10]
	}
	sessionID := trimMax(in.SessionID, 64)
	if sessionID == "" {
		sessionID = visitorHash[:12] + "_" + datePart
	}

	thirtyDaysAgo := time.Now().UTC().Add(-30 * 24 * time.Hour).Format(time.RFC3339Nano)
	var existingID string
	err := a.Pool.QueryRow(ctx, `
		SELECT id FROM marketing.utm_events
		WHERE visitor_hash = $1 AND brand = $2 AND occurred_at >= $3
		LIMIT 1
	`, visitorHash, brand, thirtyDaysAgo).Scan(&existingID)
	isUnique := err == pgx.ErrNoRows && !isBot
	isUniqueInt := int64(0)
	if isUnique {
		isUniqueInt = 1
	}
	isBotInt := int64(0)
	if isBot {
		isBotInt = 1
	}

	randBytes := make([]byte, 8)
	_, _ = rand.Read(randBytes)
	id := "utm_" + hex.EncodeToString(randBytes)
	extraJSON, _ := json.Marshal(extraParams)

	fullURL := strings.TrimSpace(in.URL)
	if len(fullURL) > 1500 {
		fullURL = fullURL[:1500]
	}

	_, execErr := a.Pool.Exec(ctx, `
		INSERT INTO marketing.utm_events (
			id, event_type, brand, short_code, short_link_id, short_link_title,
			full_url, host, pathname, product_slug, product_category,
			utm_source, utm_medium, utm_campaign, utm_content, utm_term, utm_id,
			click_id_type, click_id_value, extra_params_json,
			visitor_hash, session_id, is_unique_visitor, is_bot, bot_name,
			referrer_url, referrer_domain, channel_group,
			device_type, os_name, browser_name, user_agent,
			viewport_width, viewport_height, language, timezone,
			country_code, region_name, city_name,
			conversion_value_inr, page_title, event_label, duration_ms, created_by_staff,
			occurred_at
		) VALUES (
			$1, $2, $3, $4, $5, $6,
			$7, $8, $9, $10, $11,
			$12, $13, $14, $15, $16, $17,
			$18, $19, $20,
			$21, $22, $23, $24, $25,
			$26, $27, $28,
			$29, $30, $31, $32,
			$33, $34, $35, $36,
			$37, $38, $39,
			$40, $41, $42, $43, $44,
			$45
		)
	`,
		id, evType, brand, nullIfEmpty(shortCode), nullIfEmpty(trimMax(in.ShortLinkID, 64)), nullIfEmpty(trimMax(in.ShortLinkTitle, 200)),
		fullURL, host, pathname, nullIfEmpty(prodSlug), nullIfEmpty(prodCat),
		nullIfEmpty(utmSource), nullIfEmpty(utmMedium), nullIfEmpty(utmCampaign), nullIfEmpty(utmContent), nullIfEmpty(utmTerm), nullIfEmpty(utmID),
		nullIfEmpty(clickIDType), nullIfEmpty(clickIDValue), string(extraJSON),
		visitorHash, sessionID, isUniqueInt, isBotInt, nullIfEmpty(botName),
		nullIfEmpty(trimMax(in.Referrer, 1000)), nullIfEmpty(refDomain), channelGroup,
		devType, osName, browserName, nullIfEmpty(trimMax(in.UserAgent, 400)),
		in.ViewportWidth, in.ViewportHeight, nullIfEmpty(trimMax(in.Language, 32)), nullIfEmpty(trimMax(in.Timezone, 64)),
		nullIfEmpty(trimMax(in.CountryCode, 8)), nullIfEmpty(trimMax(in.RegionName, 80)), nullIfEmpty(trimMax(in.CityName, 80)),
		in.ConversionValueInr, nullIfEmpty(trimMax(in.PageTitle, 200)), nullIfEmpty(trimMax(in.EventLabel, 160)), in.DurationMs, nullIfEmpty(trimMax(in.CreatedByStaff, 80)),
		occurredAt,
	)
	return id, execErr
}

type incomingCollectEvent struct {
	EventType          string   `json:"eventType"`
	Brand              string   `json:"brand"`
	URL                string   `json:"url"`
	Title              string   `json:"title"`
	Label              string   `json:"label"`
	Referrer           string   `json:"referrer"`
	VisitorID          string   `json:"visitorId"`
	SessionID          string   `json:"sessionId"`
	ViewportWidth      *int64   `json:"viewportWidth"`
	ViewportHeight     *int64   `json:"viewportHeight"`
	Language           string   `json:"language"`
	Timezone           string   `json:"timezone"`
	DurationMs         *int64   `json:"durationMs"`
	ConversionValueInr *float64 `json:"conversionValueInr"`
	ShortCode          string   `json:"shortCode"`
	Utm                *struct {
		UtmSource    string `json:"utmSource"`
		UtmMedium    string `json:"utmMedium"`
		UtmCampaign  string `json:"utmCampaign"`
		UtmContent   string `json:"utmContent"`
		UtmTerm      string `json:"utmTerm"`
		UtmID        string `json:"utmId"`
		ClickIDType  string `json:"clickIdType"`
		ClickIDValue string `json:"clickIdValue"`
		ShortCode    string `json:"shortCode"`
	} `json:"utm"`
}

func HandleUtmCollectOPTIONS(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	corsHeaders := buildCollectCorsHeaders(r)
	for k, v := range corsHeaders {
		w.Header().Set(k, v)
	}
	w.WriteHeader(http.StatusNoContent)
}

func HandleUtmCollectPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	corsHeaders := buildCollectCorsHeaders(r)
	ip := ratelimit.ExtractClientIP(r)
	if allowed, retryAfter := a.Limiter.Allow("utm-analytics-collect", ip, 240, time.Minute); !allowed {
		hdrs := make(map[string]string, len(corsHeaders)+1)
		for k, v := range corsHeaders {
			hdrs[k] = v
		}
		hdrs["Retry-After"] = strconv.Itoa(retryAfter)
		runtime.WriteJSONWithHeaders(w, http.StatusTooManyRequests, hdrs, map[string]any{
			"ok":    false,
			"error": "Too many requests. Please wait a moment and try again.",
		})
		return
	}

	rawBytes, err := runtime.ReadLimitedBody(r, 65537)
	if err != nil || len(rawBytes) == 0 || len(rawBytes) > 65536 {
		runtime.WriteJSONWithHeaders(w, http.StatusBadRequest, corsHeaders, map[string]any{
			"ok":    false,
			"error": "Invalid payload size.",
		})
		return
	}

	var probe struct {
		Events json.RawMessage `json:"events"`
	}
	if err := json.Unmarshal(rawBytes, &probe); err != nil {
		runtime.WriteJSONWithHeaders(w, http.StatusBadRequest, corsHeaders, map[string]any{
			"ok":    false,
			"error": "Invalid JSON payload.",
		})
		return
	}

	var events []incomingCollectEvent
	if len(probe.Events) > 0 && string(probe.Events) != "null" {
		if err := json.Unmarshal(probe.Events, &events); err != nil {
			runtime.WriteJSONWithHeaders(w, http.StatusBadRequest, corsHeaders, map[string]any{
				"ok":    false,
				"error": "Invalid JSON payload.",
			})
			return
		}
		if len(events) > 10 {
			events = events[:10]
		}
	} else {
		var single incomingCollectEvent
		if err := json.Unmarshal(rawBytes, &single); err != nil {
			runtime.WriteJSONWithHeaders(w, http.StatusBadRequest, corsHeaders, map[string]any{
				"ok":    false,
				"error": "Invalid JSON payload.",
			})
			return
		}
		events = []incomingCollectEvent{single}
	}

	valid := make([]incomingCollectEvent, 0, len(events))
	for _, ev := range events {
		u := strings.TrimSpace(ev.URL)
		if strings.HasPrefix(u, "http://") || strings.HasPrefix(u, "https://") || strings.HasPrefix(u, "/") {
			ev.URL = u
			valid = append(valid, ev)
		}
	}
	if len(valid) == 0 {
		runtime.WriteJSONWithHeaders(w, http.StatusBadRequest, corsHeaders, map[string]any{
			"ok":    false,
			"error": "A valid url is required.",
		})
		return
	}

	geo := extractGeoFromHTTPHeaders(r.Header)
	ua := r.Header.Get("User-Agent")
	hdrRef := r.Header.Get("Referer")
	acceptLang := ""
	if al := r.Header.Get("Accept-Language"); al != "" {
		first := strings.TrimSpace(strings.Split(al, ",")[0])
		if len(first) > 32 {
			first = first[:32]
		}
		acceptLang = first
	}

	recorded := 0
	lastID := ""
	for _, ev := range valid {
		sc := ev.ShortCode
		var uSrc, uMed, uCamp, uCont, uTerm, uID, cType, cVal, uSc string
		if ev.Utm != nil {
			uSrc = ev.Utm.UtmSource
			uMed = ev.Utm.UtmMedium
			uCamp = ev.Utm.UtmCampaign
			uCont = ev.Utm.UtmContent
			uTerm = ev.Utm.UtmTerm
			uID = ev.Utm.UtmID
			cType = ev.Utm.ClickIDType
			cVal = ev.Utm.ClickIDValue
			uSc = ev.Utm.ShortCode
		}
		if sc == "" {
			sc = uSc
		}
		ref := ev.Referrer
		if ref == "" {
			ref = hdrRef
		}
		lang := ev.Language
		if lang == "" {
			lang = acceptLang
		}
		evType := ev.EventType
		if evType == "" {
			evType = "PAGE_VIEW"
		}
		id, recErr := recordUtmEventPG(a, r.Context(), utmRecordInput{
			EventType:          evType,
			Brand:              ev.Brand,
			ShortCode:          sc,
			URL:                ev.URL,
			UtmSource:          uSrc,
			UtmMedium:          uMed,
			UtmCampaign:        uCamp,
			UtmContent:         uCont,
			UtmTerm:            uTerm,
			UtmID:              uID,
			ClickIDType:        cType,
			ClickIDValue:       cVal,
			UtmShortCode:       uSc,
			Referrer:           ref,
			UserAgent:          ua,
			IP:                 ip,
			VisitorID:          ev.VisitorID,
			SessionID:          ev.SessionID,
			ViewportWidth:      ev.ViewportWidth,
			ViewportHeight:     ev.ViewportHeight,
			Language:           lang,
			Timezone:           ev.Timezone,
			CountryCode:        geo.CountryCode,
			RegionName:         geo.RegionName,
			CityName:           geo.CityName,
			ConversionValueInr: ev.ConversionValueInr,
			PageTitle:          ev.Title,
			EventLabel:         ev.Label,
			DurationMs:         ev.DurationMs,
		})
		if recErr != nil {
			runtime.WriteJSONWithHeaders(w, http.StatusInternalServerError, corsHeaders, map[string]any{
				"ok":    false,
				"error": "Failed to record analytics event.",
			})
			return
		}
		recorded++
		lastID = id
	}
	if recorded > 0 {
		invalidateUtmAnalyticsCachePG(a)
	}

	runtime.WriteJSONWithHeaders(w, http.StatusOK, corsHeaders, map[string]any{
		"ok":       true,
		"recorded": recorded,
		"id":       lastID,
	})
}
