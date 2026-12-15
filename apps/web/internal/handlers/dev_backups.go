package handlers

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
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

func loadMultiDatabaseDiagnosticsPG(ctx context.Context, a *runtime.App) []map[string]any {
	out := make([]map[string]any, len(pgSchemaRegistry))
	if a == nil || a.Pool == nil {
		return out[:0]
	}
	var wg sync.WaitGroup
	for idx, schemaMeta := range pgSchemaRegistry {
		wg.Add(1)
		go func(i int, s dbSchemaMeta) {
			defer wg.Done()
			rows, err := a.Pool.Query(ctx, `
				SELECT table_name
				FROM information_schema.tables
				WHERE table_schema = $1 AND table_type = 'BASE TABLE'
				ORDER BY table_name
			`, s.Domain)
			var tblNames []string
			if err == nil {
				for rows.Next() {
					var name string
					if rows.Scan(&name) == nil && name != "" {
						tblNames = append(tblNames, name)
					}
				}
				rows.Close()
			}

			var totalRows int64
			for _, tn := range tblNames {
				safeIdent := strings.ReplaceAll(tn, `"`, `""`)
				var cnt int64
				if a.Pool.QueryRow(ctx, fmt.Sprintf(`SELECT COUNT(*) FROM "%s"."%s"`, s.Domain, safeIdent)).Scan(&cnt) == nil {
					totalRows += cnt
				}
			}

			var sizeBytes int64
			_ = a.Pool.QueryRow(ctx, `
				SELECT COALESCE(SUM(pg_total_relation_size(quote_ident(table_schema) || '.' || quote_ident(table_name))), 0)
				FROM information_schema.tables
				WHERE table_schema = $1 AND table_type = 'BASE TABLE'
			`, s.Domain).Scan(&sizeBytes)

			out[i] = map[string]any{
				"domain":      s.Domain,
				"fileName":    s.FileName,
				"description": s.Description,
				"sizeBytes":   sizeBytes,
				"tablesCount": len(tblNames),
				"totalRows":   totalRows,
			}
		}(idx, schemaMeta)
	}
	wg.Wait()
	return out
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

	databases := loadMultiDatabaseDiagnosticsPG(ctx, a)
	queue := loadQueueTelemetryPG(ctx, a)

	cfgOut := map[string]any{
		"enabled":                   true,
		"midnightHourIst":           0,
		"midnightMinuteIst":         0,
		"timezone":                  "Asia/Kolkata",
		"googleDriveFolderId":       "",
		"googleServiceAccountEmail": "",
		"hasPrivateKey":             false,
		"hasOauthRefreshToken":      false,
		"googleClientId":            "",
		"retentionDays":             30,
		"includeMainWebsiteDb":      true,
		"lastRunAt":                 nil,
		"lastRunStatus":             nil,
	}

	backupLogs := make([]map[string]any, 0)
	if a != nil && a.Pool != nil {
		var (
			enInt, hr, min, retDays, incMain int64
			tz, folderID, svcEmail, pKey     string
			refTok, clientID                 string
			lastAt, lastStat                 *string
		)
		err := a.Pool.QueryRow(ctx, `
			SELECT COALESCE(enabled, 1), COALESCE(midnight_hour_ist, 0), COALESCE(midnight_minute_ist, 0),
			       COALESCE(timezone, 'Asia/Kolkata'), COALESCE(google_drive_folder_id, ''),
			       COALESCE(google_service_account_email, ''), COALESCE(google_private_key, ''),
			       COALESCE(google_oauth_refresh_token, ''), COALESCE(google_client_id, ''),
			       COALESCE(retention_days, 30), COALESCE(include_main_website_db, 1),
			       last_run_at, last_run_status
			FROM billing_ops.backup_settings
			WHERE id = 'default'
			LIMIT 1
		`).Scan(&enInt, &hr, &min, &tz, &folderID, &svcEmail, &pKey, &refTok, &clientID, &retDays, &incMain, &lastAt, &lastStat)
		if err == nil {
			cfgOut["enabled"] = enInt == 1
			cfgOut["midnightHourIst"] = hr
			cfgOut["midnightMinuteIst"] = min
			cfgOut["timezone"] = tz
			cfgOut["googleDriveFolderId"] = folderID
			cfgOut["googleServiceAccountEmail"] = svcEmail
			cfgOut["hasPrivateKey"] = strings.TrimSpace(pKey) != ""
			cfgOut["hasOauthRefreshToken"] = strings.TrimSpace(refTok) != ""
			cfgOut["googleClientId"] = clientID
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
			LIMIT 12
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
	})
}

func getGoogleDriveTokenGo(ctx context.Context, svcEmail, privKey, refreshTok, clientID, clientSecret string) string {
	httpClient := sharedHTTPClient(15 * time.Second)
	if refreshTok != "" && clientID != "" && clientSecret != "" {
		form := url.Values{
			"client_id":     {clientID},
			"client_secret": {clientSecret},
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
		cmdCtx, cancel := context.WithTimeout(ctx, 120*time.Second)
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
			cmd = exec.CommandContext(cmdCtx, "pg_dump", "-Fc", "-h", pgHost, "-p", pgPort, "-U", pgUser, "-d", pgDB, "-f", archivePath)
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
			cmd = exec.CommandContext(cmdCtx, "pg_dump", "-Fc", "-d", pgURL, "-f", archivePath)
		}
		var pgStderr bytes.Buffer
		cmd.Stderr = &pgStderr
		pgRunErr := cmd.Run()
		if pgRunErr == nil {
			if st, err := os.Stat(archivePath); err == nil && st.Size() > 0 {
				usedPgDump = true
				dbCount = 1
				totalBytes += st.Size()
			}
		}
		cancel()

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
			errSummary := strings.TrimSpace(pgStderr.String())
			if errSummary == "" && pgRunErr != nil {
				errSummary = pgRunErr.Error()
			}
			if len(errSummary) > 180 {
				errSummary = errSummary[:180]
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
		metaObj := map[string]any{
			"name":     archiveName,
			"mimeType": archiveMimeType,
		}
		if folderID != "" {
			metaObj["parents"] = []string{folderID}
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

		reqCtx, cancel := context.WithTimeout(ctx, 120*time.Second)
		if req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink", pr); err == nil {
			req.Header.Set("Authorization", "Bearer "+tok)
			req.Header.Set("Content-Type", "multipart/related; boundary="+boundary)
			if resp, err := sharedHTTPClient(120 * time.Second).Do(req); err == nil {
				rb, _ := io.ReadAll(io.LimitReader(resp.Body, 256*1024))
				_ = resp.Body.Close()
				if resp.StatusCode >= 200 && resp.StatusCode < 300 {
					var upOut struct {
						ID          string `json:"id"`
						WebViewLink string `json:"webViewLink"`
					}
					if json.Unmarshal(rb, &upOut) == nil && upOut.ID != "" {
						gdFileID = &upOut.ID
						if upOut.WebViewLink != "" {
							gdLink = &upOut.WebViewLink
						}
						status = "UPLOADED_TO_GDRIVE"
						detailsMsg = fmt.Sprintf("Uploaded %d backup archive(s) (%.1f KB) to Google Drive.", dbCount, float64(archiveBytes)/1024.0)
					}
				} else {
					detailsMsg = fmt.Sprintf("Saved local backup, but Google Drive upload returned HTTP %d.", resp.StatusCode)
				}
			} else {
				_ = pr.Close()
			}
		} else {
			_ = pr.Close()
		}
		cancel()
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
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": result["ok"], "result": result})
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
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
}
