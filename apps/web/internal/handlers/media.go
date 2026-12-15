package handlers

import (
	"context"
	"crypto/sha1"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"html"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"golang.org/x/sync/singleflight"

	"ccwhatsapp-web/internal/runtime"
)

const maxDiskCacheBytes = 64 * 1024 * 1024

var (
	reSafeFilenameChars = regexp.MustCompile(`[^a-zA-Z0-9._-]+`)
	mediaDownloadSF     singleflight.Group
	persistMediaSem     = make(chan struct{}, 8)
)

func isActiveContentMimeOrName(contentType, fileName string) bool {
	ct := strings.ToLower(strings.TrimSpace(contentType))
	fn := strings.ToLower(strings.TrimSpace(fileName))
	if strings.Contains(ct, "image/svg") ||
		strings.Contains(ct, "text/html") ||
		strings.Contains(ct, "application/xhtml") ||
		strings.Contains(ct, "text/xml") ||
		strings.Contains(ct, "application/xml") ||
		strings.Contains(ct, "javascript") ||
		strings.Contains(ct, "ecmascript") {
		return true
	}
	return strings.HasSuffix(fn, ".svg") ||
		strings.HasSuffix(fn, ".svgz") ||
		strings.HasSuffix(fn, ".html") ||
		strings.HasSuffix(fn, ".htm") ||
		strings.HasSuffix(fn, ".xhtml") ||
		strings.HasSuffix(fn, ".xml") ||
		strings.HasSuffix(fn, ".js") ||
		strings.HasSuffix(fn, ".mjs")
}

func isAllowedMetaCdnURL(raw string) bool {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || !strings.EqualFold(u.Scheme, "https") {
		return false
	}
	host := strings.ToLower(strings.TrimSpace(u.Hostname()))
	if host == "" {
		return false
	}
	for _, suf := range []string{".fbsbx.com", ".fbcdn.net", ".facebook.com", ".whatsapp.net", ".cdninstagram.com"} {
		bare := strings.TrimPrefix(suf, ".")
		if host == bare || strings.HasSuffix(host, suf) {
			return true
		}
	}
	return false
}

type localMediaMeta struct {
	FileName       string `json:"fileName"`
	StoredFileName string `json:"storedFileName"`
	MimeType       string `json:"mimeType"`
}

func computeBufferEtag(data []byte) string {
	sum := sha1.Sum(data)
	enc := base64.RawURLEncoding.EncodeToString(sum[:])
	if len(enc) > 20 {
		enc = enc[:20]
	}
	return fmt.Sprintf("%q", enc)
}

func computeFileStatEtag(mediaID string, size int64, mtimeMs int64) string {
	return fmt.Sprintf("\"%s-%d-%d\"", mediaID, size, mtimeMs)
}

func matchesIfNoneMatch(r *http.Request, etag string) bool {
	raw := strings.TrimSpace(r.Header.Get("If-None-Match"))
	if raw == "" {
		return false
	}
	if raw == "*" {
		return true
	}
	normalize := func(tag string) string {
		t := strings.TrimSpace(tag)
		if len(t) >= 2 && (strings.HasPrefix(t, "W/") || strings.HasPrefix(t, "w/")) {
			t = t[2:]
		}
		return t
	}
	target := normalize(etag)
	for _, part := range strings.Split(raw, ",") {
		if normalize(part) == target {
			return true
		}
	}
	return false
}

type byteRange struct {
	valid bool
	start int64
	end   int64
}

func parseByteRange(hdr string, total int64) (hasRange bool, br byteRange) {
	trimmed := strings.TrimSpace(hdr)
	if trimmed == "" {
		return false, byteRange{}
	}
	if total <= 0 || !strings.HasPrefix(strings.ToLower(trimmed), "bytes=") {
		return true, byteRange{valid: false}
	}
	spec := trimmed[6:]
	if strings.Contains(spec, ",") {
		return true, byteRange{valid: false}
	}
	dash := strings.IndexByte(spec, '-')
	if dash < 0 {
		return true, byteRange{valid: false}
	}
	left := spec[:dash]
	right := spec[dash+1:]
	if left == "" && right == "" {
		return true, byteRange{valid: false}
	}
	if left == "" {
		suffixLen, err := strconv.ParseInt(right, 10, 64)
		if err != nil || suffixLen <= 0 {
			return true, byteRange{valid: false}
		}
		start := total - suffixLen
		if start < 0 {
			start = 0
		}
		return true, byteRange{valid: true, start: start, end: total - 1}
	}
	start, err := strconv.ParseInt(left, 10, 64)
	if err != nil || start < 0 || start >= total {
		return true, byteRange{valid: false}
	}
	end := total - 1
	if right != "" {
		parsedEnd, err := strconv.ParseInt(right, 10, 64)
		if err != nil || parsedEnd < start {
			return true, byteRange{valid: false}
		}
		end = parsedEnd
		if end >= total {
			end = total - 1
		}
	}
	return true, byteRange{valid: true, start: start, end: end}
}

func resolveExtensionFromContentType(ct string) string {
	low := strings.ToLower(ct)
	switch {
	case strings.Contains(low, "ogg") || strings.Contains(low, "opus"):
		return "ogg"
	case strings.Contains(low, "webm"):
		return "webm"
	case strings.Contains(low, "mpeg") || strings.Contains(low, "mp3"):
		return "mp3"
	case strings.Contains(low, "m4a") || strings.Contains(low, "aac") || strings.Contains(low, "mp4a"):
		return "m4a"
	case strings.Contains(low, "wav"):
		return "wav"
	case strings.Contains(low, "webp"):
		return "webp"
	case strings.Contains(low, "pdf"):
		return "pdf"
	case strings.Contains(low, "mp4"):
		return "mp4"
	case strings.Contains(low, "png"):
		return "png"
	default:
		return "jpg"
	}
}

func serveBytesWithRangeAndEtag(
	w http.ResponseWriter,
	r *http.Request,
	data []byte,
	contentType string,
	cacheControl string,
	etag string,
	disposition string,
) {
	if r.Header.Get("Range") == "" && matchesIfNoneMatch(r, etag) {
		w.Header().Set("ETag", etag)
		w.Header().Set("Cache-Control", cacheControl)
		w.WriteHeader(http.StatusNotModified)
		return
	}

	w.Header().Set("Content-Type", contentType)
	w.Header().Set("Accept-Ranges", "bytes")
	w.Header().Set("Cache-Control", cacheControl)
	w.Header().Set("ETag", etag)
	w.Header().Set("Content-Disposition", disposition)

	total := int64(len(data))
	hasRange, br := parseByteRange(r.Header.Get("Range"), total)
	if hasRange {
		if !br.valid {
			w.Header().Set("Content-Range", fmt.Sprintf("bytes */%d", total))
			w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
			return
		}
		slice := data[br.start : br.end+1]
		w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", br.start, br.end, total))
		w.Header().Set("Content-Length", strconv.Itoa(len(slice)))
		w.WriteHeader(http.StatusPartialContent)
		if r.Method != http.MethodHead {
			_, _ = w.Write(slice)
		}
		return
	}

	w.Header().Set("Content-Length", strconv.FormatInt(total, 10))
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = w.Write(data)
	}
}

func serveLocalMediaFile(
	a *runtime.App,
	w http.ResponseWriter,
	r *http.Request,
	mediaID string,
	forceDownload bool,
	requestedFilename string,
) bool {
	if a.Cfg == nil || a.Cfg.UploadsDir == "" {
		return false
	}
	metaPath := filepath.Join(a.Cfg.UploadsDir, mediaID+".json")
	rawMeta, err := os.ReadFile(metaPath)
	if err != nil {
		return false
	}
	var meta localMediaMeta
	if json.Unmarshal(rawMeta, &meta) != nil || strings.TrimSpace(meta.StoredFileName) == "" {
		return false
	}
	cleanStored := filepath.Base(strings.TrimSpace(meta.StoredFileName))
	if cleanStored == "" || cleanStored == "." || cleanStored == ".." {
		return false
	}
	binPath := filepath.Join(a.Cfg.UploadsDir, cleanStored)
	st, err := os.Stat(binPath)
	if err != nil || st.IsDir() {
		return false
	}

	etag := computeFileStatEtag(mediaID, st.Size(), st.ModTime().UnixMilli())
	cacheControl := "private, max-age=86400"
	if r.Header.Get("Range") == "" && matchesIfNoneMatch(r, etag) {
		w.Header().Set("ETag", etag)
		w.Header().Set("Cache-Control", cacheControl)
		w.WriteHeader(http.StatusNotModified)
		return true
	}

	contentType := strings.TrimSpace(meta.MimeType)
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	fileName := firstNonEmptyStr(requestedFilename, meta.FileName, mediaID)
	fileName = strings.ReplaceAll(fileName, `"`, "")
	dispVerb := "inline"
	isActive := isActiveContentMimeOrName(contentType, fileName)
	if forceDownload || isActive {
		dispVerb = "attachment"
	}

	total := st.Size()
	hasRange, br := parseByteRange(r.Header.Get("Range"), total)
	if hasRange && !br.valid {
		w.Header().Set("Accept-Ranges", "bytes")
		w.Header().Set("Content-Range", fmt.Sprintf("bytes */%d", total))
		w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
		return true
	}

	var f *os.File
	if hasRange || total > 0 {
		var openErr error
		f, openErr = os.Open(binPath)
		if openErr != nil {
			return false
		}
		defer f.Close()
		if hasRange {
			if _, seekErr := f.Seek(br.start, io.SeekStart); seekErr != nil {
				return false
			}
		}
	}

	w.Header().Set("Content-Type", contentType)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if isActive {
		w.Header().Set("Content-Security-Policy", "sandbox")
	}
	w.Header().Set("Accept-Ranges", "bytes")
	w.Header().Set("Cache-Control", cacheControl)
	w.Header().Set("ETag", etag)
	w.Header().Set("Content-Disposition", fmt.Sprintf(`%s; filename="%s"`, dispVerb, fileName))

	if hasRange {
		length := br.end - br.start + 1
		w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", br.start, br.end, total))
		w.Header().Set("Content-Length", strconv.FormatInt(length, 10))
		w.WriteHeader(http.StatusPartialContent)
		if r.Method != http.MethodHead {
			_, _ = io.CopyN(w, f, length)
		}
		return true
	}

	if total <= 0 {
		w.Header().Set("Content-Length", "0")
		w.WriteHeader(http.StatusOK)
		return true
	}

	w.Header().Set("Content-Length", strconv.FormatInt(total, 10))
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = io.Copy(w, f)
	}
	return true
}

func writeFileAtomic(targetPath string, data []byte, perm os.FileMode) error {
	dir := filepath.Dir(targetPath)
	tmp, err := os.CreateTemp(dir, ".tmp-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpName)
		}
	}()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Chmod(perm); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpName, targetPath); err != nil {
		return err
	}
	cleanup = false
	return nil
}

func persistMediaAsync(uploadsDir, mediaID, finalFilename, contentType string, data []byte) {
	if uploadsDir == "" || len(data) == 0 {
		return
	}
	select {
	case persistMediaSem <- struct{}{}:
		go func() {
			defer func() { <-persistMediaSem }()
			if os.MkdirAll(uploadsDir, 0o755) != nil {
				return
			}
			safeSuffix := reSafeFilenameChars.ReplaceAllString(finalFilename, "_")
			storedFileName := mediaID + "_" + safeSuffix
			binPath := filepath.Join(uploadsDir, storedFileName)
			metaPath := filepath.Join(uploadsDir, mediaID+".json")
			if writeFileAtomic(binPath, data, 0o644) != nil {
				return
			}
			metaJSON, err := json.MarshalIndent(map[string]any{
				"id":                 mediaID,
				"fileName":           finalFilename,
				"storedFileName":     storedFileName,
				"mimeType":           contentType,
				"sizeBytes":          len(data),
				"protectedFromPurge": true,
				"createdAt":          time.Now().UTC().Format(time.RFC3339Nano),
			}, "", "  ")
			if err == nil {
				_ = writeFileAtomic(metaPath, metaJSON, 0o644)
			}
		}()
	default:
	}
}

func HandleMediaGET(a *runtime.App, w http.ResponseWriter, r *http.Request, mediaIDParam string) {
	mediaID := strings.TrimSpace(mediaIDParam)
	if mediaID == "" {
		mediaID = strings.TrimSpace(strings.TrimPrefix(r.URL.Path, "/api/media/"))
	}
	if mediaID == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Media identifier is required",
		})
		return
	}
	if strings.Contains(mediaID, "..") ||
		strings.Contains(mediaID, "/") ||
		strings.Contains(mediaID, `\`) ||
		strings.Contains(mediaID, "%2f") ||
		strings.Contains(mediaID, "%2F") {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Invalid media identifier",
		})
		return
	}

	if _, ok := requirePermission(a, w, r, "inbox:view"); !ok {
		return
	}

	q := r.URL.Query()
	forceDownload := q.Get("download") == "1"
	requestedFilename := strings.TrimSpace(q.Get("filename"))

	if serveLocalMediaFile(a, w, r, mediaID, forceDownload, requestedFilename) {
		return
	}

	if strings.HasPrefix(mediaID, "sim_") || strings.HasPrefix(mediaID, "mock_") {
		svg := []byte(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200" viewBox="0 0 300 200"><rect width="300" height="200" fill="#f0f2f5"/><text x="150" y="100" font-family="sans-serif" font-size="14" fill="#54656f" text-anchor="middle">Sandbox Media: ` + html.EscapeString(mediaID) + `</text></svg>`)
		etag := computeBufferEtag(svg)
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Security-Policy", "sandbox")
		serveBytesWithRangeAndEtag(w, r, svg, "image/svg+xml", "public, max-age=3600", etag, "inline")
		return
	}

	fbCfg := a.GetFacebookConfig(r.Context())
	accessToken := strings.TrimSpace(fbCfg.SystemUserAccessToken)
	if accessToken == "" {
		runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{
			"ok":    false,
			"error": "Meta WhatsApp credentials are not configured",
		})
		return
	}

	type sfMediaPayload struct {
		statusCode  int
		errMsg      string
		errDetails  string
		buf         []byte
		contentType string
		isActive    bool
		finalName   string
		tooLarge    bool
	}

	sfVal, _, _ := mediaDownloadSF.Do(mediaID, func() (any, error) {
		metaClient := sharedHTTPClient(15 * time.Second)
		metaReq, err := http.NewRequestWithContext(context.WithoutCancel(r.Context()), http.MethodGet, "https://graph.facebook.com/v21.0/"+url.PathEscape(mediaID), nil)
		if err != nil {
			return sfMediaPayload{statusCode: http.StatusInternalServerError, errMsg: "Failed to build Meta request"}, nil
		}
		metaReq.Header.Set("Authorization", "Bearer "+accessToken)
		metaReq.Header.Set("User-Agent", "ccwhatsapp/1.0")
		metaResp, err := metaClient.Do(metaReq)
		if err != nil {
			return sfMediaPayload{statusCode: http.StatusInternalServerError, errMsg: "Failed to stream media attachment", errDetails: err.Error()}, nil
		}
		defer metaResp.Body.Close()

		if metaResp.StatusCode < 200 || metaResp.StatusCode >= 300 {
			errBytes, _ := io.ReadAll(io.LimitReader(metaResp.Body, 4096))
			status := http.StatusBadGateway
			if metaResp.StatusCode == http.StatusNotFound {
				status = http.StatusNotFound
			}
			errMsg := string(errBytes)
			if len(errMsg) > 300 {
				errMsg = errMsg[:300]
			}
			return sfMediaPayload{
				statusCode: status,
				errMsg:     fmt.Sprintf("Meta Graph API request failed with status %d", metaResp.StatusCode),
				errDetails: errMsg,
			}, nil
		}

		var metaInfo struct {
			URL      string `json:"url"`
			MimeType string `json:"mime_type"`
			FileSize int64  `json:"file_size"`
		}
		if json.NewDecoder(metaResp.Body).Decode(&metaInfo) != nil || strings.TrimSpace(metaInfo.URL) == "" {
			return sfMediaPayload{statusCode: http.StatusBadGateway, errMsg: "Media download link was not returned by Meta"}, nil
		}
		if !isAllowedMetaCdnURL(metaInfo.URL) {
			return sfMediaPayload{statusCode: http.StatusBadGateway, errMsg: "Untrusted Meta CDN media URL"}, nil
		}

		cdnClient := sharedHTTPClient(30 * time.Second)
		cdnReq, err := http.NewRequestWithContext(context.WithoutCancel(r.Context()), http.MethodGet, metaInfo.URL, nil)
		if err != nil {
			return sfMediaPayload{statusCode: http.StatusInternalServerError, errMsg: "Failed to build CDN request"}, nil
		}
		cdnReq.Header.Set("Authorization", "Bearer "+accessToken)
		cdnReq.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
		cdnResp, err := cdnClient.Do(cdnReq)
		if err != nil {
			return sfMediaPayload{statusCode: http.StatusInternalServerError, errMsg: "Failed to stream media attachment", errDetails: err.Error()}, nil
		}
		defer cdnResp.Body.Close()

		if cdnResp.StatusCode < 200 || cdnResp.StatusCode >= 300 {
			return sfMediaPayload{statusCode: cdnResp.StatusCode, errMsg: "Could not download media binary from Meta CDN"}, nil
		}

		contentType := firstNonEmptyStr(metaInfo.MimeType, cdnResp.Header.Get("Content-Type"), "application/octet-stream")
		ext := resolveExtensionFromContentType(contentType)
		contentLen := metaInfo.FileSize
		if contentLen <= 0 {
			if hdrLen, err := strconv.ParseInt(cdnResp.Header.Get("Content-Length"), 10, 64); err == nil && hdrLen > 0 {
				contentLen = hdrLen
			}
		}
		if contentLen > maxDiskCacheBytes {
			return sfMediaPayload{tooLarge: true, contentType: contentType, statusCode: http.StatusRequestEntityTooLarge, errMsg: "Media attachment exceeds 64 MB buffer limit."}, nil
		}

		b, readErr := io.ReadAll(io.LimitReader(cdnResp.Body, maxDiskCacheBytes+1))
		if readErr != nil {
			return sfMediaPayload{statusCode: http.StatusInternalServerError, errMsg: "Failed to stream media attachment", errDetails: readErr.Error()}, nil
		}
		if int64(len(b)) > maxDiskCacheBytes {
			return sfMediaPayload{tooLarge: true, statusCode: http.StatusRequestEntityTooLarge, errMsg: "Media attachment exceeds 64 MB buffer limit without Content-Length."}, nil
		}
		canonicalFilename := mediaID + "." + ext
		if a.Cfg != nil {
			persistMediaAsync(a.Cfg.UploadsDir, mediaID, canonicalFilename, contentType, b)
		}
		return sfMediaPayload{
			statusCode:  http.StatusOK,
			buf:         b,
			contentType: contentType,
			finalName:   firstNonEmptyStr(requestedFilename, canonicalFilename),
		}, nil
	})

	resPayload, _ := sfVal.(sfMediaPayload)
	if resPayload.statusCode != http.StatusOK {
		errOut := map[string]any{
			"ok":    false,
			"error": firstNonEmptyStr(resPayload.errMsg, "Failed to stream media attachment"),
		}
		if resPayload.errDetails != "" {
			errOut["details"] = resPayload.errDetails
		}
		code := resPayload.statusCode
		if code == 0 {
			code = http.StatusInternalServerError
		}
		runtime.WriteJSON(w, code, errOut)
		return
	}

	ext := resolveExtensionFromContentType(resPayload.contentType)
	finalFilename := strings.ReplaceAll(firstNonEmptyStr(requestedFilename, resPayload.finalName, mediaID+"."+ext), `"`, "")
	dispVerb := "inline"
	isActive := isActiveContentMimeOrName(resPayload.contentType, finalFilename)
	if forceDownload || isActive {
		dispVerb = "attachment"
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if isActive {
		w.Header().Set("Content-Security-Policy", "sandbox")
	}
	disposition := fmt.Sprintf(`%s; filename="%s"`, dispVerb, finalFilename)
	cacheControl := "private, max-age=86400, stale-while-revalidate=3600"
	etag := computeBufferEtag(resPayload.buf)
	serveBytesWithRangeAndEtag(w, r, resPayload.buf, resPayload.contentType, cacheControl, etag, disposition)
}
