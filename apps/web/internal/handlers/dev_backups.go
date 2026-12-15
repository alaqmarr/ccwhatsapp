package handlers

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto"
	"crypto/hmac"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"ccwhatsapp-web/internal/runtime"
)

type dbSchemaMeta struct {
	Domain      string
	FileName    string
	Description string
}

var pgSchemaRegistry = []dbSchemaMeta{
	{Domain: "core_auth", FileName: "postgres://core_auth", Description: "Staff Accounts, Sessions & Setup"},
	{Domain: "conversations", FileName: "postgres://conversations", Description: "WhatsApp Chats, Messages, Tasks & Teams"},
	{Domain: "contacts", FileName: "postgres://contacts", Description: "Unified Contacts Directory & Import Lists"},
	{Domain: "crm_orders", FileName: "postgres://crm_orders", Description: "CRM Customers, Orders, Quotations & Trackings"},
	{Domain: "marketing", FileName: "postgres://marketing", Description: "Templates, Broadcasts, Lists & UTM Analytics"},
	{Domain: "billing_ops", FileName: "postgres://billing_ops", Description: "Dual Pricing Ledger, AI Trace Logs & Backups"},
	{Domain: "queue_jobs", FileName: "postgres://queue_jobs", Description: "Background Workers, Queues & Heartbeats"},
}

func resolveBackupDirGo(a *runtime.App) string {
	if envDir := strings.TrimSpace(os.Getenv("BACKUP_DATA_DIR")); envDir != "" {
		return envDir
	}
	root := "."
	if a != nil && a.Cfg != nil && strings.TrimSpace(a.Cfg.RepoRoot) != "" {
		root = a.Cfg.RepoRoot
	}
	if a != nil && a.Cfg != nil && strings.TrimSpace(a.Cfg.DataDir) != "" && strings.Contains(strings.ToLower(a.Cfg.DatabaseURL), "127.0.0.1") {
		return filepath.Join(a.Cfg.DataDir, "backups")
	}
	return filepath.Join(root, "backups")
}

var (
	devDiagCacheMu    sync.Mutex
	devDiagCacheData  []map[string]any
	devDiagCacheUntil time.Time
)

func invalidateDevDiagCacheGo() {
	devDiagCacheMu.Lock()
	devDiagCacheData = nil
	devDiagCacheUntil = time.Time{}
	devDiagCacheMu.Unlock()
}

func loadMultiDatabaseDiagnosticsPG(ctx context.Context, a *runtime.App) []map[string]any {
	out := make([]map[string]any, len(pgSchemaRegistry))
	if a == nil || a.Pool == nil {
		return out[:0]
	}

	devDiagCacheMu.Lock()
	if len(devDiagCacheData) > 0 && time.Now().Before(devDiagCacheUntil) {
		cached := make([]map[string]any, len(devDiagCacheData))
		copy(cached, devDiagCacheData)
		devDiagCacheMu.Unlock()
		return cached
	}
	devDiagCacheMu.Unlock()

	schemas := make([]string, 0, len(pgSchemaRegistry))
	for _, s := range pgSchemaRegistry {
		schemas = append(schemas, s.Domain)
	}

	type statsRow struct {
		tablesCount int64
		totalRows   int64
		sizeBytes   int64
	}
	bySchema := map[string]statsRow{}

	rows, err := a.Pool.Query(ctx, `
		SELECT schemaname,
		       COUNT(*)::bigint AS tbl_cnt,
		       COALESCE(SUM(GREATEST(n_live_tup, 0)), 0)::bigint AS live_rows,
		       COALESCE(SUM(pg_total_relation_size(relid)), 0)::bigint AS total_bytes
		FROM pg_stat_user_tables
		WHERE schemaname = ANY($1)
		GROUP BY schemaname
	`, schemas)
	if err == nil {
		for rows.Next() {
			var sch string
			var sr statsRow
			if rows.Scan(&sch, &sr.tablesCount, &sr.totalRows, &sr.sizeBytes) == nil && sch != "" {
				bySchema[sch] = sr
			}
		}
		rows.Close()
	}

	for idx, s := range pgSchemaRegistry {
		sr := bySchema[s.Domain]
		out[idx] = map[string]any{
			"domain":      s.Domain,
			"fileName":    s.FileName,
			"description": s.Description,
			"sizeBytes":   sr.sizeBytes,
			"tablesCount": sr.tablesCount,
			"totalRows":   sr.totalRows,
		}
	}

	devDiagCacheMu.Lock()
	devDiagCacheData = make([]map[string]any, len(out))
	copy(devDiagCacheData, out)
	devDiagCacheUntil = time.Now().Add(15 * time.Second)
	devDiagCacheMu.Unlock()
	return out
}

type backupScheduleExt struct {
	IntervalHours  int  `json:"intervalHours"`
	UploadOnUpdate bool `json:"uploadOnUpdate"`
}

func loadBackupScheduleExtPG(ctx context.Context, a *runtime.App) backupScheduleExt {
	ext := backupScheduleExt{
		IntervalHours:  24,
		UploadOnUpdate: true,
	}
	if a == nil || a.Pool == nil {
		return ext
	}
	var raw string
	err := a.Pool.QueryRow(ctx, `SELECT COALESCE(value_json, '') FROM core_auth.setup_state WHERE key = 'backup_schedule_ext' LIMIT 1`).Scan(&raw)
	if err != nil || strings.TrimSpace(raw) == "" {
		return ext
	}
	var parsed map[string]any
	if json.Unmarshal([]byte(raw), &parsed) == nil && parsed != nil {
		if iv, ok := anyToFloat64(parsed["intervalHours"]); ok {
			switch int(iv) {
			case 0, 6, 12, 24, 168:
				ext.IntervalHours = int(iv)
			}
		}
		if b, ok := parsed["uploadOnUpdate"].(bool); ok {
			ext.UploadOnUpdate = b
		}
	}
	return ext
}

func saveBackupScheduleExtPG(ctx context.Context, a *runtime.App, ext backupScheduleExt) {
	if a == nil || a.Pool == nil {
		return
	}
	encoded, err := json.Marshal(ext)
	if err != nil {
		return
	}
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)
	_, _ = a.Pool.Exec(ctx, `
		INSERT INTO core_auth.setup_state (key, value_json, updated_at)
		VALUES ('backup_schedule_ext', $1, $2)
		ON CONFLICT (key) DO UPDATE SET
			value_json = EXCLUDED.value_json,
			updated_at = EXCLUDED.updated_at
	`, string(encoded), nowISO)
}

func resolveBackupRelativeFileGo(backupRoot, rawRel string) (absTarget string, cleanRel string, errMsg string) {
	trimmed := strings.TrimSpace(rawRel)
	if trimmed == "" {
		return "", "", "Backup file path is required."
	}
	if strings.ContainsRune(trimmed, 0) || strings.HasPrefix(trimmed, "/") || strings.HasPrefix(trimmed, `\`) || filepath.IsAbs(trimmed) {
		return "", "", "Invalid backup file path."
	}
	absRoot, err := filepath.Abs(backupRoot)
	if err != nil {
		return "", "", "Could not resolve backup directory."
	}
	joined := filepath.Join(absRoot, filepath.FromSlash(trimmed))
	absT, err := filepath.Abs(joined)
	if err != nil {
		return "", "", "Invalid backup file path."
	}
	rel, err := filepath.Rel(absRoot, absT)
	if err != nil || rel == "." || rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
		return "", "", "Backup path escapes backup directory."
	}
	st, err := os.Stat(absT)
	if err != nil || st.IsDir() {
		return "", "", "Backup file not found on server."
	}
	lowName := strings.ToLower(st.Name())
	if !strings.HasSuffix(lowName, ".dump") && !strings.HasSuffix(lowName, ".sql") && !strings.HasSuffix(lowName, ".sql.gz") && !strings.HasSuffix(lowName, ".json.gz") {
		return "", "", "Unsupported backup file extension."
	}
	return absT, filepath.ToSlash(rel), ""
}

func listLocalBackupsGo(a *runtime.App, backupLogs []map[string]any) []map[string]any {
	backupRoot := resolveBackupDirGo(a)
	absRoot, err := filepath.Abs(backupRoot)
	if err != nil {
		return []map[string]any{}
	}

	logByFolder := map[string]map[string]any{}
	logByFile := map[string]map[string]any{}
	for _, bl := range backupLogs {
		folder := filepath.Clean(strings.TrimSpace(anyToStr(bl["localFolderPath"])))
		if folder != "" && folder != "." {
			logByFolder[strings.ToLower(folder)] = bl
			logByFolder[strings.ToLower(filepath.Base(folder))] = bl
			logByFile[strings.ToLower(filepath.Base(folder))] = bl
		}
	}

	out := make([]map[string]any, 0)
	addFile := func(absFile string, info os.FileInfo, folderName string) {
		name := info.Name()
		low := strings.ToLower(name)
		if !strings.HasSuffix(low, ".dump") && !strings.HasSuffix(low, ".sql") && !strings.HasSuffix(low, ".sql.gz") && !strings.HasSuffix(low, ".json.gz") {
			return
		}
		rel, err := filepath.Rel(absRoot, absFile)
		if err != nil {
			return
		}
		relSlash := filepath.ToSlash(rel)

		format := "SQL"
		if strings.HasSuffix(low, ".dump") {
			format = "PG_CUSTOM_DUMP"
		} else if strings.HasSuffix(low, ".json.gz") {
			format = "DIAGNOSTIC_JSON_GZ"
		}

		triggerSource := "MANUAL_OR_CLI"
		if strings.HasPrefix(low, "pre-update-pg-") {
			triggerSource = "PRE_UPDATE_AUTO"
		} else if strings.HasPrefix(low, "pre-restore-pg-") {
			triggerSource = "PRE_RESTORE_SAFETY"
		}

		var gdID, gdLink *string
		var matched map[string]any
		if m, ok := logByFile[strings.ToLower(name)]; ok {
			matched = m
		} else if folderName != "" {
			if m, ok := logByFolder[strings.ToLower(folderName)]; ok {
				matched = m
			}
		} else if m, ok := logByFolder[strings.ToLower(filepath.Clean(absFile))]; ok {
			matched = m
		}
		if matched != nil {
			if src := strings.TrimSpace(anyToStr(matched["triggerSource"])); src != "" {
				triggerSource = src
			}
			if idPtr, ok := matched["googleDriveFileId"].(*string); ok && idPtr != nil && *idPtr != "" {
				gdID = idPtr
			}
			if lkPtr, ok := matched["googleDriveLink"].(*string); ok && lkPtr != nil && *lkPtr != "" {
				gdLink = lkPtr
			}
		}

		out = append(out, map[string]any{
			"relativePath":      relSlash,
			"fileName":          name,
			"folderName":        folderName,
			"sizeBytes":         info.Size(),
			"createdAt":         info.ModTime().UTC().Format(time.RFC3339Nano),
			"triggerSource":     triggerSource,
			"format":            format,
			"isRestorable":      format == "PG_CUSTOM_DUMP" && info.Size() > 0,
			"googleDriveFileId": gdID,
			"googleDriveLink":   gdLink,
		})
	}

	entries, err := os.ReadDir(absRoot)
	if err != nil {
		return out
	}
	for _, entry := range entries {
		full := filepath.Join(absRoot, entry.Name())
		if !entry.IsDir() {
			if info, iErr := entry.Info(); iErr == nil {
				addFile(full, info, "")
			}
			continue
		}
		if strings.HasPrefix(entry.Name(), "snapshot_") {
			subEntries, sErr := os.ReadDir(full)
			if sErr == nil {
				for _, sub := range subEntries {
					if sub.IsDir() {
						continue
					}
					if info, iErr := sub.Info(); iErr == nil {
						addFile(filepath.Join(full, sub.Name()), info, entry.Name())
					}
				}
			}
		}
	}

	sort.Slice(out, func(i, j int) bool {
		return anyToStr(out[i]["createdAt"]) > anyToStr(out[j]["createdAt"])
	})
	if len(out) > 100 {
		out = out[:100]
	}
	return out
}

func runPgDumpFileGo(ctx context.Context, pgURL string, outPath string) (sizeBytes int64, errText string) {
	cmdCtx, cancel := context.WithTimeout(ctx, 3*time.Minute)
	defer cancel()
	var cmd *exec.Cmd
	if parsedPG, err := url.Parse(pgURL); err == nil && parsedPG != nil {
		pgHost := parsedPG.Hostname()
		if pgHost == "" {
			pgHost = "127.0.0.1"
		}
		pgPort := parsedPG.Port()
		if pgPort == "" {
			pgPort = "5432"
		}
		pgUser := "postgres"
		if parsedPG.User != nil {
			if u := parsedPG.User.Username(); u != "" {
				pgUser = u
			}
		}
		pgDB := strings.TrimPrefix(parsedPG.Path, "/")
		if pgDB == "" {
			pgDB = "postgres"
		}
		cmd = exec.CommandContext(cmdCtx, "pg_dump", "-Fc", "-h", pgHost, "-p", pgPort, "-U", pgUser, "-d", pgDB, "-f", outPath)
		cmdEnv := os.Environ()
		if parsedPG.User != nil {
			if pw, ok := parsedPG.User.Password(); ok && pw != "" {
				cmdEnv = append(cmdEnv, "PGPASSWORD="+pw)
			}
		}
		if sslMode := parsedPG.Query().Get("sslmode"); sslMode != "" {
			cmdEnv = append(cmdEnv, "PGSSLMODE="+sslMode)
		}
		cmd.Env = cmdEnv
	} else {
		cmd = exec.CommandContext(cmdCtx, "pg_dump", "-Fc", "-d", pgURL, "-f", outPath)
	}
	var pgStderr bytes.Buffer
	cmd.Stderr = &pgStderr
	runErr := cmd.Run()
	if runErr == nil {
		if st, err := os.Stat(outPath); err == nil && st.Size() > 0 {
			return st.Size(), ""
		}
	}
	errSummary := strings.TrimSpace(pgStderr.String())
	if errSummary == "" && runErr != nil {
		errSummary = runErr.Error()
	}
	if len(errSummary) > 220 {
		errSummary = errSummary[:220]
	}
	return 0, firstNonEmptyStr(errSummary, "pg_dump produced an empty archive")
}

func runPgRestoreFileGo(ctx context.Context, pgURL string, dumpPath string) (warningsText string, errText string) {
	cmdCtx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	var cmd *exec.Cmd
	if parsedPG, err := url.Parse(pgURL); err == nil && parsedPG != nil {
		pgHost := parsedPG.Hostname()
		if pgHost == "" {
			pgHost = "127.0.0.1"
		}
		pgPort := parsedPG.Port()
		if pgPort == "" {
			pgPort = "5432"
		}
		pgUser := "postgres"
		if parsedPG.User != nil {
			if u := parsedPG.User.Username(); u != "" {
				pgUser = u
			}
		}
		pgDB := strings.TrimPrefix(parsedPG.Path, "/")
		if pgDB == "" {
			pgDB = "postgres"
		}
		cmd = exec.CommandContext(cmdCtx, "pg_restore", "--clean", "--if-exists", "--no-owner", "--no-privileges", "-h", pgHost, "-p", pgPort, "-U", pgUser, "-d", pgDB, dumpPath)
		cmdEnv := os.Environ()
		if parsedPG.User != nil {
			if pw, ok := parsedPG.User.Password(); ok && pw != "" {
				cmdEnv = append(cmdEnv, "PGPASSWORD="+pw)
			}
		}
		if sslMode := parsedPG.Query().Get("sslmode"); sslMode != "" {
			cmdEnv = append(cmdEnv, "PGSSLMODE="+sslMode)
		}
		cmd.Env = cmdEnv
	} else {
		cmd = exec.CommandContext(cmdCtx, "pg_restore", "--clean", "--if-exists", "--no-owner", "--no-privileges", "-d", pgURL, dumpPath)
	}
	var pgStderr bytes.Buffer
	cmd.Stderr = &pgStderr
	runErr := cmd.Run()
	stderrStr := strings.TrimSpace(pgStderr.String())
	if runErr == nil {
		if len(stderrStr) > 220 {
			stderrStr = stderrStr[:220]
		}
		return stderrStr, ""
	}
	// pg_restore often exits 1 only for ignored benign warnings unless FATAL/could not errors occurred.
	lowErr := strings.ToLower(stderrStr)
	if !strings.Contains(lowErr, "fatal:") &&
		!strings.Contains(lowErr, "could not connect") &&
		!strings.Contains(lowErr, "no matching tables") &&
		!strings.Contains(lowErr, "not a valid") &&
		!strings.Contains(lowErr, "input file does not appear") &&
		stderrStr != "" &&
		strings.Contains(lowErr, "errors ignored on restore") {
		if len(stderrStr) > 220 {
			stderrStr = stderrStr[:220]
		}
		return stderrStr, ""
	}
	msg := firstNonEmptyStr(stderrStr, runErr.Error())
	if len(msg) > 260 {
		msg = msg[:260]
	}
	return "", msg
}

func uploadFileToGoogleDriveGo(ctx context.Context, tok, folderID, archivePath, archiveName, archiveMimeType string) (fileID string, webLink string, httpCode int, errMsg string) {
	if strings.TrimSpace(tok) == "" || strings.TrimSpace(archivePath) == "" {
		return "", "", 0, "Google Drive access token is unavailable."
	}
	metaObj := map[string]any{
		"name":     archiveName,
		"mimeType": archiveMimeType,
	}
	if strings.TrimSpace(folderID) != "" {
		metaObj["parents"] = []string{strings.TrimSpace(folderID)}
	}
	metaBytes, _ := json.Marshal(metaObj)

	pr, pw := io.Pipe()
	mw := multipart.NewWriter(pw)
	boundary := mw.Boundary()
	go func() {
		metaHdr := make(textproto.MIMEHeader)
		metaHdr.Set("Content-Type", "application/json; charset=UTF-8")
		if part, err := mw.CreatePart(metaHdr); err == nil {
			_, _ = part.Write(metaBytes)
		} else {
			_ = pw.CloseWithError(err)
			return
		}
		binHdr := make(textproto.MIMEHeader)
		binHdr.Set("Content-Type", archiveMimeType)
		if part, err := mw.CreatePart(binHdr); err == nil {
			if f, err := os.Open(archivePath); err == nil {
				_, copyErr := io.Copy(part, f)
				_ = f.Close()
				if copyErr != nil {
					_ = pw.CloseWithError(copyErr)
					return
				}
			} else {
				_ = pw.CloseWithError(err)
				return
			}
		} else {
			_ = pw.CloseWithError(err)
			return
		}
		_ = pw.CloseWithError(mw.Close())
	}()

	reqCtx, cancel := context.WithTimeout(ctx, 180*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink", pr)
	if err != nil {
		_ = pr.Close()
		return "", "", 0, "Could not prepare Google Drive upload request."
	}
	req.Header.Set("Authorization", "Bearer "+tok)
	req.Header.Set("Content-Type", "multipart/related; boundary="+boundary)
	resp, err := sharedHTTPClient(180 * time.Second).Do(req)
	if err != nil {
		return "", "", 0, "Network error while uploading to Google Drive."
	}
	rb, _ := io.ReadAll(io.LimitReader(resp.Body, 256*1024))
	_ = resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", "", resp.StatusCode, fmt.Sprintf("Google Drive upload returned HTTP %d.", resp.StatusCode)
	}
	var upOut struct {
		ID          string `json:"id"`
		WebViewLink string `json:"webViewLink"`
	}
	if json.Unmarshal(rb, &upOut) != nil || upOut.ID == "" {
		return "", "", resp.StatusCode, "Google Drive returned an empty file ID."
	}
	return upOut.ID, upOut.WebViewLink, resp.StatusCode, ""
}

func loadQueueTelemetryPG(ctx context.Context, a *runtime.App) map[string]any {
	counts := map[string]int64{
		"PENDING":    0,
		"PROCESSING": 0,
		"COMPLETED":  0,
		"FAILED":     0,
	}
	recentJobs := make([]map[string]any, 0)
	workers := make([]map[string]any, 0)

	if a != nil && a.Pool != nil {
		grpRows, err := a.Pool.Query(ctx, `SELECT status, COUNT(*) FROM queue_jobs.jobs GROUP BY status`)
		if err == nil {
			for grpRows.Next() {
				var st string
				var cnt int64
				if grpRows.Scan(&st, &cnt) == nil {
					counts[st] = cnt
				}
			}
			grpRows.Close()
		}

		jobRows, err := a.Pool.Query(ctx, `
			SELECT id, queue_name, COALESCE(payload_json, '{}'), status, attempts, max_attempts,
			       run_after, error_text, processed_at, created_at
			FROM queue_jobs.jobs
			ORDER BY created_at DESC
			LIMIT 15
		`)
		if err == nil {
			for jobRows.Next() {
				var id, qn, pJSON, st, runAfter, createdAt string
				var attempts, maxAtt int64
				var errText, procAt *string
				if jobRows.Scan(&id, &qn, &pJSON, &st, &attempts, &maxAtt, &runAfter, &errText, &procAt, &createdAt) == nil {
					var payload map[string]any
					_ = json.Unmarshal([]byte(pJSON), &payload)
					if payload == nil {
						payload = map[string]any{}
					}
					recentJobs = append(recentJobs, map[string]any{
						"id":          id,
						"queueName":   qn,
						"payload":     payload,
						"status":      st,
						"attempts":    attempts,
						"maxAttempts": maxAtt,
						"runAfter":    runAfter,
						"errorText":   errText,
						"processedAt": procAt,
						"createdAt":   createdAt,
					})
				}
			}
			jobRows.Close()
		}

		wRows, err := a.Pool.Query(ctx, `
			SELECT worker_name, status, last_beat_at, processed_count, COALESCE(info_json, '{}')
			FROM queue_jobs.worker_heartbeats
			ORDER BY worker_name ASC
		`)
		if err == nil {
			for wRows.Next() {
				var wName, st, beat, infoJSON string
				var proc int64
				if wRows.Scan(&wName, &st, &beat, &proc, &infoJSON) == nil {
					var info map[string]any
					_ = json.Unmarshal([]byte(infoJSON), &info)
					if info == nil {
						info = map[string]any{}
					}
					workers = append(workers, map[string]any{
						"workerName":     wName,
						"status":         st,
						"lastBeatAt":     beat,
						"processedCount": proc,
						"info":           info,
					})
				}
			}
			wRows.Close()
		}
	}

	return map[string]any{
		"counts":     counts,
		"recentJobs": recentJobs,
		"workers":    workers,
	}
}

func HandleDevBackupsGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if _, ok := requireRole(a, w, r, "DEV role required for infrastructure & backup controls.", "DEV"); !ok {
		return
	}

	if dlRel := strings.TrimSpace(r.URL.Query().Get("download")); dlRel != "" {
		backupRoot := resolveBackupDirGo(a)
		absTarget, _, errMsg := resolveBackupRelativeFileGo(backupRoot, dlRel)
		if errMsg != "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": errMsg})
			return
		}
		f, err := os.Open(absTarget)
		if err != nil {
			runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Backup file unavailable."})
			return
		}
		defer func() { _ = f.Close() }()
		st, err := f.Stat()
		if err != nil {
			runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Backup file unavailable."})
			return
		}
		safeName := strings.ReplaceAll(filepath.Base(absTarget), `"`, "")
		w.Header().Set("Content-Type", "application/octet-stream")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="%s"`, safeName))
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Cache-Control", "no-store")
		http.ServeContent(w, r, safeName, st.ModTime(), f)
		return
	}

	databases := loadMultiDatabaseDiagnosticsPG(ctx, a)
	queue := loadQueueTelemetryPG(ctx, a)
	schedExt := loadBackupScheduleExtPG(ctx, a)
	envClientID := strings.TrimSpace(os.Getenv("GOOGLE_DRIVE_CLIENT_ID"))
	envClientSecret := strings.TrimSpace(os.Getenv("GOOGLE_DRIVE_CLIENT_SECRET"))

	cfgOut := map[string]any{
		"enabled":                   true,
		"midnightHourIst":           0,
		"midnightMinuteIst":         0,
		"timezone":                  "Asia/Kolkata",
		"googleDriveFolderId":       "",
		"googleServiceAccountEmail": "",
		"hasPrivateKey":             false,
		"hasOauthRefreshToken":      false,
		"googleClientId":            envClientID,
		"hasClientSecret":           envClientSecret != "",
		"retentionDays":             30,
		"includeMainWebsiteDb":      true,
		"intervalHours":             schedExt.IntervalHours,
		"uploadOnUpdate":            schedExt.UploadOnUpdate,
		"lastRunAt":                 nil,
		"lastRunStatus":             nil,
	}

	backupLogs := make([]map[string]any, 0)
	if a != nil && a.Pool != nil {
		var (
			enInt, hr, min, retDays, incMain int64
			tz, folderID, svcEmail, pKey     string
			refTok, clientID, clientSecret   string
			lastAt, lastStat                 *string
		)
		err := a.Pool.QueryRow(ctx, `
			SELECT COALESCE(enabled, 1), COALESCE(midnight_hour_ist, 0), COALESCE(midnight_minute_ist, 0),
			       COALESCE(timezone, 'Asia/Kolkata'), COALESCE(google_drive_folder_id, ''),
			       COALESCE(google_service_account_email, ''), COALESCE(google_private_key, ''),
			       COALESCE(google_oauth_refresh_token, ''), COALESCE(google_client_id, ''),
			       COALESCE(google_client_secret, ''), COALESCE(retention_days, 30), COALESCE(include_main_website_db, 1),
			       last_run_at, last_run_status
			FROM billing_ops.backup_settings
			WHERE id = 'default'
			LIMIT 1
		`).Scan(&enInt, &hr, &min, &tz, &folderID, &svcEmail, &pKey, &refTok, &clientID, &clientSecret, &retDays, &incMain, &lastAt, &lastStat)
		if err == nil {
			cfgOut["enabled"] = enInt == 1
			cfgOut["midnightHourIst"] = hr
			cfgOut["midnightMinuteIst"] = min
			cfgOut["timezone"] = tz
			cfgOut["googleDriveFolderId"] = folderID
			cfgOut["googleServiceAccountEmail"] = svcEmail
			cfgOut["hasPrivateKey"] = strings.TrimSpace(pKey) != ""
			cfgOut["hasOauthRefreshToken"] = strings.TrimSpace(refTok) != ""
			cfgOut["googleClientId"] = firstNonEmptyStr(clientID, envClientID)
			cfgOut["hasClientSecret"] = strings.TrimSpace(firstNonEmptyStr(clientSecret, envClientSecret)) != ""
			cfgOut["retentionDays"] = retDays
			cfgOut["includeMainWebsiteDb"] = incMain == 1
			cfgOut["lastRunAt"] = lastAt
			cfgOut["lastRunStatus"] = lastStat
		}

		lRows, err := a.Pool.Query(ctx, `
			SELECT id, started_at, completed_at, trigger_source, status, databases_count,
			       total_bytes, local_folder_path, google_drive_file_id, google_drive_link, details_message
			FROM billing_ops.backup_logs
			ORDER BY started_at DESC
			LIMIT 25
		`)
		if err == nil {
			for lRows.Next() {
				var id, sAt, cAt, src, st, folder, msg string
				var dbCnt, totBytes int64
				var gdID, gdLink *string
				if lRows.Scan(&id, &sAt, &cAt, &src, &st, &dbCnt, &totBytes, &folder, &gdID, &gdLink, &msg) == nil {
					backupLogs = append(backupLogs, map[string]any{
						"id":                id,
						"startedAt":         sAt,
						"completedAt":       cAt,
						"triggerSource":     src,
						"status":            st,
						"databasesCount":    dbCnt,
						"totalBytes":        totBytes,
						"localFolderPath":   folder,
						"googleDriveFileId": gdID,
						"googleDriveLink":   gdLink,
						"detailsMessage":    msg,
					})
				}
			}
			lRows.Close()
		}
	}

	localBackups := listLocalBackupsGo(a, backupLogs)

	sockCount := 0
	if a != nil && a.Hub != nil {
		sockCount = a.Hub.ConnectedCount()
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":               true,
		"databases":        databases,
		"queue":            queue,
		"socketsConnected": sockCount,
		"recentEvents":     []any{},
		"backupConfig":     cfgOut,
		"backupLogs":       backupLogs,
		"localBackups":     localBackups,
	})
}

func getGoogleDriveTokenGo(ctx context.Context, svcEmail, privKey, refreshTok, clientID, clientSecret string) string {
	effClientID := firstNonEmptyStr(clientID, strings.TrimSpace(os.Getenv("GOOGLE_DRIVE_CLIENT_ID")))
	effClientSec := firstNonEmptyStr(clientSecret, strings.TrimSpace(os.Getenv("GOOGLE_DRIVE_CLIENT_SECRET")))
	httpClient := sharedHTTPClient(15 * time.Second)
	if refreshTok != "" && effClientID != "" && effClientSec != "" {
		form := url.Values{
			"client_id":     {effClientID},
			"client_secret": {effClientSec},
			"refresh_token": {refreshTok},
			"grant_type":    {"refresh_token"},
		}
		if req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://oauth2.googleapis.com/token", strings.NewReader(form.Encode())); err == nil {
			req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
			if resp, err := httpClient.Do(req); err == nil {
				b, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
				_ = resp.Body.Close()
				var out struct {
					AccessToken string `json:"access_token"`
				}
				if resp.StatusCode >= 200 && resp.StatusCode < 300 && json.Unmarshal(b, &out) == nil && out.AccessToken != "" {
					return out.AccessToken
				}
			}
		}
	}

	if svcEmail != "" && privKey != "" {
		normKey := strings.ReplaceAll(privKey, `\n`, "\n")
		block, _ := pem.Decode([]byte(normKey))
		if block != nil {
			parsedKey, err := x509.ParsePKCS8PrivateKey(block.Bytes)
			if err != nil {
				if rk, err2 := x509.ParsePKCS1PrivateKey(block.Bytes); err2 == nil {
					parsedKey = rk
				}
			}
			if rsaKey, ok := parsedKey.(*rsa.PrivateKey); ok {
				nowSec := time.Now().Unix()
				hdrBytes, _ := json.Marshal(map[string]string{"alg": "RS256", "typ": "JWT"})
				claimBytes, _ := json.Marshal(map[string]any{
					"iss":   svcEmail,
					"scope": "https://www.googleapis.com/auth/drive.file",
					"aud":   "https://oauth2.googleapis.com/token",
					"exp":   nowSec + 3600,
					"iat":   nowSec,
				})
				signingInput := base64.RawURLEncoding.EncodeToString(hdrBytes) + "." + base64.RawURLEncoding.EncodeToString(claimBytes)
				digest := sha256.Sum256([]byte(signingInput))
				sig, err := rsa.SignPKCS1v15(rand.Reader, rsaKey, crypto.SHA256, digest[:])
				if err == nil {
					assertion := signingInput + "." + base64.RawURLEncoding.EncodeToString(sig)
					form := url.Values{
						"grant_type": {"urn:ietf:params:oauth:grant-type:jwt-bearer"},
						"assertion":  {assertion},
					}
					if req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://oauth2.googleapis.com/token", strings.NewReader(form.Encode())); err == nil {
						req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
						if resp, err := httpClient.Do(req); err == nil {
							b, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
							_ = resp.Body.Close()
							var out struct {
								AccessToken string `json:"access_token"`
							}
							if resp.StatusCode >= 200 && resp.StatusCode < 300 && json.Unmarshal(b, &out) == nil && out.AccessToken != "" {
								return out.AccessToken
							}
						}
					}
				}
			}
		}
	}
	return ""
}

func executeMultiDatabaseBackupPG(ctx context.Context, a *runtime.App, triggerSource string) map[string]any {
	startedAt := time.Now().UTC().Format(time.RFC3339Nano)
	stamp := strings.NewReplacer(":", "-", ".", "-").Replace(startedAt)
	backupRoot := resolveBackupDirGo(a)
	runFolder := filepath.Join(backupRoot, "snapshot_"+stamp)
	_ = os.MkdirAll(runFolder, 0o755)

	var (
		folderID, svcEmail, privKey, refTok, clientID, clientSec string
		retentionDays                                            int64 = 30
	)
	if a != nil && a.Pool != nil {
		_ = a.Pool.QueryRow(ctx, `
			SELECT COALESCE(google_drive_folder_id, ''), COALESCE(google_service_account_email, ''),
			       COALESCE(google_private_key, ''), COALESCE(google_oauth_refresh_token, ''),
			       COALESCE(google_client_id, ''), COALESCE(google_client_secret, ''),
			       COALESCE(retention_days, 30)
			FROM billing_ops.backup_settings
			WHERE id = 'default'
			LIMIT 1
		`).Scan(&folderID, &svcEmail, &privKey, &refTok, &clientID, &clientSec, &retentionDays)
	}
	if retentionDays < 1 {
		retentionDays = 1
	}

	var dbCount int
	var totalBytes int64
	pgURL := ""
	if a != nil && a.Cfg != nil {
		pgURL = strings.TrimSpace(a.Cfg.DatabaseURL)
	}
	archiveName := ""
	archivePath := ""
	archiveMimeType := "application/gzip"
	usedPgDump := false
	if pgURL != "" && !strings.Contains(strings.ToLower(pgURL), "pglite") && !strings.Contains(strings.ToLower(pgURL), "simple_protocol") {
		archiveName = "ccwhatsapp_pg_backup_" + stamp + ".dump"
		archivePath = filepath.Join(runFolder, archiveName)
		archiveMimeType = "application/octet-stream"
		sz, errSummary := runPgDumpFileGo(ctx, pgURL, archivePath)
		if sz > 0 && errSummary == "" {
			usedPgDump = true
			dbCount = 1
			totalBytes += sz
		}

		if !usedPgDump {
			diags := loadMultiDatabaseDiagnosticsPG(ctx, a)
			diagBytes, _ := json.MarshalIndent(diags, "", "  ")
			diagFile := filepath.Join(runFolder, "postgres_diagnostics.json")
			_ = os.WriteFile(diagFile, diagBytes, 0o644)
			dbCount = len(diags)
			if dbCount == 0 {
				dbCount = 1
			}
			totalBytes += int64(len(diagBytes))
			archiveName = "ccwhatsapp_pg_backup_" + stamp + ".json.gz"
			archivePath = filepath.Join(runFolder, archiveName)
			archiveMimeType = "application/gzip"
			if gzFile, err := os.OpenFile(archivePath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644); err == nil {
				gzw := gzip.NewWriter(gzFile)
				_, _ = gzw.Write(diagBytes)
				_ = gzw.Close()
				_ = gzFile.Close()
			}
			completedAt := time.Now().UTC().Format(time.RFC3339Nano)
			failMsg := fmt.Sprintf("PostgreSQL backup failed (%s). Diagnostics written locally only.", firstNonEmptyStr(errSummary, "pg_dump produced an empty archive"))
			if a != nil && a.Pool != nil {
				_, _ = a.Pool.Exec(ctx, `
					INSERT INTO billing_ops.backup_logs (
						id, started_at, completed_at, trigger_source, status, databases_count,
						total_bytes, local_folder_path, google_drive_file_id, google_drive_link, details_message
					) VALUES ($1, $2, $3, $4, 'BACKUP_FAILED', $5, $6, $7, NULL, NULL, $8)
				`, randomHexID("bkp_", 4), startedAt, completedAt, triggerSource, dbCount, totalBytes, runFolder, failMsg)
				_, _ = a.Pool.Exec(ctx, `
					UPDATE billing_ops.backup_settings
					SET last_run_at = $1, last_run_status = 'BACKUP_FAILED', updated_at = $2
					WHERE id = 'default'
				`, completedAt, completedAt)
			}
			return map[string]any{
				"ok":              false,
				"status":          "BACKUP_FAILED",
				"databasesCount":  dbCount,
				"totalBytes":      totalBytes,
				"localFolderPath": runFolder,
				"detailsMessage":  failMsg,
				"error":           failMsg,
			}
		}
	}

	if !usedPgDump {
		diags := loadMultiDatabaseDiagnosticsPG(ctx, a)
		diagBytes, _ := json.MarshalIndent(diags, "", "  ")
		diagFile := filepath.Join(runFolder, "postgres_diagnostics.json")
		_ = os.WriteFile(diagFile, diagBytes, 0o644)
		dbCount = len(diags)
		if dbCount == 0 {
			dbCount = 1
		}
		totalBytes += int64(len(diagBytes))
		archiveName = "ccwhatsapp_pg_backup_" + stamp + ".json.gz"
		archivePath = filepath.Join(runFolder, archiveName)
		archiveMimeType = "application/gzip"
		if gzFile, err := os.OpenFile(archivePath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644); err == nil {
			gzw := gzip.NewWriter(gzFile)
			_, _ = gzw.Write(diagBytes)
			_ = gzw.Close()
			_ = gzFile.Close()
		}
	}

	archiveBytes := totalBytes
	if st, err := os.Stat(archivePath); err == nil && st.Size() > 0 {
		archiveBytes = st.Size()
	}

	status := "SAVED_LOCAL_SNAPSHOT"
	var gdFileID, gdLink *string
	detailsMsg := fmt.Sprintf("Saved backup of %d PostgreSQL snapshot item(s) (%.1f KB) on server. Add Google Drive settings below to upload automatically every midnight.", dbCount, float64(totalBytes)/1024.0)

	if tok := getGoogleDriveTokenGo(ctx, svcEmail, privKey, refTok, clientID, clientSec); tok != "" && archivePath != "" {
		upID, upLink, _, upErr := uploadFileToGoogleDriveGo(ctx, tok, folderID, archivePath, archiveName, archiveMimeType)
		if upID != "" {
			gdFileID = &upID
			if upLink != "" {
				gdLink = &upLink
			}
			status = "UPLOADED_TO_GDRIVE"
			detailsMsg = fmt.Sprintf("Uploaded %d backup archive(s) (%.1f KB) to Google Drive.", dbCount, float64(archiveBytes)/1024.0)
		} else if upErr != "" {
			detailsMsg = fmt.Sprintf("Saved local backup, but %s", upErr)
		}
	}

	cutoff := time.Now().Add(-time.Duration(retentionDays) * 24 * time.Hour)
	if entries, err := os.ReadDir(backupRoot); err == nil {
		for _, e := range entries {
			if e.IsDir() && strings.HasPrefix(e.Name(), "snapshot_") {
				full := filepath.Join(backupRoot, e.Name())
				if info, err := e.Info(); err == nil && info.ModTime().Before(cutoff) {
					_ = os.RemoveAll(full)
				}
			}
		}
	}

	completedAt := time.Now().UTC().Format(time.RFC3339Nano)
	if a != nil && a.Pool != nil {
		_, _ = a.Pool.Exec(ctx, `
			INSERT INTO billing_ops.backup_logs (
				id, started_at, completed_at, trigger_source, status, databases_count,
				total_bytes, local_folder_path, google_drive_file_id, google_drive_link, details_message
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
		`, randomHexID("bkp_", 4), startedAt, completedAt, triggerSource, status, dbCount, totalBytes, runFolder, gdFileID, gdLink, detailsMsg)

		_, _ = a.Pool.Exec(ctx, `
			UPDATE billing_ops.backup_settings
			SET last_run_at = $1, last_run_status = $2, updated_at = $3
			WHERE id = 'default'
		`, completedAt, status, completedAt)
	}

	if a != nil && a.Hub != nil {
		a.Hub.Emit("backup:completed", map[string]any{
			"status":         status,
			"databasesCount": dbCount,
			"totalBytes":     totalBytes,
			"completedAt":    completedAt,
		})
	}

	return map[string]any{
		"ok":                true,
		"status":            status,
		"databasesCount":    dbCount,
		"totalBytes":        totalBytes,
		"localFolderPath":   runFolder,
		"googleDriveFileId": gdFileID,
		"googleDriveLink":   gdLink,
		"detailsMessage":    detailsMsg,
	}
}

func HandleDevBackupsPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, ok := requireRole(a, w, r, "DEV role required.", "DEV")
	if !ok {
		return
	}

	rawBytes, _ := runtime.ReadLimitedBody(r, 2<<20)
	var body map[string]any
	_ = json.Unmarshal(rawBytes, &body)
	if body == nil {
		body = map[string]any{}
	}

	action := firstNonEmptyStr(jdCleanStr(body["action"], 60), "save_config")
	if action == "run_now" {
		bgCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Minute)
		defer cancel()
		result := executeMultiDatabaseBackupPG(bgCtx, a, "MANUAL_DEV")
		invalidateDevDiagCacheGo()
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": result["ok"], "result": result})
		return
	}

	if action == "test_gdrive" {
		var folderID, svcEmail, privKey, refTok, clientID, clientSec string
		if a != nil && a.Pool != nil {
			_ = a.Pool.QueryRow(ctx, `
				SELECT COALESCE(google_drive_folder_id, ''), COALESCE(google_service_account_email, ''),
				       COALESCE(google_private_key, ''), COALESCE(google_oauth_refresh_token, ''),
				       COALESCE(google_client_id, ''), COALESCE(google_client_secret, '')
				FROM billing_ops.backup_settings WHERE id = 'default' LIMIT 1
			`).Scan(&folderID, &svcEmail, &privKey, &refTok, &clientID, &clientSec)
		}
		tok := getGoogleDriveTokenGo(ctx, svcEmail, privKey, refTok, clientID, clientSec)
		if tok == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "No valid Google Drive token found. Connect your Google account or enter valid credentials and save first.",
			})
			return
		}
		httpClient := sharedHTTPClient(15 * time.Second)
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName)", nil)
		if err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Could not build Google Drive check request."})
			return
		}
		req.Header.Set("Authorization", "Bearer "+tok)
		resp, err := httpClient.Do(req)
		if err != nil {
			runtime.WriteJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": "Could not reach Google Drive API."})
			return
		}
		rb, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
		_ = resp.Body.Close()
		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			runtime.WriteJSON(w, http.StatusBadGateway, map[string]any{
				"ok":    false,
				"error": fmt.Sprintf("Google Drive returned HTTP %d. Reconnect your Google account or verify credentials.", resp.StatusCode),
			})
			return
		}
		var aboutOut struct {
			User struct {
				EmailAddress string `json:"emailAddress"`
				DisplayName  string `json:"displayName"`
			} `json:"user"`
		}
		_ = json.Unmarshal(rb, &aboutOut)
		folderName := ""
		if strings.TrimSpace(folderID) != "" {
			fReq, fErr := http.NewRequestWithContext(ctx, http.MethodGet, "https://www.googleapis.com/drive/v3/files/"+url.PathEscape(strings.TrimSpace(folderID))+"?fields=id,name,mimeType", nil)
			if fErr == nil {
				fReq.Header.Set("Authorization", "Bearer "+tok)
				if fResp, fErr2 := httpClient.Do(fReq); fErr2 == nil {
					fb, _ := io.ReadAll(io.LimitReader(fResp.Body, 32*1024))
					_ = fResp.Body.Close()
					if fResp.StatusCode >= 200 && fResp.StatusCode < 300 {
						var fo struct {
							Name string `json:"name"`
						}
						if json.Unmarshal(fb, &fo) == nil {
							folderName = fo.Name
						}
					} else {
						runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
							"ok":             false,
							"connectedEmail": aboutOut.User.EmailAddress,
							"error":          fmt.Sprintf("Connected as %s, but Drive Folder ID could not be accessed (HTTP %d).", firstNonEmptyStr(aboutOut.User.EmailAddress, "Google Drive user"), fResp.StatusCode),
						})
						return
					}
				}
			}
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":             true,
			"connectedEmail": aboutOut.User.EmailAddress,
			"displayName":    aboutOut.User.DisplayName,
			"folderName":     folderName,
		})
		return
	}

	if action == "disconnect_gdrive" {
		if a != nil && a.Pool != nil {
			nowISO := time.Now().UTC().Format(time.RFC3339Nano)
			_, err := a.Pool.Exec(ctx, `
				UPDATE billing_ops.backup_settings
				SET google_oauth_refresh_token = '',
				    google_private_key = '',
				    google_service_account_email = '',
				    updated_by = $1,
				    updated_at = $2
				WHERE id = 'default'
			`, user.Name, nowISO)
			if err != nil {
				runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to disconnect Google Drive."})
				return
			}
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
		return
	}

	if action == "upload_to_gdrive" {
		relPath := strings.TrimSpace(jdCleanStr(body["relativePath"], 400))
		backupRoot := resolveBackupDirGo(a)
		absTarget, cleanRel, errMsg := resolveBackupRelativeFileGo(backupRoot, relPath)
		if errMsg != "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": errMsg})
			return
		}
		var folderID, svcEmail, privKey, refTok, clientID, clientSec string
		if a != nil && a.Pool != nil {
			_ = a.Pool.QueryRow(ctx, `
				SELECT COALESCE(google_drive_folder_id, ''), COALESCE(google_service_account_email, ''),
				       COALESCE(google_private_key, ''), COALESCE(google_oauth_refresh_token, ''),
				       COALESCE(google_client_id, ''), COALESCE(google_client_secret, '')
				FROM billing_ops.backup_settings WHERE id = 'default' LIMIT 1
			`).Scan(&folderID, &svcEmail, &privKey, &refTok, &clientID, &clientSec)
		}
		tok := getGoogleDriveTokenGo(ctx, svcEmail, privKey, refTok, clientID, clientSec)
		if tok == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Google Drive is not connected yet."})
			return
		}
		mimeType := "application/octet-stream"
		if strings.HasSuffix(strings.ToLower(absTarget), ".gz") {
			mimeType = "application/gzip"
		}
		bgCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 4*time.Minute)
		defer cancel()
		fileID, webLink, _, upErr := uploadFileToGoogleDriveGo(bgCtx, tok, folderID, absTarget, filepath.Base(absTarget), mimeType)
		if fileID == "" {
			runtime.WriteJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": firstNonEmptyStr(upErr, "Google Drive upload failed.")})
			return
		}
		st, _ := os.Stat(absTarget)
		var fileSize int64
		if st != nil {
			fileSize = st.Size()
		}
		nowISO := time.Now().UTC().Format(time.RFC3339Nano)
		msg := fmt.Sprintf("Uploaded %s (%.1f KB) to Google Drive.", filepath.Base(absTarget), float64(fileSize)/1024.0)
		if a != nil && a.Pool != nil {
			var gdLinkPtr *string
			if webLink != "" {
				gdLinkPtr = &webLink
			}
			_, _ = a.Pool.Exec(ctx, `
				INSERT INTO billing_ops.backup_logs (
					id, started_at, completed_at, trigger_source, status, databases_count,
					total_bytes, local_folder_path, google_drive_file_id, google_drive_link, details_message
				) VALUES ($1, $2, $3, 'MANUAL_GDRIVE_UPLOAD', 'UPLOADED_TO_GDRIVE', 1, $4, $5, $6, $7, $8)
			`, randomHexID("bkp_", 4), nowISO, nowISO, fileSize, filepath.Dir(absTarget), &fileID, gdLinkPtr, msg)
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":                true,
			"relativePath":      cleanRel,
			"googleDriveFileId": fileID,
			"googleDriveLink":   webLink,
			"detailsMessage":    msg,
		})
		return
	}

	if action == "delete_backup" {
		relPath := strings.TrimSpace(jdCleanStr(body["relativePath"], 400))
		backupRoot := resolveBackupDirGo(a)
		absTarget, _, errMsg := resolveBackupRelativeFileGo(backupRoot, relPath)
		if errMsg != "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": errMsg})
			return
		}
		if err := os.Remove(absTarget); err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Could not delete backup file."})
			return
		}
		parentDir := filepath.Dir(absTarget)
		if strings.HasPrefix(filepath.Base(parentDir), "snapshot_") {
			if rem, rErr := os.ReadDir(parentDir); rErr == nil && len(rem) == 0 {
				_ = os.Remove(parentDir)
			}
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
		return
	}

	if action == "restore_backup" {
		confirmPhrase := strings.TrimSpace(jdCleanStr(body["confirmPhrase"], 40))
		if confirmPhrase != "RESTORE" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Type RESTORE to confirm database restore."})
			return
		}
		relPath := strings.TrimSpace(jdCleanStr(body["relativePath"], 400))
		backupRoot := resolveBackupDirGo(a)
		absTarget, cleanRel, errMsg := resolveBackupRelativeFileGo(backupRoot, relPath)
		if errMsg != "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": errMsg})
			return
		}
		if !strings.HasSuffix(strings.ToLower(absTarget), ".dump") {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Only PostgreSQL custom archive (.dump) backups can be restored automatically."})
			return
		}
		pgURL := ""
		if a != nil && a.Cfg != nil {
			pgURL = strings.TrimSpace(a.Cfg.DatabaseURL)
		}
		if pgURL == "" || strings.Contains(strings.ToLower(pgURL), "pglite") || strings.Contains(strings.ToLower(pgURL), "simple_protocol") {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Automatic restore requires a live PostgreSQL DATABASE_URL."})
			return
		}

		bgCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 6*time.Minute)
		defer cancel()

		_ = os.MkdirAll(backupRoot, 0o755)
		startedAt := time.Now().UTC().Format(time.RFC3339Nano)
		stamp := strings.NewReplacer(":", "-", ".", "-").Replace(startedAt)
		safetyName := "pre-restore-pg-" + stamp + ".dump"
		safetyPath := filepath.Join(backupRoot, safetyName)
		safetyBytes, dumpErr := runPgDumpFileGo(bgCtx, pgURL, safetyPath)
		if dumpErr != "" || safetyBytes <= 0 {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{
				"ok":    false,
				"error": fmt.Sprintf("Pre-restore safety backup failed (%s). Database was not modified.", firstNonEmptyStr(dumpErr, "empty dump")),
			})
			return
		}

		warns, restoreErr := runPgRestoreFileGo(bgCtx, pgURL, absTarget)
		completedAt := time.Now().UTC().Format(time.RFC3339Nano)
		invalidateDevDiagCacheGo()
		invalidateOperationalReadCachesPG(a)
		invalidateContactsCachePG(a)
		invalidateOrdersCachePG(a)
		invalidateAnalyticsCachePG(a)
		invalidateMarketingCachePG(a)
		invalidateStaffCachePG(a)
		invalidateTeamsCachePG(a)
		invalidateConversationDrawerCachePG(a)

		if restoreErr != "" {
			failMsg := fmt.Sprintf("Restore from %s failed (%s). Safety snapshot saved at %s.", cleanRel, restoreErr, safetyName)
			if a != nil && a.Pool != nil {
				_, _ = a.Pool.Exec(bgCtx, `
					INSERT INTO billing_ops.backup_logs (
						id, started_at, completed_at, trigger_source, status, databases_count,
						total_bytes, local_folder_path, google_drive_file_id, google_drive_link, details_message
					) VALUES ($1, $2, $3, 'MANUAL_RESTORE', 'RESTORE_FAILED', 1, $4, $5, NULL, NULL, $6)
				`, randomHexID("rst_", 4), startedAt, completedAt, safetyBytes, absTarget, failMsg)
			}
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{
				"ok":               false,
				"error":            failMsg,
				"safetyBackupPath": safetyName,
			})
			return
		}

		okMsg := fmt.Sprintf("Restored PostgreSQL database from %s by %s. Safety snapshot saved as %s.", filepath.Base(absTarget), user.Name, safetyName)
		if warns != "" {
			okMsg += " Notes: " + warns
		}
		if a != nil && a.Pool != nil {
			_, _ = a.Pool.Exec(bgCtx, `
				INSERT INTO billing_ops.backup_logs (
					id, started_at, completed_at, trigger_source, status, databases_count,
					total_bytes, local_folder_path, google_drive_file_id, google_drive_link, details_message
				) VALUES ($1, $2, $3, 'MANUAL_RESTORE', 'RESTORED', 7, $4, $5, NULL, NULL, $6)
			`, randomHexID("rst_", 4), startedAt, completedAt, safetyBytes, absTarget, okMsg)
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":               true,
			"restoredFrom":     cleanRel,
			"safetyBackupPath": safetyName,
			"detailsMessage":   okMsg,
		})
		return
	}

	enVal := int64(1)
	if b, ok := body["enabled"].(bool); ok && !b {
		enVal = 0
	}
	incMainVal := int64(1)
	if b, ok := body["includeMainWebsiteDb"].(bool); ok && !b {
		incMainVal = 0
	}
	hourIst := int64(0)
	if v, ok := body["midnightHourIst"].(float64); ok {
		hourIst = int64(v)
	}
	minIst := int64(0)
	if v, ok := body["midnightMinuteIst"].(float64); ok {
		minIst = int64(v)
	}
	retDays := int64(30)
	if v, ok := body["retentionDays"].(float64); ok && v >= 1 {
		retDays = int64(v)
	}

	folderID := strings.TrimSpace(jdCleanStr(body["googleDriveFolderId"], 200))
	svcEmail := strings.TrimSpace(jdCleanStr(body["googleServiceAccountEmail"], 200))
	privKey := strings.TrimSpace(jdCleanStr(body["googlePrivateKey"], 8000))
	refTok := strings.TrimSpace(jdCleanStr(body["googleOauthRefreshToken"], 2000))
	clientID := strings.TrimSpace(jdCleanStr(body["googleClientId"], 400))
	clientSec := strings.TrimSpace(jdCleanStr(body["googleClientSecret"], 400))
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)

	if a != nil && a.Pool != nil {
		_, err := a.Pool.Exec(ctx, `
			INSERT INTO billing_ops.backup_settings (
				id, enabled, midnight_hour_ist, midnight_minute_ist, timezone,
				google_drive_folder_id, google_service_account_email, google_private_key,
				google_oauth_refresh_token, google_client_id, google_client_secret,
				retention_days, include_main_website_db, updated_by, updated_at
			) VALUES (
				'default', $1, $2, $3, 'Asia/Kolkata',
				$4, $5, $6, $7, $8, $9,
				$10, $11, $12, $13
			)
			ON CONFLICT (id) DO UPDATE SET
				enabled = excluded.enabled,
				midnight_hour_ist = excluded.midnight_hour_ist,
				midnight_minute_ist = excluded.midnight_minute_ist,
				google_drive_folder_id = excluded.google_drive_folder_id,
				google_service_account_email = excluded.google_service_account_email,
				google_private_key = CASE WHEN excluded.google_private_key != '' THEN excluded.google_private_key ELSE billing_ops.backup_settings.google_private_key END,
				google_oauth_refresh_token = CASE WHEN excluded.google_oauth_refresh_token != '' THEN excluded.google_oauth_refresh_token ELSE billing_ops.backup_settings.google_oauth_refresh_token END,
				google_client_id = excluded.google_client_id,
				google_client_secret = CASE WHEN excluded.google_client_secret != '' THEN excluded.google_client_secret ELSE billing_ops.backup_settings.google_client_secret END,
				retention_days = excluded.retention_days,
				include_main_website_db = excluded.include_main_website_db,
				updated_by = excluded.updated_by,
				updated_at = excluded.updated_at
		`, enVal, hourIst, minIst, folderID, svcEmail, privKey, refTok, clientID, clientSec, retDays, incMainVal, user.Name, nowISO)
		if err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to save backup configuration."})
			return
		}
		ext := loadBackupScheduleExtPG(ctx, a)
		if iv, hasIV := anyToFloat64(body["intervalHours"]); hasIV {
			switch int(iv) {
			case 0, 6, 12, 24, 168:
				ext.IntervalHours = int(iv)
			}
		}
		if b, hasUp := body["uploadOnUpdate"].(bool); hasUp {
			ext.UploadOnUpdate = b
		}
		saveBackupScheduleExtPG(ctx, a, ext)
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}

func resolveGDriveOAuthHMACSecret(a *runtime.App) []byte {
	sec := ""
	if a != nil && a.Cfg != nil {
		sec = firstNonEmptyStr(strings.TrimSpace(os.Getenv("SESSION_SECRET")), a.Cfg.MetaAppSecret, a.Cfg.DatabaseURL, "ccwhatsapp-gdrive-oauth")
	} else {
		sec = firstNonEmptyStr(strings.TrimSpace(os.Getenv("SESSION_SECRET")), "ccwhatsapp-gdrive-oauth")
	}
	return []byte(sec)
}

func signGDriveOAuthState(secret []byte, userID string, expUnix int64) string {
	payload := userID + "|" + strconv.FormatInt(expUnix, 10)
	mac := hmac.New(sha256.New, secret)
	_, _ = mac.Write([]byte(payload))
	sig := hex.EncodeToString(mac.Sum(nil))
	return base64.RawURLEncoding.EncodeToString([]byte(payload + "|" + sig))
}

func verifyGDriveOAuthState(secret []byte, rawState string, expectedUserID string) bool {
	decoded, err := base64.RawURLEncoding.DecodeString(strings.TrimSpace(rawState))
	if err != nil {
		return false
	}
	parts := strings.Split(string(decoded), "|")
	if len(parts) != 3 {
		return false
	}
	uid, expStr, sig := parts[0], parts[1], parts[2]
	if uid == "" || uid != expectedUserID {
		return false
	}
	expUnix, err := strconv.ParseInt(expStr, 10, 64)
	if err != nil || time.Now().Unix() > expUnix {
		return false
	}
	mac := hmac.New(sha256.New, secret)
	_, _ = mac.Write([]byte(uid + "|" + expStr))
	expectedSig := hex.EncodeToString(mac.Sum(nil))
	return hmac.Equal([]byte(sig), []byte(expectedSig))
}

func resolvePublicRequestOriginGo(a *runtime.App, r *http.Request) string {
	if a != nil && a.Cfg != nil {
		base := strings.TrimRight(strings.TrimSpace(a.Cfg.WebAppOrigin), "/")
		if strings.HasPrefix(base, "http://") || strings.HasPrefix(base, "https://") {
			return base
		}
	}
	proto := strings.TrimSpace(r.Header.Get("X-Forwarded-Proto"))
	if proto == "" {
		if r.TLS != nil {
			proto = "https"
		} else {
			proto = "http"
		}
	}
	host := firstNonEmptyStr(strings.TrimSpace(r.Header.Get("X-Forwarded-Host")), strings.TrimSpace(r.Host), "127.0.0.1:3007")
	return proto + "://" + host
}

func HandleDevBackupsGDriveOAuthGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, ok := requireRole(a, w, r, "DEV role required for Google Drive connection.", "DEV")
	if !ok {
		return
	}

	var dbClientID, dbClientSecret string
	if a != nil && a.Pool != nil {
		_ = a.Pool.QueryRow(ctx, `
			SELECT COALESCE(google_client_id, ''), COALESCE(google_client_secret, '')
			FROM billing_ops.backup_settings WHERE id = 'default' LIMIT 1
		`).Scan(&dbClientID, &dbClientSecret)
	}
	clientID := firstNonEmptyStr(dbClientID, strings.TrimSpace(os.Getenv("GOOGLE_DRIVE_CLIENT_ID")))
	clientSecret := firstNonEmptyStr(dbClientSecret, strings.TrimSpace(os.Getenv("GOOGLE_DRIVE_CLIENT_SECRET")))
	redirectURI := resolvePublicRequestOriginGo(a, r) + "/api/dev/backups/gdrive-oauth"
	secret := resolveGDriveOAuthHMACSecret(a)

	q := r.URL.Query()
	if errParam := strings.TrimSpace(q.Get("error")); errParam != "" {
		http.Redirect(w, r, "/dashboard/backups?gdrive_error="+url.QueryEscape(errParam), http.StatusTemporaryRedirect)
		return
	}

	if code := strings.TrimSpace(q.Get("code")); code != "" {
		state := strings.TrimSpace(q.Get("state"))
		if !verifyGDriveOAuthState(secret, state, user.ID) {
			http.Redirect(w, r, "/dashboard/backups?gdrive_error="+url.QueryEscape("Security state check failed. Please try connecting Google Drive again."), http.StatusTemporaryRedirect)
			return
		}
		if clientID == "" || clientSecret == "" {
			http.Redirect(w, r, "/dashboard/backups?gdrive_error="+url.QueryEscape("Google Client ID and Client Secret must be saved before connecting."), http.StatusTemporaryRedirect)
			return
		}

		form := url.Values{
			"code":          {code},
			"client_id":     {clientID},
			"client_secret": {clientSecret},
			"redirect_uri":  {redirectURI},
			"grant_type":    {"authorization_code"},
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://oauth2.googleapis.com/token", strings.NewReader(form.Encode()))
		if err != nil {
			http.Redirect(w, r, "/dashboard/backups?gdrive_error="+url.QueryEscape("Failed to prepare token exchange request."), http.StatusTemporaryRedirect)
			return
		}
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		resp, err := sharedHTTPClient(15 * time.Second).Do(req)
		if err != nil {
			http.Redirect(w, r, "/dashboard/backups?gdrive_error="+url.QueryEscape("Network error while connecting to Google."), http.StatusTemporaryRedirect)
			return
		}
		rb, _ := io.ReadAll(io.LimitReader(resp.Body, 64*1024))
		_ = resp.Body.Close()

		var tokOut struct {
			RefreshToken string `json:"refresh_token"`
			AccessToken  string `json:"access_token"`
			Error        string `json:"error"`
			ErrorDesc    string `json:"error_description"`
		}
		_ = json.Unmarshal(rb, &tokOut)
		if resp.StatusCode < 200 || resp.StatusCode >= 300 || tokOut.Error != "" {
			errMsg := firstNonEmptyStr(tokOut.ErrorDesc, tokOut.Error, fmt.Sprintf("HTTP %d", resp.StatusCode))
			http.Redirect(w, r, "/dashboard/backups?gdrive_error="+url.QueryEscape("Google rejected authorization: "+errMsg), http.StatusTemporaryRedirect)
			return
		}
		if strings.TrimSpace(tokOut.RefreshToken) == "" {
			http.Redirect(w, r, "/dashboard/backups?gdrive_error="+url.QueryEscape("Google did not return a refresh token. Revoke previous app access in your Google Account and connect again."), http.StatusTemporaryRedirect)
			return
		}

		nowISO := time.Now().UTC().Format(time.RFC3339Nano)
		if a != nil && a.Pool != nil {
			_, dbErr := a.Pool.Exec(ctx, `
				UPDATE billing_ops.backup_settings
				SET google_oauth_refresh_token = $1,
				    google_client_id = CASE WHEN COALESCE(google_client_id, '') = '' THEN $2 ELSE google_client_id END,
				    google_client_secret = CASE WHEN COALESCE(google_client_secret, '') = '' THEN $3 ELSE google_client_secret END,
				    updated_by = $4,
				    updated_at = $5
				WHERE id = 'default'
			`, tokOut.RefreshToken, clientID, clientSecret, user.Name, nowISO)
			if dbErr != nil {
				http.Redirect(w, r, "/dashboard/backups?gdrive_error="+url.QueryEscape("Failed to save Google Drive token."), http.StatusTemporaryRedirect)
				return
			}
		}
		http.Redirect(w, r, "/dashboard/backups?gdrive=connected", http.StatusTemporaryRedirect)
		return
	}

	if clientID == "" || clientSecret == "" {
		http.Redirect(w, r, "/dashboard/backups?gdrive_error="+url.QueryEscape("Enter and save your Google Client ID and Client Secret first."), http.StatusTemporaryRedirect)
		return
	}
	state := signGDriveOAuthState(secret, user.ID, time.Now().Add(15*time.Minute).Unix())
	authParams := url.Values{
		"client_id":     {clientID},
		"redirect_uri":  {redirectURI},
		"response_type": {"code"},
		"scope":         {"https://www.googleapis.com/auth/drive.file"},
		"access_type":   {"offline"},
		"prompt":        {"consent"},
		"state":         {state},
	}
	http.Redirect(w, r, "https://accounts.google.com/o/oauth2/v2/auth?"+authParams.Encode(), http.StatusTemporaryRedirect)
}
