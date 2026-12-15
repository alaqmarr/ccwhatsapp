package handlers

import (
	"context"
	"net/http"
	"strings"
	"sync"
	"time"

	"golang.org/x/sync/singleflight"

	"ccwhatsapp-web/internal/runtime"
)

var mediaLibSF singleflight.Group

type cachedMediaResourceDTO struct {
	Title         string `json:"title"`
	URL           string `json:"url"`
	FileName      string `json:"fileName"`
	BrandLabel    string `json:"brandLabel"`
	searchHay     string
}

type cachedMediaVariantDTO struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	Price    *float64 `json:"price"`
	ImageURL *string  `json:"imageUrl"`
}

type cachedMediaProductDTO struct {
	ID           string                  `json:"id"`
	Name         string                  `json:"name"`
	Slug         string                  `json:"slug"`
	SKU          *string                 `json:"sku"`
	BrandLabel   string                  `json:"brandLabel"`
	CategoryName string                  `json:"categoryName"`
	BasePrice    *float64                `json:"basePrice"`
	ShortURL     string                  `json:"shortUrl"`
	MainImage    *string                 `json:"mainImage"`
	Images       []string                `json:"images"`
	Variants     []cachedMediaVariantDTO `json:"variants"`
	VideoURL     *string                 `json:"videoUrl"`
	searchHay    string
}

var (
	mediaLibMu        sync.Mutex
	mediaLibRes       []cachedMediaResourceDTO
	mediaLibProds     []cachedMediaProductDTO
	mediaLibExpiresAt time.Time
)

func invalidateMediaLibraryCache() {
	mediaLibMu.Lock()
	mediaLibRes = nil
	mediaLibProds = nil
	mediaLibExpiresAt = time.Time{}
	mediaLibMu.Unlock()
}

func isRealDownloadableDocURLGo(urlStr, mimeType string) bool {
	clean := strings.TrimSpace(urlStr)
	if clean == "" {
		return false
	}
	low := strings.ToLower(clean)
	if strings.HasPrefix(low, "/api/media/") {
		return mimeType == "" || strings.Contains(strings.ToLower(mimeType), "pdf") || strings.Contains(strings.ToLower(mimeType), "image/")
	}
	if !strings.HasPrefix(low, "http://") && !strings.HasPrefix(low, "https://") {
		return false
	}
	pathOnly := strings.Split(strings.Split(low, "?")[0], "#")[0]
	for _, ext := range []string{".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx"} {
		if strings.HasSuffix(pathOnly, ext) {
			return true
		}
	}
	if mimeType != "" && strings.Contains(strings.ToLower(mimeType), "pdf") && !strings.Contains(pathOnly, "/product") {
		return true
	}
	return false
}

func HandleMediaLibraryGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if _, ok := requirePermission(a, w, r, "inbox:view"); !ok {
		return
	}

	q := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q")))

	mediaLibMu.Lock()
	var resources []cachedMediaResourceDTO
	var products []cachedMediaProductDTO
	cacheValid := time.Now().Before(mediaLibExpiresAt) && mediaLibRes != nil
	if cacheValid {
		resources = mediaLibRes
		products = mediaLibProds
	}
	mediaLibMu.Unlock()

	if !cacheValid {
		type mediaLibBuildResult struct {
			resources []cachedMediaResourceDTO
			products  []cachedMediaProductDTO
		}
		sfVal, _, _ := mediaLibSF.Do(poolCacheKeyPrefix(a)+"media-lib", func() (any, error) {
			mediaLibMu.Lock()
			if time.Now().Before(mediaLibExpiresAt) && mediaLibRes != nil {
				resCopy, prodCopy := mediaLibRes, mediaLibProds
				mediaLibMu.Unlock()
				return mediaLibBuildResult{resources: resCopy, products: prodCopy}, nil
			}
			mediaLibMu.Unlock()

			bgCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
			defer cancel()
			catalog := getCachedEcosystemCatalogGo(bgCtx, a)
			companyDocs := listCompanyDocumentsForCatalogPG(bgCtx, a, true)
			ecoDocs := fetchLiveEcosystemDocumentsPG(bgCtx, a, false)

			seenURLs := make(map[string]bool)
			builtResources := make([]cachedMediaResourceDTO, 0)

			for i := len(companyDocs) - 1; i >= 0; i-- {
				d := companyDocs[i]
				if d.MediaURL == "" || !isRealDownloadableDocURLGo(d.MediaURL, d.MimeType) || seenURLs[d.MediaURL] {
					continue
				}
				seenURLs[d.MediaURL] = true
				title := d.Title
				if d.DocNumber != "" {
					title = d.Title + " (" + d.DocNumber + ")"
				}
				fn := d.FileName
				if fn == "" {
					fn = d.Slug + ".pdf"
				}
				builtResources = append(builtResources, cachedMediaResourceDTO{
					Title:      title,
					URL:        d.MediaURL,
					FileName:   fn,
					BrandLabel: "Company Document",
					searchHay:  strings.ToLower(title + " Company Document"),
				})
			}

			for i := len(ecoDocs) - 1; i >= 0; i-- {
				ed := ecoDocs[i]
				if ed.Source == "HUB_UPLOAD" || ed.MediaURL == "" || !isRealDownloadableDocURLGo(ed.MediaURL, ed.MimeType) || seenURLs[ed.MediaURL] {
					continue
				}
				seenURLs[ed.MediaURL] = true
				title := ed.Title + " (" + ed.SourceLabel + ")"
				builtResources = append(builtResources, cachedMediaResourceDTO{
					Title:      title,
					URL:        ed.MediaURL,
					FileName:   ed.FileName,
					BrandLabel: ed.SourceLabel,
					searchHay:  strings.ToLower(title + " " + ed.SourceLabel),
				})
			}

			for _, it := range catalog.AllItems {
				for _, res := range it.Resources {
					title := firstNonEmptyStr(res.Title, res.Name)
					u := strings.TrimSpace(res.URL)
					if title == "" || !isRealDownloadableDocURLGo(u, "") || seenURLs[u] {
						continue
					}
					seenURLs[u] = true
					safeSlug := reTrimHyphens.ReplaceAllString(reSlugNonAlnum.ReplaceAllString(title, "-"), "")
					fn := safeSlug + ".pdf"
					if safeSlug == "" {
						fn = "Catalogue.pdf"
					} else if strings.HasSuffix(strings.ToLower(safeSlug), ".pdf") {
						fn = safeSlug
					}
					bl := firstNonEmptyStr(it.BrandLabel, "Classic Concepts")
					builtResources = append(builtResources, cachedMediaResourceDTO{
						Title:      title,
						URL:        u,
						FileName:   fn,
						BrandLabel: bl,
						searchHay:  strings.ToLower(title + " " + bl),
					})
				}
			}

			builtProducts := make([]cachedMediaProductDTO, 0)
			for _, it := range catalog.AllItems {
				hasMedia := (it.MainImage != nil && *it.MainImage != "") ||
					len(it.Images) > 0 ||
					(it.VideoURL != nil && *it.VideoURL != "")
				if !hasMedia {
					for _, v := range it.Variants {
						if v.ImageURL != nil && *v.ImageURL != "" {
							hasMedia = true
							break
						}
					}
				}
				if !hasMedia {
					continue
				}

				cleanName := cleanDisplayProductNameGo(it.Name)
				seenImg := make(map[string]bool)
				var gallery []string
				if it.MainImage != nil {
					u := strings.TrimSpace(*it.MainImage)
					if strings.HasPrefix(strings.ToLower(u), "http") && !seenImg[u] {
						seenImg[u] = true
						gallery = append(gallery, u)
					}
				}
				for _, ru := range it.Images {
					u := strings.TrimSpace(ru)
					if strings.HasPrefix(strings.ToLower(u), "http") && !seenImg[u] {
						seenImg[u] = true
						gallery = append(gallery, u)
					}
				}
				if gallery == nil {
					gallery = []string{}
				}
				var mainImg *string
				if len(gallery) > 0 {
					m := gallery[0]
					mainImg = &m
				}
				var variants []cachedMediaVariantDTO
				var varNames []string
				for _, v := range it.Variants {
					varNames = append(varNames, v.Name)
					vImg := v.ImageURL
					if vImg == nil || *vImg == "" {
						vImg = mainImg
					}
					if vImg == nil || *vImg == "" {
						continue
					}
					vPrice := v.Price
					if vPrice == nil {
						vPrice = it.BasePrice
					}
					variants = append(variants, cachedMediaVariantDTO{
						ID:       firstNonEmptyStr(v.ID, v.Name),
						Name:     v.Name,
						Price:    vPrice,
						ImageURL: vImg,
					})
				}
				if variants == nil {
					variants = []cachedMediaVariantDTO{}
				}
				skuVal := ""
				if it.SKU != nil {
					skuVal = *it.SKU
				}
				builtProducts = append(builtProducts, cachedMediaProductDTO{
					ID:           it.ID,
					Name:         cleanName,
					Slug:         it.Slug,
					SKU:          it.SKU,
					BrandLabel:   it.BrandLabel,
					CategoryName: it.CategoryName,
					BasePrice:    it.BasePrice,
					ShortURL:     firstNonEmptyStr(it.ShortURL, it.URL),
					MainImage:    mainImg,
					Images:       gallery,
					Variants:     variants,
					VideoURL:     it.VideoURL,
					searchHay:    strings.ToLower(it.Name + " " + skuVal + " " + it.Slug + " " + it.CategoryName + " " + strings.Join(varNames, " ")),
				})
			}

			mediaLibMu.Lock()
			mediaLibRes = builtResources
			mediaLibProds = builtProducts
			mediaLibExpiresAt = time.Now().Add(5 * time.Minute)
			mediaLibMu.Unlock()
			return mediaLibBuildResult{resources: builtResources, products: builtProducts}, nil
		})
		if built, ok := sfVal.(mediaLibBuildResult); ok {
			resources = built.resources
			products = built.products
		}
	}

	filteredProds := make([]cachedMediaProductDTO, 0, 40)
	for _, p := range products {
		if q == "" || strings.Contains(p.searchHay, q) {
			filteredProds = append(filteredProds, p)
			if len(filteredProds) >= 40 {
				break
			}
		}
	}

	filteredRes := make([]cachedMediaResourceDTO, 0, len(resources))
	for _, res := range resources {
		if q == "" || strings.Contains(res.searchHay, q) {
			filteredRes = append(filteredRes, res)
		}
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"resources": filteredRes,
		"products":  filteredProds,
	})
}
