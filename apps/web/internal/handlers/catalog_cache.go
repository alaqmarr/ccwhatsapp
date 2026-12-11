package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/sync/singleflight"

	"ccwhatsapp-web/internal/runtime"
)

type ecosystemSpecItem struct {
	Key   string `json:"key,omitempty"`
	Label string `json:"label,omitempty"`
	Value string `json:"value"`
	Type  string `json:"type,omitempty"`
}

type ecosystemVariantItem struct {
	ID       string   `json:"id,omitempty"`
	Name     string   `json:"name"`
	Price    *float64 `json:"price"`
	ImageURL *string  `json:"imageUrl,omitempty"`
}

type ecosystemResourceItem struct {
	Name  string `json:"name,omitempty"`
	Title string `json:"title,omitempty"`
	Type  string `json:"type,omitempty"`
	URL   string `json:"url"`
}

type ecosystemModelItem struct {
	ID             string              `json:"id"`
	ModelName      string              `json:"modelName"`
	Specifications []ecosystemSpecItem `json:"specifications"`
	Resources      []ecosystemResourceItem `json:"resources,omitempty"`
}

type ecosystemCatalogItem struct {
	ID              string                  `json:"id"`
	Brand           string                  `json:"brand"`
	BrandLabel      string                  `json:"brandLabel"`
	ItemType        string                  `json:"itemType"`
	Name            string                  `json:"name"`
	Slug            string                  `json:"slug"`
	SKU             *string                 `json:"sku"`
	CategoryName    string                  `json:"categoryName"`
	Description     *string                 `json:"description,omitempty"`
	BasePrice       *float64                `json:"basePrice"`
	RegularPrice    *float64                `json:"regularPrice,omitempty"`
	MainImage       *string                 `json:"mainImage"`
	Images          []string                `json:"images,omitempty"`
	URL             string                  `json:"url"`
	ShortCode       string                  `json:"shortCode,omitempty"`
	ShortURL        string                  `json:"shortUrl,omitempty"`
	VideoURL        *string                 `json:"videoUrl,omitempty"`
	SearchKeywords  *string                 `json:"searchKeywords,omitempty"`
	ModelsSummary   *string                 `json:"modelsSummary,omitempty"`
	SpecsSummary    *string                 `json:"specsSummary,omitempty"`
	Features        []string                `json:"features,omitempty"`
	Dimensions      []ecosystemSpecItem     `json:"dimensions,omitempty"`
	Specifications  []ecosystemSpecItem     `json:"specifications,omitempty"`
	Variants        []ecosystemVariantItem  `json:"variants,omitempty"`
	Resources       []ecosystemResourceItem `json:"resources,omitempty"`
	Models          []ecosystemModelItem    `json:"models,omitempty"`
	SearchBlob      string                  `json:"-"`
}

type ecosystemCatalogSnapshot struct {
	ClassicConceptsProducts []ecosystemCatalogItem
	ClassicEdgeItems        []ecosystemCatalogItem
	AllItems                []ecosystemCatalogItem
	CCCacheTier             string
	CECacheTier             string
	LastSyncedAt            *string
}

type companyDocumentRecordDTO struct {
	ID          string `json:"id"`
	Slug        string `json:"slug"`
	Title       string `json:"title"`
	Category    string `json:"category"`
	DocNumber   string `json:"docNumber"`
	Description string `json:"description"`
	MediaID     string `json:"mediaId"`
	WaMediaID   string `json:"waMediaId"`
	MediaURL    string `json:"mediaUrl"`
	MediaType   string `json:"mediaType"`
	FileName    string `json:"fileName"`
	MimeType    string `json:"mimeType"`
	Keywords    string `json:"keywords"`
	IsEnabled   bool   `json:"isEnabled"`
	UploadedBy  string `json:"uploadedBy"`
	CreatedAt   string `json:"createdAt"`
	UpdatedAt   string `json:"updatedAt"`
}

type verifiedEcosystemDocDTO struct {
	ID          string `json:"id"`
	Slug        string `json:"slug"`
	Title       string `json:"title"`
	Source      string `json:"source"`
	SourceLabel string `json:"sourceLabel"`
	Category    string `json:"category"`
	DocNumber   string `json:"docNumber,omitempty"`
	MediaURL    string `json:"mediaUrl"`
	MediaType   string `json:"mediaType"`
	FileName    string `json:"fileName"`
	MimeType    string `json:"mimeType"`
	Keywords    string `json:"keywords"`
}

var (
	catalogCacheMu     sync.Mutex
	catalogCCItems     []ecosystemCatalogItem
	catalogCCExpires   time.Time
	catalogCEItems     []ecosystemCatalogItem
	catalogCEExpires   time.Time
	catalogLastSynced  *string
	catalogSF          singleflight.Group
	catalogRefreshing  sync.Map

	ecoDocsCacheMu     sync.Mutex
	ecoDocsCached      []verifiedEcosystemDocDTO
	ecoDocsExpires     time.Time

	reTrailingQ        = regexp.MustCompile(`\?+$`)
	reConvQuestionTail = regexp.MustCompile(`(?i)\b(?:do you like|would you like|what do you think)[^?]*\??`)
	reMultiWS          = regexp.MustCompile(`\s+`)
	reSlugNonAlnum     = regexp.MustCompile(`[^a-zA-Z0-9_-]+`)
	reTrimHyphens      = regexp.MustCompile(`^-+|-+$`)
	reCatNonAlnumLower    = regexp.MustCompile(`[^a-z0-9]+`)
	reCePriceInDesc    = regexp.MustCompile(`(?i)(?:starting\s+from|price:?)?\s*\x{20b9}\s*([\d,]+(?:\.\d+)?)`)
)

func cleanDisplayProductNameGo(raw string) string {
	text := strings.TrimSpace(reMultiWS.ReplaceAllString(raw, " "))
	if text == "" {
		return "Acrylic Product"
	}
	if idx := strings.IndexByte(text, '|'); idx >= 0 {
		text = strings.TrimSpace(text[:idx])
	}
	text = reConvQuestionTail.ReplaceAllString(text, "")
	text = strings.TrimSpace(reTrailingQ.ReplaceAllString(text, ""))
	if len(text) > 52 {
		for _, sep := range []string{" \u2014 ", " \u2013 ", " - "} {
			if idx := strings.Index(text, sep); idx > 0 {
				text = strings.TrimSpace(text[:idx])
				break
			}
		}
	}
	if idx := strings.IndexByte(text, ','); idx >= 0 {
		first := strings.TrimSpace(text[:idx])
		if len(first) >= 14 {
			text = first
		}
	}
	if len(text) > 64 {
		cut := strings.TrimSpace(text[:62])
		if lastSp := strings.LastIndexByte(cut, ' '); lastSp > 12 {
			cut = strings.TrimSpace(cut[:lastSp])
		}
		text = cut
	}
	if text == "" {
		return "Acrylic Product"
	}
	return text
}

func isDummyPlaceholderGo(id, name string) bool {
	cid := strings.ToLower(strings.TrimSpace(id))
	cn := strings.ToLower(strings.TrimSpace(name))
	return cid == "test" || cn == "test" || cn == "test product" || strings.HasPrefix(cn, "test product ")
}

func normalizeEcoShortURL(rawURL, brandHint string) string {
	clean := strings.TrimSpace(rawURL)
	if clean == "" {
		return "https://classicconcepts.in/shop"
	}
	if strings.HasPrefix(clean, "/") {
		if brandHint == "CLASSIC_EDGE_53" {
			return "https://classicedge53.com" + clean
		}
		return "https://classicconcepts.in" + clean
	}
	return clean
}

func ptrFloatPositive(v any) *float64 {
	if v == nil {
		return nil
	}
	var f float64
	switch t := v.(type) {
	case float64:
		f = t
	case int64:
		f = float64(t)
	case string:
		parsed, err := strconv.ParseFloat(strings.TrimSpace(strings.ReplaceAll(t, ",", "")), 64)
		if err != nil {
			return nil
		}
		f = parsed
	default:
		return nil
	}
	if f > 0 {
		return &f
	}
	return nil
}

func strPtrNonEmpty(s string) *string {
	t := strings.TrimSpace(s)
	if t == "" {
		return nil
	}
	return &t
}

func buildFallbackCCProductsGo() []ecosystemCatalogItem {
	p1 := 24500.0
	p2 := 450.0
	p3 := 1250.0
	s1 := "CCP-053"
	s2 := "CC-TS-A4"
	s3 := "CC-AWD-01"
	return []ecosystemCatalogItem{
		{
			ID:           "cat_podium_053",
			Brand:        "CLASSIC_CONCEPTS",
			BrandLabel:   "Classic Concepts",
			ItemType:     "PRODUCT",
			Name:         "Full Clear Auditorium Acrylic Podium CCP-053",
			Slug:         "acrylic-podium-ccp053",
			SKU:          &s1,
			CategoryName: "Acrylic Podiums",
			BasePrice:    &p1,
			URL:          "https://classicconcepts.in/shop/p/acrylic-podium-ccp053",
			SearchBlob:   "full clear auditorium acrylic podium ccp-053 acrylic podiums",
		},
		{
			ID:           "cat_tstand_a4",
			Brand:        "CLASSIC_CONCEPTS",
			BrandLabel:   "Classic Concepts",
			ItemType:     "PRODUCT",
			Name:         "Crystal Clear A4 Table Menu & Sign Stand",
			Slug:         "a4-t-stand-1",
			SKU:          &s2,
			CategoryName: "Signage & Holders",
			BasePrice:    &p2,
			URL:          "https://classicconcepts.in/shop/p/a4-t-stand-1",
			SearchBlob:   "crystal clear a4 table menu sign stand signage holders",
		},
		{
			ID:           "cat_memento_01",
			Brand:        "CLASSIC_CONCEPTS",
			BrandLabel:   "Classic Concepts",
			ItemType:     "PRODUCT",
			Name:         "Acrylic Flame Excellence Memento & Trophy",
			Slug:         "acrylic-ganesha-flame-memento",
			SKU:          &s3,
			CategoryName: "Awards & Mementos",
			BasePrice:    &p3,
			URL:          "https://classicconcepts.in/shop/p/acrylic-ganesha-flame-memento",
			SearchBlob:   "acrylic flame excellence memento trophy awards mementos",
		},
	}
}

func buildFallbackCEItemsGo() []ecosystemCatalogItem {
	sku1 := "YN-JW1200 / YN-JW1600"
	sku2 := "ABM-1250 / ABM-2400"
	sku3 := "CE-LC1390 / CE-LC1325"
	sku4 := "CE-CNC1325"
	sku5 := "CE-FP160 / CE-FP260"
	sku6 := "CE-TO1525"
	sku7 := "CE-PCD-SET"
	sku8 := "CE-BIT-OFLUTE"
	return []ecosystemCatalogItem{
		{
			ID:           "ce53-diamond-edge-polisher",
			Brand:        "CLASSIC_EDGE_53",
			BrandLabel:   "Classic Edge 53",
			ItemType:     "MACHINE",
			Name:         "Acrylic Diamond Edge Polishing Machine",
			Slug:         "diamond-edge-polisher",
			SKU:          &sku1,
			CategoryName: "Acrylic Machine (Classic Edge 53)",
			URL:          "https://classicedge53.com/products",
			SearchBlob:   "acrylic diamond edge polishing machine yn-jw1200 yn-jw1600 polisher",
		},
		{
			ID:           "ce53-acrylic-line-bender",
			Brand:        "CLASSIC_EDGE_53",
			BrandLabel:   "Classic Edge 53",
			ItemType:     "MACHINE",
			Name:         "Acrylic Sheet Line Bending & Heating Machine",
			Slug:         "acrylic-heat-bender",
			SKU:          &sku2,
			CategoryName: "Acrylic Machine (Classic Edge 53)",
			URL:          "https://classicedge53.com/products",
			SearchBlob:   "acrylic sheet line bending heating machine abm-1250 abm-2400 bender",
		},
		{
			ID:           "ce53-laser-cutting-system",
			Brand:        "CLASSIC_EDGE_53",
			BrandLabel:   "Classic Edge 53",
			ItemType:     "MACHINE",
			Name:         "CO2 Acrylic Laser Cutting & Engraving Machine",
			Slug:         "co2-acrylic-laser-cutter",
			SKU:          &sku3,
			CategoryName: "Acrylic Machine (Classic Edge 53)",
			URL:          "https://classicedge53.com/products",
			SearchBlob:   "co2 acrylic laser cutting engraving machine ce-lc1390 ce-lc1325",
		},
		{
			ID:           "ce53-cnc-router-acrylic",
			Brand:        "CLASSIC_EDGE_53",
			BrandLabel:   "Classic Edge 53",
			ItemType:     "MACHINE",
			Name:         "3-Axis Acrylic & Sign Making CNC Router",
			Slug:         "acrylic-cnc-router-1325",
			SKU:          &sku4,
			CategoryName: "Acrylic Machine (Classic Edge 53)",
			URL:          "https://classicedge53.com/products",
			SearchBlob:   "3-axis acrylic sign making cnc router ce-cnc1325",
		},
		{
			ID:           "ce53-flame-polishing-unit",
			Brand:        "CLASSIC_EDGE_53",
			BrandLabel:   "Classic Edge 53",
			ItemType:     "MACHINE",
			Name:         "HHO Oxy-Hydrogen Acrylic Flame Polishing Machine",
			Slug:         "hho-acrylic-flame-polisher",
			SKU:          &sku5,
			CategoryName: "Acrylic Machine (Classic Edge 53)",
			URL:          "https://classicedge53.com/products",
			SearchBlob:   "hho oxy-hydrogen acrylic flame polishing machine ce-fp160 ce-fp260",
		},
		{
			ID:           "ce53-thermoforming-oven",
			Brand:        "CLASSIC_EDGE_53",
			BrandLabel:   "Classic Edge 53",
			ItemType:     "MACHINE",
			Name:         "Industrial Acrylic Sheet Thermoforming & Softening Oven",
			Slug:         "acrylic-thermoforming-oven",
			SKU:          &sku6,
			CategoryName: "Acrylic Machine (Classic Edge 53)",
			URL:          "https://classicedge53.com/products",
			SearchBlob:   "industrial acrylic sheet thermoforming softening oven ce-to1525",
		},
		{
			ID:           "ce53-pcd-diamond-cutters",
			Brand:        "CLASSIC_EDGE_53",
			BrandLabel:   "Classic Edge 53",
			ItemType:     "CONSUMABLE",
			Name:         "PCD & Natural Single-Crystal Diamond Polishing Cutters",
			Slug:         "pcd-natural-diamond-polishing-blades",
			SKU:          &sku7,
			CategoryName: "Acrylic Fabrication Consumables & Tools",
			URL:          "https://classicedge53.com/consumables",
			SearchBlob:   "pcd natural diamond polishing cutters ce-pcd-set consumable",
		},
		{
			ID:           "ce53-acrylic-cnc-bits",
			Brand:        "CLASSIC_EDGE_53",
			BrandLabel:   "Classic Edge 53",
			ItemType:     "CONSUMABLE",
			Name:         "Single-Flute Spiral Carbide CNC Router Bits for Acrylic",
			Slug:         "single-flute-acrylic-cnc-bits",
			SKU:          &sku8,
			CategoryName: "Acrylic Fabrication Consumables & Tools",
			URL:          "https://classicedge53.com/consumables",
			SearchBlob:   "single-flute spiral carbide cnc router bits ce-bit-oflute consumable",
		},
	}
}

func fetchClassicConceptsProductsRemote(ctx context.Context, a *runtime.App) []ecosystemCatalogItem {
	if a != nil && a.Cfg != nil && (a.Cfg.WhatsAppForceSandbox || a.Cfg.NodeEnv == "test") {
		return buildFallbackCCProductsGo()
	}
	urls := make([]string, 0, 2)
	if a != nil && a.Cfg != nil && strings.TrimSpace(a.Cfg.ClassicConceptsInternalURL) != "" {
		urls = append(urls, strings.TrimRight(a.Cfg.ClassicConceptsInternalURL, "/"))
	}
	if a == nil || a.Cfg == nil || a.Cfg.NodeEnv == "production" {
		urls = append(urls, "https://www.classicconcepts.in")
	}

	client := sharedHTTPClient(1200 * time.Millisecond)
	for _, base := range urls {
		reqCtx, cancel := context.WithTimeout(ctx, 1200*time.Millisecond)
		req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, base+"/api/whatsapp-catalog?limit=150", nil)
		if err != nil {
			cancel()
			continue
		}
		if a != nil && a.Cfg != nil && a.Cfg.EcosystemBridgeKey != "" {
			req.Header.Set("x-cc-bridge-key", a.Cfg.EcosystemBridgeKey)
		}
		resp, err := client.Do(req)
		if err != nil {
			cancel()
			continue
		}
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
		_ = resp.Body.Close()
		cancel()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			continue
		}
		var payload struct {
			Success  bool             `json:"success"`
			Ok       bool             `json:"ok"`
			Products []map[string]any `json:"products"`
		}
		if json.Unmarshal(body, &payload) != nil || len(payload.Products) == 0 {
			continue
		}
		out := make([]ecosystemCatalogItem, 0, len(payload.Products))
		for _, p := range payload.Products {
			id := strings.TrimSpace(jdCleanStr(p["id"], 120))
			name := strings.TrimSpace(jdCleanStr(p["name"], 400))
			if id == "" || name == "" || isDummyPlaceholderGo(id, name) {
				continue
			}
			slug := strings.TrimSpace(jdCleanStr(p["slug"], 200))
			sku := strPtrNonEmpty(jdCleanStr(p["sku"], 80))
			catName := firstNonEmptyStr(jdCleanStr(p["categoryName"], 160), "Acrylic Products")
			basePrice := ptrFloatPositive(p["discountPrice"])
			if basePrice == nil {
				basePrice = ptrFloatPositive(p["basePrice"])
			}
			regPrice := ptrFloatPositive(p["basePrice"])
			mainImg := strPtrNonEmpty(jdCleanStr(p["mainImage"], 600))
			vidURL := strPtrNonEmpty(jdCleanStr(p["videoUrl"], 600))
			rawURL := firstNonEmptyStr(jdCleanStr(p["url"], 600), "https://classicconcepts.in/shop/p/"+slug)
			shortCode := strings.TrimSpace(jdCleanStr(p["shortCode"], 40))
			shortURL := strings.TrimSpace(jdCleanStr(p["shortUrl"], 200))
			if shortURL == "" {
				shortURL = rawURL
			}

			var imgs []string
			if rawImgs, ok := p["images"].([]any); ok {
				for _, ui := range rawImgs {
					var s string
					if str, ok := ui.(string); ok {
						s = strings.TrimSpace(str)
					} else if obj, ok := ui.(map[string]any); ok {
						s = strings.TrimSpace(jdCleanStr(obj["url"], 600))
					}
					if s != "" {
						imgs = append(imgs, s)
					}
				}
			}
			if len(imgs) == 0 && mainImg != nil {
				imgs = []string{*mainImg}
			}

			var variants []ecosystemVariantItem
			if rawVars, ok := p["variants"].([]any); ok {
				for _, rv := range rawVars {
					vm, ok := rv.(map[string]any)
					if !ok {
						continue
					}
					vn := strings.TrimSpace(jdCleanStr(vm["name"], 200))
					if vn == "" {
						continue
					}
					variants = append(variants, ecosystemVariantItem{
						ID:       strings.TrimSpace(jdCleanStr(vm["id"], 120)),
						Name:     vn,
						Price:    ptrFloatPositive(vm["price"]),
						ImageURL: strPtrNonEmpty(jdCleanStr(vm["imageUrl"], 600)),
					})
				}
			}

			var resources []ecosystemResourceItem
			if rawRes, ok := p["resources"].([]any); ok {
				for _, rr := range rawRes {
					rm, ok := rr.(map[string]any)
					if !ok {
						continue
					}
					rURL := strings.TrimSpace(jdCleanStr(rm["url"], 600))
					if rURL == "" {
						continue
					}
					resources = append(resources, ecosystemResourceItem{
						Name:  strings.TrimSpace(jdCleanStr(rm["name"], 200)),
						Title: strings.TrimSpace(jdCleanStr(rm["title"], 200)),
						Type:  strings.TrimSpace(jdCleanStr(rm["type"], 80)),
						URL:   rURL,
					})
				}
			}

			var blobParts []string
			blobParts = append(blobParts, name, strings.ReplaceAll(slug, "-", " "))
			if sku != nil {
				blobParts = append(blobParts, *sku)
			}
			blobParts = append(blobParts, catName, jdCleanStr(p["searchKeywords"], 400))
			for _, v := range variants {
				blobParts = append(blobParts, v.Name)
			}

			out = append(out, ecosystemCatalogItem{
				ID:           id,
				Brand:        "CLASSIC_CONCEPTS",
				BrandLabel:   "Classic Concepts",
				ItemType:     "PRODUCT",
				Name:         name,
				Slug:         slug,
				SKU:          sku,
				CategoryName: catName,
				Description:  strPtrNonEmpty(jdCleanStr(p["description"], 1200)),
				BasePrice:    basePrice,
				RegularPrice: regPrice,
				MainImage:    mainImg,
				Images:       imgs,
				URL:          rawURL,
				ShortCode:    shortCode,
				ShortURL:     shortURL,
				VideoURL:     vidURL,
				Variants:     variants,
				Resources:    resources,
				SearchBlob:   strings.ToLower(strings.Join(blobParts, " ")),
			})
		}
		if len(out) > 0 {
			return out
		}
	}
	return buildFallbackCCProductsGo()
}

func fetchClassicEdgeItemsRemote(ctx context.Context, a *runtime.App) []ecosystemCatalogItem {
	if a != nil && a.Cfg != nil && (a.Cfg.WhatsAppForceSandbox || a.Cfg.NodeEnv == "test") {
		return buildFallbackCEItemsGo()
	}
	urls := make([]string, 0, 2)
	if a != nil && a.Cfg != nil && strings.TrimSpace(a.Cfg.ClassicEdgeInternalURL) != "" {
		urls = append(urls, strings.TrimRight(a.Cfg.ClassicEdgeInternalURL, "/"))
	}
	if a == nil || a.Cfg == nil || a.Cfg.NodeEnv == "production" {
		urls = append(urls, "https://www.classicedge53.com")
	}

	client := sharedHTTPClient(1200 * time.Millisecond)
	for _, base := range urls {
		reqCtx, cancel := context.WithTimeout(ctx, 1200*time.Millisecond)
		req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, base+"/api/whatsapp-catalog", nil)
		if err != nil {
			cancel()
			continue
		}
		if a != nil && a.Cfg != nil && a.Cfg.EcosystemBridgeKey != "" {
			req.Header.Set("x-cc-bridge-key", a.Cfg.EcosystemBridgeKey)
		}
		resp, err := client.Do(req)
		if err != nil {
			cancel()
			continue
		}
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
		_ = resp.Body.Close()
		cancel()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			continue
		}
		var payload struct {
			Machines    []map[string]any `json:"machines"`
			Consumables []map[string]any `json:"consumables"`
		}
		if json.Unmarshal(body, &payload) != nil || (len(payload.Machines) == 0 && len(payload.Consumables) == 0) {
			continue
		}
		out := make([]ecosystemCatalogItem, 0, len(payload.Machines)+len(payload.Consumables))
		for _, m := range payload.Machines {
			id := strings.TrimSpace(jdCleanStr(m["id"], 120))
			name := strings.TrimSpace(jdCleanStr(m["name"], 400))
			if id == "" || name == "" || isDummyPlaceholderGo(id, name) {
				continue
			}
			var models []ecosystemModelItem
			var modelNames []string
			if rawMds, ok := m["models"].([]any); ok {
				for _, rm := range rawMds {
					mm, ok := rm.(map[string]any)
					if !ok {
						continue
					}
					mn := strings.TrimSpace(jdCleanStr(mm["modelName"], 160))
					if mn != "" {
						modelNames = append(modelNames, mn)
					}
					var mRes []ecosystemResourceItem
					if rrList, ok := mm["resources"].([]any); ok {
						for _, rr := range rrList {
							if rm2, ok := rr.(map[string]any); ok {
								if u := strings.TrimSpace(jdCleanStr(rm2["url"], 600)); u != "" {
									mRes = append(mRes, ecosystemResourceItem{
										Name:  strings.TrimSpace(jdCleanStr(rm2["name"], 200)),
										Title: strings.TrimSpace(jdCleanStr(rm2["title"], 200)),
										URL:   u,
									})
								}
							}
						}
					}
					models = append(models, ecosystemModelItem{
						ID:        firstNonEmptyStr(jdCleanStr(mm["id"], 120), mn),
						ModelName: mn,
						Resources: mRes,
					})
				}
			}
			var resources []ecosystemResourceItem
			if rawRes, ok := m["resources"].([]any); ok {
				for _, rr := range rawRes {
					if rm, ok := rr.(map[string]any); ok {
						if u := strings.TrimSpace(jdCleanStr(rm["url"], 600)); u != "" {
							resources = append(resources, ecosystemResourceItem{
								Name:  strings.TrimSpace(jdCleanStr(rm["name"], 200)),
								Title: strings.TrimSpace(jdCleanStr(rm["title"], 200)),
								Type:  strings.TrimSpace(jdCleanStr(rm["type"], 80)),
								URL:   u,
							})
						}
					}
				}
			}
			var skuPtr *string
			if len(modelNames) > 0 {
				s := strings.Join(modelNames, " / ")
				skuPtr = &s
			}
			out = append(out, ecosystemCatalogItem{
				ID:           id,
				Brand:        "CLASSIC_EDGE_53",
				BrandLabel:   "Classic Edge 53",
				ItemType:     "MACHINE",
				Name:         name,
				Slug:         id,
				SKU:          skuPtr,
				CategoryName: "Classic Edge 53 Machine",
				Description:  strPtrNonEmpty(jdCleanStr(m["description"], 1200)),
				MainImage:    strPtrNonEmpty(jdCleanStr(m["coverImage"], 600)),
				URL:          firstNonEmptyStr(jdCleanStr(m["url"], 600), "https://classicedge53.com/products/"+id),
				ShortCode:    strings.TrimSpace(jdCleanStr(m["shortCode"], 40)),
				ShortURL:     strings.TrimSpace(jdCleanStr(m["shortUrl"], 200)),
				Resources:    resources,
				Models:       models,
				SearchBlob:   strings.ToLower(name + " " + id + " " + strings.Join(modelNames, " ") + " " + jdCleanStr(m["keywords"], 400)),
			})
		}
		for _, c := range payload.Consumables {
			id := strings.TrimSpace(jdCleanStr(c["id"], 120))
			name := strings.TrimSpace(jdCleanStr(c["name"], 400))
			if id == "" || name == "" || isDummyPlaceholderGo(id, name) {
				continue
			}
			descStr := strings.TrimSpace(jdCleanStr(c["description"], 1200))
			var basePrice *float64
			if m := reCePriceInDesc.FindStringSubmatch(descStr); len(m) > 1 {
				basePrice = ptrFloatPositive(m[1])
			}
			out = append(out, ecosystemCatalogItem{
				ID:           id,
				Brand:        "CLASSIC_EDGE_53",
				BrandLabel:   "Classic Edge 53",
				ItemType:     "CONSUMABLE",
				Name:         name,
				Slug:         id,
				CategoryName: firstNonEmptyStr(jdCleanStr(c["categoryName"], 160), jdCleanStr(c["category"], 160), "Machine Consumables"),
				Description:  strPtrNonEmpty(descStr),
				BasePrice:    basePrice,
				MainImage:    strPtrNonEmpty(jdCleanStr(c["mainImage"], 600)),
				URL:          firstNonEmptyStr(jdCleanStr(c["url"], 600), "https://classicedge53.com/consumables/"+id),
				ShortCode:    strings.TrimSpace(jdCleanStr(c["shortCode"], 40)),
				ShortURL:     strings.TrimSpace(jdCleanStr(c["shortUrl"], 200)),
				SearchBlob:   strings.ToLower(name + " " + id + " " + jdCleanStr(c["keywords"], 400)),
			})
		}
		if len(out) > 0 {
			return out
		}
	}
	return buildFallbackCEItemsGo()
}

func refreshEcosystemCatalogParts(ctx context.Context, a *runtime.App, ccNeed, ceNeed bool) ([]ecosystemCatalogItem, []ecosystemCatalogItem, *string) {
	v, _, _ := catalogSF.Do(fmt.Sprintf("cat:%v:%v", ccNeed, ceNeed), func() (any, error) {
		bgCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 4*time.Second)
		defer cancel()
		var ccSnap, ceSnap []ecosystemCatalogItem
		var wg sync.WaitGroup
		if ccNeed {
			wg.Add(1)
			go func() {
				defer wg.Done()
				ccSnap = fetchClassicConceptsProductsRemote(bgCtx, a)
			}()
		}
		if ceNeed {
			wg.Add(1)
			go func() {
				defer wg.Done()
				ceSnap = fetchClassicEdgeItemsRemote(bgCtx, a)
			}()
		}
		wg.Wait()

		catalogCacheMu.Lock()
		if ccNeed && len(ccSnap) > 0 {
			catalogCCItems = ccSnap
			catalogCCExpires = time.Now().Add(time.Hour)
		}
		if ceNeed && len(ceSnap) > 0 {
			catalogCEItems = ceSnap
			catalogCEExpires = time.Now().Add(time.Hour)
		}
		if catalogLastSynced == nil {
			ts := time.Now().UTC().Format(time.RFC3339Nano)
			catalogLastSynced = &ts
		}
		resCC := catalogCCItems
		resCE := catalogCEItems
		ls := catalogLastSynced
		catalogCacheMu.Unlock()
		return struct {
			cc []ecosystemCatalogItem
			ce []ecosystemCatalogItem
			ls *string
		}{resCC, resCE, ls}, nil
	})
	res := v.(struct {
		cc []ecosystemCatalogItem
		ce []ecosystemCatalogItem
		ls *string
	})
	return res.cc, res.ce, res.ls
}

func getCachedEcosystemCatalogModeGo(ctx context.Context, a *runtime.App, allowFastFallback bool) ecosystemCatalogSnapshot {
	now := time.Now()
	catalogCacheMu.Lock()
	hasCC := len(catalogCCItems) > 0
	hasCE := len(catalogCEItems) > 0
	ccFresh := hasCC && now.Before(catalogCCExpires)
	ceFresh := hasCE && now.Before(catalogCEExpires)
	ccSnap := catalogCCItems
	ceSnap := catalogCEItems
	lastSynced := catalogLastSynced
	catalogCacheMu.Unlock()

	ccNeed := !ccFresh
	ceNeed := !ceFresh
	ccTier := "HIT"
	ceTier := "HIT"
	if ccNeed {
		ccTier = "MISS"
	}
	if ceNeed {
		ceTier = "MISS"
	}

	if ccNeed || ceNeed {
		// If we already have stale items and fast fallback is allowed, serve stale immediately & refresh in background.
		if allowFastFallback && hasCC && hasCE {
			if _, loaded := catalogRefreshing.LoadOrStore("bg", true); !loaded {
				go func() {
					defer catalogRefreshing.Delete("bg")
					_, _, _ = refreshEcosystemCatalogParts(context.Background(), a, ccNeed, ceNeed)
				}()
			}
		} else if !allowFastFallback {
			ccSnap, ceSnap, lastSynced = refreshEcosystemCatalogParts(ctx, a, ccNeed, ceNeed)
		} else {
			// Completely cold cache: wait up to 450ms for remote fetch; if still slow, fall back cleanly while background finishes.
			doneCh := make(chan struct {
				cc []ecosystemCatalogItem
				ce []ecosystemCatalogItem
				ls *string
			}, 1)
			go func() {
				c1, c2, ls := refreshEcosystemCatalogParts(context.Background(), a, ccNeed, ceNeed)
				select {
				case doneCh <- struct {
					cc []ecosystemCatalogItem
					ce []ecosystemCatalogItem
					ls *string
				}{c1, c2, ls}:
				default:
				}
			}()
			waitTimer := time.NewTimer(450 * time.Millisecond)
			select {
			case got := <-doneCh:
				waitTimer.Stop()
				ccSnap = got.cc
				ceSnap = got.ce
				lastSynced = got.ls
			case <-waitTimer.C:
				if !hasCC {
					ccSnap = buildFallbackCCProductsGo()
				}
				if !hasCE {
					ceSnap = buildFallbackCEItemsGo()
				}
			case <-ctx.Done():
				waitTimer.Stop()
				if !hasCC {
					ccSnap = buildFallbackCCProductsGo()
				}
				if !hasCE {
					ceSnap = buildFallbackCEItemsGo()
				}
			}
		}
	}

	all := make([]ecosystemCatalogItem, 0, len(ccSnap)+len(ceSnap))
	all = append(all, ccSnap...)
	all = append(all, ceSnap...)
	return ecosystemCatalogSnapshot{
		ClassicConceptsProducts: ccSnap,
		ClassicEdgeItems:        ceSnap,
		AllItems:                all,
		CCCacheTier:             ccTier,
		CECacheTier:             ceTier,
		LastSyncedAt:            lastSynced,
	}
}

func getCachedEcosystemCatalogGo(ctx context.Context, a *runtime.App) ecosystemCatalogSnapshot {
	return getCachedEcosystemCatalogModeGo(ctx, a, true)
}

func syncEcosystemCatalogGo(ctx context.Context, a *runtime.App, brand string) map[string]any {
	normBrand := strings.ToUpper(strings.TrimSpace(brand))
	if normBrand != "CLASSIC_CONCEPTS" && normBrand != "CLASSIC_EDGE_53" {
		normBrand = "ALL"
	}

	catalogCacheMu.Lock()
	if normBrand == "CLASSIC_CONCEPTS" || normBrand == "ALL" {
		catalogCCItems = nil
		catalogCCExpires = time.Time{}
	}
	if normBrand == "CLASSIC_EDGE_53" || normBrand == "ALL" {
		catalogCEItems = nil
		catalogCEExpires = time.Time{}
	}
	catalogCacheMu.Unlock()

	snap := getCachedEcosystemCatalogModeGo(ctx, a, false)
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)
	catalogCacheMu.Lock()
	catalogLastSynced = &nowISO
	catalogCacheMu.Unlock()

	machinesCnt := 0
	consumablesCnt := 0
	for _, it := range snap.ClassicEdgeItems {
		if it.ItemType == "MACHINE" {
			machinesCnt++
		} else if it.ItemType == "CONSUMABLE" {
			consumablesCnt++
		}
	}
	shortLinksCnt := 0
	for _, it := range snap.AllItems {
		if strings.TrimSpace(it.ShortCode) != "" {
			shortLinksCnt++
		}
	}

	return map[string]any{
		"invalidatedBrand":            normBrand,
		"classicConceptsCount":        len(snap.ClassicConceptsProducts),
		"classicEdgeMachinesCount":    machinesCnt,
		"classicEdgeConsumablesCount": consumablesCnt,
		"autoShortLinksCount":         shortLinksCnt,
		"syncedAt":                    nowISO,
	}
}

func searchEcosystemCatalogGo(items []ecosystemCatalogItem, query string, limit int) []ecosystemCatalogItem {
	q := strings.ToLower(strings.TrimSpace(query))
	if q == "" {
		if len(items) > limit {
			return items[:limit]
		}
		return items
	}
	tokens := strings.Fields(reCatNonAlnumLower.ReplaceAllString(q, " "))
	type scoredItem struct {
		item  ecosystemCatalogItem
		score int
	}
	var matches []scoredItem
	for _, it := range items {
		hay := it.SearchBlob
		if hay == "" {
			hay = strings.ToLower(it.Name + " " + it.Slug + " " + it.CategoryName)
		}
		score := 0
		nameLow := strings.ToLower(it.Name)
		for _, tok := range tokens {
			if len(tok) < 2 || tok == "acrylic" || tok == "classic" || tok == "concepts" {
				continue
			}
			if strings.Contains(nameLow, tok) {
				score += 20
			} else if strings.Contains(hay, tok) {
				score += 10
			}
		}
		if score > 0 {
			matches = append(matches, scoredItem{item: it, score: score})
		}
	}
	sort.Slice(matches, func(i, j int) bool {
		return matches[i].score > matches[j].score
	})
	if len(matches) > limit {
		matches = matches[:limit]
	}
	out := make([]ecosystemCatalogItem, 0, len(matches))
	for _, m := range matches {
		out = append(out, m.item)
	}
	return out
}

func listCompanyDocumentsForCatalogPG(ctx context.Context, a *runtime.App, enabledOnly bool) []companyDocumentRecordDTO {
	if a == nil || a.Pool == nil {
		return []companyDocumentRecordDTO{}
	}
	query := `
		SELECT id, COALESCE(slug, ''), COALESCE(title, ''), COALESCE(category, 'COMPLIANCE'),
		       COALESCE(doc_number, ''), COALESCE(description, ''), COALESCE(media_id, ''),
		       COALESCE(wa_media_id, ''), COALESCE(media_url, ''), COALESCE(media_type, 'DOCUMENT'),
		       COALESCE(file_name, ''), COALESCE(mime_type, 'application/pdf'),
		       COALESCE(keywords, ''), COALESCE(is_enabled, 1), COALESCE(uploaded_by, ''),
		       COALESCE(created_at, ''), COALESCE(updated_at, '')
		FROM conversations.company_documents
	`
	if enabledOnly {
		query += ` WHERE is_enabled = 1`
	}
	query += ` ORDER BY updated_at DESC`

	rows, err := a.Pool.Query(ctx, query)
	if err != nil {
		return []companyDocumentRecordDTO{}
	}
	defer rows.Close()

	var out []companyDocumentRecordDTO
	for rows.Next() {
		var r companyDocumentRecordDTO
		var enabledInt int64
		if rows.Scan(
			&r.ID, &r.Slug, &r.Title, &r.Category, &r.DocNumber, &r.Description,
			&r.MediaID, &r.WaMediaID, &r.MediaURL, &r.MediaType, &r.FileName,
			&r.MimeType, &r.Keywords, &enabledInt, &r.UploadedBy, &r.CreatedAt, &r.UpdatedAt,
		) == nil {
			r.IsEnabled = enabledInt == 1
			out = append(out, r)
		}
	}
	if out == nil {
		out = []companyDocumentRecordDTO{}
	}
	return out
}

func inferEcoDocMeta(urlStr, title string) (mediaType, fileName, mimeType string) {
	pathOnly := strings.ToLower(strings.Split(strings.TrimSpace(urlStr), "?")[0])
	base := strings.TrimSpace(title)
	if base == "" {
		base = "document"
	}
	safeBase := reMultiHyphen.ReplaceAllString(reCatNonAlnumLower.ReplaceAllString(strings.ToLower(base), "-"), "-")
	safeBase = strings.Trim(safeBase, "-")
	if len(safeBase) > 80 {
		safeBase = safeBase[:80]
	}
	if safeBase == "" {
		safeBase = "document"
	}
	switch {
	case strings.HasSuffix(pathOnly, ".png"):
		return "IMAGE", safeBase + ".png", "image/png"
	case strings.HasSuffix(pathOnly, ".jpg"), strings.HasSuffix(pathOnly, ".jpeg"):
		return "IMAGE", safeBase + ".jpg", "image/jpeg"
	case strings.HasSuffix(pathOnly, ".webp"):
		return "IMAGE", safeBase + ".webp", "image/webp"
	default:
		return "DOCUMENT", safeBase + ".pdf", "application/pdf"
	}
}

func isRealEcoAssetURL(urlStr string) bool {
	clean := strings.TrimSpace(urlStr)
	low := strings.ToLower(clean)
	if clean == "" || strings.Contains(low, "/api/media/pdf_") {
		return false
	}
	if !strings.HasPrefix(low, "http://") && !strings.HasPrefix(low, "https://") {
		return false
	}
	pathOnly := strings.Split(strings.Split(low, "?")[0], "#")[0]
	for _, ext := range []string{".pdf", ".png", ".jpg", ".jpeg", ".webp", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx"} {
		if strings.HasSuffix(pathOnly, ext) {
			return true
		}
	}
	return false
}

func fetchLiveEcosystemDocumentsPG(ctx context.Context, a *runtime.App, forceRefresh bool) []verifiedEcosystemDocDTO {
	hubDocs := listCompanyDocumentsForCatalogPG(ctx, a, true)
	var out []verifiedEcosystemDocDTO
	seenURLs := make(map[string]bool)
	seenTitles := make(map[string]bool)

	normTitle := func(t string) string {
		return strings.TrimSpace(reCatNonAlnumLower.ReplaceAllString(strings.ToLower(t), " "))
	}

	for _, d := range hubDocs {
		if d.MediaURL == "" || seenURLs[d.MediaURL] {
			continue
		}
		tk := normTitle(d.Title)
		if tk != "" && seenTitles[tk] {
			continue
		}
		seenURLs[d.MediaURL] = true
		if tk != "" {
			seenTitles[tk] = true
		}
		fn := d.FileName
		if fn == "" {
			fn = d.Slug + ".pdf"
		}
		mt := d.MimeType
		if mt == "" {
			mt = "application/pdf"
		}
		out = append(out, verifiedEcosystemDocDTO{
			ID:          d.ID,
			Slug:        d.Slug,
			Title:       d.Title,
			Source:      "HUB_UPLOAD",
			SourceLabel: "Hub Company Documents",
			Category:    d.Category,
			DocNumber:   d.DocNumber,
			MediaURL:    d.MediaURL,
			MediaType:   d.MediaType,
			FileName:    fn,
			MimeType:    mt,
			Keywords:    strings.ToLower(d.Title + " " + d.Keywords + " " + d.DocNumber),
		})
	}

	ecoDocsCacheMu.Lock()
	var remoteDocs []verifiedEcosystemDocDTO
	if !forceRefresh && time.Now().Before(ecoDocsExpires) && ecoDocsCached != nil {
		remoteDocs = ecoDocsCached
	}
	ecoDocsCacheMu.Unlock()

	if remoteDocs == nil {
		remoteCollected := make([]verifiedEcosystemDocDTO, 0, 8)
		seenRemote := make(map[string]bool)
		pushRemote := func(id, slug, title, src, srcLabel, cat, mediaURL string) {
			u := strings.TrimSpace(mediaURL)
			if !isRealEcoAssetURL(u) || seenRemote[u] {
				return
			}
			seenRemote[u] = true
			mt, fn, mime := inferEcoDocMeta(u, title)
			remoteCollected = append(remoteCollected, verifiedEcosystemDocDTO{
				ID:          id,
				Slug:        slug,
				Title:       strings.TrimSpace(title),
				Source:      src,
				SourceLabel: srcLabel,
				Category:    cat,
				MediaURL:    u,
				MediaType:   mt,
				FileName:    fn,
				MimeType:    mime,
				Keywords:    strings.ToLower(title + " " + srcLabel),
			})
		}

		if a == nil || a.Cfg == nil || a.Cfg.NodeEnv == "production" {
			ccBase := "https://classicconcepts.in"
			if a != nil && a.Cfg != nil && a.Cfg.ClassicConceptsInternalURL != "" {
				ccBase = strings.TrimRight(a.Cfg.ClassicConceptsInternalURL, "/")
			}
			client := sharedHTTPClient(1800 * time.Millisecond)
			if resp, err := client.Get(ccBase + "/api/brand-info"); err == nil {
				body, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
				_ = resp.Body.Close()
				if resp.StatusCode >= 200 && resp.StatusCode < 300 {
					var bi struct {
						Success bool `json:"success"`
						Brand   struct {
							Certifications struct {
								AllCertificates []struct {
									ID      string `json:"id"`
									Title   string `json:"title"`
									FileURL string `json:"fileUrl"`
								} `json:"allCertificates"`
							} `json:"certifications"`
						} `json:"brand"`
					}
					if json.Unmarshal(body, &bi) == nil && bi.Success {
						for _, c := range bi.Brand.Certifications.AllCertificates {
							if c.FileURL != "" && c.Title != "" {
								slug := strings.Trim(reCatNonAlnumLower.ReplaceAllString(strings.ToLower(c.Title), "-"), "-")
								pushRemote("cc_cert_"+slug, slug, c.Title, "CLASSIC_CONCEPTS", "classicconcepts.in", "CERTIFICATE", c.FileURL)
							}
						}
					}
				}
			}
		}

		pushRemote(
			"ce_official_machinery_catalogue",
			"classic-edge-53-machinery-catalogue",
			"Classic Edge 53 Machinery Catalogue (PDF)",
			"CLASSIC_EDGE_53",
			"classicedge53.com",
			"CATALOGUE",
			"https://www.classicedge53.com/Machinery%20Catalogue.pdf",
		)

		ecoDocsCacheMu.Lock()
		ecoDocsCached = remoteCollected
		ecoDocsExpires = time.Now().Add(5 * time.Minute)
		ecoDocsCacheMu.Unlock()
		remoteDocs = remoteCollected
	}

	for _, rd := range remoteDocs {
		if seenURLs[rd.MediaURL] {
			continue
		}
		tk := normTitle(rd.Title)
		if tk != "" && seenTitles[tk] {
			continue
		}
		seenURLs[rd.MediaURL] = true
		if tk != "" {
			seenTitles[tk] = true
		}
		out = append(out, rd)
	}
	return out
}
