package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"golang.org/x/sync/errgroup"

	"ccwhatsapp-web/internal/runtime"
)

func isUtmConversionEvent(eventType string) bool {
	switch strings.ToUpper(strings.TrimSpace(eventType)) {
	case "WHATSAPP_CLICK", "CALL_CLICK", "ENQUIRY_SUBMIT", "QUOTE_CLICK":
		return true
	}
	return false
}

func utmPctGo(part, total int) float64 {
	if total <= 0 {
		return 0
	}
	return math.Round(float64(part)/float64(total)*1000.0) / 10.0
}

func utmDeltaPctGo(curr int, prev *int) *int {
	if prev == nil || *prev <= 0 {
		return nil
	}
	v := int(math.Round(float64(curr-*prev) / float64(*prev) * 100.0))
	return &v
}

func buildUtmAnalyticsCacheKey(a *runtime.App, normRange, brandFilter string, includeBots bool, fSource, fMedium, fCampaign, fChannel, fDevice, fEventType, fSearch string) string {
	for _, s := range []string{fSource, fMedium, fCampaign, fChannel, fDevice, fEventType, fSearch} {
		if len(s) > 64 {
			return ""
		}
	}
	return fmt.Sprintf("utm:%s%s|%s|%t|%s|%s|%s|%s|%s|%s|%s",
		poolCacheKeyPrefix(a), normRange, brandFilter, includeBots,
		fSource, fMedium, fCampaign, fChannel, fDevice, fEventType, fSearch)
}

func resolveUtmRangeWindowGo(rawRange string, now time.Time) (normRange string, cutoffISO string, prevCutoffISO string, daysSpan int) {
	lower := strings.ToLower(strings.TrimSpace(rawRange))
	switch lower {
	case "24h", "1d":
		return "24h",
			now.UTC().Add(-24 * time.Hour).Format("2006-01-02T15:04:05.000Z"),
			now.UTC().Add(-48 * time.Hour).Format("2006-01-02T15:04:05.000Z"),
			1
	case "7d":
		return "7d",
			now.UTC().Add(-7 * 24 * time.Hour).Format("2006-01-02T15:04:05.000Z"),
			now.UTC().Add(-14 * 24 * time.Hour).Format("2006-01-02T15:04:05.000Z"),
			7
	case "90d":
		return "90d",
			now.UTC().Add(-90 * 24 * time.Hour).Format("2006-01-02T15:04:05.000Z"),
			now.UTC().Add(-180 * 24 * time.Hour).Format("2006-01-02T15:04:05.000Z"),
			90
	case "all":
		return "all", "1970-01-01T00:00:00.000Z", "", 30
	default:
		return "30d",
			now.UTC().Add(-30 * 24 * time.Hour).Format("2006-01-02T15:04:05.000Z"),
			now.UTC().Add(-60 * 24 * time.Hour).Format("2006-01-02T15:04:05.000Z"),
			30
	}
}

func escapeCsvCellGo(val string) string {
	// Defend Excel / Google Sheets against CSV formula injection on untrusted UTM parameters
	if len(val) > 0 {
		first := val[0]
		trimmedLeft := strings.TrimLeft(val, " \t\r\n")
		var trimFirst byte
		if len(trimmedLeft) > 0 {
			trimFirst = trimmedLeft[0]
		}
		if first == '=' || first == '+' || first == '-' || first == '@' || first == '\t' || first == '\r' ||
			trimFirst == '=' || trimFirst == '+' || trimFirst == '-' || trimFirst == '@' {
			val = "'" + val
		}
	}
	if strings.ContainsAny(val, "\",\n\r") {
		return `"` + strings.ReplaceAll(val, `"`, `""`) + `"`
	}
	return val
}

type utmEventNormalized struct {
	ID                 string            `json:"id"`
	OccurredAt         string            `json:"occurredAt"`
	EventType          string            `json:"eventType"`
	Brand              string            `json:"brand"`
	ShortCode          *string           `json:"shortCode"`
	ShortLinkTitle     *string           `json:"shortLinkTitle"`
	FullUrl            string            `json:"fullUrl"`
	Host               string            `json:"host"`
	Pathname           string            `json:"pathname"`
	ProductSlug        *string           `json:"productSlug"`
	ProductCategory    *string           `json:"productCategory"`
	UtmSource          *string           `json:"utmSource"`
	UtmMedium          *string           `json:"utmMedium"`
	UtmCampaign        *string           `json:"utmCampaign"`
	UtmContent         *string           `json:"utmContent"`
	UtmTerm            *string           `json:"utmTerm"`
	UtmId              *string           `json:"utmId"`
	ClickIdType        *string           `json:"clickIdType"`
	ClickIdValue       *string           `json:"clickIdValue"`
	ExtraParams        map[string]string `json:"extraParams"`
	VisitorHash        string            `json:"visitorHash"`
	IsUniqueVisitor    bool              `json:"isUniqueVisitor"`
	IsBot              bool              `json:"isBot"`
	BotName            *string           `json:"botName"`
	ReferrerDomain     *string           `json:"referrerDomain"`
	ChannelGroup       string            `json:"channelGroup"`
	DeviceType         string            `json:"deviceType"`
	OsName             string            `json:"osName"`
	BrowserName        string            `json:"browserName"`
	CityName           *string           `json:"cityName"`
	RegionName         *string           `json:"regionName"`
	CountryCode        *string           `json:"countryCode"`
	EventLabel         *string           `json:"eventLabel"`
	PageTitle          *string           `json:"pageTitle"`
	ConversionValueInr *float64          `json:"conversionValueInr"`
	extraParamsRaw     string
}

func formatUtmEventsCsvGo(events []utmEventNormalized) string {
	header := strings.Join([]string{
		"Occurred (UTC)", "Brand", "Event Type", "Channel",
		"UTM Source", "UTM Medium", "UTM Campaign", "UTM Content", "UTM Term", "UTM ID",
		"Click ID Type", "Click ID Value", "Short Code", "Product Slug", "Product Category",
		"Path", "Full URL", "Referrer", "Device", "OS", "Browser",
		"City", "Region", "Country", "Visitor Type", "Bot Name",
	}, ",")
	lines := make([]string, 0, len(events)+1)
	lines = append(lines, header)
	deref := func(p *string) string {
		if p == nil {
			return ""
		}
		return *p
	}
	for _, e := range events {
		vType := "Returning"
		if e.IsBot {
			vType = "Bot/Preview"
		} else if e.IsUniqueVisitor {
			vType = "Unique"
		}
		cells := []string{
			e.OccurredAt, e.Brand, e.EventType, e.ChannelGroup,
			deref(e.UtmSource), deref(e.UtmMedium), deref(e.UtmCampaign), deref(e.UtmContent), deref(e.UtmTerm), deref(e.UtmId),
			deref(e.ClickIdType), deref(e.ClickIdValue), deref(e.ShortCode), deref(e.ProductSlug), deref(e.ProductCategory),
			e.Pathname, e.FullUrl, deref(e.ReferrerDomain), e.DeviceType, e.OsName, e.BrowserName,
			deref(e.CityName), deref(e.RegionName), deref(e.CountryCode), vType, deref(e.BotName),
		}
		for i := range cells {
			cells[i] = escapeCsvCellGo(cells[i])
		}
		lines = append(lines, strings.Join(cells, ","))
	}
	return strings.Join(lines, "\r\n")
}

func HandleUtmAnalyticsGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	if _, ok := requirePermission(a, w, r, "analytics:view"); !ok {
		return
	}

	q := r.URL.Query()
	now := time.Now().UTC()
	normRange, cutoffISO, prevCutoffISO, daysSpan := resolveUtmRangeWindowGo(q.Get("range"), now)

	rawBrand := strings.ToUpper(strings.TrimSpace(q.Get("brand")))
	brandFilter := "ALL"
	if rawBrand != "" && rawBrand != "ALL" {
		if b := normalizeUtmBrand(rawBrand); b != "" {
			brandFilter = b
		}
	}
	incRaw := strings.ToLower(strings.TrimSpace(q.Get("includeBots")))
	includeBots := incRaw == "1" || incRaw == "true"

	fSource := strings.ToLower(strings.TrimSpace(q.Get("source")))
	fMedium := strings.ToLower(strings.TrimSpace(q.Get("medium")))
	fCampaign := strings.ToLower(strings.TrimSpace(q.Get("campaign")))
	fChannel := strings.TrimSpace(q.Get("channel"))
	fDevice := strings.TrimSpace(q.Get("device"))
	fEventType := strings.ToUpper(strings.TrimSpace(q.Get("eventType")))
	fSearch := strings.ToLower(strings.TrimSpace(q.Get("search")))
	isCsv := q.Get("format") == "csv"

	cacheKey := ""
	if !isCsv {
		cacheKey = buildUtmAnalyticsCacheKey(a, normRange, brandFilter, includeBots, fSource, fMedium, fCampaign, fChannel, fDevice, fEventType, fSearch)
	}

	computeUtm := func(ctx context.Context) (any, string) {

	fetchSinceISO := cutoffISO
	if prevCutoffISO != "" {
		fetchSinceISO = prevCutoffISO
	}

	type shortLinkMeta struct {
		code          string
		title         string
		targetURL     string
		productSlug   string
		utmCampaign   *string
		createdByName string
		clicksCount   int64
		lastClickedAt *string
	}

	var (
		currentPeriodRows []utmEventNormalized
		prevPeriodRows    []utmEventNormalized
		shortLinks        []shortLinkMeta
		savedCampaigns    []SavedUtmCampaignDTO
		mu                sync.Mutex
	)

	const utmEventSelectSQL = `
		SELECT id, COALESCE(occurred_at, ''), COALESCE(event_type, 'PAGE_VIEW'), COALESCE(brand, ''),
		       short_code, short_link_title, COALESCE(full_url, ''), COALESCE(host, ''), COALESCE(pathname, '/'),
		       product_slug, product_category, utm_source, utm_medium, utm_campaign, utm_content, utm_term, utm_id,
		       click_id_type, click_id_value, COALESCE(extra_params_json, '{}'),
		       COALESCE(visitor_hash, ''), COALESCE(is_unique_visitor, 0), COALESCE(is_bot, 0), bot_name,
		       referrer_domain, COALESCE(channel_group, 'Direct'), COALESCE(device_type, 'Desktop'),
		       COALESCE(os_name, 'Unknown'), COALESCE(browser_name, 'Unknown'),
		       city_name, region_name, country_code, event_label, page_title, conversion_value_inr::float8
		FROM marketing.utm_events
	`
	scanUtmEventRows := func(rows interface {
		Next() bool
		Scan(...any) error
		Close()
	}) []utmEventNormalized {
		defer rows.Close()
		var list []utmEventNormalized
		for rows.Next() {
			var e utmEventNormalized
			var rawBrandCol, extraJSON string
			var uniqInt, botInt int64
			if rows.Scan(&e.ID, &e.OccurredAt, &e.EventType, &rawBrandCol,
				&e.ShortCode, &e.ShortLinkTitle, &e.FullUrl, &e.Host, &e.Pathname,
				&e.ProductSlug, &e.ProductCategory, &e.UtmSource, &e.UtmMedium, &e.UtmCampaign, &e.UtmContent, &e.UtmTerm, &e.UtmId,
				&e.ClickIdType, &e.ClickIdValue, &extraJSON,
				&e.VisitorHash, &uniqInt, &botInt, &e.BotName,
				&e.ReferrerDomain, &e.ChannelGroup, &e.DeviceType,
				&e.OsName, &e.BrowserName,
				&e.CityName, &e.RegionName, &e.CountryCode, &e.EventLabel, &e.PageTitle, &e.ConversionValueInr) == nil {
				b := normalizeUtmBrand(rawBrandCol)
				if b == "" {
					b = detectBrandFromURL(e.FullUrl, "")
				}
				e.Brand = b
				e.IsUniqueVisitor = uniqInt == 1
				e.IsBot = botInt == 1
				e.extraParamsRaw = extraJSON
				list = append(list, e)
			}
		}
		return list
	}

	if a.Pool != nil {
		g, gCtx := errgroup.WithContext(ctx)

		botClause := ""
		if !includeBots {
			botClause = " AND COALESCE(is_bot, 0) = 0"
		}
		g.Go(func() error {
			rows, err := a.Pool.Query(gCtx, utmEventSelectSQL+` WHERE occurred_at >= $1`+botClause+` ORDER BY occurred_at DESC LIMIT 15000`, cutoffISO)
			if err != nil {
				return nil
			}
			list := scanUtmEventRows(rows)
			mu.Lock()
			currentPeriodRows = list
			mu.Unlock()
			return nil
		})

		if !isCsv && prevCutoffISO != "" {
			g.Go(func() error {
				rows, err := a.Pool.Query(gCtx, utmEventSelectSQL+` WHERE occurred_at >= $1 AND occurred_at < $2`+botClause+` ORDER BY occurred_at DESC LIMIT 15000`, prevCutoffISO, cutoffISO)
				if err != nil {
					return nil
				}
				list := scanUtmEventRows(rows)
				mu.Lock()
				prevPeriodRows = list
				mu.Unlock()
				return nil
			})
		}

		if !isCsv {
			g.Go(func() error {
				rows, err := a.Pool.Query(gCtx, `
					SELECT code, title, target_url, COALESCE(product_slug, ''), utm_campaign,
					       COALESCE(created_by_name, 'Staff'), COALESCE(clicks_count, 0), last_clicked_at
					FROM conversations.custom_links
					ORDER BY clicks_count DESC, created_at DESC
				`)
				if err != nil {
					return nil
				}
				defer rows.Close()
				var list []shortLinkMeta
				for rows.Next() {
					var sl shortLinkMeta
					if rows.Scan(&sl.code, &sl.title, &sl.targetURL, &sl.productSlug, &sl.utmCampaign,
						&sl.createdByName, &sl.clicksCount, &sl.lastClickedAt) == nil {
						list = append(list, sl)
					}
				}
				mu.Lock()
				shortLinks = list
				mu.Unlock()
				return nil
			})

			g.Go(func() error {
				var qStr string
				var args []any
				if brandFilter != "ALL" {
					qStr = `SELECT id, name, brand, destination_url, final_utm_url, short_code, short_url,
					               utm_source, utm_medium, utm_campaign, utm_content, utm_term, utm_id,
					               COALESCE(notes, ''), COALESCE(created_by_name, 'Staff'), created_at, updated_at
					        FROM marketing.utm_saved_campaigns WHERE brand = $1 ORDER BY created_at DESC LIMIT 200`
					args = append(args, brandFilter)
				} else {
					qStr = `SELECT id, name, brand, destination_url, final_utm_url, short_code, short_url,
					               utm_source, utm_medium, utm_campaign, utm_content, utm_term, utm_id,
					               COALESCE(notes, ''), COALESCE(created_by_name, 'Staff'), created_at, updated_at
					        FROM marketing.utm_saved_campaigns ORDER BY created_at DESC LIMIT 200`
				}
				rows, err := a.Pool.Query(gCtx, qStr, args...)
				if err != nil {
					return nil
				}
				defer rows.Close()
				var list []SavedUtmCampaignDTO
				for rows.Next() {
					var c SavedUtmCampaignDTO
					if rows.Scan(&c.ID, &c.Name, &c.Brand, &c.DestinationURL, &c.FinalUtmURL,
						&c.ShortCode, &c.ShortURL, &c.UtmSource, &c.UtmMedium, &c.UtmCampaign,
						&c.UtmContent, &c.UtmTerm, &c.UtmID, &c.Notes, &c.CreatedByName,
						&c.CreatedAt, &c.UpdatedAt) == nil {
						list = append(list, c)
					}
				}
				mu.Lock()
				savedCampaigns = list
				mu.Unlock()
				return nil
			})
		}

		_ = g.Wait()
	}

	_ = fetchSinceISO

	derefOr := func(p *string, def string) string {
		if p == nil || *p == "" {
			return def
		}
		return *p
	}

	matchesFilters := func(row utmEventNormalized, bFilter string) bool {
		if bFilter != "ALL" && row.Brand != bFilter {
			return false
		}
		if fSource != "" && strings.ToLower(derefOr(row.UtmSource, "(direct)")) != fSource {
			return false
		}
		if fMedium != "" && strings.ToLower(derefOr(row.UtmMedium, "(none)")) != fMedium {
			return false
		}
		if fCampaign != "" && strings.ToLower(derefOr(row.UtmCampaign, "(untagged)")) != fCampaign {
			return false
		}
		if fChannel != "" && row.ChannelGroup != fChannel {
			return false
		}
		if fDevice != "" && row.DeviceType != fDevice {
			return false
		}
		if fEventType != "" && row.EventType != fEventType {
			return false
		}
		if fSearch != "" {
			hayParts := []string{
				derefOr(row.ShortCode, ""), derefOr(row.ShortLinkTitle, ""), row.FullUrl, row.Pathname,
				derefOr(row.ProductSlug, ""), derefOr(row.UtmSource, ""), derefOr(row.UtmMedium, ""),
				derefOr(row.UtmCampaign, ""), derefOr(row.UtmContent, ""), derefOr(row.UtmTerm, ""),
				derefOr(row.UtmId, ""), derefOr(row.ClickIdType, ""), derefOr(row.ClickIdValue, ""),
				derefOr(row.ReferrerDomain, ""), derefOr(row.CityName, ""), derefOr(row.RegionName, ""),
				derefOr(row.PageTitle, ""), derefOr(row.EventLabel, ""),
			}
			hay := strings.ToLower(strings.Join(hayParts, " "))
			if !strings.Contains(hay, fSearch) {
				return false
			}
		}
		return true
	}

	if isCsv {
		var csvRows []utmEventNormalized
		for _, rRow := range currentPeriodRows {
			if (includeBots || !rRow.IsBot) && matchesFilters(rRow, brandFilter) {
				csvRows = append(csvRows, rRow)
			}
		}
		return nil, formatUtmEventsCsvGo(csvRows)
	}

	srcSet := make(map[string]bool)
	medSet := make(map[string]bool)
	campSet := make(map[string]bool)
	chSet := make(map[string]bool)
	devSet := make(map[string]bool)
	etSet := make(map[string]bool)
	for _, rRow := range currentPeriodRows {
		if (includeBots || !rRow.IsBot) && (brandFilter == "ALL" || rRow.Brand == brandFilter) {
			srcSet[derefOr(rRow.UtmSource, "(direct)")] = true
			medSet[derefOr(rRow.UtmMedium, "(none)")] = true
			campSet[derefOr(rRow.UtmCampaign, "(untagged)")] = true
			chSet[rRow.ChannelGroup] = true
			devSet[rRow.DeviceType] = true
			etSet[rRow.EventType] = true
		}
	}
	mapKeysSorted := func(m map[string]bool) []string {
		out := make([]string, 0, len(m))
		for k := range m {
			out = append(out, k)
		}
		sort.Strings(out)
		return out
	}

	var matchedWithBots, rows, prevRows, rowsAllBrands []utmEventNormalized
	botPreviewHits := 0
	for _, rRow := range currentPeriodRows {
		if matchesFilters(rRow, brandFilter) {
			matchedWithBots = append(matchedWithBots, rRow)
			if rRow.IsBot {
				botPreviewHits++
			}
			if includeBots || !rRow.IsBot {
				rows = append(rows, rRow)
			}
		}
		if (includeBots || !rRow.IsBot) && matchesFilters(rRow, "ALL") {
			rowsAllBrands = append(rowsAllBrands, rRow)
		}
	}
	for _, rRow := range prevPeriodRows {
		if (includeBots || !rRow.IsBot) && matchesFilters(rRow, brandFilter) {
			prevRows = append(prevRows, rRow)
		}
	}

	uniqVis := make(map[string]bool)
	activeCampSet := make(map[string]bool)
	var shortlinkClicks, websiteVisits, productViews, conversions int
	for _, rRow := range rows {
		if rRow.VisitorHash != "" {
			uniqVis[rRow.VisitorHash] = true
		}
		if rRow.UtmCampaign != nil && *rRow.UtmCampaign != "" {
			activeCampSet[*rRow.UtmCampaign] = true
		}
		switch rRow.EventType {
		case "SHORTLINK_CLICK":
			shortlinkClicks++
		case "PAGE_VIEW":
			websiteVisits++
		case "PRODUCT_VIEW":
			websiteVisits++
			productViews++
		}
		if isUtmConversionEvent(rRow.EventType) {
			conversions++
		}
	}

	prevUniq := make(map[string]bool)
	prevConv := 0
	for _, rRow := range prevRows {
		if rRow.VisitorHash != "" {
			prevUniq[rRow.VisitorHash] = true
		}
		if isUtmConversionEvent(rRow.EventType) {
			prevConv++
		}
	}

	denom := len(rows)
	if websiteVisits > denom {
		denom = websiteVisits
	}
	if shortlinkClicks > denom {
		denom = shortlinkClicks
	}

	var evDelta, visDelta, convDelta *int
	if prevCutoffISO != "" {
		pl := len(prevRows)
		pu := len(prevUniq)
		pc := prevConv
		evDelta = utmDeltaPctGo(len(rows), &pl)
		visDelta = utmDeltaPctGo(len(uniqVis), &pu)
		convDelta = utmDeltaPctGo(conversions, &pc)
	}

	summary := map[string]any{
		"totalEvents":         len(rows),
		"shortlinkClicks":     shortlinkClicks,
		"websiteVisits":       websiteVisits,
		"productViews":        productViews,
		"uniqueVisitors":      len(uniqVis),
		"conversions":         conversions,
		"conversionRatePct":   utmPctGo(conversions, denom),
		"activeCampaigns":     len(activeCampSet),
		"botPreviewHits":      botPreviewHits,
		"eventsDeltaPct":      evDelta,
		"visitorsDeltaPct":    visDelta,
		"conversionsDeltaPct": convDelta,
	}

	// Brand comparison
	ccCeTotal := 0
	for _, rRow := range rowsAllBrands {
		if rRow.Brand == "CLASSIC_CONCEPTS" || rRow.Brand == "CLASSIC_EDGE_53" {
			ccCeTotal++
		}
	}
	brandDefs := []struct {
		brand, label, domain string
	}{
		{"CLASSIC_CONCEPTS", "Classic Concepts", "classicconcepts.in"},
		{"CLASSIC_EDGE_53", "Classic Edge 53", "classicedge53.com"},
	}
	brandComparison := make([]map[string]any, 0, 2)
	for _, bd := range brandDefs {
		var bCnt, bShort, bVis, bProdV, bConv int
		bVisitors := make(map[string]bool)
		campCnt := make(map[string]int)
		prodCnt := make(map[string]int)
		for _, rRow := range rowsAllBrands {
			if rRow.Brand != bd.brand {
				continue
			}
			bCnt++
			if rRow.VisitorHash != "" {
				bVisitors[rRow.VisitorHash] = true
			}
			switch rRow.EventType {
			case "SHORTLINK_CLICK":
				bShort++
			case "PAGE_VIEW":
				bVis++
			case "PRODUCT_VIEW":
				bVis++
				bProdV++
			}
			if isUtmConversionEvent(rRow.EventType) {
				bConv++
			}
			if rRow.UtmCampaign != nil && *rRow.UtmCampaign != "" {
				campCnt[*rRow.UtmCampaign]++
			}
			if rRow.ProductSlug != nil && *rRow.ProductSlug != "" {
				prodCnt[*rRow.ProductSlug]++
			}
		}
		topKey := func(m map[string]int) *string {
			var bestK string
			bestV := 0
			for k, v := range m {
				if v > bestV || (v == bestV && k < bestK) {
					bestK = k
					bestV = v
				}
			}
			if bestV == 0 {
				return nil
			}
			return &bestK
		}
		bDen := bCnt
		if bVis > bDen {
			bDen = bVis
		}
		if bShort > bDen {
			bDen = bShort
		}
		brandComparison = append(brandComparison, map[string]any{
			"brand":             bd.brand,
			"label":             bd.label,
			"domain":            bd.domain,
			"events":            bCnt,
			"shortlinkClicks":   bShort,
			"websiteVisits":     bVis,
			"productViews":      bProdV,
			"uniqueVisitors":    len(bVisitors),
			"conversions":       bConv,
			"conversionRatePct": utmPctGo(bConv, bDen),
			"sharePct":          utmPctGo(bCnt, ccCeTotal),
			"topCampaign":       topKey(campCnt),
			"topProduct":        topKey(prodCnt),
		})
	}

	// Daily & Hourly IST series
	chartDays := daysSpan
	if chartDays < 1 {
		chartDays = 1
	}
	if chartDays > 30 {
		chartDays = 30
	}
	type dailyPoint struct {
		Date            string `json:"date"`
		Label           string `json:"label"`
		CcEvents        int    `json:"ccEvents"`
		Ce53Events      int    `json:"ce53Events"`
		OtherEvents     int    `json:"otherEvents"`
		ShortlinkClicks int    `json:"shortlinkClicks"`
		WebsiteVisits   int    `json:"websiteVisits"`
		Conversions     int    `json:"conversions"`
	}
	dailyKeys := make([]string, 0, chartDays)
	dailyMap := make(map[string]*dailyPoint, chartDays)
	for i := chartDays - 1; i >= 0; i-- {
		dIst := now.Add(time.Duration(-i) * 24 * time.Hour).In(istLocation)
		k := dIst.Format("2006-01-02")
		lbl := dIst.Format("02 Jan")
		dailyKeys = append(dailyKeys, k)
		dailyMap[k] = &dailyPoint{Date: k, Label: lbl}
	}

	hourlyIst := make([]map[string]any, 24)
	hourEvents := make([]int, 24)
	hourConvs := make([]int, 24)

	linkStatsByCode := make(map[string]*[3]int)
	for _, rRow := range matchedWithBots {
		if rRow.ShortCode == nil || *rRow.ShortCode == "" {
			continue
		}
		ck := strings.ToLower(*rRow.ShortCode)
		st := linkStatsByCode[ck]
		if st == nil {
			st = &[3]int{}
			linkStatsByCode[ck] = st
		}
		if rRow.IsBot {
			st[1]++
		} else if rRow.EventType == "SHORTLINK_CLICK" {
			st[0]++
		} else if isUtmConversionEvent(rRow.EventType) {
			st[2]++
		}
	}

	type campAcc struct {
		camp, src, med, brand   string
		events, shortClk, visit int
		visitors                map[string]bool
		convs                   int
	}
	type smAcc struct {
		src, med, ch   string
		events, convs  int
		ccEv, ce53Ev   int
		visitors       map[string]bool
	}
	type chAcc struct {
		ch            string
		events, convs int
		visitors      map[string]bool
	}
	type ctAcc struct {
		content, term, camp string
		events, convs       int
	}
	type prodAcc struct {
		slug, cat, brand, path, title string
		events, shortClk, prodV, conv int
		visitors                      map[string]bool
	}
	type refAcc struct {
		domain        string
		events, convs int
		visitors      map[string]bool
	}
	type locAcc struct {
		city, region, country string
		events, convs         int
		visitors              map[string]bool
	}

	campaignMap := make(map[string]*campAcc)
	smMap := make(map[string]*smAcc)
	chMap := make(map[string]*chAcc)
	ctMap := make(map[string]*ctAcc)
	prodMap := make(map[string]*prodAcc)
	devMap := make(map[string]*[2]int)
	brwMap := make(map[string]*[2]int)
	osMap := make(map[string]*[2]int)
	refMap := make(map[string]*refAcc)
	locMap := make(map[string]*locAcc)
	cidMap := make(map[string]*[2]int)

	bumpPair := func(m map[string]*[2]int, key string, isC bool) {
		p := m[key]
		if p == nil {
			p = &[2]int{}
			m[key] = p
		}
		p[0]++
		if isC {
			p[1]++
		}
	}

	for _, rRow := range rows {
		isC := isUtmConversionEvent(rRow.EventType)
		if pt := dailyMap[toIstDateKeyGo(rRow.OccurredAt)]; pt != nil {
			switch rRow.Brand {
			case "CLASSIC_CONCEPTS":
				pt.CcEvents++
			case "CLASSIC_EDGE_53":
				pt.Ce53Events++
			default:
				pt.OtherEvents++
			}
			if rRow.EventType == "SHORTLINK_CLICK" {
				pt.ShortlinkClicks++
			}
			if rRow.EventType == "PAGE_VIEW" || rRow.EventType == "PRODUCT_VIEW" {
				pt.WebsiteVisits++
			}
			if isC {
				pt.Conversions++
			}
		}
		if hr, ok := toIstHourGo(rRow.OccurredAt); ok && hr >= 0 && hr <= 23 {
			hourEvents[hr]++
			if isC {
				hourConvs[hr]++
			}
		}

		src := derefOr(rRow.UtmSource, "(direct)")
		med := derefOr(rRow.UtmMedium, "(none)")
		camp := derefOr(rRow.UtmCampaign, "(untagged)")

		cKey := camp + "|" + src + "|" + med + "|" + rRow.Brand
		ce := campaignMap[cKey]
		if ce == nil {
			ce = &campAcc{camp: camp, src: src, med: med, brand: rRow.Brand, visitors: make(map[string]bool)}
			campaignMap[cKey] = ce
		}
		ce.events++
		if rRow.EventType == "SHORTLINK_CLICK" {
			ce.shortClk++
		}
		if rRow.EventType == "PAGE_VIEW" || rRow.EventType == "PRODUCT_VIEW" {
			ce.visit++
		}
		if rRow.VisitorHash != "" {
			ce.visitors[rRow.VisitorHash] = true
		}
		if isC {
			ce.convs++
		}

		smKey := src + "|" + med + "|" + rRow.ChannelGroup
		sme := smMap[smKey]
		if sme == nil {
			sme = &smAcc{src: src, med: med, ch: rRow.ChannelGroup, visitors: make(map[string]bool)}
			smMap[smKey] = sme
		}
		sme.events++
		if rRow.VisitorHash != "" {
			sme.visitors[rRow.VisitorHash] = true
		}
		if isC {
			sme.convs++
		}
		if rRow.Brand == "CLASSIC_CONCEPTS" {
			sme.ccEv++
		} else if rRow.Brand == "CLASSIC_EDGE_53" {
			sme.ce53Ev++
		}

		che := chMap[rRow.ChannelGroup]
		if che == nil {
			che = &chAcc{ch: rRow.ChannelGroup, visitors: make(map[string]bool)}
			chMap[rRow.ChannelGroup] = che
		}
		che.events++
		if rRow.VisitorHash != "" {
			che.visitors[rRow.VisitorHash] = true
		}
		if isC {
			che.convs++
		}

		if (rRow.UtmContent != nil && *rRow.UtmContent != "") || (rRow.UtmTerm != nil && *rRow.UtmTerm != "") {
			ctCont := derefOr(rRow.UtmContent, "(not set)")
			ctTerm := derefOr(rRow.UtmTerm, "(not set)")
			ctKey := ctCont + "|" + ctTerm + "|" + camp
			cte := ctMap[ctKey]
			if cte == nil {
				cte = &ctAcc{content: ctCont, term: ctTerm, camp: camp}
				ctMap[ctKey] = cte
			}
			cte.events++
			if isC {
				cte.convs++
			}
		}

		pSlug := derefOr(rRow.ProductSlug, firstNonEmptyStr(rRow.Pathname, "/"))
		pKey := rRow.Brand + "|" + pSlug
		pe := prodMap[pKey]
		if pe == nil {
			pe = &prodAcc{
				slug:     pSlug,
				cat:      derefOr(rRow.ProductCategory, "Website Page"),
				brand:    rRow.Brand,
				path:     firstNonEmptyStr(rRow.Pathname, "/"),
				title:    firstNonEmptyStr(derefOr(rRow.ShortLinkTitle, ""), derefOr(rRow.PageTitle, ""), pSlug),
				visitors: make(map[string]bool),
			}
			prodMap[pKey] = pe
		}
		pe.events++
		if rRow.EventType == "SHORTLINK_CLICK" {
			pe.shortClk++
		}
		if rRow.EventType == "PRODUCT_VIEW" {
			pe.prodV++
		}
		if rRow.VisitorHash != "" {
			pe.visitors[rRow.VisitorHash] = true
		}
		if isC {
			pe.conv++
		}

		bumpPair(devMap, rRow.DeviceType, isC)
		bumpPair(brwMap, rRow.BrowserName, isC)
		bumpPair(osMap, rRow.OsName, isC)

		refDom := derefOr(rRow.ReferrerDomain, "Direct / None")
		re := refMap[refDom]
		if re == nil {
			re = &refAcc{domain: refDom, visitors: make(map[string]bool)}
			refMap[refDom] = re
		}
		re.events++
		if rRow.VisitorHash != "" {
			re.visitors[rRow.VisitorHash] = true
		}
		if isC {
			re.convs++
		}

		city := derefOr(rRow.CityName, "Unknown City")
		reg := derefOr(rRow.RegionName, "")
		ctry := derefOr(rRow.CountryCode, "Unknown")
		lKey := city + "|" + reg + "|" + ctry
		le := locMap[lKey]
		if le == nil {
			le = &locAcc{city: city, region: reg, country: ctry, visitors: make(map[string]bool)}
			locMap[lKey] = le
		}
		le.events++
		if rRow.VisitorHash != "" {
			le.visitors[rRow.VisitorHash] = true
		}
		if isC {
			le.convs++
		}

		if rRow.ClickIdType != nil && *rRow.ClickIdType != "" {
			bumpPair(cidMap, *rRow.ClickIdType, isC)
		}
	}

	for h := 0; h < 24; h++ {
		hourlyIst[h] = map[string]any{
			"hour":        h,
			"label":       formatHourLabelGo(h),
			"events":      hourEvents[h],
			"conversions": hourConvs[h],
		}
	}

	dailySeries := make([]dailyPoint, 0, len(dailyKeys))
	for _, k := range dailyKeys {
		dailySeries = append(dailySeries, *dailyMap[k])
	}

	byCampaign := make([]map[string]any, 0, len(campaignMap))
	for _, c := range campaignMap {
		byCampaign = append(byCampaign, map[string]any{
			"campaign":          c.camp,
			"source":            c.src,
			"medium":            c.med,
			"brand":             c.brand,
			"events":            c.events,
			"shortlinkClicks":   c.shortClk,
			"websiteVisits":     c.visit,
			"uniqueVisitors":    len(c.visitors),
			"conversions":       c.convs,
			"conversionRatePct": utmPctGo(c.convs, c.events),
		})
	}
	sort.Slice(byCampaign, func(i, j int) bool { return byCampaign[i]["events"].(int) > byCampaign[j]["events"].(int) })
	if len(byCampaign) > 60 {
		byCampaign = byCampaign[:60]
	}

	bySourceMedium := make([]map[string]any, 0, len(smMap))
	for _, s := range smMap {
		bySourceMedium = append(bySourceMedium, map[string]any{
			"source":            s.src,
			"medium":            s.med,
			"channel":           s.ch,
			"events":            s.events,
			"uniqueVisitors":    len(s.visitors),
			"conversions":       s.convs,
			"conversionRatePct": utmPctGo(s.convs, s.events),
			"ccEvents":          s.ccEv,
			"ce53Events":        s.ce53Ev,
		})
	}
	sort.Slice(bySourceMedium, func(i, j int) bool { return bySourceMedium[i]["events"].(int) > bySourceMedium[j]["events"].(int) })
	if len(bySourceMedium) > 40 {
		bySourceMedium = bySourceMedium[:40]
	}

	byChannel := make([]map[string]any, 0, len(chMap))
	for _, ch := range chMap {
		byChannel = append(byChannel, map[string]any{
			"channel":           ch.ch,
			"events":            ch.events,
			"uniqueVisitors":    len(ch.visitors),
			"conversions":       ch.convs,
			"conversionRatePct": utmPctGo(ch.convs, ch.events),
			"sharePct":          utmPctGo(ch.events, len(rows)),
		})
	}
	sort.Slice(byChannel, func(i, j int) bool { return byChannel[i]["events"].(int) > byChannel[j]["events"].(int) })

	byContentTerm := make([]map[string]any, 0, len(ctMap))
	for _, ct := range ctMap {
		byContentTerm = append(byContentTerm, map[string]any{
			"content":           ct.content,
			"term":              ct.term,
			"campaign":          ct.camp,
			"events":            ct.events,
			"conversions":       ct.convs,
			"conversionRatePct": utmPctGo(ct.convs, ct.events),
		})
	}
	sort.Slice(byContentTerm, func(i, j int) bool { return byContentTerm[i]["events"].(int) > byContentTerm[j]["events"].(int) })
	if len(byContentTerm) > 50 {
		byContentTerm = byContentTerm[:50]
	}

	byProduct := make([]map[string]any, 0, len(prodMap))
	for _, p := range prodMap {
		byProduct = append(byProduct, map[string]any{
			"productSlug":       p.slug,
			"productCategory":   p.cat,
			"brand":             p.brand,
			"pathname":          p.path,
			"sampleTitle":       p.title,
			"events":            p.events,
			"shortlinkClicks":   p.shortClk,
			"productViews":      p.prodV,
			"uniqueVisitors":    len(p.visitors),
			"conversions":       p.conv,
			"conversionRatePct": utmPctGo(p.conv, p.events),
		})
	}
	sort.Slice(byProduct, func(i, j int) bool { return byProduct[i]["events"].(int) > byProduct[j]["events"].(int) })
	if len(byProduct) > 60 {
		byProduct = byProduct[:60]
	}

	byShortLink := make([]map[string]any, 0)
	for _, lnk := range shortLinks {
		lBrand := detectBrandFromURL(lnk.targetURL, lnk.productSlug)
		if brandFilter != "ALL" && lBrand != brandFilter {
			continue
		}
		if fSearch != "" {
			hay := strings.ToLower(lnk.code + " " + lnk.title + " " + lnk.targetURL + " " + derefOr(lnk.utmCampaign, ""))
			if !strings.Contains(hay, fSearch) {
				continue
			}
		}
		var hum, bots, conv int
		if st := linkStatsByCode[strings.ToLower(lnk.code)]; st != nil {
			hum, bots, conv = st[0], st[1], st[2]
		}
		byShortLink = append(byShortLink, map[string]any{
			"code":               lnk.code,
			"title":              lnk.title,
			"brand":              lBrand,
			"targetUrl":          lnk.targetURL,
			"utmCampaign":        lnk.utmCampaign,
			"createdByName":      lnk.createdByName,
			"totalAllTimeClicks": lnk.clicksCount,
			"periodHumanClicks":  hum,
			"periodBotHits":      bots,
			"conversions":        conv,
			"lastClickedAt":      lnk.lastClickedAt,
		})
	}
	sort.Slice(byShortLink, func(i, j int) bool {
		si := int64(byShortLink[i]["periodHumanClicks"].(int)) + byShortLink[i]["totalAllTimeClicks"].(int64)
		sj := int64(byShortLink[j]["periodHumanClicks"].(int)) + byShortLink[j]["totalAllTimeClicks"].(int64)
		return si > sj
	})
	if len(byShortLink) > 100 {
		byShortLink = byShortLink[:100]
	}

	toBreakdown := func(m map[string]*[2]int) []map[string]any {
		out := make([]map[string]any, 0, len(m))
		for k, v := range m {
			out = append(out, map[string]any{
				"label":       k,
				"events":      v[0],
				"sharePct":    utmPctGo(v[0], len(rows)),
				"conversions": v[1],
			})
		}
		sort.Slice(out, func(i, j int) bool { return out[i]["events"].(int) > out[j]["events"].(int) })
		return out
	}

	byReferrer := make([]map[string]any, 0, len(refMap))
	for _, rf := range refMap {
		byReferrer = append(byReferrer, map[string]any{
			"domain":         rf.domain,
			"events":         rf.events,
			"uniqueVisitors": len(rf.visitors),
			"conversions":    rf.convs,
		})
	}
	sort.Slice(byReferrer, func(i, j int) bool { return byReferrer[i]["events"].(int) > byReferrer[j]["events"].(int) })
	if len(byReferrer) > 30 {
		byReferrer = byReferrer[:30]
	}

	byLocation := make([]map[string]any, 0, len(locMap))
	for _, lc := range locMap {
		byLocation = append(byLocation, map[string]any{
			"city":           lc.city,
			"region":         lc.region,
			"country":        lc.country,
			"events":         lc.events,
			"uniqueVisitors": len(lc.visitors),
			"conversions":    lc.convs,
		})
	}
	sort.Slice(byLocation, func(i, j int) bool { return byLocation[i]["events"].(int) > byLocation[j]["events"].(int) })
	if len(byLocation) > 30 {
		byLocation = byLocation[:30]
	}

	byClickId := make([]map[string]any, 0, len(cidMap))
	for cidType, v := range cidMap {
		byClickId = append(byClickId, map[string]any{
			"clickIdType": cidType,
			"events":      v[0],
			"conversions": v[1],
		})
	}
	sort.Slice(byClickId, func(i, j int) bool { return byClickId[i]["events"].(int) > byClickId[j]["events"].(int) })

	recentLimit := len(rows)
	if recentLimit > 150 {
		recentLimit = 150
	}
	recentEvents := make([]utmEventNormalized, recentLimit)
	for i := 0; i < recentLimit; i++ {
		ev := rows[i]
		ep := make(map[string]string)
		if ev.extraParamsRaw != "" && ev.extraParamsRaw != "{}" {
			_ = json.Unmarshal([]byte(ev.extraParamsRaw), &ep)
		}
		ev.ExtraParams = ep
		recentEvents[i] = ev
	}

	if savedCampaigns == nil {
		savedCampaigns = []SavedUtmCampaignDTO{}
	}

	if q.Get("format") == "csv" {
		return nil, formatUtmEventsCsvGo(rows)
	}

	return map[string]any{
		"ok":              true,
		"generatedAt":     now.Format(time.RFC3339Nano),
		"range":           normRange,
		"brandFilter":     brandFilter,
		"includeBots":     includeBots,
		"summary":         summary,
		"brandComparison": brandComparison,
		"dailySeries":     dailySeries,
		"hourlyIst":       hourlyIst,
		"byCampaign":      byCampaign,
		"bySourceMedium":  bySourceMedium,
		"byChannel":       byChannel,
		"byContentTerm":   byContentTerm,
		"byProduct":       byProduct,
		"byShortLink":     byShortLink,
		"byDevice":        toBreakdown(devMap),
		"byBrowser":       toBreakdown(brwMap),
		"byOs":            toBreakdown(osMap),
		"byReferrer":      byReferrer,
		"byLocation":      byLocation,
		"byClickId":       byClickId,
		"facets": map[string]any{
			"sources":    mapKeysSorted(srcSet),
			"mediums":    mapKeysSorted(medSet),
			"campaigns":  mapKeysSorted(campSet),
			"channels":   mapKeysSorted(chSet),
			"devices":    mapKeysSorted(devSet),
			"eventTypes": mapKeysSorted(etSet),
		},
		"recentEvents":   recentEvents,
		"savedCampaigns": savedCampaigns,
	}, ""
	}

	if isCsv {
		_, csvBody := computeUtm(r.Context())
		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="ccapl-utm-analytics-%s.csv"`, normRange))
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(csvBody))
		return
	}

	_ = getOrComputeJSONCache(r.Context(), w, cacheKey, 8*time.Second, func(ctx context.Context) (any, error) {
		payload, _ := computeUtm(ctx)
		return payload, nil
	})
}
