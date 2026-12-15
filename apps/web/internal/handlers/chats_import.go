package handlers

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"ccwhatsapp-web/internal/runtime"
)

const maxChatImportBytes = 10 * 1024 * 1024

type parsedWhatsAppExportMessage struct {
	TimestampISO string
	SenderName   string
	Body         string
	Direction    string
}

type whatsAppChatParseResult struct {
	Messages           []parsedWhatsAppExportMessage
	Senders            []string
	SkippedSystemLines int
}

var (
	reWaAndroidHeader = regexp.MustCompile(`(?i)^(\d{1,2}/\d{1,2}/\d{2,4}),\s+(\d{1,2}:\d{2}(?::\d{2})?(?:[\s\x{202f}\x{00a0}]*(?:am|pm))?)\s+-\s+([^:]+?):\s*(.*)$`)
	reWaIosHeader     = regexp.MustCompile(`(?i)^\[(\d{1,4}[-/]\d{1,2}[-/]\d{1,4}),\s+(\d{1,2}:\d{2}(?::\d{2})?(?:[\s\x{202f}\x{00a0}]*(?:am|pm))?)\]\s+([^:]+?):\s*(.*)$`)
	reWaAndroidSystem = regexp.MustCompile(`(?i)^(\d{1,2}/\d{1,2}/\d{2,4}),\s+(\d{1,2}:\d{2}(?::\d{2})?(?:[\s\x{202f}\x{00a0}]*(?:am|pm))?)\s+-\s+([^:]+)$`)
	reWaSystemNoise   = regexp.MustCompile(`(?i)messages and calls are end-to-end encrypted|created group|added you|changed the subject|changed this group|left$|security code changed|disappearing messages`)
	reWaMediaOmitted  = regexp.MustCompile(`(?i)^<media omitted>$`)
	reWaTimeClock     = regexp.MustCompile(`(?i)^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$`)
)

func extractChatTextFromZipBytesGo(zipBytes []byte) string {
	if len(zipBytes) < 22 {
		return ""
	}
	zr, err := zip.NewReader(bytes.NewReader(zipBytes), int64(len(zipBytes)))
	if err != nil {
		return ""
	}
	var candidates []*zip.File
	for _, f := range zr.File {
		nameLower := strings.ToLower(f.Name)
		if strings.HasSuffix(nameLower, ".txt") && !strings.HasPrefix(f.Name, "__MACOSX/") {
			candidates = append(candidates, f)
		}
	}
	if len(candidates) == 0 {
		return ""
	}
	sort.SliceStable(candidates, func(i, j int) bool {
		aLow := strings.ToLower(candidates[i].Name)
		bLow := strings.ToLower(candidates[j].Name)
		aChat := aLow == "_chat.txt" || strings.HasSuffix(aLow, "/_chat.txt")
		bChat := bLow == "_chat.txt" || strings.HasSuffix(bLow, "/_chat.txt")
		if aChat != bChat {
			return aChat
		}
		return false
	})
	for _, entry := range candidates {
		rc, oErr := entry.Open()
		if oErr != nil {
			continue
		}
		data, rErr := io.ReadAll(io.LimitReader(rc, maxChatImportBytes+1024))
		_ = rc.Close()
		if rErr == nil {
			return string(data)
		}
	}
	return ""
}

func parseExportDateTimeToUtcIsoGo(dateStr, timeStr string) string {
	rawParts := strings.FieldsFunc(strings.TrimSpace(dateStr), func(r rune) bool {
		return r == '-' || r == '/'
	})
	nowIst := time.Now().In(istLocation)
	year := nowIst.Year()
	month := 1
	day := 1

	if len(rawParts) == 3 {
		p0, e0 := strconv.Atoi(rawParts[0])
		p1, e1 := strconv.Atoi(rawParts[1])
		p2, e2 := strconv.Atoi(rawParts[2])
		if e0 == nil && e1 == nil && e2 == nil {
			if p0 > 1000 {
				year = p0
				month = p1
				day = p2
			} else {
				y := p2
				if y < 100 {
					y += 2000
				}
				year = y
				if p1 > 12 && p0 <= 12 {
					month = p0
					day = p1
				} else {
					day = p0
					month = p1
				}
			}
		}
	}

	cleanTime := strings.ReplaceAll(timeStr, "\u202f", " ")
	cleanTime = strings.ReplaceAll(cleanTime, "\u00a0", " ")
	cleanTime = strings.TrimSpace(cleanTime)

	hour := 10
	minute := 0
	second := 0
	if tm := reWaTimeClock.FindStringSubmatch(cleanTime); len(tm) > 0 {
		if h, err := strconv.Atoi(tm[1]); err == nil {
			hour = h
		}
		if m, err := strconv.Atoi(tm[2]); err == nil {
			minute = m
		}
		if tm[3] != "" {
			if s, err := strconv.Atoi(tm[3]); err == nil {
				second = s
			}
		}
		mer := strings.ToLower(tm[4])
		if mer == "pm" && hour < 12 {
			hour += 12
		}
		if mer == "am" && hour == 12 {
			hour = 0
		}
	}

	dt := time.Date(year, time.Month(month), day, hour, minute, second, 0, istLocation)
	return dt.UTC().Format("2006-01-02T15:04:05.000Z")
}

func parseWhatsAppExportedChatTextGo(rawText string, businessSenderNames []string) whatsAppChatParseResult {
	cleaned := strings.TrimPrefix(rawText, "\uFEFF")
	cleaned = strings.ReplaceAll(cleaned, "\u200e", "")
	cleaned = strings.ReplaceAll(cleaned, "\u200f", "")
	cleaned = strings.ReplaceAll(cleaned, "\r\n", "\n")
	cleaned = strings.ReplaceAll(cleaned, "\r", "\n")

	bizNames := []string{
		"classic concepts",
		"classic concepts acrylic",
		"classic concepts acrylic private limited",
		"classic concepts acrylic pvt ltd",
		"classic edge 53",
		"acrio",
		"you",
	}
	for _, b := range businessSenderNames {
		if low := strings.ToLower(strings.TrimSpace(b)); low != "" {
			bizNames = append(bizNames, low)
		}
	}

	isOutboundSender := func(sender string) bool {
		low := strings.ToLower(strings.TrimSpace(sender))
		for _, b := range bizNames {
			if low == b || strings.Contains(low, b) || (len(b) >= 4 && strings.Contains(b, low)) {
				return true
			}
		}
		return false
	}

	lines := strings.Split(cleaned, "\n")
	messages := make([]parsedWhatsAppExportMessage, 0)
	senderSet := make(map[string]struct{})
	senders := make([]string, 0)
	skippedSystem := 0

	var current *parsedWhatsAppExportMessage
	flushCurrent := func() {
		if current == nil {
			return
		}
		body := strings.TrimSpace(current.Body)
		if reWaMediaOmitted.MatchString(body) {
			body = "[Media shared in earlier WhatsApp chat]"
		} else if reWaSystemNoise.MatchString(body) && len(body) < 180 {
			skippedSystem++
			current = nil
			return
		}
		if body != "" {
			current.Body = body
			messages = append(messages, *current)
			if _, exists := senderSet[current.SenderName]; !exists {
				senderSet[current.SenderName] = struct{}{}
				senders = append(senders, current.SenderName)
			}
		}
		current = nil
	}

	for _, line := range lines {
		m := reWaAndroidHeader.FindStringSubmatch(line)
		if len(m) == 0 {
			m = reWaIosHeader.FindStringSubmatch(line)
		}
		if len(m) >= 5 {
			flushCurrent()
			sender := strings.TrimSpace(m[3])
			dir := "INBOUND"
			if isOutboundSender(sender) {
				dir = "OUTBOUND"
			}
			current = &parsedWhatsAppExportMessage{
				TimestampISO: parseExportDateTimeToUtcIsoGo(m[1], m[2]),
				SenderName:   sender,
				Body:         m[4],
				Direction:    dir,
			}
			continue
		}
		if reWaAndroidSystem.MatchString(line) {
			skippedSystem++
			continue
		}
		if current != nil {
			current.Body = current.Body + "\n" + line
		}
	}
	flushCurrent()

	return whatsAppChatParseResult{
		Messages:           messages,
		Senders:            senders,
		SkippedSystemLines: skippedSystem,
	}
}

func importWhatsAppChatTranscriptPG(
	ctx context.Context,
	a *runtime.App,
	customerPhone string,
	customerName string,
	businessSenderNames []string,
	rawText string,
	importedByName string,
) (status int, payload map[string]any) {
	normalizedPhone := normalizeWhatsAppPhoneGo(customerPhone)
	if normalizedPhone == "" || len(digitsOnlyGo(normalizedPhone)) < 10 {
		return http.StatusBadRequest, map[string]any{
			"ok":     false,
			"status": 400,
			"error":  "Please enter a valid customer WhatsApp phone number (e.g. +91 98765 43210).",
		}
	}

	parsed := parseWhatsAppExportedChatTextGo(rawText, businessSenderNames)
	if len(parsed.Messages) == 0 {
		return http.StatusBadRequest, map[string]any{
			"ok":     false,
			"status": 400,
			"error":  "No valid WhatsApp chat messages were found in this file. Export your chat from WhatsApp using 'Export Chat -> Without Media' and upload the .txt or .zip file.",
		}
	}

	inferredInbound := ""
	for _, m := range parsed.Messages {
		if m.Direction == "INBOUND" {
			inferredInbound = m.SenderName
			break
		}
	}
	resolvedName := firstNonEmptyStr(strings.TrimSpace(customerName), inferredInbound, normalizedPhone)
	nowISO := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")

	latestMsg := parsed.Messages[len(parsed.Messages)-1]
	latestMsgAt := latestMsg.TimestampISO
	latestPreview := strings.Join(strings.Fields(latestMsg.Body), " ")
	if len(latestPreview) > 140 {
		latestPreview = latestPreview[:140]
	}

	var custID string
	errCust := a.Pool.QueryRow(ctx, `SELECT id FROM crm_orders.customers WHERE phone = $1 LIMIT 1`, normalizedPhone).Scan(&custID)
	if errCust != nil || custID == "" {
		custID = randomHexID("cust_", 4)
		_, _ = a.Pool.Exec(ctx, `
			INSERT INTO crm_orders.customers (id, phone, name, acrio_segment, last_interaction_at, created_at)
			VALUES ($1, $2, $3, 'Imported WhatsApp History', $4, $5)
			ON CONFLICT (phone) DO NOTHING
		`, custID, normalizedPhone, resolvedName, latestMsgAt, nowISO)
		_ = a.Pool.QueryRow(ctx, `SELECT id FROM crm_orders.customers WHERE phone = $1 LIMIT 1`, normalizedPhone).Scan(&custID)
	}

	upsertSyncedContactPG(ctx, a, syncedContactInput{
		Phone:           normalizedPhone,
		Name:            resolvedName,
		Source:          "WHATSAPP_IMPORT",
		LastContactedAt: latestMsgAt,
	})

	var convID, existingLastAt string
	errConv := a.Pool.QueryRow(ctx, `
		SELECT id, COALESCE(last_message_at, '') FROM conversations.conversations WHERE customer_phone = $1 LIMIT 1
	`, normalizedPhone).Scan(&convID, &existingLastAt)
	if errConv != nil || convID == "" {
		convID = randomHexID("conv_", 4)
		_, _ = a.Pool.Exec(ctx, `
			INSERT INTO conversations.conversations (
				id, customer_phone, customer_name, customer_id, status, priority,
				smart_category, assigned_staff_id, assigned_staff_name, assigned_team_id, assigned_team_name,
				escalation_level, waiting_since, unread_count, last_message_preview, last_message_at,
				last_message_direction, last_message_status, window_expires_at, created_at
			) VALUES ($1, $2, $3, $4, 'OPEN', 'NORMAL', 'Imported History', 'ACRIO', 'ACRIO', NULL, 'System (ACRIO)', 'P0', NULL, 0, $5, $6, $7, 'DELIVERED', NULL, $8)
		`, convID, normalizedPhone, resolvedName, custID, latestPreview, latestMsgAt, latestMsg.Direction, nowISO)
	}

	dedupKeys := make([]string, len(parsed.Messages))
	uniqueKeys := make([]string, 0, len(parsed.Messages))
	seenKeys := make(map[string]struct{}, len(parsed.Messages))
	for i, m := range parsed.Messages {
		sum := sha1.Sum([]byte(normalizedPhone + "|" + m.TimestampISO + "|" + m.SenderName + "|" + m.Body))
		key := "import_" + hex.EncodeToString(sum[:])[:20]
		dedupKeys[i] = key
		if _, dup := seenKeys[key]; !dup {
			seenKeys[key] = struct{}{}
			uniqueKeys = append(uniqueKeys, key)
		}
	}

	existingKeys := make(map[string]bool)
	for i := 0; i < len(uniqueKeys); i += 350 {
		end := i + 350
		if end > len(uniqueKeys) {
			end = len(uniqueKeys)
		}
		chunk := uniqueKeys[i:end]
		rows, qErr := a.Pool.Query(ctx, `SELECT wa_message_id FROM conversations.messages WHERE wa_message_id = ANY($1)`, chunk)
		if qErr == nil {
			for rows.Next() {
				var wk *string
				if rows.Scan(&wk) == nil && wk != nil && *wk != "" {
					existingKeys[*wk] = true
				}
			}
			rows.Close()
		}
	}

	importedCount := 0
	skippedDuplicates := 0
	impBy := firstNonEmptyStr(importedByName, "Staff")

	type importRow struct {
		id           string
		direction    string
		senderType   string
		senderName   string
		body         string
		metaJSON     string
		dedupKey     string
		delStatus    string
		timestampISO string
	}
	toInsert := make([]importRow, 0, len(parsed.Messages))
	for i, m := range parsed.Messages {
		key := dedupKeys[i]
		if existingKeys[key] {
			skippedDuplicates++
			continue
		}
		existingKeys[key] = true

		senderType := "CUSTOMER"
		senderName := firstNonEmptyStr(m.SenderName, resolvedName)
		delStatus := "DELIVERED"
		if m.Direction == "OUTBOUND" {
			senderType = "STAFF"
			senderName = m.SenderName + " (Imported)"
			delStatus = "READ"
		}
		metaBytes, _ := json.Marshal(map[string]any{
			"importedFromWhatsAppExport": true,
			"importedBy":                 impBy,
			"importedAt":                 nowISO,
		})
		toInsert = append(toInsert, importRow{
			id:           randomHexID("msg_imp_", 5),
			direction:    m.Direction,
			senderType:   senderType,
			senderName:   senderName,
			body:         m.Body,
			metaJSON:     string(metaBytes),
			dedupKey:     key,
			delStatus:    delStatus,
			timestampISO: m.TimestampISO,
		})
	}

	const insertBatchSize = 200
	if len(toInsert) > 0 {
		tx, txErr := a.Pool.Begin(ctx)
		if txErr != nil {
			return http.StatusInternalServerError, map[string]any{
				"ok":    false,
				"error": "Could not start chat import transaction.",
			}
		}
		var batchErr error
		for start := 0; start < len(toInsert); start += insertBatchSize {
			end := start + insertBatchSize
			if end > len(toInsert) {
				end = len(toInsert)
			}
			batch := &pgx.Batch{}
			for _, row := range toInsert[start:end] {
				batch.Queue(`
					INSERT INTO conversations.messages (
						id, conversation_id, direction, sender_type, sender_name, message_type,
						billing_category, body, metadata_json, wa_message_id, delivery_status, created_at
					) VALUES ($1, $2, $3, $4, $5, 'TEXT', 'FREE_CHAT', $6, $7, $8, $9, $10)
					ON CONFLICT DO NOTHING
				`, row.id, convID, row.direction, row.senderType, row.senderName, row.body, row.metaJSON, row.dedupKey, row.delStatus, row.timestampISO)
			}
			br := tx.SendBatch(ctx, batch)
			for range toInsert[start:end] {
				tag, e := br.Exec()
				if e != nil {
					if batchErr == nil {
						batchErr = e
					}
					continue
				}
				if tag.RowsAffected() > 0 {
					importedCount++
				}
			}
			_ = br.Close()
			if batchErr != nil {
				break
			}
		}
		if batchErr != nil {
			_ = tx.Rollback(ctx)
			return http.StatusInternalServerError, map[string]any{
				"ok":    false,
				"error": "Failed to import chat messages.",
			}
		}
		if commitErr := tx.Commit(ctx); commitErr != nil {
			importedCount = 0
			return http.StatusInternalServerError, map[string]any{
				"ok":    false,
				"error": "Failed to commit imported chat messages.",
			}
		}
	}

	if existingLastAt != "" {
		tNew, errNew := parseISOAny(latestMsgAt)
		tOld, errOld := parseISOAny(existingLastAt)
		if errNew == nil && errOld == nil && tNew.After(tOld) {
			lastDel := "DELIVERED"
			if latestMsg.Direction == "OUTBOUND" {
				lastDel = "READ"
			}
			_, _ = a.Pool.Exec(ctx, `
				UPDATE conversations.conversations
				SET last_message_preview = $1,
				    last_message_at = $2,
				    last_message_direction = $3,
				    last_message_status = $4
				WHERE id = $5
			`, latestPreview, latestMsgAt, latestMsg.Direction, lastDel, convID)
		}
	}

	return http.StatusOK, map[string]any{
		"ok":                true,
		"status":            200,
		"conversationId":    convID,
		"customerPhone":     normalizedPhone,
		"customerName":      resolvedName,
		"importedCount":     importedCount,
		"skippedDuplicates": skippedDuplicates,
		"totalParsed":       len(parsed.Messages),
		"latestMessageAt":   latestMsgAt,
	}
}

func HandleChatsImportPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user, ok := requirePermission(a, w, r, "contacts:manage")
	if !ok {
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Database unavailable"})
		return
	}

	ct := strings.ToLower(strings.TrimSpace(r.Header.Get("content-type")))
	customerPhone := ""
	customerName := ""
	var businessSenderNames []string
	rawText := ""

	if strings.Contains(ct, "multipart/form-data") {
		r.Body = http.MaxBytesReader(w, r.Body, maxChatImportBytes+(2<<20))
		if err := r.ParseMultipartForm(maxChatImportBytes + (1 << 20)); err != nil {
			status := http.StatusBadRequest
			msg := "Could not parse uploaded form data."
			if strings.Contains(strings.ToLower(err.Error()), "request body too large") {
				status = http.StatusRequestEntityTooLarge
				msg = "Uploaded file exceeds size limit."
			}
			runtime.WriteJSON(w, status, map[string]any{
				"ok":    false,
				"error": msg,
			})
			return
		}
		customerPhone = strings.TrimSpace(r.FormValue("customerPhone"))
		customerName = strings.TrimSpace(r.FormValue("customerName"))
		if rawBiz := strings.TrimSpace(r.FormValue("businessSenderNames")); rawBiz != "" {
			for _, part := range strings.Split(rawBiz, ",") {
				if trimmed := strings.TrimSpace(part); trimmed != "" {
					businessSenderNames = append(businessSenderNames, trimmed)
				}
			}
		}

		file, header, err := r.FormFile("file")
		if err == nil && file != nil {
			defer file.Close()
			if header != nil && header.Size > maxChatImportBytes {
				runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
					"ok":    false,
					"error": "Uploaded file exceeds 10 MB limit.",
				})
				return
			}
			buf, rErr := io.ReadAll(io.LimitReader(file, maxChatImportBytes+1))
			if rErr != nil {
				runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
					"ok":    false,
					"error": "Failed to read uploaded file.",
				})
				return
			}
			if len(buf) > maxChatImportBytes {
				runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
					"ok":    false,
					"error": "Uploaded file exceeds 10 MB limit.",
				})
				return
			}
			fname := ""
			ftype := ""
			if header != nil {
				fname = strings.ToLower(header.Filename)
				ftype = strings.ToLower(header.Header.Get("Content-Type"))
			}
			if strings.HasSuffix(fname, ".zip") || strings.Contains(ftype, "zip") {
				extracted := extractChatTextFromZipBytesGo(buf)
				if extracted == "" {
					runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
						"ok":    false,
						"error": "Could not find a WhatsApp .txt chat file inside this .zip archive.",
					})
					return
				}
				rawText = extracted
			} else {
				rawText = string(buf)
			}
		} else {
			rawText = strings.TrimSpace(r.FormValue("rawText"))
		}
	} else {
		rawBytes, _ := runtime.ReadLimitedBody(r, maxChatImportBytes)
		var body struct {
			CustomerPhone       string `json:"customerPhone"`
			CustomerName        string `json:"customerName"`
			BusinessSenderNames any    `json:"businessSenderNames"`
			RawText             string `json:"rawText"`
		}
		_ = json.Unmarshal(rawBytes, &body)
		customerPhone = strings.TrimSpace(body.CustomerPhone)
		customerName = strings.TrimSpace(body.CustomerName)
		rawText = body.RawText
		switch v := body.BusinessSenderNames.(type) {
		case []any:
			for _, elem := range v {
				if s := strings.TrimSpace(jdCleanStr(elem, 200)); s != "" {
					businessSenderNames = append(businessSenderNames, s)
				}
			}
		case string:
			for _, part := range strings.Split(v, ",") {
				if trimmed := strings.TrimSpace(part); trimmed != "" {
					businessSenderNames = append(businessSenderNames, trimmed)
				}
			}
		}
	}

	if strings.TrimSpace(rawText) == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "Please attach a WhatsApp Export Chat (.txt or .zip) file or paste chat text.",
		})
		return
	}

	status, payload := importWhatsAppChatTranscriptPG(
		r.Context(), a, customerPhone, customerName, businessSenderNames, rawText, user.Name,
	)
	if status != http.StatusOK {
		runtime.WriteJSON(w, status, map[string]any{
			"ok":    false,
			"error": firstNonEmptyStr(jdCleanStr(payload["error"], 400), "Could not import WhatsApp chat."),
		})
		return
	}

	invalidateOperationalReadCachesPG(a)
	invalidateContactsMetaRedisPG(r.Context(), a)
	if a.Hub != nil {
		if cid, _ := payload["conversationId"].(string); cid != "" {
			invalidateConversationDetailCachePG(a, cid)
			a.Hub.Emit("conversation:updated", map[string]any{
				"conversationId": cid,
				"importedCount":  payload["importedCount"],
			})
		}
	}

	runtime.WriteJSON(w, http.StatusOK, payload)
}
