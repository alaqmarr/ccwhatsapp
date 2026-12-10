package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"golang.org/x/sync/errgroup"

	"ccwhatsapp-go-api/internal/auth"
)

type InternalTeamPhoneEntry struct {
	Role  string
	Label string
	Name  string
}

var defaultOwnerNumbers = []string{
	"919849050752",
	"9618443558",
	"918977765660",
	"917337222874",
}

func phoneSuffix10(raw string) string {
	var b strings.Builder
	for i := 0; i < len(raw); i++ {
		c := raw[i]
		if c >= '0' && c <= '9' {
			b.WriteByte(c)
		}
	}
	digits := b.String()
	if len(digits) >= 10 {
		return digits[len(digits)-10:]
	}
	return digits
}

func roleToFriendlyLabel(role string) string {
	switch strings.ToUpper(strings.TrimSpace(role)) {
	case "DEV":
		return "Dev"
	case "SUPERADMIN":
		return "Owner / Admin"
	case "ADMIN":
		return "Admin"
	case "MANAGER":
		return "Manager"
	default:
		return "Staff"
	}
}

func (a *App) getInternalTeamPhoneMap(ctx context.Context) map[string]InternalTeamPhoneEntry {
	a.teamMapMu.RLock()
	if a.teamMapCached != nil && time.Now().Before(a.teamMapExpires) {
		cached := a.teamMapCached
		a.teamMapMu.RUnlock()
		return cached
	}
	a.teamMapMu.RUnlock()

	m := make(map[string]InternalTeamPhoneEntry)
	if a.Pool != nil {
		rows, err := a.Pool.Query(ctx, `
			SELECT name, role, whatsapp_number
			FROM core_auth.users
			WHERE role != 'CLIENT'
			  AND whatsapp_number IS NOT NULL
			  AND TRIM(whatsapp_number) != ''
		`)
		if err == nil {
			defer rows.Close()
			for rows.Next() {
				var name, role, waNum string
				if rows.Scan(&name, &role, &waNum) == nil {
					sfx := phoneSuffix10(waNum)
					if len(sfx) < 10 {
						continue
					}
					upperRole := strings.ToUpper(strings.TrimSpace(role))
					if upperRole == "" {
						upperRole = "STAFF"
					}
					label := roleToFriendlyLabel(upperRole)
					cleanName := strings.TrimSpace(name)
					if cleanName == "" {
						cleanName = label
					}
					m[sfx] = InternalTeamPhoneEntry{Role: upperRole, Label: label, Name: cleanName}
				}
			}
		}
	}

	allOwners := make([]string, 0, len(defaultOwnerNumbers)+4)
	allOwners = append(allOwners, defaultOwnerNumbers...)
	if a.Cfg.OwnerWhatsAppRaw != "" {
		for _, tok := range strings.FieldsFunc(a.Cfg.OwnerWhatsAppRaw, func(r rune) bool {
			return r == ',' || r == ' ' || r == ';' || r == '\t'
		}) {
			if tok != "" {
				allOwners = append(allOwners, tok)
			}
		}
	}
	for _, op := range allOwners {
		sfx := phoneSuffix10(op)
		if len(sfx) < 10 {
			continue
		}
		if _, exists := m[sfx]; !exists {
			m[sfx] = InternalTeamPhoneEntry{Role: "SUPERADMIN", Label: "Owner / Admin", Name: "Owner Desk"}
		}
	}

	a.teamMapMu.Lock()
	a.teamMapCached = m
	a.teamMapExpires = time.Now().Add(30 * time.Second)
	a.teamMapMu.Unlock()
	return m
}

type conversationCollaborator struct {
	StaffID   string  `json:"staffId"`
	StaffName string  `json:"staffName"`
	AddedBy   *string `json:"addedBy,omitempty"`
	AddedAt   *string `json:"addedAt,omitempty"`
}

func parseCollaborators(raw string) []conversationCollaborator {
	if strings.TrimSpace(raw) == "" {
		return []conversationCollaborator{}
	}
	var items []struct {
		StaffID   string `json:"staffId"`
		StaffName string `json:"staffName"`
		AddedBy   string `json:"addedBy"`
		AddedAt   string `json:"addedAt"`
	}
	if err := json.Unmarshal([]byte(raw), &items); err != nil {
		return []conversationCollaborator{}
	}
	seen := make(map[string]bool)
	out := make([]conversationCollaborator, 0, len(items))
	for _, it := range items {
		sid := strings.TrimSpace(it.StaffID)
		if sid == "" || sid == "ACRIO" || seen[sid] {
			continue
		}
		seen[sid] = true
		sname := strings.TrimSpace(it.StaffName)
		if sname == "" {
			sname = sid
		}
		var ab, aa *string
		if it.AddedBy != "" {
			v := it.AddedBy
			ab = &v
		}
		if it.AddedAt != "" {
			v := it.AddedAt
			aa = &v
		}
		out = append(out, conversationCollaborator{
			StaffID:   sid,
			StaffName: sname,
			AddedBy:   ab,
			AddedAt:   aa,
		})
	}
	return out
}

func normalizeAudienceTab(raw string) string {
	norm := strings.ToLower(strings.TrimSpace(raw))
	norm = strings.ReplaceAll(norm, " ", "_")
	norm = strings.ReplaceAll(norm, "-", "_")
	switch norm {
	case "staff", "admin", "staff_admin", "team":
		return "STAFF_ADMIN"
	case "customers", "customer":
		return "CUSTOMERS"
	default:
		return ""
	}
}

func classifyAudience(customerPhone string, tags []string, smartCategory string, teamMap map[string]InternalTeamPhoneEntry) (bool, *string) {
	sfx := phoneSuffix10(customerPhone)
	if len(sfx) >= 10 {
		if matched, ok := teamMap[sfx]; ok {
			lbl := matched.Label
			return true, &lbl
		}
	}
	if strings.EqualFold(strings.TrimSpace(smartCategory), "INTERNAL_STAFF") {
		lbl := "Staff & Admin"
		return true, &lbl
	}
	for _, t := range tags {
		lt := strings.ToLower(strings.TrimSpace(t))
		if lt == "internal_staff" || lt == "owner_desk" || lt == "staff_chat" {
			lbl := "Staff & Admin"
			return true, &lbl
		}
	}
	return false, nil
}

type conversationSummaryItem struct {
	ID                    string                     `json:"id"`
	CustomerPhone         string                     `json:"customerPhone"`
	CustomerName          string                     `json:"customerName"`
	CustomerID            *string                    `json:"customerId"`
	Status                string                     `json:"status"`
	Priority              string                     `json:"priority"`
	SmartCategory         string                     `json:"smartCategory"`
	AssignedStaffID       *string                    `json:"assignedStaffId"`
	AssignedStaffName     *string                    `json:"assignedStaffName"`
	AssignedTeamID        *string                    `json:"assignedTeamId"`
	AssignedTeamName      *string                    `json:"assignedTeamName"`
	EscalationLevel       string                     `json:"escalationLevel"`
	WaitingSince          *string                    `json:"waitingSince"`
	LastResponseSeconds   *float64                   `json:"lastResponseSeconds"`
	EscalatedAt           *string                    `json:"escalatedAt"`
	UnreadCount           int64                      `json:"unreadCount"`
	LastMessagePreview    string                     `json:"lastMessagePreview"`
	LastMessageAt         string                     `json:"lastMessageAt"`
	LastMessageDirection  *string                    `json:"lastMessageDirection"`
	LastMessageStatus     *string                    `json:"lastMessageStatus"`
	WindowExpiresAt       *string                    `json:"windowExpiresAt"`
	ResolutionSummary     *string                    `json:"resolutionSummary"`
	ResolvedByName        *string                    `json:"resolvedByName"`
	Tags                  []string                   `json:"tags"`
	PinnedAt              *string                    `json:"pinnedAt"`
	Collaborators         []conversationCollaborator `json:"collaborators"`
	IsInternalTeamChat    bool                       `json:"isInternalTeamChat"`
	InternalTeamRole      *string                    `json:"internalTeamRole"`
}

func (a *App) handleConversationsCollection(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		a.proxyToNext(w, r)
		return
	}
	user := a.currentUser(r.Context(), r, false)
	if user == nil || !auth.HasPermission(user.Role, "inbox:view", user.Status) {
		writeJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Active staff access required."})
		return
	}
	if a.Pool == nil {
		a.proxyToNext(w, r)
		return
	}

	q := r.URL.Query()
	statusFilter := q.Get("status")
	if statusFilter == "" {
		statusFilter = "ALL"
	}
	categoryFilter := q.Get("category")
	if categoryFilter == "" {
		categoryFilter = "ALL"
	}
	teamFilter := q.Get("teamId")
	if teamFilter == "" {
		teamFilter = "ALL"
	}
	waitingOnly := q.Get("waiting") == "1"
	acrioOnly := q.Get("acrio") == "1"
	mineOnly := q.Get("mine") == "1"
	staffFilter := q.Get("staffId")
	if staffFilter == "" {
		staffFilter = "ALL"
	}
	activeOnly := q.Get("activeOnly") == "1"
	audienceTabFilter := normalizeAudienceTab(q.Get("audience"))
	searchQuery := strings.TrimSpace(q.Get("q"))
	limit := 400
	if rawLim := strings.TrimSpace(q.Get("limit")); rawLim != "" {
		if n, err := strconv.Atoi(rawLim); err == nil {
			limit = n
		}
	}
	if limit < 50 {
		limit = 50
	}
	if limit > 1000 {
		limit = 1000
	}

	var where []string
	var args []any
	addParam := func(val any) string {
		args = append(args, val)
		return fmt.Sprintf("$%d", len(args))
	}

	if statusFilter != "ALL" {
		where = append(where, "c.status = "+addParam(statusFilter))
	}
	if activeOnly || waitingOnly || acrioOnly {
		where = append(where, "c.status != 'RESOLVED'")
	}
	if categoryFilter != "ALL" {
		where = append(where, "c.smart_category = "+addParam(categoryFilter))
	}
	if teamFilter != "ALL" {
		where = append(where, "c.assigned_team_id = "+addParam(teamFilter))
	}
	if waitingOnly {
		where = append(where, "c.waiting_since IS NOT NULL")
	}
	if acrioOnly {
		where = append(where, "c.assigned_staff_id = 'ACRIO'")
	}
	if searchQuery != "" {
		like := "%" + searchQuery + "%"
		p := addParam(like)
		where = append(where, fmt.Sprintf("(c.customer_name ILIKE %s OR c.customer_phone ILIKE %s OR c.last_message_preview ILIKE %s)", p, p, p))
	}

	whereSQL := ""
	if len(where) > 0 {
		whereSQL = "WHERE " + strings.Join(where, " AND ")
	}
	limitParam := addParam(limit)

	sqlStr := fmt.Sprintf(`
		SELECT c.id, c.customer_phone, c.customer_name, c.customer_id, c.status, c.priority,
		       c.smart_category, c.assigned_staff_id, c.assigned_staff_name,
		       c.assigned_team_id, c.assigned_team_name, c.escalation_level,
		       c.waiting_since, c.last_response_seconds, c.escalated_at,
		       COALESCE(c.unread_count, 0), COALESCE(c.last_message_preview, ''),
		       c.last_message_at, c.last_message_direction, c.last_message_status,
		       c.window_expires_at, c.resolution_summary, c.resolved_by_name,
		       COALESCE(c.tags_json, '[]'), c.pinned_at, COALESCE(c.collaborators_json, '[]')
		FROM conversations.conversations c
		%s
		ORDER BY
			CASE WHEN c.pinned_at IS NOT NULL THEN 0 ELSE 1 END,
			c.pinned_at DESC NULLS LAST,
			NULLIF(c.last_message_at, '')::timestamptz DESC NULLS LAST,
			c.last_message_at DESC
		LIMIT %s
	`, whereSQL, limitParam)

	var (
		rowsData        []conversationSummaryItem
		missingDirIDs   []string
		internalTeamMap map[string]InternalTeamPhoneEntry
	)

	g, ctx := errgroup.WithContext(r.Context())
	g.Go(func() error {
		rows, err := a.Pool.Query(ctx, sqlStr, args...)
		if err != nil {
			return err
		}
		defer rows.Close()

		for rows.Next() {
			var (
				id, phone, name, status, priority, smartCat, preview, lastAt, tagsJSON, collabJSON string
				custID, staffID, staffName, teamID, teamName, escLevel, waitSince, escAt          *string
				lastDir, lastStatus, winExp, resSum, resBy, pinnedAt                                *string
				lastRespSec                                                                         *float64
				unreadCnt                                                                           int64
			)
			if err := rows.Scan(
				&id, &phone, &name, &custID, &status, &priority,
				&smartCat, &staffID, &staffName,
				&teamID, &teamName, &escLevel,
				&waitSince, &lastRespSec, &escAt,
				&unreadCnt, &preview,
				&lastAt, &lastDir, &lastStatus,
				&winExp, &resSum, &resBy,
				&tagsJSON, &pinnedAt, &collabJSON,
			); err != nil {
				return err
			}

			var parsedTags []string
			if err := json.Unmarshal([]byte(tagsJSON), &parsedTags); err != nil || parsedTags == nil {
				parsedTags = []string{}
			}

			esc := "P0"
			if escLevel != nil && *escLevel != "" {
				esc = *escLevel
			}
			if lastDir == nil || lastStatus == nil {
				missingDirIDs = append(missingDirIDs, id)
			}

			rowsData = append(rowsData, conversationSummaryItem{
				ID:                   id,
				CustomerPhone:        phone,
				CustomerName:         name,
				CustomerID:           custID,
				Status:               status,
				Priority:             priority,
				SmartCategory:        smartCat,
				AssignedStaffID:      staffID,
				AssignedStaffName:    staffName,
				AssignedTeamID:       teamID,
				AssignedTeamName:     teamName,
				EscalationLevel:      esc,
				WaitingSince:         waitSince,
				LastResponseSeconds:  lastRespSec,
				EscalatedAt:          escAt,
				UnreadCount:          unreadCnt,
				LastMessagePreview:   preview,
				LastMessageAt:        lastAt,
				LastMessageDirection: lastDir,
				LastMessageStatus:    lastStatus,
				WindowExpiresAt:      winExp,
				ResolutionSummary:    resSum,
				ResolvedByName:       resBy,
				Tags:                 parsedTags,
				PinnedAt:             pinnedAt,
				Collaborators:        parseCollaborators(collabJSON),
			})
		}
		return rows.Err()
	})

	g.Go(func() error {
		internalTeamMap = a.getInternalTeamPhoneMap(ctx)
		return nil
	})

	if err := g.Wait(); err != nil {
		a.proxyToNext(w, r)
		return
	}

	if len(missingDirIDs) > 0 {
		type fbPair struct{ dir, status string }
		fbMap := make(map[string]fbPair, len(missingDirIDs))
		for i := 0; i < len(missingDirIDs); i += 400 {
			end := i + 400
			if end > len(missingDirIDs) {
				end = len(missingDirIDs)
			}
			chunk := missingDirIDs[i:end]
			fbRows, err := a.Pool.Query(r.Context(), `
				SELECT conversation_id, direction, delivery_status
				FROM (
					SELECT conversation_id, direction, delivery_status,
					       ROW_NUMBER() OVER (PARTITION BY conversation_id ORDER BY created_at DESC, id DESC) AS rn
					FROM conversations.messages
					WHERE conversation_id = ANY($1)
					  AND direction IN ('INBOUND', 'OUTBOUND')
				) sub
				WHERE rn = 1
			`, chunk)
			if err == nil {
				for fbRows.Next() {
					var cid, dir, st string
					if fbRows.Scan(&cid, &dir, &st) == nil {
						fbMap[cid] = fbPair{dir: dir, status: st}
					}
				}
				fbRows.Close()
			}
		}
		for i := range rowsData {
			if fb, ok := fbMap[rowsData[i].ID]; ok {
				if rowsData[i].LastMessageDirection == nil {
					d := fb.dir
					rowsData[i].LastMessageDirection = &d
				}
				if rowsData[i].LastMessageStatus == nil {
					s := fb.status
					rowsData[i].LastMessageStatus = &s
				}
			}
		}
	}

	filtered := make([]conversationSummaryItem, 0, len(rowsData))
	for _, c := range rowsData {
		isInternal, internalRole := classifyAudience(c.CustomerPhone, c.Tags, c.SmartCategory, internalTeamMap)
		c.IsInternalTeamChat = isInternal
		c.InternalTeamRole = internalRole

		if mineOnly {
			isMine := c.AssignedStaffID != nil && *c.AssignedStaffID == user.ID
			if !isMine {
				for _, cb := range c.Collaborators {
					if cb.StaffID == user.ID {
						isMine = true
						break
					}
				}
			}
			if !isMine {
				continue
			}
		}
		if staffFilter != "ALL" {
			matchesStaff := c.AssignedStaffID != nil && *c.AssignedStaffID == staffFilter
			if !matchesStaff {
				for _, cb := range c.Collaborators {
					if cb.StaffID == staffFilter {
						matchesStaff = true
						break
					}
				}
			}
			if !matchesStaff {
				continue
			}
		}
		if audienceTabFilter == "STAFF_ADMIN" && !c.IsInternalTeamChat {
			continue
		}
		if audienceTabFilter == "CUSTOMERS" && c.IsInternalTeamChat {
			continue
		}
		filtered = append(filtered, c)
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":            true,
		"conversations": filtered,
	})
}

type messageItem struct {
	ID              string          `json:"id"`
	Direction       string          `json:"direction"`
	SenderType      string          `json:"senderType"`
	SenderName      string          `json:"senderName"`
	MessageType     string          `json:"messageType"`
	BillingCategory string          `json:"billingCategory"`
	Body            string          `json:"body"`
	TemplateName    *string         `json:"templateName"`
	WaMessageID     *string         `json:"waMessageId"`
	DeliveryStatus  string          `json:"deliveryStatus"`
	CreatedAt       string          `json:"createdAt"`
	Metadata        json.RawMessage `json:"metadata"`
}

func decodeMetadataRaw(raw *string) json.RawMessage {
	if raw == nil || strings.TrimSpace(*raw) == "" {
		return json.RawMessage("null")
	}
	trimmed := strings.TrimSpace(*raw)
	if !json.Valid([]byte(trimmed)) {
		return json.RawMessage("null")
	}
	return json.RawMessage(trimmed)
}

func (a *App) fetchConversationMessagesPage(ctx context.Context, sqlStr string, args ...any) ([]messageItem, error) {
	rows, err := a.Pool.Query(ctx, sqlStr, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]messageItem, 0, 64)
	for rows.Next() {
		var (
			id, dir, sType, sName, mType, billCat, body, delStatus, createdAt string
			tplName, waMsgID, metaRaw                                         *string
		)
		if err := rows.Scan(&id, &dir, &sType, &sName, &mType, &billCat, &body, &tplName, &waMsgID, &delStatus, &createdAt, &metaRaw); err != nil {
			return nil, err
		}
		out = append(out, messageItem{
			ID:              id,
			Direction:       dir,
			SenderType:      sType,
			SenderName:      sName,
			MessageType:     mType,
			BillingCategory: billCat,
			Body:            body,
			TemplateName:    tplName,
			WaMessageID:     waMsgID,
			DeliveryStatus:  delStatus,
			CreatedAt:       createdAt,
			Metadata:        decodeMetadataRaw(metaRaw),
		})
	}
	return out, rows.Err()
}

type sharedMediaItem struct {
	ID                string   `json:"id"`
	CustomerPhone     string   `json:"customerPhone"`
	ConversationID    *string  `json:"conversationId"`
	MessageID         *string  `json:"messageId"`
	WaMediaID         *string  `json:"waMediaId"`
	LocalMediaID      *string  `json:"localMediaId"`
	MediaURL          *string  `json:"mediaUrl"`
	DownloadURL       *string  `json:"downloadUrl"`
	ItemKind          string   `json:"itemKind"`
	Title             string   `json:"title"`
	Caption           string   `json:"caption"`
	MimeType          string   `json:"mimeType"`
	FileSizeBytes     *int64   `json:"fileSizeBytes"`
	Latitude          *float64 `json:"latitude"`
	Longitude         *float64 `json:"longitude"`
	LocationAddress   string   `json:"locationAddress"`
	MapsURL           string   `json:"mapsUrl"`
	SourceType        string   `json:"sourceType"`
	SourceLabel       string   `json:"sourceLabel"`
	ReceivedViaPhone  string   `json:"receivedViaPhone"`
	ReceivedViaName   string   `json:"receivedViaName"`
	AssignedStaffID   *string  `json:"assignedStaffId"`
	AssignedStaffName *string  `json:"assignedStaffName"`
	LeadContext       string   `json:"leadContext"`
	CreatedAt         string   `json:"createdAt"`
}

func (a *App) fetchSharedMediaVaultFast(ctx context.Context, customerPhone string) []sharedMediaItem {
	sfx := phoneSuffix10(customerPhone)
	rows, err := a.Pool.Query(ctx, `
		SELECT id, customer_phone, conversation_id, message_id, wa_media_id, local_media_id,
		       item_kind, COALESCE(title, ''), COALESCE(caption, ''), COALESCE(mime_type, ''),
		       file_size_bytes, latitude, longitude, COALESCE(location_address, ''),
		       COALESCE(maps_url, ''), COALESCE(source_type, 'CLIENT_DIRECT'),
		       COALESCE(source_label, 'Shared on WhatsApp'),
		       COALESCE(received_via_phone, ''), COALESCE(received_via_name, ''),
		       assigned_staff_id, assigned_staff_name, COALESCE(lead_context, ''), created_at
		FROM conversations.customer_shared_media
		WHERE customer_phone = $1 OR ($2 != '' AND customer_phone LIKE $3)
		ORDER BY created_at DESC
		LIMIT 250
	`, customerPhone, sfx, "%"+sfx)
	if err != nil {
		return []sharedMediaItem{}
	}
	defer rows.Close()

	out := make([]sharedMediaItem, 0)
	for rows.Next() {
		var it sharedMediaItem
		var rawKind string
		if err := rows.Scan(
			&it.ID, &it.CustomerPhone, &it.ConversationID, &it.MessageID, &it.WaMediaID, &it.LocalMediaID,
			&rawKind, &it.Title, &it.Caption, &it.MimeType,
			&it.FileSizeBytes, &it.Latitude, &it.Longitude, &it.LocationAddress,
			&it.MapsURL, &it.SourceType, &it.SourceLabel,
			&it.ReceivedViaPhone, &it.ReceivedViaName,
			&it.AssignedStaffID, &it.AssignedStaffName, &it.LeadContext, &it.CreatedAt,
		); err != nil {
			continue
		}
		upperKind := strings.ToUpper(strings.TrimSpace(rawKind))
		if upperKind == "LOCATION_CARD" {
			upperKind = "LOCATION"
		}
		if upperKind != "IMAGE" && upperKind != "VIDEO" && upperKind != "DOCUMENT" && upperKind != "AUDIO" && upperKind != "LOCATION" {
			upperKind = "DOCUMENT"
		}
		it.ItemKind = upperKind
		it.Title = strings.TrimSpace(it.Title)
		it.Caption = strings.TrimSpace(it.Caption)
		it.MimeType = strings.TrimSpace(it.MimeType)
		it.LocationAddress = strings.TrimSpace(it.LocationAddress)
		it.MapsURL = strings.TrimSpace(it.MapsURL)
		it.SourceLabel = strings.TrimSpace(it.SourceLabel)
		if it.SourceLabel == "" {
			it.SourceLabel = "Shared on WhatsApp"
		}
		it.ReceivedViaPhone = strings.TrimSpace(it.ReceivedViaPhone)
		it.ReceivedViaName = strings.TrimSpace(it.ReceivedViaName)
		it.LeadContext = strings.TrimSpace(it.LeadContext)

		var mediaID string
		if it.LocalMediaID != nil && strings.TrimSpace(*it.LocalMediaID) != "" {
			mediaID = strings.TrimSpace(*it.LocalMediaID)
		} else if it.WaMediaID != nil && strings.TrimSpace(*it.WaMediaID) != "" {
			mediaID = strings.TrimSpace(*it.WaMediaID)
		}
		if upperKind != "LOCATION" && mediaID != "" {
			enc := url.PathEscape(mediaID)
			mu := "/api/media/" + enc
			du := "/api/media/" + enc + "?download=1"
			if it.Title != "" {
				du += "&filename=" + url.QueryEscape(it.Title)
			}
			it.MediaURL = &mu
			it.DownloadURL = &du
		}
		if it.Title == "" {
			switch upperKind {
			case "LOCATION":
				it.Title = "Shared Location"
			case "IMAGE":
				it.Title = "Photo"
			case "VIDEO":
				it.Title = "Video"
			case "AUDIO":
				it.Title = "Voice Note"
			default:
				it.Title = "Document"
			}
		}
		out = append(out, it)
	}
	return out
}

func (a *App) handleConversationItem(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		a.proxyToNext(w, r)
		return
	}
	id := strings.TrimSpace(strings.TrimPrefix(r.URL.Path, "/api/conversations/"))
	if id == "" || strings.Contains(id, "/") {
		a.proxyToNext(w, r)
		return
	}
	q := r.URL.Query()
	mode := q.Get("mode")
	includeDrawer := q.Get("includeDrawer") != "0"

	// Drawer hydration involves external catalog/website enquiry calls; keep in Next.js
	if mode == "drawer" || (mode != "older" && includeDrawer) {
		a.proxyToNext(w, r)
		return
	}

	user := a.currentUser(r.Context(), r, false)
	if user == nil || !auth.HasPermission(user.Role, "inbox:view", user.Status) {
		writeJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Forbidden"})
		return
	}
	if a.Pool == nil {
		a.proxyToNext(w, r)
		return
	}

	beforeCursor := strings.TrimSpace(q.Get("before"))
	if mode == "older" && beforeCursor != "" {
		olderMsgs, err := a.fetchConversationMessagesPage(r.Context(), `
			SELECT id, direction, sender_type, sender_name, message_type, billing_category,
			       body, template_name, wa_message_id, delivery_status, created_at, metadata_json
			FROM (
				SELECT id, direction, sender_type, sender_name, message_type, billing_category,
				       body, template_name, wa_message_id, delivery_status, created_at, metadata_json
				FROM conversations.messages
				WHERE conversation_id = $1 AND created_at < $2
				ORDER BY created_at DESC
				LIMIT 151
			) sub
			ORDER BY created_at ASC
		`, id, beforeCursor)
		if err != nil {
			a.proxyToNext(w, r)
			return
		}
		hasOlder := len(olderMsgs) > 150
		if hasOlder {
			olderMsgs = olderMsgs[len(olderMsgs)-150:]
		}
		var oldestCursor *string
		if len(olderMsgs) > 0 {
			c := olderMsgs[0].CreatedAt
			oldestCursor = &c
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"ok":                  true,
			"messages":            olderMsgs,
			"hasOlderMessages":    hasOlder,
			"oldestMessageCursor": oldestCursor,
		})
		return
	}

	var (
		convID, customerPhone, customerName, status, priority, smartCategory string
		assignedStaffID, assignedStaffName, assignedTeamID, assignedTeamName *string
		escLevel, waitSince, escAt, resSummary, resByName, winExp, pinnedAt  *string
		lastRespSec                                                          *float64
		collabJSON                                                           string
		unreadCount                                                          int64
	)
	err := a.Pool.QueryRow(r.Context(), `
		SELECT id, customer_phone, customer_name, status, priority, smart_category,
		       assigned_staff_id, assigned_staff_name, assigned_team_id, assigned_team_name,
		       escalation_level, waiting_since, last_response_seconds, escalated_at,
		       resolution_summary, resolved_by_name, window_expires_at,
		       COALESCE(collaborators_json, '[]'), COALESCE(unread_count, 0), pinned_at
		FROM conversations.conversations WHERE id = $1 LIMIT 1
	`, id).Scan(
		&convID, &customerPhone, &customerName, &status, &priority, &smartCategory,
		&assignedStaffID, &assignedStaffName, &assignedTeamID, &assignedTeamName,
		&escLevel, &waitSince, &lastRespSec, &escAt,
		&resSummary, &resByName, &winExp,
		&collabJSON, &unreadCount, &pinnedAt,
	)
	if err != nil {
		writeJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Conversation not found."})
		return
	}

	isPrefetch := q.Get("prefetch") == "1"
	shouldClearUnread := !isPrefetch && unreadCount > 0

	type assignmentRow struct {
		ID                     string   `json:"id"`
		ConversationID         string   `json:"conversationId"`
		FromStaffID            *string  `json:"fromStaffId"`
		FromStaffName          *string  `json:"fromStaffName"`
		FromTeamName           *string  `json:"fromTeamName"`
		ToStaffID              *string  `json:"toStaffId"`
		ToStaffName            string   `json:"toStaffName"`
		ToTeamID               *string  `json:"toTeamId"`
		ToTeamName             string   `json:"toTeamName"`
		EscalationLevel        string   `json:"escalationLevel"`
		AssignmentSource       string   `json:"assignmentSource"`
		AssignedByName         string   `json:"assignedByName"`
		Reason                 string   `json:"reason"`
		AssignedAt             string   `json:"assignedAt"`
		FirstResponseAt        *string  `json:"firstResponseAt"`
		FirstResponseSeconds   *float64 `json:"firstResponseSeconds"`
		FirstResponseMessageID *string  `json:"firstResponseMessageId"`
		EndedAt                *string  `json:"endedAt"`
		Outcome                string   `json:"outcome"`
	}
	type teamRow struct {
		ID            string `json:"id"`
		Name          string `json:"name"`
		BrandScope    string `json:"brandScope"`
		P0WaitMinutes int64  `json:"p0WaitMinutes"`
		P1WaitMinutes int64  `json:"p1WaitMinutes"`
	}

	var (
		messages    []messageItem
		assignments = []assignmentRow{}
		teams       = []teamRow{}
		sharedMedia = []sharedMediaItem{}
	)

	g, ctx := errgroup.WithContext(r.Context())
	g.Go(func() error {
		msgs, mErr := a.fetchConversationMessagesPage(ctx, `
			SELECT id, direction, sender_type, sender_name, message_type, billing_category,
			       body, template_name, wa_message_id, delivery_status, created_at, metadata_json
			FROM (
				SELECT id, direction, sender_type, sender_name, message_type, billing_category,
				       body, template_name, wa_message_id, delivery_status, created_at, metadata_json
				FROM conversations.messages
				WHERE conversation_id = $1
				ORDER BY created_at DESC
				LIMIT 251
			) sub
			ORDER BY created_at ASC
		`, id)
		if mErr != nil {
			return mErr
		}
		messages = msgs
		return nil
	})

	g.Go(func() error {
		rows, qErr := a.Pool.Query(ctx, `
			SELECT id, conversation_id, from_staff_id, from_staff_name, from_team_name,
			       to_staff_id, COALESCE(to_staff_name, ''), to_team_id, COALESCE(to_team_name, ''),
			       COALESCE(escalation_level, 'P0'), COALESCE(assignment_source, 'MANUAL_ASSIGN'),
			       COALESCE(assigned_by_name, 'System'), COALESCE(reason, ''), assigned_at,
			       first_response_at, first_response_seconds, first_response_message_id,
			       ended_at, COALESCE(outcome, 'ACTIVE')
			FROM conversations.conversation_assignments
			WHERE conversation_id = $1
			ORDER BY assigned_at DESC
		`, id)
		if qErr != nil {
			return qErr
		}
		defer rows.Close()
		for rows.Next() {
			var ar assignmentRow
			if sErr := rows.Scan(
				&ar.ID, &ar.ConversationID, &ar.FromStaffID, &ar.FromStaffName, &ar.FromTeamName,
				&ar.ToStaffID, &ar.ToStaffName, &ar.ToTeamID, &ar.ToTeamName,
				&ar.EscalationLevel, &ar.AssignmentSource, &ar.AssignedByName, &ar.Reason, &ar.AssignedAt,
				&ar.FirstResponseAt, &ar.FirstResponseSeconds, &ar.FirstResponseMessageID,
				&ar.EndedAt, &ar.Outcome,
			); sErr != nil {
				return sErr
			}
			assignments = append(assignments, ar)
		}
		return rows.Err()
	})

	g.Go(func() error {
		rows, qErr := a.Pool.Query(ctx, `
			SELECT id, name, COALESCE(brand_scope, 'ALL'), COALESCE(p0_wait_minutes, 5), COALESCE(p1_wait_minutes, 12)
			FROM conversations.teams
			ORDER BY priority_rank ASC, name ASC
		`)
		if qErr != nil {
			return qErr
		}
		defer rows.Close()
		for rows.Next() {
			var tr teamRow
			if sErr := rows.Scan(&tr.ID, &tr.Name, &tr.BrandScope, &tr.P0WaitMinutes, &tr.P1WaitMinutes); sErr != nil {
				return sErr
			}
			teams = append(teams, tr)
		}
		return rows.Err()
	})

	g.Go(func() error {
		sharedMedia = a.fetchSharedMediaVaultFast(ctx, customerPhone)
		return nil
	})

	if shouldClearUnread {
		g.Go(func() error {
			_, _ = a.Pool.Exec(ctx, `UPDATE conversations.conversations SET unread_count = 0 WHERE id = $1`, id)
			return nil
		})
	}

	if err := g.Wait(); err != nil {
		a.proxyToNext(w, r)
		return
	}

	hasOlder := len(messages) > 250
	if hasOlder {
		messages = messages[len(messages)-250:]
	}
	var oldestCursor *string
	if len(messages) > 0 {
		c := messages[0].CreatedAt
		oldestCursor = &c
	}
	esc := "P0"
	if escLevel != nil && *escLevel != "" {
		esc = *escLevel
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok":             true,
		"drawerHydrated": false,
		"conversation": map[string]any{
			"id":                  convID,
			"customerPhone":       customerPhone,
			"customerName":        customerName,
			"status":              status,
			"priority":            priority,
			"smartCategory":       smartCategory,
			"assignedStaffId":     assignedStaffID,
			"assignedStaffName":   assignedStaffName,
			"assignedTeamId":      assignedTeamID,
			"assignedTeamName":    assignedTeamName,
			"escalationLevel":     esc,
			"waitingSince":        waitSince,
			"lastResponseSeconds": lastRespSec,
			"escalatedAt":         escAt,
			"resolutionSummary":   resSummary,
			"resolvedByName":      resByName,
			"windowExpiresAt":     winExp,
			"pinnedAt":            pinnedAt,
			"collaborators":       parseCollaborators(collabJSON),
		},
		"messages":            messages,
		"hasOlderMessages":    hasOlder,
		"oldestMessageCursor": oldestCursor,
		"assignments":         assignments,
		"teams":               teams,
		"customer":            nil,
		"orders":              []any{},
		"orderTrackings":      []any{},
		"relations":           []any{},
		"websiteEnquiries":    []any{},
		"acrio":               nil,
		"customLinks":         []any{},
		"sharedMediaVault":    sharedMedia,
	})
}
