package handlers

import (
	"bufio"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"ccwhatsapp-web/internal/runtime"
)

const maxMediaUploadBytes = 64 * 1024 * 1024

var reSafeUploadFileChars = regexp.MustCompile(`[^a-zA-Z0-9._-]+`)

var uploadExtMimeMap = map[string]string{
	".pdf":  "application/pdf",
	".jpg":  "image/jpeg",
	".jpeg": "image/jpeg",
	".png":  "image/png",
	".webp": "image/webp",
	".gif":  "image/gif",
	".svg":  "image/svg+xml",
	".mp4":  "video/mp4",
	".mov":  "video/quicktime",
	".webm": "video/webm",
	".mp3":  "audio/mpeg",
	".ogg":  "audio/ogg",
	".opus": "audio/ogg",
	".wav":  "audio/wav",
	".m4a":  "audio/mp4",
	".aac":  "audio/aac",
	".amr":  "audio/amr",
	".m4v":  "video/mp4",
	".doc":  "application/msword",
	".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	".xls":  "application/vnd.ms-excel",
	".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
	".ppt":  "application/vnd.ms-powerpoint",
	".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
	".csv":  "text/csv",
	".txt":  "text/plain",
	".zip":  "application/zip",
	".dxf":  "application/dxf",
	".cdr":  "application/x-coreldraw",
	".ai":   "application/postscript",
}

func inferUploadMimeType(rawMime, fileName string) string {
	clean := strings.TrimSpace(rawMime)
	if clean != "" && clean != "application/octet-stream" {
		return clean
	}
	ext := strings.ToLower(filepath.Ext(fileName))
	if m, ok := uploadExtMimeMap[ext]; ok {
		return m
	}
	if clean != "" {
		return clean
	}
	return "application/octet-stream"
}

func detectCanonicalUploadMimeAndExt(rawMime, fileName string, buf []byte) (string, string) {
	base := strings.ToLower(strings.TrimSpace(strings.SplitN(rawMime, ";", 2)[0]))
	if base == "" {
		base = "application/octet-stream"
	}
	extLower := strings.TrimPrefix(strings.ToLower(filepath.Ext(fileName)), ".")

	if len(buf) >= 4 {
		b0, b1, b2, b3 := buf[0], buf[1], buf[2], buf[3]
		if b0 == 0xff && b1 == 0xd8 && b2 == 0xff {
			return "image/jpeg", "jpg"
		}
		if b0 == 0x89 && b1 == 0x50 && b2 == 0x4e && b3 == 0x47 {
			return "image/png", "png"
		}
		if b0 == 0x47 && b1 == 0x49 && b2 == 0x46 && b3 == 0x38 {
			return "image/gif", "gif"
		}
		if b0 == 0x25 && b1 == 0x50 && b2 == 0x44 && b3 == 0x46 {
			return "application/pdf", "pdf"
		}
		if len(buf) >= 12 && b0 == 0x52 && b1 == 0x49 && b2 == 0x46 && b3 == 0x46 &&
			buf[8] == 0x57 && buf[9] == 0x45 && buf[10] == 0x42 && buf[11] == 0x50 {
			return "image/webp", "webp"
		}
		if b0 == 0x4f && b1 == 0x67 && b2 == 0x67 && b3 == 0x53 {
			return "audio/ogg", "ogg"
		}
		if (b0 == 0x49 && b1 == 0x44 && b2 == 0x33) || (b0 == 0xff && (b1 == 0xfb || b1 == 0xf3 || b1 == 0xf2)) {
			return "audio/mpeg", "mp3"
		}
		if b0 == 0x23 && b1 == 0x21 && b2 == 0x41 && b3 == 0x4d {
			return "audio/amr", "amr"
		}
		if len(buf) >= 12 && b0 == 0x52 && b1 == 0x49 && b2 == 0x46 && b3 == 0x46 &&
			buf[8] == 0x57 && buf[9] == 0x41 && buf[10] == 0x56 && buf[11] == 0x45 {
			return "audio/wav", "wav"
		}
		if b0 == 0x1a && b1 == 0x45 && b2 == 0xdf && b3 == 0xa3 {
			if strings.HasPrefix(base, "audio/") || extLower == "weba" || strings.Contains(strings.ToLower(fileName), "voice") {
				return "audio/webm", "webm"
			}
			return "video/webm", "webm"
		}
		if b0 == 0xff && (b1&0xf6) == 0xf0 {
			return "audio/aac", "aac"
		}
	}

	if len(buf) >= 12 && buf[4] == 0x66 && buf[5] == 0x74 && buf[6] == 0x79 && buf[7] == 0x70 {
		brand := strings.ToLower(string(buf[8:12]))
		switch brand {
		case "heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1":
			return "image/heic", "heic"
		case "avif", "avis":
			return "image/avif", "avif"
		case "m4a ", "m4b ":
			return "audio/mp4", "m4a"
		case "qt  ":
			return "video/mp4", "mov"
		}
		if extLower == "heic" || strings.HasPrefix(base, "image/heic") || extLower == "heif" || strings.HasPrefix(base, "image/heif") {
			return "image/heic", "heic"
		}
		if extLower == "avif" || strings.HasPrefix(base, "image/avif") {
			return "image/avif", "avif"
		}
		if extLower == "m4a" || strings.HasPrefix(base, "audio/") {
			return "audio/mp4", "m4a"
		}
		if extLower == "mov" {
			return "video/mp4", "mov"
		}
		return "video/mp4", "mp4"
	}

	switch base {
	case "audio/opus":
		return "audio/ogg", "ogg"
	case "audio/mp3", "audio/x-mpeg":
		return "audio/mpeg", "mp3"
	case "audio/x-m4a", "audio/m4a":
		return "audio/mp4", "m4a"
	case "audio/x-aac":
		return "audio/aac", "aac"
	case "audio/wave", "audio/x-wav":
		return "audio/wav", "wav"
	}

	ext := extLower
	if ext == "" {
		if parts := strings.SplitN(base, "/", 2); len(parts) == 2 && parts[1] != "" {
			ext = parts[1]
		} else {
			ext = "bin"
		}
	}
	return base, ext
}

func classifyUploadMediaType(mimeType, fileName string) string {
	mime := strings.ToLower(strings.TrimSpace(mimeType))
	ext := strings.ToLower(filepath.Ext(fileName))
	if strings.HasPrefix(mime, "image/") {
		return "IMAGE"
	}
	switch ext {
	case ".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".svg":
		return "IMAGE"
	}
	if strings.HasPrefix(mime, "video/") {
		return "VIDEO"
	}
	switch ext {
	case ".mp4", ".mov", ".webm", ".m4v", ".avi", ".mkv":
		return "VIDEO"
	}
	if strings.HasPrefix(mime, "audio/") {
		return "AUDIO"
	}
	switch ext {
	case ".mp3", ".ogg", ".opus", ".wav", ".m4a", ".aac":
		return "AUDIO"
	}
	return "DOCUMENT"
}

func normalizeWhatsAppMimeGo(mimeType, fileName string) string {
	base := strings.ToLower(strings.TrimSpace(strings.SplitN(mimeType, ";", 2)[0]))
	ext := strings.ToLower(filepath.Ext(strings.TrimSpace(fileName)))
	switch base {
	case "", "application/octet-stream":
		if mapped, ok := uploadExtMimeMap[ext]; ok {
			base = mapped
		} else {
			base = "application/octet-stream"
		}
	case "audio/opus", "audio/x-ogg", "application/ogg":
		base = "audio/ogg"
	case "audio/mp3", "audio/x-mpeg", "audio/x-mp3":
		base = "audio/mpeg"
	case "audio/x-wav", "audio/wave":
		base = "audio/wav"
	case "audio/x-m4a", "audio/m4a":
		base = "audio/mp4"
	case "audio/x-aac":
		base = "audio/aac"
	case "image/jpg":
		base = "image/jpeg"
	}
	return base
}

func isTranscodableAudioMimeGo(normMime, fileName string) bool {
	ext := strings.ToLower(filepath.Ext(strings.TrimSpace(fileName)))
	switch normMime {
	case "audio/webm", "audio/wav", "audio/mp4", "video/webm":
		if normMime == "video/webm" && !strings.HasPrefix(strings.ToLower(filepath.Base(fileName)), "voice") && ext != ".weba" {
			return false
		}
		return true
	}
	return ext == ".weba" || ext == ".wav" || ext == ".m4a"
}

func tryTranscodeAudioToOggGo(ctx context.Context, srcPath string) (string, bool) {
	if _, err := exec.LookPath("ffmpeg"); err != nil {
		return "", false
	}
	tmpOut, err := os.CreateTemp("", "ccwa-audio-*.ogg")
	if err != nil {
		return "", false
	}
	outPath := tmpOut.Name()
	_ = tmpOut.Close()

	runCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	cmd := exec.CommandContext(runCtx, "ffmpeg", "-y", "-i", srcPath, "-vn", "-c:a", "libopus", "-b:a", "32k", "-ar", "48000", "-ac", "1", "-f", "ogg", outPath)
	if err := cmd.Run(); err != nil {
		_ = os.Remove(outPath)
		return "", false
	}
	st, err := os.Stat(outPath)
	if err != nil || st.Size() <= 0 {
		_ = os.Remove(outPath)
		return "", false
	}
	return outPath, true
}

func copyFileContents(srcPath, dstPath string) error {
	src, err := os.Open(srcPath)
	if err != nil {
		return err
	}
	defer src.Close()
	dst, err := os.OpenFile(dstPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	if _, err := io.CopyBuffer(dst, src, make([]byte, 256*1024)); err != nil {
		_ = dst.Close()
		_ = os.Remove(dstPath)
		return err
	}
	return dst.Close()
}

func ensureUploadFilenameForMime(uploadName, extHint, normMime string) string {
	name := strings.TrimSpace(uploadName)
	targetExt := strings.TrimPrefix(strings.ToLower(strings.TrimSpace(extHint)), ".")
	switch normMime {
	case "audio/ogg":
		targetExt = "ogg"
	case "audio/mpeg":
		targetExt = "mp3"
	case "image/jpeg":
		if targetExt == "" {
			targetExt = "jpg"
		}
	case "image/png":
		if targetExt == "" {
			targetExt = "png"
		}
	}
	if name == "" {
		return "attachment." + firstNonEmptyStr(targetExt, "bin")
	}
	curExt := strings.TrimPrefix(strings.ToLower(filepath.Ext(name)), ".")
	if normMime == "audio/ogg" && curExt != "ogg" {
		if curExt != "" {
			name = strings.TrimSuffix(name, filepath.Ext(name))
		}
		return name + ".ogg"
	}
	if targetExt != "" && curExt == "" {
		return name + "." + targetExt
	}
	return name
}

func uploadBinaryToMetaCloudFromFile(ctx context.Context, a *runtime.App, binPath, mimeType, fileName, extHint string) string {
	useSandbox := testing.Testing() ||
		os.Getenv("WHATSAPP_FORCE_SANDBOX") == "1" ||
		os.Getenv("WHATSAPP_FORCE_SANDBOX_FOR_TESTS") == "1" ||
		(a != nil && a.Cfg != nil && (a.Cfg.WhatsAppForceSandbox || a.Cfg.NodeEnv == "test"))
	fb := a.GetFacebookConfig(ctx)
	if useSandbox || fb.Mode != "LIVE_META_CLOUD" || fb.PhoneNumberID == "" || fb.SystemUserAccessToken == "" {
		b := make([]byte, 3)
		_, _ = rand.Read(b)
		return fmt.Sprintf("sim_media_%d_%s", time.Now().UnixMilli(), hex.EncodeToString(b))
	}

	normMime := normalizeWhatsAppMimeGo(mimeType, fileName)
	uploadPath := binPath
	uploadExt := extHint
	if isTranscodableAudioMimeGo(normMime, fileName) {
		if oggPath, ok := tryTranscodeAudioToOggGo(ctx, binPath); ok {
			defer os.Remove(oggPath)
			uploadPath = oggPath
			normMime = "audio/ogg"
			uploadExt = "ogg"
		}
	}
	uploadName := ensureUploadFilenameForMime(fileName, uploadExt, normMime)

	pr, pw := io.Pipe()
	mw := multipart.NewWriter(pw)
	go func() {
		defer pw.Close()
		defer mw.Close()
		if err := mw.WriteField("messaging_product", "whatsapp"); err != nil {
			_ = pw.CloseWithError(err)
			return
		}
		if err := mw.WriteField("type", normMime); err != nil {
			_ = pw.CloseWithError(err)
			return
		}
		h := make(textproto.MIMEHeader)
		h.Set("Content-Disposition", fmt.Sprintf(`form-data; name="file"; filename="%s"`, strings.ReplaceAll(uploadName, `"`, "")))
		h.Set("Content-Type", normMime)
		part, err := mw.CreatePart(h)
		if err != nil {
			_ = pw.CloseWithError(err)
			return
		}
		f, err := os.Open(uploadPath)
		if err != nil {
			_ = pw.CloseWithError(err)
			return
		}
		_, copyErr := io.CopyBuffer(part, f, make([]byte, 256*1024))
		_ = f.Close()
		if copyErr != nil {
			_ = pw.CloseWithError(copyErr)
			return
		}
	}()

	reqCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()

	endpoint := "https://graph.facebook.com/v21.0/" + urlPathEscapeSafe(fb.PhoneNumberID) + "/media"
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, endpoint, pr)
	if err != nil {
		_ = pr.Close()
		return ""
	}
	req.Header.Set("Authorization", "Bearer "+fb.SystemUserAccessToken)
	req.Header.Set("Content-Type", mw.FormDataContentType())

	resp, err := sharedHTTPClient(30 * time.Second).Do(req)
	if err != nil {
		return ""
	}
	defer resp.Body.Close()

	var resJSON struct {
		ID string `json:"id"`
	}
	_ = json.NewDecoder(resp.Body).Decode(&resJSON)
	if resp.StatusCode >= 200 && resp.StatusCode < 300 && strings.TrimSpace(resJSON.ID) != "" {
		return strings.TrimSpace(resJSON.ID)
	}
	return ""
}

func extractLocalMediaIDFromURLOrID(mediaID, mediaURL string) string {
	id := strings.TrimSpace(mediaID)
	if id != "" && !strings.HasPrefix(id, "sim_") {
		return id
	}
	u := strings.TrimSpace(mediaURL)
	if idx := strings.Index(u, "/api/media/"); idx >= 0 {
		rest := u[idx+len("/api/media/"):]
		if qIdx := strings.IndexAny(rest, "?#"); qIdx >= 0 {
			rest = rest[:qIdx]
		}
		rest = strings.TrimSpace(rest)
		if rest != "" && !strings.Contains(rest, "/") && !strings.Contains(rest, "..") {
			return rest
		}
	}
	return id
}

func isPublicHTTPSMediaURLGo(raw string) bool {
	low := strings.ToLower(strings.TrimSpace(raw))
	return (strings.HasPrefix(low, "https://") || strings.HasPrefix(low, "http://")) &&
		!strings.Contains(low, "localhost") && !strings.Contains(low, "127.0.0.1")
}

func isMetaNumericMediaID(s string) bool {
	if s == "" {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

// ensureMetaWaMediaIDForLocalPG ensures a valid Meta Graph media ID exists when sending a local
// vault file in LIVE_META_CLOUD mode by uploading the stored local file if waMediaID is absent or synthetic.
func ensureMetaWaMediaIDForLocalPG(ctx context.Context, a *runtime.App, waMediaID, mediaID, mediaURL, mimeType, fileName string) (resolvedWaID string, canSendInLive bool) {
	wa := strings.TrimSpace(waMediaID)
	if testing.Testing() ||
		os.Getenv("WHATSAPP_FORCE_SANDBOX") == "1" ||
		os.Getenv("WHATSAPP_FORCE_SANDBOX_FOR_TESTS") == "1" ||
		(a != nil && a.Cfg != nil && (a.Cfg.WhatsAppForceSandbox || a.Cfg.NodeEnv == "test")) {
		return wa, true
	}
	if isMetaNumericMediaID(wa) {
		return wa, true
	}
	if a == nil {
		return wa, isPublicHTTPSMediaURLGo(mediaURL)
	}
	fb := a.GetFacebookConfig(ctx)
	if fb.Mode != "LIVE_META_CLOUD" || strings.TrimSpace(fb.PhoneNumberID) == "" || strings.TrimSpace(fb.SystemUserAccessToken) == "" {
		return wa, true
	}
	if isPublicHTTPSMediaURLGo(mediaURL) {
		return wa, true
	}
	localID := extractLocalMediaIDFromURLOrID(mediaID, mediaURL)
	if a.Cfg == nil || a.Cfg.UploadsDir == "" || localID == "" {
		return "", false
	}
	metaPath := filepath.Join(a.Cfg.UploadsDir, localID+".json")
	rawMeta, err := os.ReadFile(metaPath)
	if err != nil {
		return "", false
	}
	var meta localMediaMeta
	if json.Unmarshal(rawMeta, &meta) != nil || strings.TrimSpace(meta.StoredFileName) == "" {
		return "", false
	}
	cleanStored := filepath.Base(strings.TrimSpace(meta.StoredFileName))
	if cleanStored == "" || cleanStored == "." || cleanStored == ".." {
		return "", false
	}
	binPath := filepath.Join(a.Cfg.UploadsDir, cleanStored)
	st, err := os.Stat(binPath)
	if err != nil || st.IsDir() {
		return "", false
	}
	useMime := normalizeWhatsAppMimeGo(firstNonEmptyStr(strings.TrimSpace(mimeType), strings.TrimSpace(meta.MimeType), "application/octet-stream"), firstNonEmptyStr(fileName, meta.FileName))
	useName := firstNonEmptyStr(strings.TrimSpace(fileName), strings.TrimSpace(meta.FileName), "attachment")
	extHint := strings.TrimPrefix(filepath.Ext(useName), ".")
	uploadedID := uploadBinaryToMetaCloudFromFile(ctx, a, binPath, useMime, useName, extHint)
	if uploadedID == "" {
		return "", false
	}
	return uploadedID, true
}

func urlPathEscapeSafe(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		if (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_' {
			b.WriteByte(c)
		}
	}
	return b.String()
}

func HandleMediaUploadPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, ok := requirePermission(a, w, r, "inbox:reply")
	if !ok {
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, maxMediaUploadBytes+1024*1024)
	mr, err := r.MultipartReader()
	if err != nil {
		if strings.Contains(strings.ToLower(err.Error()), "too large") {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "File exceeds the 64 MB WhatsApp limit."})
			return
		}
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "No file uploaded."})
		return
	}

	var filePart *multipart.Part
	for {
		p, nextErr := mr.NextPart()
		if errors.Is(nextErr, io.EOF) {
			break
		}
		if nextErr != nil {
			if strings.Contains(strings.ToLower(nextErr.Error()), "too large") {
				runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "File exceeds the 64 MB WhatsApp limit."})
				return
			}
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "No file uploaded."})
			return
		}
		if p.FormName() == "file" {
			filePart = p
			break
		}
		_ = p.Close()
	}
	if filePart == nil {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "No file uploaded."})
		return
	}
	defer filePart.Close()

	rawName := "attachment"
	if n := strings.TrimSpace(filePart.FileName()); n != "" {
		rawName = n
	}
	partMime := filePart.Header.Get("Content-Type")

	safeName := strings.TrimSpace(reSafeUploadFileChars.ReplaceAllString(rawName, "_"))
	if len(safeName) > 140 {
		safeName = safeName[:140]
	}
	if safeName == "" {
		safeName = "attachment"
	}

	rnd := make([]byte, 5)
	_, _ = rand.Read(rnd)
	mediaID := fmt.Sprintf("local_%d_%s", time.Now().UnixMilli(), hex.EncodeToString(rnd))
	storedFileName := mediaID + "_" + safeName

	uploadsDir := "."
	if a != nil && a.Cfg != nil && a.Cfg.UploadsDir != "" {
		uploadsDir = a.Cfg.UploadsDir
	}
	if err := os.MkdirAll(uploadsDir, 0o755); err != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to upload file."})
		return
	}

	binPath := filepath.Join(uploadsDir, storedFileName)
	metaPath := filepath.Join(uploadsDir, mediaID+".json")

	dstFile, err := os.OpenFile(binPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to upload file."})
		return
	}

	// Stream straight to disk using a 256 KB buffered writer while capturing only the first 512 bytes for MIME sniffing.
	bw := bufio.NewWriterSize(dstFile, 256*1024)
	scratch := make([]byte, 256*1024)
	headBuf := make([]byte, 0, 512)
	var writtenBytes int64
	var copyErr error
	for {
		n, readErr := filePart.Read(scratch)
		if n > 0 {
			writtenBytes += int64(n)
			if writtenBytes > maxMediaUploadBytes {
				copyErr = errors.New("file_too_large")
				break
			}
			if len(headBuf) < 512 {
				need := 512 - len(headBuf)
				if need > n {
					need = n
				}
				headBuf = append(headBuf, scratch[:need]...)
			}
			if _, wErr := bw.Write(scratch[:n]); wErr != nil {
				copyErr = wErr
				break
			}
		}
		if readErr != nil {
			if !errors.Is(readErr, io.EOF) {
				copyErr = readErr
			}
			break
		}
	}
	if copyErr == nil {
		if fErr := bw.Flush(); fErr != nil {
			copyErr = fErr
		} else {
			_, _ = io.Copy(io.Discard, io.LimitReader(r.Body, 64*1024))
		}
	}
	_ = dstFile.Close()

	if copyErr != nil {
		_ = os.Remove(binPath)
		if copyErr.Error() == "file_too_large" || strings.Contains(strings.ToLower(copyErr.Error()), "too large") {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "File exceeds the 64 MB WhatsApp limit."})
			return
		}
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to upload file."})
		return
	}

	rawMime := normalizeWhatsAppMimeGo(inferUploadMimeType(partMime, rawName), rawName)
	detMime, detExt := detectCanonicalUploadMimeAndExt(rawMime, rawName, headBuf)
	mimeType := rawMime
	if detMime != "" && detMime != "application/octet-stream" {
		mimeType = normalizeWhatsAppMimeGo(detMime, rawName)
	}
	mediaType := classifyUploadMediaType(mimeType, rawName)

	// Persist transcoded .ogg audio locally too when ffmpeg succeeds so in-app playback matches WhatsApp delivery.
	if isTranscodableAudioMimeGo(mimeType, rawName) {
		if oggPath, transOk := tryTranscodeAudioToOggGo(ctx, binPath); transOk {
			oggName := ensureUploadFilenameForMime(rawName, "ogg", "audio/ogg")
			oggStored := mediaID + "_" + strings.TrimSpace(reSafeUploadFileChars.ReplaceAllString(oggName, "_"))
			oggDest := filepath.Join(uploadsDir, oggStored)
			if copyErr := copyFileContents(oggPath, oggDest); copyErr == nil {
				if st, stErr := os.Stat(oggDest); stErr == nil && st.Size() > 0 {
					_ = os.Remove(binPath)
					binPath = oggDest
					storedFileName = oggStored
					rawName = oggName
					mimeType = "audio/ogg"
					detExt = "ogg"
					mediaType = "AUDIO"
					writtenBytes = st.Size()
				}
			}
			_ = os.Remove(oggPath)
		}
	}

	waMediaID := uploadBinaryToMetaCloudFromFile(ctx, a, binPath, mimeType, rawName, detExt)

	var waMediaPtr *string
	if waMediaID != "" {
		waMediaPtr = &waMediaID
	}
	metaRecord := map[string]any{
		"id":             mediaID,
		"waMediaId":      waMediaPtr,
		"fileName":       rawName,
		"storedFileName": storedFileName,
		"mimeType":       mimeType,
		"mediaType":      mediaType,
		"sizeBytes":      writtenBytes,
		"uploadedBy":     user.Name,
		"createdAt":      time.Now().UTC().Format(time.RFC3339Nano),
	}
	if metaBytes, err := json.MarshalIndent(metaRecord, "", "  "); err == nil {
		_ = os.WriteFile(metaPath, metaBytes, 0o644)
	}

	attachment := map[string]any{
		"mediaId":   mediaID,
		"mediaType": mediaType,
		"url":       "/api/media/" + mediaID,
		"fileName":  rawName,
		"mimeType":  mimeType,
		"sizeBytes": writtenBytes,
	}
	if waMediaID != "" {
		attachment["waMediaId"] = waMediaID
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":         true,
		"attachment": attachment,
	})
}
