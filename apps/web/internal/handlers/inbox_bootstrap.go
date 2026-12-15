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

	"golang.org/x/sync/errgroup"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

type brandTeamMemberPhotoDTO struct {
	Name     string `json:"name"`
	Position string `json:"position,omitempty"`
	Email    string `json:"email,omitempty"`
	Phone    string `json:"phone,omitempty"`
	PhotoURL string `json:"photoUrl"`
}

var (
	inboxTeamPhotoMu         sync.RWMutex
	inboxTeamPhotoCached     []brandTeamMemberPhotoDTO
	inboxTeamPhotoExpires    time.Time
	inboxTeamPhotoRefreshing bool

	reInboxNonDigits    = regexp.MustCompile(`\D+`)
	reInboxTemplateVar  = regexp.MustCompile(`\{\{(\d+)\}\}`)
	reInboxStaffSuffix  = regexp.MustCompile(`(?i)\s*\([^)]+\)\s*$`)
	reInboxGenericNames = regexp.MustCompile(`(?i)^(?:acrio|classic concepts|classic edge|system|support|team|admin|unknown|customer)$`)
)

func normalizeClassicConceptsPhotoURLGo(raw string) string {
	u := strings.TrimSpace(raw)
	if u == "" {
		return ""
	}
	if strings.HasPrefix(u, "//") {
		return "https:" + u
	}
	if strings.HasPrefix(u, "/") {
		return "https://classicconcepts.in" + u
	}
	low := strings.ToLower(u)
	if strings.HasPrefix(low, "http://") || strings.HasPrefix(low, "https://") {
		return u
	}
	return ""
}

func getBrandTeamPhotosCachedGo(ctx context.Context, a *runtime.App) []brandTeamMemberPhotoDTO {
	inboxTeamPhotoMu.RLock()
	cached := inboxTeamPhotoCached
	fresh := cached != nil && time.Now().Before(inboxTeamPhotoExpires)
	refreshing := inboxTeamPhotoRefreshing
	inboxTeamPhotoMu.RUnlock()

	if fresh {
		return append([]brandTeamMemberPhotoDTO(nil), cached...)
	}

	if a != nil && a.Cfg != nil && a.Cfg.NodeEnv == "test" {
		return []brandTeamMemberPhotoDTO{}
	}

	if !refreshing {
		inboxTeamPhotoMu.Lock()
		if !inboxTeamPhotoRefreshing {
			inboxTeamPhotoRefreshing = true
			ccBase := "https://classicconcepts.in"
			if a != nil && a.Cfg != nil && strings.TrimSpace(a.Cfg.ClassicConceptsInternalURL) != "" {
				ccBase = strings.TrimRight(strings.TrimSpace(a.Cfg.ClassicConceptsInternalURL), "/")
			}
			go refreshBrandTeamPhotosAsync(ccBase)
		}
		inboxTeamPhotoMu.Unlock()
	}

	if len(cached) > 0 {
		return append([]brandTeamMemberPhotoDTO(nil), cached...)
	}
	return []brandTeamMemberPhotoDTO{}
}

func refreshBrandTeamPhotosAsync(ccBase string) {
	defer func() {
		inboxTeamPhotoMu.Lock()
		inboxTeamPhotoRefreshing = false
		inboxTeamPhotoMu.Unlock()
	}()

	reqCtx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, ccBase+"/api/brand-info", nil)
	if err != nil {
		return
	}
	resp, err := sharedHTTPClient(2 * time.Second).Do(req)
	if err != nil {
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return
	}
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	var parsed struct {
		Team []struct {
			Name     string `json:"name"`
			Position string `json:"position"`
			Role     string `json:"role"`
			Email    string `json:"email"`
			Phone    string `json:"phone"`
			WhatsApp string `json:"whatsapp"`
			PhotoURL string `json:"photoUrl"`
			PhotoAlt string `json:"photo_url"`
			ImageURL string `json:"imageUrl"`
		} `json:"team"`
	}
	if json.Unmarshal(raw, &parsed) != nil {
		return
	}

	members := make([]brandTeamMemberPhotoDTO, 0, len(parsed.Team))
	for _, m := range parsed.Team {
		photo := normalizeClassicConceptsPhotoURLGo(firstNonEmptyStr(m.PhotoURL, m.PhotoAlt, m.ImageURL))
		name := strings.TrimSpace(m.Name)
		if name == "" || photo == "" {
			continue
		}
		members = append(members, brandTeamMemberPhotoDTO{
			Name:     name,
			Position: strings.TrimSpace(firstNonEmptyStr(m.Position, m.Role)),
			Email:    strings.TrimSpace(m.Email),
			Phone:    strings.TrimSpace(firstNonEmptyStr(m.Phone, m.WhatsApp)),
			PhotoURL: photo,
		})
	}

	inboxTeamPhotoMu.Lock()
	inboxTeamPhotoCached = members
	inboxTeamPhotoExpires = time.Now().Add(5 * time.Minute)
	inboxTeamPhotoMu.Unlock()
}

func matchStaffPhotoFromDirectoryGo(name, email, whatsapp string, members []brandTeamMemberPhotoDTO) *string {
	cleanName := strings.TrimSpace(reInboxStaffSuffix.ReplaceAllString(name, ""))
	if cleanName == "" || reInboxGenericNames.MatchString(cleanName) || len(members) == 0 {
		return nil
	}
	sharedPhones := map[string]bool{"7337220568": true, "7901650662": true, "7901650663": true}
	personalDigits := func(raw string) string {
		d := reInboxNonDigits.ReplaceAllString(raw, "")
		if len(d) < 10 {
			return ""
		}
		sfx := d[len(d)-10:]
		if sharedPhones[sfx] {
			return ""
		}
		return sfx
	}
	if p := personalDigits(whatsapp); p != "" {
		for _, m := range members {
			if personalDigits(m.Phone) == p && m.PhotoURL != "" {
				u := m.PhotoURL
				return &u
			}
		}
	}
	targetEmail := strings.ToLower(strings.TrimSpace(email))
	if targetEmail != "" && !strings.HasPrefix(targetEmail, "sales@") && !strings.HasPrefix(targetEmail, "info@") {
		for _, m := range members {
			if strings.ToLower(strings.TrimSpace(m.Email)) == targetEmail && m.PhotoURL != "" {
				u := m.PhotoURL
				return &u
			}
		}
	}
	normWords := func(s string) string {
		clean := strings.TrimSpace(reInboxStaffSuffix.ReplaceAllString(strings.ToLower(s), ""))
		return strings.Join(strings.Fields(clean), " ")
	}
	targetJoined := normWords(cleanName)
	for _, m := range members {
		if normWords(m.Name) == targetJoined && m.PhotoURL != "" {
			u := m.PhotoURL
			return &u
		}
	}
	return nil
}

func normalizeInboxTemplateVarsGo(name string, headerText *string, bodyText string, raw []waTemplateVarSpecDTO) []waTemplateVarSpecDTO {
	canonicalOrder := map[string]map[int]waTemplateVarSpecDTO{
		"order_confirmed": {
			1:  {Index: 1, Label: "Customer First Name", SourceField: "customer.firstName", SampleValue: "Vikram"},
			2:  {Index: 2, Label: "Order No.", SourceField: "order.latestNumber", SampleValue: "CC-2026-1089"},
			3:  {Index: 3, Label: "Product", SourceField: "order.itemname", SampleValue: "Podium"},
			4:  {Index: 4, Label: "Quantity", SourceField: "order.qty", SampleValue: "1 nos"},
			5:  {Index: 5, Label: "Order Value (₹)", SourceField: "order.ordamt", SampleValue: "5,000"},
			6:  {Index: 6, Label: "Advance Received (₹)", SourceField: "order.paidamt", SampleValue: "1,000"},
			7:  {Index: 7, Label: "Balance (₹)", SourceField: "order.dueamt", SampleValue: "4,000"},
			8:  {Index: 8, Label: "Expected Dispatch", SourceField: "order.dispatchdate", SampleValue: "13 Dec 2026"},
			9:  {Index: 9, Label: "Relationship Manager", SourceField: "order.salesperson", SampleValue: "Shilpa"},
			10: {Index: 10, Label: "Manager Phone", SourceField: "order.salespersonPhone", SampleValue: "+91 8977765662"},
		},
		"cc_production_started": {
			1: {Index: 1, Label: "Customer First Name", SourceField: "customer.firstName", SampleValue: "Vikram"},
			2: {Index: 2, Label: "Order No.", SourceField: "order.latestNumber", SampleValue: "CC-2026-1089"},
		},
		"cc_ready_for_dispatch": {
			1: {Index: 1, Label: "Customer First Name", SourceField: "customer.firstName", SampleValue: "Vikram"},
			2: {Index: 2, Label: "Product", SourceField: "order.itemname", SampleValue: "Podium"},
			3: {Index: 3, Label: "Quantity", SourceField: "order.qty", SampleValue: "1"},
			4: {Index: 4, Label: "Balance Amount (₹)", SourceField: "order.dueamt", SampleValue: "4,000"},
		},
		"cc_order_dispatched": {
			1: {Index: 1, Label: "Customer First Name", SourceField: "customer.firstName", SampleValue: "Vikram"},
			2: {Index: 2, Label: "Courier / Transport", SourceField: "order.courierName", SampleValue: "Delhivery"},
			3: {Index: 3, Label: "Tracking / LR No.", SourceField: "order.awbNo", SampleValue: "AWB5498498498"},
			4: {Index: 4, Label: "Dispatch Date", SourceField: "order.dispatchdate", SampleValue: "12 Dec 2026"},
			5: {Index: 5, Label: "Tracking Link", SourceField: "order.trackingUrl", SampleValue: "https://track.ccapl.cc/CC-2026-1089"},
		},
	}

	seen := make(map[int]bool)
	var indices []int
	for _, m := range reInboxTemplateVar.FindAllStringSubmatch(bodyText, -1) {
		if idx, err := strconv.Atoi(m[1]); err == nil && !seen[idx] {
			seen[idx] = true
			indices = append(indices, idx)
		}
	}
	if len(indices) == 0 {
		if raw == nil {
			return []waTemplateVarSpecDTO{}
		}
		return raw
	}
	sort.Ints(indices)

	rawByIdx := make(map[int]waTemplateVarSpecDTO, len(raw))
	for _, v := range raw {
		rawByIdx[v.Index] = v
	}

	lowName := strings.ToLower(strings.TrimSpace(name))
	hdrStr := ""
	if headerText != nil {
		hdrStr = *headerText
	}
	hasOrderWord := strings.Contains(strings.ToLower(name+" "+hdrStr+" "+bodyText), "order")

	out := make([]waTemplateVarSpecDTO, 0, len(indices))
	for _, idx := range indices {
		if cm, ok := canonicalOrder[lowName]; ok {
			if spec, okSpec := cm[idx]; okSpec {
				out = append(out, spec)
				continue
			}
		}
		if spec, exists := rawByIdx[idx]; exists {
			isStaleOrder := spec.SourceField == "order.latestNumber" || strings.EqualFold(strings.TrimSpace(spec.Label), "order number")
			if (lowName == "cc_contact_form_reply" && idx == 2) || (isStaleOrder && !hasOrderWord) {
				out = append(out, waTemplateVarSpecDTO{
					Index:       idx,
					Label:       "Custom Message",
					SourceField: "custom",
					SampleValue: "Type your reply message for the client",
				})
				continue
			}
			out = append(out, spec)
			continue
		}
		lbl := fmt.Sprintf("Detail %d", idx)
		if idx == 1 {
			lbl = "Customer First Name"
		}
		out = append(out, waTemplateVarSpecDTO{
			Index:       idx,
			Label:       lbl,
			SourceField: "custom",
			SampleValue: "",
		})
	}
	return out
}

func isConvMineGo(c convListItemDTO, currentUserID string) bool {
	if c.AssignedStaffID != nil && *c.AssignedStaffID == currentUserID {
		return true
	}
	for _, cb := range c.Collaborators {
		if cb.StaffID == currentUserID {
			return true
		}
	}
	return false
}

func matchesInboxQuickFilterBootstrapGo(c convListItemDTO, quickFilter, currentUserID string) bool {
	switch quickFilter {
	case "MINE":
		return isConvMineGo(c, currentUserID)
	case "NEEDS_REPLY":
		return c.Status != "RESOLVED" && isConvMineGo(c, currentUserID) && (c.UnreadCount > 0 || (c.WaitingSince != nil && *c.WaitingSince != ""))
	case "ACTIVE":
		return c.Status != "RESOLVED"
	case "LEAD_ASSIGNED":
		return c.Status != "RESOLVED" && c.AssignedStaffID != nil && *c.AssignedStaffID != "" && *c.AssignedStaffID != "ACRIO"
	case "WAITING":
		return c.Status != "RESOLVED" && c.WaitingSince != nil && *c.WaitingSince != ""
	case "EXPIRING_SOON":
		if c.Status == "RESOLVED" || c.WindowExpiresAt == nil || *c.WindowExpiresAt == "" {
			return false
		}
		if t, err := parseISOAny(*c.WindowExpiresAt); err == nil {
			diff := time.Until(t)
			return diff > 0 && diff <= 3*time.Hour
		}
		return false
	case "ACRIO":
		return c.Status != "RESOLVED" && c.AssignedStaffID != nil && *c.AssignedStaffID == "ACRIO"
	case "UNREAD":
		return c.UnreadCount > 0
	case "RESOLVED":
		return c.Status == "RESOLVED"
	default:
		return true
	}
}

func normalizeInboxQuickFilterGo(raw string) string {
	upper := strings.ToUpper(strings.TrimSpace(raw))
	switch upper {
	case "ALL", "MINE", "NEEDS_REPLY", "ACTIVE", "LEAD_ASSIGNED", "WAITING", "EXPIRING_SOON", "ACRIO", "UNREAD", "RESOLVED":
		return upper
	default:
		return ""
	}
}

func pickInitialConversationIDGo(threads []convListItemDTO, currentUserID, selectedConvID, requestedFilter, requestedTab string, canUseChatFilters bool) *string {
	if selectedConvID == "" {
		return nil
	}
	if selectedConvID == "__MY_LEADS__" {
		if requestedTab == "STAFF_ADMIN" {
			return nil
		}
		id := selectedConvID
		return &id
	}
	for _, t := range threads {
		if t.ID != selectedConvID {
			continue
		}
		if requestedTab == "CUSTOMERS" && t.IsInternalTeamChat {
			return nil
		}
		if requestedTab == "STAFF_ADMIN" && !t.IsInternalTeamChat {
			return nil
		}
		if requestedFilter != "" && !matchesInboxQuickFilterBootstrapGo(t, requestedFilter, currentUserID) {
			return nil
		}
		if !canUseChatFilters && !t.IsInternalTeamChat && !isConvMineGo(t, currentUserID) {
			return nil
		}
		id := selectedConvID
		return &id
	}
	return nil
}

func HandleInboxBootstrapGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, ok := requirePermission(a, w, r, "inbox:view")
	if !ok {
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Database unavailable"})
		return
	}
	ensureStaffConvStateSchemaPG(ctx, a)

	q := r.URL.Query()
	requestedChatID := strings.TrimSpace(q.Get("chat"))
	requestedFilter := normalizeInboxQuickFilterGo(q.Get("filter"))
	requestedTab := normalizeInboxAudienceTabGo(q.Get("tab"))

	type rawBootstrapConv struct {
		dto        convListItemDTO
		tagsRaw    *string
		collabsRaw *string
	}

	var (
		rawThreads     = make([]rawBootstrapConv, 0, 81)
		teams          = make([]map[string]any, 0)
		activeStaff    []activeStaffOption
		templates      = make([]map[string]any, 0)
		quickReplies   = make([]map[string]any, 0)
		teamMap        map[string]convInternalPhoneEntry
		brandMembers   []brandTeamMemberPhotoDTO
	)

	const convSelectCols = `
		c.id, COALESCE(c.customer_phone, ''), COALESCE(c.customer_name, ''), c.customer_id,
		COALESCE(c.status, 'OPEN'), COALESCE(c.priority, 'NORMAL'),
		COALESCE(c.smart_category, 'General Enquiry'),
		c.assigned_staff_id, c.assigned_staff_name,
		c.assigned_team_id, c.assigned_team_name,
		COALESCE(c.escalation_level, 'P0'), c.waiting_since,
		c.last_response_seconds, c.escalated_at,
		COALESCE(scs.unread_count, c.unread_count, 0),
		COALESCE(c.last_message_preview, ''), COALESCE(c.last_message_at, ''),
		c.last_message_direction, c.last_message_status,
		c.window_expires_at, c.resolution_summary, c.resolved_by_name,
		c.tags_json, scs.pinned_at, c.collaborators_json
	`

	scanConvRow := func(scan func(dest ...any) error) (rawBootstrapConv, bool) {
		var entry rawBootstrapConv
		if scan(
			&entry.dto.ID, &entry.dto.CustomerPhone, &entry.dto.CustomerName, &entry.dto.CustomerID,
			&entry.dto.Status, &entry.dto.Priority, &entry.dto.SmartCategory,
			&entry.dto.AssignedStaffID, &entry.dto.AssignedStaffName,
			&entry.dto.AssignedTeamID, &entry.dto.AssignedTeamName,
			&entry.dto.EscalationLevel, &entry.dto.WaitingSince,
			&entry.dto.LastResponseSeconds, &entry.dto.EscalatedAt,
			&entry.dto.UnreadCount,
			&entry.dto.LastMessagePreview, &entry.dto.LastMessageAt,
			&entry.dto.LastMessageDirection, &entry.dto.LastMessageStatus,
			&entry.dto.WindowExpiresAt, &entry.dto.ResolutionSummary, &entry.dto.ResolvedByName,
			&entry.tagsRaw, &entry.dto.PinnedAt, &entry.collabsRaw,
		) != nil {
			return rawBootstrapConv{}, false
		}
		return entry, true
	}

	g, gCtx := errgroup.WithContext(ctx)

	var threadsQueryErr error
	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT `+convSelectCols+`
			FROM conversations.conversations c
			LEFT JOIN conversations.staff_conversation_states scs
			  ON scs.conversation_id = c.id AND scs.user_id = $1
			ORDER BY
			  CASE WHEN scs.pinned_at IS NOT NULL THEN 0 ELSE 1 END,
			  scs.pinned_at DESC NULLS LAST,
			  CASE WHEN COALESCE(scs.unread_count, c.unread_count, 0) > 0 THEN 0 ELSE 1 END,
			  c.last_message_at DESC
			LIMIT 80
		`, user.ID)
		if err != nil {
			threadsQueryErr = err
			return err
		}
		defer rows.Close()
		hasRequested := requestedChatID == ""
		for rows.Next() {
			if entry, ok := scanConvRow(rows.Scan); ok {
				if entry.dto.ID == requestedChatID {
					hasRequested = true
				}
				rawThreads = append(rawThreads, entry)
			}
		}
		if !hasRequested && requestedChatID != "" {
			rRow := a.Pool.QueryRow(gCtx, `
				SELECT `+convSelectCols+`
				FROM conversations.conversations c
				LEFT JOIN conversations.staff_conversation_states scs
				  ON scs.conversation_id = c.id AND scs.user_id = $2
				WHERE c.id = $1
				LIMIT 1
			`, requestedChatID, user.ID)
			if entry, ok := scanConvRow(rRow.Scan); ok {
				rawThreads = append(rawThreads, entry)
			}
		}
		return nil
	})

	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT id, COALESCE(name, ''), COALESCE(brand_scope, 'ALL'),
			       COALESCE(priority_rank, 10), COALESCE(p0_wait_minutes, 5), COALESCE(p1_wait_minutes, 12)
			FROM conversations.teams
			ORDER BY COALESCE(priority_rank, 10) ASC, name ASC
		`)
		if err != nil {
			return nil
		}
		defer rows.Close()
		for rows.Next() {
			var id, name, scope string
			var rank, p0, p1 int64
			if rows.Scan(&id, &name, &scope, &rank, &p0, &p1) == nil {
				teams = append(teams, map[string]any{
					"id":           id,
					"name":         name,
					"brandScope":   scope,
					"priorityRank": rank,
					"p0WaitMinutes": p0,
					"p1WaitMinutes": p1,
				})
			}
		}
		return nil
	})

	g.Go(func() error {
		activeStaff = listActiveNonClientStaffPG(gCtx, a)
		return nil
	})

	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT id, COALESCE(name, ''), COALESCE(category, 'UTILITY'), COALESCE(language, 'en'), header_text,
			       COALESCE(header_type, 'NONE'), header_media_url,
			       COALESCE(body_text, ''), footer_text, cta_url,
			       COALESCE(buttons_json, '[]'), COALESCE(variables_schema_json, '[]')
			FROM marketing.templates
			WHERE approval_status = 'APPROVED'
			ORDER BY
			  CASE WHEN category = 'UTILITY' THEN 0
			       WHEN category = 'MARKETING' THEN 1
			       ELSE 2 END,
			  name ASC
		`)
		if err != nil {
			return nil
		}
		defer rows.Close()
		for rows.Next() {
			var (
				id, name, cat, lang, hType, bodyText, btnsJSON, varsJSON string
				hText, hMedia, fText, cURL                               *string
			)
			if rows.Scan(&id, &name, &cat, &lang, &hText, &hType, &hMedia, &bodyText, &fText, &cURL, &btnsJSON, &varsJSON) == nil {
				normCat := "UTILITY"
				if cat == "MARKETING" || cat == "AUTHENTICATION" {
					normCat = cat
				}
				var parsedBtns []struct {
					Type string `json:"type"`
					Text string `json:"text"`
				}
				_ = json.Unmarshal([]byte(btnsJSON), &parsedBtns)
				btns := make([]map[string]any, 0, len(parsedBtns))
				for _, b := range parsedBtns {
					if strings.TrimSpace(b.Text) != "" {
						btns = append(btns, map[string]any{"type": b.Type, "text": b.Text})
					}
				}
				var rawVars []waTemplateVarSpecDTO
				_ = json.Unmarshal([]byte(varsJSON), &rawVars)
				normVars := normalizeInboxTemplateVarsGo(name, hText, bodyText, rawVars)
				var validHdrMedia *string
				if hMedia != nil {
					trimM := strings.TrimSpace(*hMedia)
					lowM := strings.ToLower(trimM)
					if strings.HasPrefix(lowM, "http://") || strings.HasPrefix(lowM, "https://") {
						validHdrMedia = &trimM
					}
				}
				templates = append(templates, map[string]any{
					"id":              id,
					"name":            name,
					"category":        normCat,
					"language":        lang,
					"headerText":      hText,
					"headerType":      hType,
					"headerMediaUrl":  validHdrMedia,
					"bodyText":        bodyText,
					"footerText":      fText,
					"ctaUrl":          cURL,
					"buttons":         btns,
					"variablesSchema": normVars,
				})
			}
		}
		return nil
	})

	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT id, staff_id, COALESCE(staff_name, ''), cmd, title, body, COALESCE(is_shared, 0)
			FROM conversations.staff_quick_replies
			WHERE staff_id = $1 OR is_shared = 1
			ORDER BY COALESCE(usage_count, 0) DESC, updated_at DESC
		`, user.ID)
		if err != nil {
			return nil
		}
		defer rows.Close()
		for rows.Next() {
			var id, sID, sName, cmd, title, body string
			var isShared int64
			if rows.Scan(&id, &sID, &sName, &cmd, &title, &body, &isShared) == nil {
				quickReplies = append(quickReplies, map[string]any{
					"id":        id,
					"staffId":   sID,
					"staffName": sName,
					"cmd":       cmd,
					"title":     title,
					"body":      body,
					"isShared":  isShared == 1,
					"isMine":    sID == user.ID,
				})
			}
		}
		return nil
	})

	g.Go(func() error {
		teamMap = loadInternalTeamPhoneMapPG(gCtx, a)
		return nil
	})

	g.Go(func() error {
		brandMembers = getBrandTeamPhotosCachedGo(gCtx, a)
		return nil
	})

	_ = g.Wait()
	if threadsQueryErr != nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{
			"ok":    false,
			"error": "Failed to load inbox threads.",
		})
		return
	}

	missingIDs := make([]string, 0)
	for _, entry := range rawThreads {
		if entry.dto.LastMessageDirection == nil || strings.TrimSpace(*entry.dto.LastMessageDirection) == "" ||
			entry.dto.LastMessageStatus == nil || strings.TrimSpace(*entry.dto.LastMessageStatus) == "" {
			missingIDs = append(missingIDs, entry.dto.ID)
		}
	}

	fallbackDirStatus := make(map[string]struct{ dir, status string })
	if len(missingIDs) > 0 {
		fbRows, fbErr := a.Pool.Query(ctx, `
			SELECT conversation_id, direction, delivery_status
			FROM (
				SELECT conversation_id, direction, delivery_status,
				       ROW_NUMBER() OVER (PARTITION BY conversation_id ORDER BY created_at DESC, id DESC) AS rn
				FROM conversations.messages
				WHERE conversation_id = ANY($1)
				  AND direction IN ('INBOUND', 'OUTBOUND')
			) sub
			WHERE rn = 1
		`, missingIDs)
		if fbErr == nil {
			defer fbRows.Close()
			for fbRows.Next() {
				var cid, dir, st string
				if fbRows.Scan(&cid, &dir, &st) == nil {
					fallbackDirStatus[cid] = struct{ dir, status string }{dir: dir, status: st}
				}
			}
		}
	}

	threads := make([]convListItemDTO, 0, len(rawThreads))
	for _, entry := range rawThreads {
		c := entry.dto
		if fb, ok := fallbackDirStatus[c.ID]; ok {
			if c.LastMessageDirection == nil || strings.TrimSpace(*c.LastMessageDirection) == "" {
				d := fb.dir
				c.LastMessageDirection = &d
			}
			if c.LastMessageStatus == nil || strings.TrimSpace(*c.LastMessageStatus) == "" {
				s := fb.status
				c.LastMessageStatus = &s
			}
		}
		c.Tags = parseConvTagsJSON(entry.tagsRaw)
		c.Collaborators = parseConvCollaboratorsJSON(entry.collabsRaw)
		c.IsInternalTeamChat, c.InternalTeamRole = classifyConvAudienceGo(c.CustomerPhone, c.Tags, c.SmartCategory, teamMap)
		threads = append(threads, c)
	}

	teamPhotos := make([]map[string]any, 0, len(brandMembers))
	for _, m := range brandMembers {
		if m.PhotoURL == "" {
			continue
		}
		entry := map[string]any{
			"name":     m.Name,
			"photoUrl": m.PhotoURL,
		}
		if m.Position != "" {
			entry["position"] = m.Position
		}
		teamPhotos = append(teamPhotos, entry)
	}

	allowDevAssign := auth.CanAssignToDev(user.Role)
	staffList := make([]map[string]any, 0, len(activeStaff))
	for _, st := range activeStaff {
		if st.Role == "DEV" && !allowDevAssign && st.ID != user.ID {
			continue
		}
		staffList = append(staffList, map[string]any{
			"id":                 st.ID,
			"name":               st.Name,
			"role":               st.Role,
			"department":         firstNonEmptyStr(st.Department, "Operations"),
			"assignmentsEnabled": st.AssignmentsEnabled,
			"photoUrl":           matchStaffPhotoFromDirectoryGo(st.Name, st.Email, st.WhatsAppNumber, brandMembers),
		})
	}

	canUseChatFilters := user.ChatFilterEnabled
	preferredID := pickInitialConversationIDGo(threads, user.ID, requestedChatID, requestedFilter, requestedTab, canUseChatFilters)
	explicitlyRequested := preferredID != nil && *preferredID != ""

	resolvedAudienceTab := "CUSTOMERS"
	if requestedTab != "" {
		resolvedAudienceTab = requestedTab
	} else if explicitlyRequested {
		for _, t := range threads {
			if t.ID == *preferredID {
				if t.IsInternalTeamChat {
					resolvedAudienceTab = "STAFF_ADMIN"
				}
				break
			}
		}
	}

	effectiveInitialFilter := ""
	if resolvedAudienceTab == "STAFF_ADMIN" {
		if requestedFilter != "" {
			effectiveInitialFilter = requestedFilter
		} else {
			effectiveInitialFilter = "ALL"
		}
	} else if canUseChatFilters || requestedFilter == "ACRIO" {
		effectiveInitialFilter = requestedFilter
	} else {
		effectiveInitialFilter = "MINE"
	}

	var initialDetail any
	if preferredID != nil && *preferredID != "" && *preferredID != "__MY_LEADS__" {
		bundle, errCode, _ := loadConversationDetailBundlePG(ctx, a, r, *preferredID, user.ID, true, explicitlyRequested)
		if errCode == 0 && bundle != nil {
			initialDetail = bundle
		}
	}

	if preferredID != nil && *preferredID != "" && *preferredID != "__MY_LEADS__" && explicitlyRequested {
		for i := range threads {
			if threads[i].ID == *preferredID {
				threads[i].UnreadCount = 0
				break
			}
		}
		invalidateConversationDetailCachePG(a, *preferredID)
		invalidateBadgesCachePG(a)
	}

	var effectiveFilterOut any
	if effectiveInitialFilter != "" {
		effectiveFilterOut = effectiveInitialFilter
	}
	var reqChatOut any
	if requestedChatID != "" {
		reqChatOut = requestedChatID
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":                true,
		"currentUserId":     user.ID,
		"currentUserName":   user.Name,
		"currentUserRole":   user.Role,
		"canUseChatFilters": canUseChatFilters,
		"serverNowMs":       time.Now().UnixMilli(),
		"threads":           threads,
		"initialSelectedId": preferredID,
		"initialDetail":     initialDetail,
		"initialFilter":     effectiveFilterOut,
		"initialAudienceTab": resolvedAudienceTab,
		"requestedChatId":   reqChatOut,
		"teams":             teams,
		"staffList":         staffList,
		"teamPhotos":        teamPhotos,
		"templates":         templates,
		"quickReplies":      quickReplies,
	})
}
