package handlers

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

type syncedContactInput struct {
	Phone            string
	Name             string
	Email            string
	CompanyName      string
	City             string
	Source           string
	Stage            string
	OptInMarketing   *bool
	OptOutReason     *string
	Tags             []string
	LifetimeValueInr *float64
	TotalOrdersCount *int64
	LastContactedAt  string
}

func upsertSyncedContactPG(ctx context.Context, a *runtime.App, in syncedContactInput) {
	if a == nil || a.Pool == nil {
		return
	}
	ok, phone, _, _ := auth.NormalizeWhatsAppNumber(in.Phone)
	if !ok || phone == "" {
		return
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

	finalName := strings.TrimSpace(in.Name)
	if finalName == "" {
		if hasExisting && strings.TrimSpace(exName) != "" && exName != phone {
			finalName = exName
		} else {
			finalName = phone
		}
	}

	finalEmail := firstNonEmptyStr(strings.TrimSpace(in.Email), exEmail)
	finalCompany := firstNonEmptyStr(strings.TrimSpace(in.CompanyName), exCompany)
	finalCity := firstNonEmptyStr(strings.TrimSpace(in.City), exCity)
	finalOrgType := firstNonEmptyStr(exOrgType, "Business")
	finalCountry := firstNonEmptyStr(exCountry, "India")
	finalSource := firstNonEmptyStr(strings.TrimSpace(in.Source), exSource, "MANUAL")
	finalStage := firstNonEmptyStr(strings.TrimSpace(in.Stage), exStage, "NEW_LEAD")
	finalSegment := firstNonEmptyStr(exSegment, "Active Prospect")

	var finalTags []string
	if in.Tags != nil {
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
	} else if exTagsJSON != "" {
		_ = json.Unmarshal([]byte(exTagsJSON), &finalTags)
	}
	if finalTags == nil {
		finalTags = []string{}
	}
	tagsBytes, _ := json.Marshal(finalTags)

	if strings.TrimSpace(exGroupsJSON) == "" {
		exGroupsJSON = "[]"
	}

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

	finalLtv := exLtv
	if in.LifetimeValueInr != nil {
		finalLtv = *in.LifetimeValueInr
	}
	finalOrders := exOrders
	if in.TotalOrdersCount != nil {
		finalOrders = *in.TotalOrdersCount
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

	_, _ = a.Pool.Exec(ctx, `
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
		id, phone, exWaName, finalName, finalEmail, finalCompany, exDesignation,
		finalOrgType, finalCity, exState, finalCountry, exGst, finalSource, finalStage,
		finalSegment, string(tagsBytes), exGroupsJSON, finalOptIn, finalOptOutReason,
		exOwnerID, exOwnerName, exPrefStaffID, exPrefStaffName,
		finalLtv, finalOrders,
		exNotes, finalLastContacted, createdAt, nowISO,
	)

	var custID string
	errCust := a.Pool.QueryRow(ctx, `SELECT id FROM crm_orders.customers WHERE phone = $1 LIMIT 1`, phone).Scan(&custID)
	if errCust == nil && custID != "" {
		_, _ = a.Pool.Exec(ctx, `
			UPDATE crm_orders.customers
			SET name = $1,
			    email = COALESCE(NULLIF($2, ''), email),
			    company_name = COALESCE(NULLIF($3, ''), company_name),
			    city = COALESCE(NULLIF($4, ''), city),
			    acrio_segment = $5,
			    tags_json = $6,
			    opt_in_marketing = $7,
			    lifetime_value_inr = $8,
			    total_orders_count = $9,
			    last_interaction_at = $10
			WHERE id = $11
		`, finalName, finalEmail, finalCompany, finalCity, finalSegment, string(tagsBytes), finalOptIn, finalLtv, finalOrders, nowISO, custID)
	} else {
		_, _ = a.Pool.Exec(ctx, `
			INSERT INTO crm_orders.customers (
				id, phone, name, email, company_name, organization_type, city,
				acrio_segment, tags_json, lifetime_value_inr, total_orders_count,
				opt_in_marketing, last_interaction_at, created_at
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
			ON CONFLICT (phone) DO NOTHING
		`, randomHexID("cust_", 4), phone, finalName, finalEmail, finalCompany, finalOrgType, finalCity,
			finalSegment, string(tagsBytes), finalLtv, finalOrders, finalOptIn, nowISO, nowISO)
	}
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
