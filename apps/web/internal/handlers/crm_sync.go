package handlers

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"ccwhatsapp-web/internal/runtime"
)

type syncedContactInput struct {
	Phone              string
	Name               string
	WhatsAppName       *string
	Email              string
	EmailOpt           *string
	CompanyName        string
	CompanyNameOpt     *string
	Designation        *string
	OrganizationType   *string
	City               string
	CityOpt            *string
	State              *string
	Country            *string
	GstNumber          *string
	Source             string
	Stage              string
	AcrioSegment       string
	Tags               []string
	SetTags            bool
	Groups             []string
	SetGroups          bool
	OptInMarketing     *bool
	OptOutReason       *string
	AssignedOwnerID    *string
	AssignedOwnerName  *string
	PreferredStaffID   *string
	PreferredStaffName *string
	LifetimeValueInr   *float64
	TotalOrdersCount   *int64
	Notes              *string
	LastContactedAt    string
}

type activeStaffOption struct {
	ID                 string `json:"id"`
	Name               string `json:"name"`
	Email              string `json:"email"`
	Role               string `json:"role"`
	Department         string `json:"department"`
	WhatsAppNumber     string `json:"whatsappNumber"`
	AssignmentsEnabled bool   `json:"assignmentsEnabled"`
	ChatFilterEnabled  bool   `json:"chatFilterEnabled"`
}

func optStrPtr(s string) *string {
	if s == "" {
		return nil
	}
	v := s
	return &v
}

func normalizeWhatsAppPhoneGo(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	var b strings.Builder
	for i := 0; i < len(trimmed); i++ {
		c := trimmed[i]
		if c >= '0' && c <= '9' {
			b.WriteByte(c)
		}
	}
	digits := b.String()
	if digits == "" {
		return ""
	}
	if len(digits) == 10 && digits[0] >= '6' && digits[0] <= '9' {
		return "+91" + digits
	}
	if len(digits) == 11 && digits[0] == '0' {
		return "+91" + digits[1:]
	}
	if len(digits) >= 10 && len(digits) <= 15 {
		return "+" + digits
	}
	return ""
}

func listActiveNonClientStaffPG(ctx context.Context, a *runtime.App) []activeStaffOption {
	if a == nil || a.Pool == nil {
		return []activeStaffOption{}
	}
	cacheKey := poolCacheKeyPrefix(a) + "staff:active"
	if cached, ok := activeStaffCache.Get(cacheKey); ok {
		return cached
	}
	v, _, _ := activeStaffSF.Do(cacheKey, func() (any, error) {
		if cachedInner, ok := activeStaffCache.Get(cacheKey); ok {
			return cachedInner, nil
		}
		bgCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
		defer cancel()
		rows, err := a.Pool.Query(bgCtx, `
			SELECT id, name, email, role, COALESCE(department, 'Sales & Support'),
			       COALESCE(whatsapp_number, ''), COALESCE(assignments_enabled, 1), chat_filter_enabled
			FROM core_auth.users
			WHERE status = 'ACTIVE' AND role != 'CLIENT'
			ORDER BY name ASC
		`)
		if err != nil {
			return []activeStaffOption{}, nil
		}
		defer rows.Close()

		out := make([]activeStaffOption, 0)
		for rows.Next() {
			var (
				item        activeStaffOption
				assignInt   int64
				chatFiltRaw *int64
			)
			if rows.Scan(
				&item.ID, &item.Name, &item.Email, &item.Role, &item.Department,
				&item.WhatsAppNumber, &assignInt, &chatFiltRaw,
			) != nil {
				continue
			}
			item.AssignmentsEnabled = assignInt != 0
			if item.Role == "DEV" || item.Role == "SUPERADMIN" {
				item.ChatFilterEnabled = true
			} else if chatFiltRaw != nil {
				item.ChatFilterEnabled = *chatFiltRaw != 0
			} else {
				item.ChatFilterEnabled = item.Role == "ADMIN"
			}
			out = append(out, item)
		}
		activeStaffCache.Set(cacheKey, out, 30*time.Second)
		return out, nil
	})
	if res, ok := v.([]activeStaffOption); ok {
		return res
	}
	return []activeStaffOption{}
}

func resolveStaffMemberByQueryGo(query string, staffList []activeStaffOption) *activeStaffOption {
	clean := stripInvisibleCharsGo(query)
	clean = strings.ToLower(strings.TrimSpace(clean))
	clean = strings.TrimLeft(clean, "@")
	clean = strings.Join(strings.Fields(clean), " ")
	if len(clean) < 2 || len(staffList) == 0 {
		return nil
	}

	for i := range staffList {
		s := &staffList[i]
		if strings.EqualFold(s.ID, clean) ||
			(s.Email != "" && strings.EqualFold(s.Email, clean)) ||
			strings.EqualFold(strings.TrimSpace(s.Name), clean) {
			return s
		}
	}

	for i := range staffList {
		s := &staffList[i]
		if s.Email != "" {
			if at := strings.IndexByte(s.Email, '@'); at > 0 && strings.EqualFold(s.Email[:at], clean) {
				return s
			}
		}
	}

	firstCounts := make(map[string]int)
	for _, s := range staffList {
		parts := strings.Fields(strings.ToLower(strings.TrimSpace(s.Name)))
		if len(parts) > 0 && len(parts[0]) >= 3 {
			firstCounts[parts[0]]++
		}
	}
	for i := range staffList {
		s := &staffList[i]
		parts := strings.Fields(strings.ToLower(strings.TrimSpace(s.Name)))
		if len(parts) > 0 && parts[0] == clean && firstCounts[parts[0]] == 1 {
			return s
		}
	}

	var subMatches []*activeStaffOption
	for i := range staffList {
		s := &staffList[i]
		tokens := strings.Fields(strings.ToLower(strings.TrimSpace(s.Name)))
		matched := false
		for _, tok := range tokens {
			if len(tok) >= 3 && (tok == clean || (len(clean) >= 4 && strings.Contains(tok, clean))) {
				matched = true
				break
			}
		}
		if matched {
			subMatches = append(subMatches, s)
		}
	}
	if len(subMatches) == 1 {
		return subMatches[0]
	}
	return nil
}

func upsertSyncedContactPG(ctx context.Context, a *runtime.App, in syncedContactInput) {
	_, _, _, _, _ = upsertSyncedContactFullPG(ctx, a, in)
}

func upsertSyncedContactFullPG(ctx context.Context, a *runtime.App, in syncedContactInput) (string, string, bool, bool, string) {
	if a == nil || a.Pool == nil {
		return "", "", false, false, "Database unavailable."
	}
	phone := normalizeWhatsAppPhoneGo(in.Phone)
	if phone == "" {
		return "", "", false, false, "Please enter a valid 10 to 15 digit WhatsApp phone number."
	}
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)

	var (
		exID, exWaName, exName, exEmail, exCompany, exDesignation string
		exOrgType, exCity, exState, exCountry, exGst, exSource    string
		exStage, exSegment, exTagsJSON, exGroupsJSON, exOptReason string
		exPrefStaffName, exOwnerName, exNotes                     string
		exPrefStaffID, exOwnerID, exLastContacted, exCreatedAt    *string
		exOptIn                                                   int64
		exLtv                                                     float64
		exOrders                                                  int64
	)

	err := a.Pool.QueryRow(ctx, `
		SELECT id, COALESCE(whatsapp_name, ''), COALESCE(name, ''), COALESCE(email, ''),
		       COALESCE(company_name, ''), COALESCE(designation, ''), COALESCE(organization_type, 'Business'),
		       COALESCE(city, ''), COALESCE(state, ''), COALESCE(country, 'India'), COALESCE(gst_number, ''),
		       COALESCE(source, 'MANUAL'), COALESCE(stage, 'NEW_LEAD'), COALESCE(acrio_segment, 'Active Prospect'),
		       COALESCE(tags_json, '[]'), COALESCE(groups_json, '[]'), COALESCE(opt_in_marketing, 1),
		       COALESCE(opt_out_reason, ''), assigned_owner_id, COALESCE(assigned_owner_name, ''),
		       preferred_staff_id, COALESCE(preferred_staff_name, ''),
		       COALESCE(lifetime_value_inr, 0), COALESCE(total_orders_count, 0),
		       COALESCE(notes, ''), last_contacted_at, created_at
		FROM contacts.contacts
		WHERE phone = $1
		LIMIT 1
	`, phone).Scan(
		&exID, &exWaName, &exName, &exEmail,
		&exCompany, &exDesignation, &exOrgType,
		&exCity, &exState, &exCountry, &exGst,
		&exSource, &exStage, &exSegment,
		&exTagsJSON, &exGroupsJSON, &exOptIn,
		&exOptReason, &exOwnerID, &exOwnerName,
		&exPrefStaffID, &exPrefStaffName,
		&exLtv, &exOrders,
		&exNotes, &exLastContacted, &exCreatedAt,
	)
	hasExisting := err == nil

	id := exID
	if !hasExisting || id == "" {
		id = randomHexID("cnt_", 4)
	}

	finalWaName := exWaName
	if in.WhatsAppName != nil {
		finalWaName = strings.TrimSpace(*in.WhatsAppName)
	}

	finalName := strings.TrimSpace(in.Name)
	if finalName == "" {
		if hasExisting && strings.TrimSpace(exName) != "" && exName != phone {
			finalName = exName
		} else if finalWaName != "" {
			finalName = finalWaName
		} else {
			finalName = phone
		}
	}

	finalEmail := firstNonEmptyStr(strings.TrimSpace(in.Email), exEmail)
	if in.EmailOpt != nil {
		finalEmail = strings.TrimSpace(*in.EmailOpt)
	}
	finalCompany := firstNonEmptyStr(strings.TrimSpace(in.CompanyName), exCompany)
	if in.CompanyNameOpt != nil {
		finalCompany = strings.TrimSpace(*in.CompanyNameOpt)
	}
	finalDesignation := exDesignation
	if in.Designation != nil {
		finalDesignation = strings.TrimSpace(*in.Designation)
	}
	finalOrgType := firstNonEmptyStr(exOrgType, "Business")
	if in.OrganizationType != nil && strings.TrimSpace(*in.OrganizationType) != "" {
		finalOrgType = strings.TrimSpace(*in.OrganizationType)
	}
	finalCity := firstNonEmptyStr(strings.TrimSpace(in.City), exCity)
	if in.CityOpt != nil {
		finalCity = strings.TrimSpace(*in.CityOpt)
	}
	finalState := exState
	if in.State != nil {
		finalState = strings.TrimSpace(*in.State)
	}
	finalCountry := firstNonEmptyStr(exCountry, "India")
	if in.Country != nil && strings.TrimSpace(*in.Country) != "" {
		finalCountry = strings.TrimSpace(*in.Country)
	}
	finalGst := exGst
	if in.GstNumber != nil {
		finalGst = strings.ToUpper(strings.TrimSpace(*in.GstNumber))
	}
	finalSource := firstNonEmptyStr(strings.TrimSpace(in.Source), exSource, "MANUAL")
	finalStage := firstNonEmptyStr(strings.TrimSpace(in.Stage), exStage, "NEW_LEAD")
	finalSegment := firstNonEmptyStr(strings.TrimSpace(in.AcrioSegment), exSegment, "Active Prospect")

	var finalTags []string
	if in.SetTags {
		seen := make(map[string]struct{}, len(in.Tags))
		for _, t := range in.Tags {
			c := strings.TrimSpace(t)
			if c != "" {
				if _, dup := seen[c]; !dup {
					seen[c] = struct{}{}
					finalTags = append(finalTags, c)
				}
			}
		}
	} else if in.Tags != nil {
		var existing []string
		if exTagsJSON != "" {
			_ = json.Unmarshal([]byte(exTagsJSON), &existing)
		}
		seen := make(map[string]struct{}, len(existing)+len(in.Tags))
		for _, t := range existing {
			c := strings.TrimSpace(t)
			if c != "" {
				if _, dup := seen[c]; !dup {
					seen[c] = struct{}{}
					finalTags = append(finalTags, c)
				}
			}
		}
		for _, t := range in.Tags {
			c := strings.TrimSpace(t)
			if c != "" {
				if _, dup := seen[c]; !dup {
					seen[c] = struct{}{}
					finalTags = append(finalTags, c)
				}
			}
		}
	} else if exTagsJSON != "" {
		_ = json.Unmarshal([]byte(exTagsJSON), &finalTags)
	}
	if finalTags == nil {
		finalTags = []string{}
	}
	tagsBytes, _ := json.Marshal(finalTags)

	var finalGroups []string
	if in.Groups != nil || in.SetGroups {
		seen := make(map[string]struct{}, len(in.Groups))
		for _, g := range in.Groups {
			c := strings.TrimSpace(g)
			if c != "" {
				if _, dup := seen[c]; !dup {
					seen[c] = struct{}{}
					finalGroups = append(finalGroups, c)
				}
			}
		}
	} else if exGroupsJSON != "" {
		_ = json.Unmarshal([]byte(exGroupsJSON), &finalGroups)
	}
	if finalGroups == nil {
		finalGroups = []string{}
	}
	groupsBytes, _ := json.Marshal(finalGroups)

	finalOptIn := int64(1)
	if hasExisting {
		finalOptIn = exOptIn
	}
	if in.OptInMarketing != nil {
		if *in.OptInMarketing {
			finalOptIn = 1
		} else {
			finalOptIn = 0
		}
	}

	finalOptOutReason := exOptReason
	if in.OptOutReason != nil {
		finalOptOutReason = strings.TrimSpace(*in.OptOutReason)
	} else if finalOptIn == 1 {
		finalOptOutReason = ""
	}

	finalPrefStaffID := exPrefStaffID
	if in.PreferredStaffID != nil {
		if strings.TrimSpace(*in.PreferredStaffID) == "" {
			finalPrefStaffID = nil
		} else {
			v := strings.TrimSpace(*in.PreferredStaffID)
			finalPrefStaffID = &v
		}
	} else if in.AssignedOwnerID != nil {
		if strings.TrimSpace(*in.AssignedOwnerID) == "" {
			finalPrefStaffID = nil
		} else {
			v := strings.TrimSpace(*in.AssignedOwnerID)
			finalPrefStaffID = &v
		}
	}

	finalPrefStaffName := exPrefStaffName
	if in.PreferredStaffName != nil {
		finalPrefStaffName = strings.TrimSpace(*in.PreferredStaffName)
	} else if finalPrefStaffName == "" && in.AssignedOwnerName != nil {
		finalPrefStaffName = strings.TrimSpace(*in.AssignedOwnerName)
	}

	finalOwnerID := exOwnerID
	if in.AssignedOwnerID != nil {
		if strings.TrimSpace(*in.AssignedOwnerID) == "" {
			finalOwnerID = nil
		} else {
			v := strings.TrimSpace(*in.AssignedOwnerID)
			finalOwnerID = &v
		}
	} else if finalOwnerID == nil {
		finalOwnerID = finalPrefStaffID
	}

	finalOwnerName := exOwnerName
	if in.AssignedOwnerName != nil {
		finalOwnerName = strings.TrimSpace(*in.AssignedOwnerName)
	} else if finalOwnerName == "" {
		finalOwnerName = finalPrefStaffName
	}

	finalLtv := exLtv
	if in.LifetimeValueInr != nil {
		finalLtv = *in.LifetimeValueInr
	}
	finalOrders := exOrders
	if in.TotalOrdersCount != nil {
		finalOrders = *in.TotalOrdersCount
	}
	finalNotes := exNotes
	if in.Notes != nil {
		finalNotes = strings.TrimSpace(*in.Notes)
	}

	finalLastContacted := strings.TrimSpace(in.LastContactedAt)
	if finalLastContacted == "" {
		if exLastContacted != nil && *exLastContacted != "" {
			finalLastContacted = *exLastContacted
		} else {
			finalLastContacted = nowISO
		}
	}

	createdAt := nowISO
	if exCreatedAt != nil && *exCreatedAt != "" {
		createdAt = *exCreatedAt
	}

	_, execErr := a.Pool.Exec(ctx, `
		INSERT INTO contacts.contacts (
			id, phone, whatsapp_name, name, email, company_name, designation,
			organization_type, city, state, country, gst_number, source, stage,
			acrio_segment, tags_json, groups_json, opt_in_marketing, opt_out_reason,
			assigned_owner_id, assigned_owner_name, preferred_staff_id, preferred_staff_name,
			lifetime_value_inr, total_orders_count,
			notes, last_contacted_at, created_at, updated_at
		) VALUES (
			$1, $2, $3, $4, $5, $6, $7,
			$8, $9, $10, $11, $12, $13, $14,
			$15, $16, $17, $18, $19,
			$20, $21, $22, $23,
			$24, $25,
			$26, $27, $28, $29
		)
		ON CONFLICT (phone) DO UPDATE SET
			whatsapp_name = EXCLUDED.whatsapp_name,
			name = EXCLUDED.name,
			email = EXCLUDED.email,
			company_name = EXCLUDED.company_name,
			designation = EXCLUDED.designation,
			organization_type = EXCLUDED.organization_type,
			city = EXCLUDED.city,
			state = EXCLUDED.state,
			country = EXCLUDED.country,
			gst_number = EXCLUDED.gst_number,
			source = EXCLUDED.source,
			stage = EXCLUDED.stage,
			acrio_segment = EXCLUDED.acrio_segment,
			tags_json = EXCLUDED.tags_json,
			groups_json = EXCLUDED.groups_json,
			opt_in_marketing = EXCLUDED.opt_in_marketing,
			opt_out_reason = EXCLUDED.opt_out_reason,
			assigned_owner_id = EXCLUDED.assigned_owner_id,
			assigned_owner_name = EXCLUDED.assigned_owner_name,
			preferred_staff_id = EXCLUDED.preferred_staff_id,
			preferred_staff_name = EXCLUDED.preferred_staff_name,
			lifetime_value_inr = EXCLUDED.lifetime_value_inr,
			total_orders_count = EXCLUDED.total_orders_count,
			notes = EXCLUDED.notes,
			last_contacted_at = EXCLUDED.last_contacted_at,
			updated_at = EXCLUDED.updated_at
	`,
		id, phone, finalWaName, finalName, finalEmail, finalCompany, finalDesignation,
		finalOrgType, finalCity, finalState, finalCountry, finalGst, finalSource, finalStage,
		finalSegment, string(tagsBytes), string(groupsBytes), finalOptIn, finalOptOutReason,
		finalOwnerID, finalOwnerName, finalPrefStaffID, finalPrefStaffName,
		finalLtv, finalOrders,
		finalNotes, finalLastContacted, createdAt, nowISO,
	)
	if execErr != nil {
		return "", "", false, false, "Failed to save contact."
	}

	var existingCustID string
	errCust := a.Pool.QueryRow(ctx, `SELECT id FROM crm_orders.customers WHERE phone = $1 LIMIT 1`, phone).Scan(&existingCustID)
	custID := existingCustID
	if errCust != nil || custID == "" {
		custID = "cust_" + strings.TrimPrefix(id, "cnt_")
	}

	var emailArg, companyArg, cityArg, gstArg *string
	if finalEmail != "" {
		emailArg = &finalEmail
	}
	if finalCompany != "" {
		companyArg = &finalCompany
	}
	if finalCity != "" {
		cityArg = &finalCity
	}
	if finalGst != "" {
		gstArg = &finalGst
	}

	_, _ = a.Pool.Exec(ctx, `
		INSERT INTO crm_orders.customers (
			id, phone, name, email, company_name, organization_type, city, gst_number,
			acrio_segment, tags_json, preferred_staff_id, preferred_staff_name,
			lifetime_value_inr, total_orders_count,
			opt_in_marketing, notes, last_interaction_at, created_at
		) VALUES (
			$1, $2, $3, $4, $5, $6, $7, $8,
			$9, $10, $11, $12,
			$13, $14,
			$15, $16, $17, $18
		)
		ON CONFLICT (phone) DO UPDATE SET
			name = EXCLUDED.name,
			email = EXCLUDED.email,
			company_name = EXCLUDED.company_name,
			organization_type = EXCLUDED.organization_type,
			city = EXCLUDED.city,
			gst_number = EXCLUDED.gst_number,
			acrio_segment = EXCLUDED.acrio_segment,
			tags_json = EXCLUDED.tags_json,
			preferred_staff_id = EXCLUDED.preferred_staff_id,
			preferred_staff_name = EXCLUDED.preferred_staff_name,
			lifetime_value_inr = EXCLUDED.lifetime_value_inr,
			total_orders_count = EXCLUDED.total_orders_count,
			opt_in_marketing = EXCLUDED.opt_in_marketing,
			notes = EXCLUDED.notes,
			last_interaction_at = EXCLUDED.last_interaction_at
	`,
		custID, phone, finalName, emailArg, companyArg, finalOrgType, cityArg, gstArg,
		finalSegment, string(tagsBytes), finalPrefStaffID, finalPrefStaffName,
		finalLtv, finalOrders,
		finalOptIn, finalNotes, finalLastContacted, createdAt,
	)

	if finalName != "" && finalName != phone {
		_, _ = a.Pool.Exec(ctx, `
			UPDATE conversations.conversations
			SET customer_name = $1,
			    customer_id = COALESCE(customer_id, $2)
			WHERE customer_phone = $3
		`, finalName, custID, phone)
	}

	return id, phone, !hasExisting, true, ""
}

func syncCustomerAndAggregatesPG(ctx context.Context, a *runtime.App, phone, name, nowISO string) (customerID string, conversationID *string) {
	if a == nil || a.Pool == nil {
		return "", nil
	}

	var (
		existingCustID string
		totalOrders    int64
		lifetimeValue  float64
		convID         string
	)

	errCust := a.Pool.QueryRow(ctx, `SELECT id FROM crm_orders.customers WHERE phone = $1 LIMIT 1`, phone).Scan(&existingCustID)
	_ = a.Pool.QueryRow(ctx, `SELECT COUNT(*), COALESCE(SUM(total_amount_inr), 0) FROM crm_orders.customer_orders WHERE customer_phone = $1`, phone).Scan(&totalOrders, &lifetimeValue)

	errConv := a.Pool.QueryRow(ctx, `SELECT id FROM conversations.conversations WHERE customer_phone = $1 LIMIT 1`, phone).Scan(&convID)
	if errConv == pgx.ErrNoRows || convID == "" {
		suffix := phoneSuffix10(phone)
		if len(suffix) >= 10 {
			_ = a.Pool.QueryRow(ctx, `
				SELECT id FROM conversations.conversations
				WHERE REPLACE(REPLACE(REPLACE(REPLACE(customer_phone, '+', ''), ' ', ''), '-', ''), '(', '') LIKE $1
				LIMIT 1
			`, "%"+suffix).Scan(&convID)
		}
	}
	if convID != "" {
		c := convID
		conversationID = &c
	}

	cleanName := strings.TrimSpace(name)
	if errCust == nil && existingCustID != "" {
		customerID = existingCustID
		_, _ = a.Pool.Exec(ctx, `
			UPDATE crm_orders.customers
			SET name = COALESCE(NULLIF($1, ''), name),
			    total_orders_count = $2,
			    lifetime_value_inr = $3,
			    last_interaction_at = $4
			WHERE id = $5
		`, cleanName, totalOrders, lifetimeValue, nowISO, customerID)
	} else {
		customerID = randomHexID("cust_", 4)
		displayName := cleanName
		if displayName == "" {
			displayName = phone
		}
		_, _ = a.Pool.Exec(ctx, `
			INSERT INTO crm_orders.customers (
				id, phone, name, organization_type, acrio_segment, tags_json,
				lifetime_value_inr, total_orders_count, opt_in_marketing, notes,
				last_interaction_at, created_at
			) VALUES ($1, $2, $3, 'Business', 'Order Customer', '[]', $4, $5, 1, '', $6, $7)
			ON CONFLICT (phone) DO NOTHING
		`, customerID, phone, displayName, lifetimeValue, totalOrders, nowISO, nowISO)
		var recheck string
		if err := a.Pool.QueryRow(ctx, `SELECT id FROM crm_orders.customers WHERE phone = $1 LIMIT 1`, phone).Scan(&recheck); err == nil && recheck != "" {
			customerID = recheck
		}
	}

	stage := "QUOTED"
	if lifetimeValue >= 50000 || totalOrders >= 3 {
		stage = "VIP"
	} else if totalOrders >= 2 {
		stage = "REPEAT_BUYER"
	} else if totalOrders >= 1 {
		stage = "CUSTOMER"
	}

	displayName := cleanName
	if displayName == "" {
		displayName = phone
	}
	upsertSyncedContactPG(ctx, a, syncedContactInput{
		Phone:            phone,
		Name:             displayName,
		Source:           "ORDER",
		Stage:            stage,
		LifetimeValueInr: &lifetimeValue,
		TotalOrdersCount: &totalOrders,
		LastContactedAt:  nowISO,
	})

	return customerID, conversationID
}
