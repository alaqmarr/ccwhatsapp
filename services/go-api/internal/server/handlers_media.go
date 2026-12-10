package server

import (
	"crypto/sha1"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"ccwhatsapp-go-api/internal/auth"
)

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

func computeFileStatEtag(mediaID string, size int64, mtimeNs int64) string {
	mtimeMs := mtimeNs / 1_000_000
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

func (a *App) handleMedia(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "Method not allowed"})
		return
	}

	rawEscaped := strings.TrimPrefix(r.URL.EscapedPath(), "/api/media/")
	if strings.Contains(rawEscaped, "..") ||
		strings.Contains(rawEscaped, "/") ||
		strings.Contains(rawEscaped, "\\") ||
		strings.Contains(strings.ToLower(rawEscaped), "%2f") {
		if strings.TrimSpace(rawEscaped) == "" {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Media identifier is required"})
			return
		}
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Invalid media identifier"})
		return
	}

	mediaID := strings.TrimSpace(strings.TrimPrefix(r.URL.Path, "/api/media/"))
	if mediaID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Media identifier is required"})
		return
	}
	if strings.Contains(mediaID, "..") ||
		strings.Contains(mediaID, "/") ||
		strings.Contains(mediaID, "\\") ||
		strings.Contains(strings.ToLower(mediaID), "%2f") {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Invalid media identifier"})
		return
	}

	if strings.HasPrefix(mediaID, "pdf_") {
		a.proxyToNext(w, r)
		return
	}

	user := a.currentUser(r.Context(), r, false)
	if user == nil {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "Unauthorized access"})
		return
	}
	if !auth.HasPermission(user.Role, "inbox:view", user.Status) {
		writeJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Forbidden access"})
		return
	}

	q := r.URL.Query()
	forceDownload := q.Get("download") == "1"
	requestedFilename := q.Get("filename")

	localMetaPath := filepath.Join(a.Cfg.UploadsDir, mediaID+".json")
	if metaBytes, err := os.ReadFile(localMetaPath); err == nil {
		var meta localMediaMeta
		if json.Unmarshal(metaBytes, &meta) == nil && meta.StoredFileName != "" {
			cleanStored := filepath.Base(meta.StoredFileName)
			binPath := filepath.Join(a.Cfg.UploadsDir, cleanStored)
			if f, fErr := os.Open(binPath); fErr == nil {
				defer f.Close()
				if stat, sErr := f.Stat(); sErr == nil && !stat.IsDir() {
					total := stat.Size()
					etag := computeFileStatEtag(mediaID, total, stat.ModTime().UnixNano())
					cacheControl := "private, max-age=86400"
					hasRange, br := parseByteRange(r.Header.Get("Range"), total)

					if !hasRange && matchesIfNoneMatch(r, etag) {
						w.Header().Set("ETag", etag)
						w.Header().Set("Cache-Control", cacheControl)
						w.WriteHeader(http.StatusNotModified)
						return
					}

					contentType := meta.MimeType
					if contentType == "" {
						contentType = "application/octet-stream"
					}
					fileName := requestedFilename
					if fileName == "" {
						fileName = meta.FileName
					}
					if fileName == "" {
						fileName = mediaID
					}
					fileName = strings.ReplaceAll(fileName, "\"", "")
					disposition := fmt.Sprintf("inline; filename=%q", fileName)
					if forceDownload {
						disposition = fmt.Sprintf("attachment; filename=%q", fileName)
					}

					w.Header().Set("Content-Type", contentType)
					w.Header().Set("Accept-Ranges", "bytes")
					w.Header().Set("Cache-Control", cacheControl)
					w.Header().Set("ETag", etag)
					w.Header().Set("Content-Disposition", disposition)

					if hasRange {
						if !br.valid {
							w.Header().Set("Content-Range", fmt.Sprintf("bytes */%d", total))
							w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
							return
						}
						length := br.end - br.start + 1
						w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", br.start, br.end, total))
						w.Header().Set("Content-Length", strconv.FormatInt(length, 10))
						w.WriteHeader(http.StatusPartialContent)
						if r.Method == http.MethodGet {
							_, _ = f.Seek(br.start, io.SeekStart)
							_, _ = io.CopyN(w, f, length)
						}
						return
					}

					w.Header().Set("Content-Length", strconv.FormatInt(total, 10))
					w.WriteHeader(http.StatusOK)
					if r.Method == http.MethodGet && total > 0 {
						_, _ = io.Copy(w, f)
					}
					return
				}
			}
		}
	}

	if strings.HasPrefix(mediaID, "sim_") || strings.HasPrefix(mediaID, "mock_") {
		svg := fmt.Sprintf(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200" viewBox="0 0 300 200"><rect width="300" height="200" fill="#f0f2f5"/><text x="150" y="100" font-family="sans-serif" font-size="14" fill="#54656f" text-anchor="middle">Sandbox Media: %s</text></svg>`, mediaID)
		etag := computeBufferEtag([]byte(svg))
		cacheControl := "public, max-age=3600"
		if matchesIfNoneMatch(r, etag) {
			w.Header().Set("ETag", etag)
			w.Header().Set("Cache-Control", cacheControl)
			w.WriteHeader(http.StatusNotModified)
			return
		}
		w.Header().Set("Content-Type", "image/svg+xml")
		w.Header().Set("Cache-Control", cacheControl)
		w.Header().Set("ETag", etag)
		w.Header().Set("Content-Disposition", "inline")
		w.WriteHeader(http.StatusOK)
		if r.Method == http.MethodGet {
			_, _ = w.Write([]byte(svg))
		}
		return
	}

	// Cache miss: let Next.js fetch from Meta Graph API and persist into uploads/ for future zero-copy Go hits
	a.proxyToNext(w, r)
}
