package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"golang.org/x/sync/errgroup"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

func parseJSONStringArrayGo(raw string) []string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return []string{}
	}
	var arr []any
	if err := json.Unmarshal([]byte(trimmed), &arr); err != nil || arr == nil {
		return []string{}
	}
	out := make([]string, 0, len(arr))
	for _, elem := range arr {
		if elem == nil {
			continue
		}
		s := strings.TrimSpace(fmt.Sprintf("%v", elem))
		if s != "" {
			out = append(out, s)
		}
	}
	return out
}

func jsonBoolOr(v any, def bool) bool {
	if v == nil {
		return def
	}
	switch b := v.(type) {
	case bool:
		return b
	case float64:
		return b != 0
	case int64:
		return b != 0
	case string:
		s := strings.ToLower(strings.TrimSpace(b))
		return s == "true" || s == "1"
	}
	return def
}

type contactTagCountDTO struct {
	Tag   string `json:"tag"`
	Count int64  `json:"count"`
}

type cachedContactsMeta struct {
	totalContacts         int64
	optedInCount          int64
	optedOutCount         int64
	customersCount        int64
	repeatAndVipCount     int64
	totalLifetimeValueInr float64
	withActiveChatCount   int64
	groups                []map[string]any
	allTags               []contactTagCountDTO
	marketingLists        []map[string]any
	importLogs            []map[string]any
	expiresAt             time.Time
	staleUntil            time.Time
}

var (
	contactsMetaMu    sync.RWMutex
	contactsMetaCache = make(map[string]cachedContactsMeta)
)

const (
	contactsMetaTTL      = 30 * time.Second
	contactsMetaStaleTTL = 180 * time.Second
)

func computeContactsMetaPG(ctx context.Context, a *runtime.App, poolKey string) cachedContactsMeta {
	v, _, _ := contactsMetaSF.Do(poolKey, func() (any, error) {
		contactsMetaMu.RLock()
		if cmInner, ok := contactsMetaCache[poolKey]; ok && time.Now().Before(cmInner.expiresAt) {
			contactsMetaMu.RUnlock()
			return cmInner, nil
		}
		contactsMetaMu.RUnlock()

		bgCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
		defer cancel()
		var computed cachedContactsMeta
		_ = a.Pool.QueryRow(bgCtx, `
			SELECT COUNT(*),
			       COALESCE(SUM(CASE WHEN COALESCE(opt_in_marketing, 1) = 1 THEN 1 ELSE 0 END), 0),
			       COALESCE(SUM(CASE WHEN COALESCE(opt_in_marketing, 1) != 1 THEN 1 ELSE 0 END), 0),
			       COALESCE(SUM(CASE WHEN COALESCE(total_orders_count, 0) > 0 OR stage IN ('CUSTOMER', 'REPEAT_BUYER', 'VIP') THEN 1 ELSE 0 END), 0),
			       COALESCE(SUM(CASE WHEN stage IN ('REPEAT_BUYER', 'VIP') OR COALESCE(total_orders_count, 0) >= 2 THEN 1 ELSE 0 END), 0),
			       COALESCE(SUM(COALESCE(lifetime_value_inr, 0)), 0)
			FROM contacts.contacts
		`).Scan(&computed.totalContacts, &computed.optedInCount, &computed.optedOutCount, &computed.customersCount, &computed.repeatAndVipCount, &computed.totalLifetimeValueInr)

		groupMemberCounts := make(map[string]int64)
		tagCounts := make(map[string]int64)
		convPhoneSet := make(map[string]bool)
		cpRows, errCP := a.Pool.Query(bgCtx, `SELECT DISTINCT customer_phone FROM conversations.conversations WHERE customer_phone IS NOT NULL AND customer_phone != ''`)
		if errCP == nil {
			for cpRows.Next() {
				var p string
				if cpRows.Scan(&p) == nil && p != "" {
					convPhoneSet[p] = true
				}
			}
			cpRows.Close()
		}

		metaRows, errMeta := a.Pool.Query(bgCtx, `SELECT phone, COALESCE(groups_json, '[]'), COALESCE(tags_json, '[]') FROM contacts.contacts`)
		if errMeta == nil {
			for metaRows.Next() {
				var ph, gj, tj string
				if metaRows.Scan(&ph, &gj, &tj) != nil {
					continue
				}
				if convPhoneSet[ph] {
					computed.withActiveChatCount++
				}
				for _, gid := range parseJSONStringArrayGo(gj) {
					groupMemberCounts[gid]++
				}
				for _, tag := range parseJSONStringArrayGo(tj) {
					tagCounts[tag]++
				}
			}
			metaRows.Close()
		}

		computed.groups = make([]map[string]any, 0)
		gRows, errGrp := a.Pool.Query(bgCtx, `SELECT id, name, COALESCE(description, ''), COALESCE(color, 'emerald') FROM contacts.contact_groups ORDER BY name ASC`)
		if errGrp == nil {
			for gRows.Next() {
				var gid, gname, gdesc, gcolor string
				if gRows.Scan(&gid, &gname, &gdesc, &gcolor) == nil {
					computed.groups = append(computed.groups, map[string]any{
						"id":           gid,
						"name":         gname,
						"description":  gdesc,
						"color":        gcolor,
						"membersCount": groupMemberCounts[gid],
					})
				}
			}
			gRows.Close()
		}

		computed.allTags = make([]contactTagCountDTO, 0, len(tagCounts))
		for t, c := range tagCounts {
			computed.allTags = append(computed.allTags, contactTagCountDTO{Tag: t, Count: c})
		}
		sort.Slice(computed.allTags, func(i, j int) bool {
			if computed.allTags[i].Count != computed.allTags[j].Count {
				return computed.allTags[i].Count > computed.allTags[j].Count
			}
			return computed.allTags[i].Tag < computed.allTags[j].Tag
		})

		computed.marketingLists = make([]map[string]any, 0)
		mlRows, errML := a.Pool.Query(bgCtx, `SELECT id, name, COALESCE(members_count, 0) FROM marketing.marketing_lists ORDER BY updated_at DESC`)
		if errML == nil {
			for mlRows.Next() {
				var lid, lname string
				var cnt int64
				if mlRows.Scan(&lid, &lname, &cnt) == nil {
					computed.marketingLists = append(computed.marketingLists, map[string]any{
						"id":           lid,
						"name":         lname,
						"membersCount": cnt,
					})
				}
			}
			mlRows.Close()
		}

		computed.importLogs = make([]map[string]any, 0)
		ilRows, errIL := a.Pool.Query(bgCtx, `
			SELECT id, source_label, COALESCE(imported_count, 0), COALESCE(updated_count, 0),
			       COALESCE(skipped_count, 0), COALESCE(imported_by_name, ''), COALESCE(created_at, '')
			FROM contacts.contact_import_logs
			ORDER BY created_at DESC
			LIMIT 10
		`)
		if errIL == nil {
			for ilRows.Next() {
				var lid, src, by, cat string
				var ic, uc, sc int64
				if ilRows.Scan(&lid, &src, &ic, &uc, &sc, &by, &cat) == nil {
					computed.importLogs = append(computed.importLogs, map[string]any{
						"id":             lid,
						"sourceLabel":    src,
						"importedCount":  ic,
						"updatedCount":   uc,
						"skippedCount":   sc,
						"importedByName": by,
						"createdAt":      cat,
					})
				}
			}
			ilRows.Close()
		}

		nowComputed := time.Now()
		computed.expiresAt = nowComputed.Add(contactsMetaTTL)
		computed.staleUntil = nowComputed.Add(contactsMetaStaleTTL)
		contactsMetaMu.Lock()
		contactsMetaCache[poolKey] = computed
		contactsMetaMu.Unlock()
		return computed, nil
	})
	cmVal, _ := v.(cachedContactsMeta)
	return cmVal
}

func warmContactsMetaCachePG(ctx context.Context, a *runtime.App) {
	if a == nil || a.Pool == nil {
		return
	}
	poolKey := fmt.Sprintf("%p", a.Pool)
	_ = computeContactsMetaPG(ctx, a, poolKey)
}

func invalidateContactsMetaRedisPG(ctx context.Context, a *runtime.App) {
	if a != nil {
		invalidateContactsCachePG(a)
	}
	if a != nil && a.Redis != nil {
		_ = a.Redis.Del(ctx, "contacts:meta:v1").Err()
	}
}

func HandleContactsGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user := a.CurrentUser(r.Context(), r, false)
	if user == nil || !auth.HasPermission(user.Role, "contacts:view", user.Status) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "Active staff access required to view Contacts Database.",
		})
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Database unavailable"})
		return
	}

	ctx := r.Context()
	qParams := r.URL.Query()
	contactID := strings.TrimSpace(qParams.Get("contactId"))

	if contactID != "" {
		var (
			id, phone, waName, name, email, companyName, designation    string
			orgType, city, state, country, gstNumber, source, stage     string
			acrioSegment, tagsJSON, groupsJSON, optOutReason, ownerName string
			prefStaffName, notes, createdAt, updatedAt                  string
			ownerID, prefStaffID, lastContactedAt                       *string
			optInInt, totalOrdersCount                                  int64
			lifetimeValueInr                                            float64
		)
		err := a.Pool.QueryRow(ctx, `
			SELECT id, phone, COALESCE(whatsapp_name, ''), COALESCE(name, ''), COALESCE(email, ''),
			       COALESCE(company_name, ''), COALESCE(designation, ''), COALESCE(organization_type, 'Business'),
			       COALESCE(city, ''), COALESCE(state, ''), COALESCE(country, 'India'), COALESCE(gst_number, ''),
			       COALESCE(source, 'MANUAL'), COALESCE(stage, 'NEW_LEAD'), COALESCE(acrio_segment, 'Active Prospect'),
			       COALESCE(tags_json, '[]'), COALESCE(groups_json, '[]'), COALESCE(opt_in_marketing, 1),
			       COALESCE(opt_out_reason, ''), assigned_owner_id, COALESCE(assigned_owner_name, ''),
			       preferred_staff_id, COALESCE(preferred_staff_name, ''),
			       COALESCE(lifetime_value_inr, 0), COALESCE(total_orders_count, 0),
			       COALESCE(notes, ''), last_contacted_at, COALESCE(created_at, ''), COALESCE(updated_at, '')
			FROM contacts.contacts
			WHERE id = $1
			LIMIT 1
		`, contactID).Scan(
			&id, &phone, &waName, &name, &email,
			&companyName, &designation, &orgType,
			&city, &state, &country, &gstNumber,
			&source, &stage, &acrioSegment,
			&tagsJSON, &groupsJSON, &optInInt,
			&optOutReason, &ownerID, &ownerName,
			&prefStaffID, &prefStaffName,
			&lifetimeValueInr, &totalOrdersCount,
			&notes, &lastContactedAt, &createdAt, &updatedAt,
		)
		if err != nil {
			runtime.WriteJSON(w, http.StatusNotFound, map[string]any{
				"ok":    false,
				"error": "Contact not found.",
			})
			return
		}

		orders := make([]map[string]any, 0)
		oRows, errOrd := a.Pool.Query(ctx, `
			SELECT id, COALESCE(order_number, ''), COALESCE(items_summary, ''), COALESCE(quantity, 1),
			       COALESCE(total_amount_inr, 0), COALESCE(payment_status, 'PENDING'),
			       COALESCE(fulfillment_status, 'PENDING'), COALESCE(ordered_at, '')
			FROM crm_orders.customer_orders
			WHERE customer_phone = $1
			ORDER BY ordered_at DESC
			LIMIT 20
		`, phone)
		if errOrd == nil {
			for oRows.Next() {
				var oid, ono, isum, pstat, fstat, oat string
				var qty int64
				var amt float64
				if oRows.Scan(&oid, &ono, &isum, &qty, &amt, &pstat, &fstat, &oat) == nil {
					orders = append(orders, map[string]any{
						"id":                oid,
						"orderNumber":       ono,
						"itemsSummary":      isum,
						"quantity":          qty,
						"totalAmountInr":    amt,
						"paymentStatus":     pstat,
						"fulfillmentStatus": fstat,
						"orderedAt":         oat,
					})
				}
			}
			oRows.Close()
		}

		relations := make([]map[string]any, 0)
		rRows, errRel := a.Pool.Query(ctx, `
			SELECT id, COALESCE(relation_type, ''), COALESCE(summary, ''), COALESCE(handled_by, ''), COALESCE(occurred_at, '')
			FROM crm_orders.customer_relations
			WHERE customer_phone = $1
			ORDER BY occurred_at DESC
			LIMIT 20
		`, phone)
		if errRel == nil {
			for rRows.Next() {
				var rid, rtype, sum, by, occ string
				if rRows.Scan(&rid, &rtype, &sum, &by, &occ) == nil {
					relations = append(relations, map[string]any{
						"id":           rid,
						"relationType": rtype,
						"summary":      sum,
						"handledBy":    by,
						"occurredAt":   occ,
					})
				}
			}
			rRows.Close()
		}

		var convObj any = nil
		var (
			cID, cStatus, cStaffName, cTeamName, cPreview, cLastAt string
			cUnread                                                int64
			cWindowExp                                             *string
		)
		if a.Pool.QueryRow(ctx, `
			SELECT id, COALESCE(status, 'OPEN'), COALESCE(assigned_staff_name, ''),
			       COALESCE(assigned_team_name, ''), COALESCE(unread_count, 0),
			       COALESCE(last_message_preview, ''), COALESCE(last_message_at, ''), window_expires_at
			FROM conversations.conversations
			WHERE customer_phone = $1
			LIMIT 1
		`, phone).Scan(&cID, &cStatus, &cStaffName, &cTeamName, &cUnread, &cPreview, &cLastAt, &cWindowExp) == nil && cID != "" {
			convObj = map[string]any{
				"id":                 cID,
				"status":             cStatus,
				"assignedTo":         firstNonEmptyStr(cStaffName, cTeamName, "System"),
				"unreadCount":        cUnread,
				"lastMessagePreview": cPreview,
				"lastMessageAt":      cLastAt,
				"windowExpiresAt":    cWindowExp,
			}
		}

		webEnquiries := make([]map[string]any, 0)
		sfx := phoneSuffix10(phone)
		if len(sfx) >= 10 || email != "" {
			wRows, errWeb := a.Pool.Query(ctx, `
				SELECT id, COALESCE(customer_name, ''), COALESCE(customer_email, ''), COALESCE(customer_phone, ''),
				       COALESCE(message, ''), COALESCE(product_name, ''), COALESCE(brand_label, ''),
				       COALESCE(source, 'Website Form'), COALESCE(status, 'New'), COALESCE(created_at, '')
				FROM crm_orders.ecosystem_enquiries
				WHERE ($1 != '' AND RIGHT(REGEXP_REPLACE(customer_phone, '\D', '', 'g'), 10) = $1) OR ($2 != '' AND LOWER(customer_email) = LOWER($2))
				ORDER BY created_at DESC
				LIMIT 8
			`, sfx, email)
			if errWeb == nil {
				for wRows.Next() {
					var eid, ename, eemail, ephone, emsg, eprod, ebrand, esrc, estat, ecreated string
					if wRows.Scan(&eid, &ename, &eemail, &ephone, &emsg, &eprod, &ebrand, &esrc, &estat, &ecreated) == nil {
						srcLabel := esrc
						if ebrand != "" {
							srcLabel = ebrand + " (" + esrc + ")"
						}
						msgText := emsg
						if eprod != "" {
							msgText = "[Product: " + eprod + "] " + emsg
						}
						webEnquiries = append(webEnquiries, map[string]any{
							"id":        eid,
							"name":      ename,
							"email":     eemail,
							"phone":     ephone,
							"message":   msgText,
							"source":    srcLabel,
							"status":    estat,
							"createdAt": ecreated,
						})
					}
				}
				wRows.Close()
			}
		}

		if prefStaffID == nil {
			prefStaffID = ownerID
		}
		if prefStaffName == "" {
			prefStaffName = ownerName
		}

		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok": true,
			"detail": map[string]any{
				"id":                 id,
				"phone":              phone,
				"whatsappName":       waName,
				"name":               firstNonEmptyStr(name, phone),
				"email":              email,
				"companyName":        companyName,
				"designation":        designation,
				"organizationType":   firstNonEmptyStr(orgType, "Business"),
				"city":               city,
				"state":              state,
				"country":            firstNonEmptyStr(country, "India"),
				"gstNumber":          gstNumber,
				"source":             firstNonEmptyStr(source, "MANUAL"),
				"stage":              firstNonEmptyStr(stage, "NEW_LEAD"),
				"acrioSegment":       firstNonEmptyStr(acrioSegment, "Active Prospect"),
				"tags":               parseJSONStringArrayGo(tagsJSON),
				"groups":             parseJSONStringArrayGo(groupsJSON),
				"optInMarketing":     optInInt == 1,
				"optOutReason":       optOutReason,
				"assignedOwnerId":    ownerID,
				"assignedOwnerName":  ownerName,
				"preferredStaffId":   prefStaffID,
				"preferredStaffName": prefStaffName,
				"lifetimeValueInr":   lifetimeValueInr,
				"totalOrdersCount":   totalOrdersCount,
				"notes":              notes,
				"lastContactedAt":    lastContactedAt,
				"createdAt":          createdAt,
				"updatedAt":          updatedAt,
				"conversation":       convObj,
				"orders":             orders,
				"relations":          relations,
				"websiteEnquiries":   webEnquiries,
			},
		})
		return
	}

	qLower := strings.ToLower(strings.TrimSpace(qParams.Get("q")))
	stageFilter := firstNonEmptyStr(qParams.Get("stage"), "ALL")
	optInFilter := firstNonEmptyStr(qParams.Get("optIn"), "ALL")
	orgFilter := firstNonEmptyStr(qParams.Get("orgType"), "ALL")
	sourceFilter := firstNonEmptyStr(qParams.Get("source"), "ALL")
	groupFilter := firstNonEmptyStr(qParams.Get("groupId"), "ALL")
	tagFilter := firstNonEmptyStr(qParams.Get("tag"), "ALL")
	sortBy := firstNonEmptyStr(qParams.Get("sort"), "recent")
	limit := 200
	if rawLim := strings.TrimSpace(qParams.Get("limit")); rawLim != "" {
		if n, err := strconv.Atoi(rawLim); err == nil && n > 0 {
			if n > 5000 {
				limit = 5000
			} else {
				limit = n
			}
		}
	}

	clauses := make([]string, 0, 8)
	args := make([]any, 0, 10)
	addArg := func(v any) string {
		args = append(args, v)
		return "$" + strconv.Itoa(len(args))
	}

	if stageFilter != "ALL" {
		if stageFilter == "BUYERS_ALL" {
			clauses = append(clauses, `(COALESCE(total_orders_count, 0) > 0 OR stage IN ('CUSTOMER', 'REPEAT_BUYER', 'VIP'))`)
		} else {
			clauses = append(clauses, `stage = `+addArg(stageFilter))
		}
	}
	if optInFilter == "OPTED_IN" {
		clauses = append(clauses, `COALESCE(opt_in_marketing, 1) = 1`)
	} else if optInFilter == "OPTED_OUT" {
		clauses = append(clauses, `COALESCE(opt_in_marketing, 1) != 1`)
	}
	if orgFilter != "ALL" {
		clauses = append(clauses, `COALESCE(organization_type, 'Business') = `+addArg(orgFilter))
	}
	if sourceFilter != "ALL" {
		clauses = append(clauses, `COALESCE(source, 'MANUAL') = `+addArg(sourceFilter))
	}
	if groupFilter != "ALL" {
		clauses = append(clauses, `groups_json LIKE `+addArg(`%"`+groupFilter+`"%`))
	}
	if tagFilter != "ALL" {
		clauses = append(clauses, `tags_json LIKE `+addArg(`%"`+tagFilter+`"%`))
	}
	if qLower != "" {
		pat := addArg("%" + qLower + "%")
		clauses = append(clauses, `(LOWER(COALESCE(name, '')) LIKE `+pat+` OR LOWER(COALESCE(whatsapp_name, '')) LIKE `+pat+` OR LOWER(phone) LIKE `+pat+` OR LOWER(COALESCE(email, '')) LIKE `+pat+` OR LOWER(COALESCE(company_name, '')) LIKE `+pat+` OR LOWER(COALESCE(designation, '')) LIKE `+pat+` OR LOWER(COALESCE(organization_type, '')) LIKE `+pat+` OR LOWER(COALESCE(city, '')) LIKE `+pat+` OR LOWER(COALESCE(state, '')) LIKE `+pat+` OR LOWER(COALESCE(gst_number, '')) LIKE `+pat+` OR LOWER(COALESCE(acrio_segment, '')) LIKE `+pat+` OR LOWER(COALESCE(notes, '')) LIKE `+pat+` OR LOWER(COALESCE(tags_json, '')) LIKE `+pat+`)`)
	}

	whereSQL := ""
	if len(clauses) > 0 {
		whereSQL = "WHERE " + strings.Join(clauses, " AND ")
	}
	orderSQL := "ORDER BY COALESCE(last_contacted_at, updated_at) DESC, updated_at DESC"
	switch sortBy {
	case "name":
		orderSQL = "ORDER BY LOWER(COALESCE(NULLIF(name, ''), phone)) ASC"
	case "ltv":
		orderSQL = "ORDER BY COALESCE(lifetime_value_inr, 0) DESC, updated_at DESC"
	case "orders":
		orderSQL = "ORDER BY COALESCE(total_orders_count, 0) DESC, updated_at DESC"
	case "created":
		orderSQL = "ORDER BY created_at DESC"
	}

	cKey := ""
	if whereSQL == "" {
		roleScope := "staff"
		if user.Role == "DEV" {
			roleScope = "dev"
		}
		cKey = fmt.Sprintf("contacts:%s%s|%s|%d", poolCacheKeyPrefix(a), roleScope, sortBy, limit)
	}

	okResp := getOrComputeJSONCacheSWR(ctx, w, cKey, 10*time.Second, 60*time.Second, func(ctx context.Context) (any, error) {
		type rawContactRow struct {
			ID, Phone, WaName, Name, Email, CompanyName, Designation    string
			OrgType, City, State, Country, GstNumber, Source, Stage     string
			Segment, TagsJSON, GroupsJSON, OptOutReason, OwnerName      string
			PrefStaffName, Notes, CreatedAt, UpdatedAt                  string
			OwnerID, PrefStaffID, LastContactedAt                       *string
			OptInInt, OrdersCount, MessagesCount                        int64
			LtvInr                                                      float64
		}
		var (
			rawContacts        []rawContactRow
			matchedPhones      []string
			sqlMatchedCount    int64
			hasSqlMatchedCount bool
			cmVal              cachedContactsMeta
			queryErr           error
		)
		poolKey := fmt.Sprintf("%p", a.Pool)

		nowMeta := time.Now()
		contactsMetaMu.RLock()
		cmCached, metaPresent := contactsMetaCache[poolKey]
		contactsMetaMu.RUnlock()
		metaHit := false
		if metaPresent {
			if nowMeta.Before(cmCached.expiresAt) {
				cmVal = cmCached
				metaHit = true
			} else if nowMeta.Before(cmCached.staleUntil) {
				cmVal = cmCached
				metaHit = true
				go func(pk string) {
					bgCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
					defer cancel()
					_ = computeContactsMetaPG(bgCtx, a, pk)
				}(poolKey)
			}
		}

		listEg, listEgCtx := errgroup.WithContext(ctx)
		listEg.Go(func() error {
			limitRef := addArg(limit)
			cRows, err := a.Pool.Query(listEgCtx, `
				SELECT id, phone, COALESCE(whatsapp_name, ''), COALESCE(name, ''), COALESCE(email, ''),
				       COALESCE(company_name, ''), COALESCE(designation, ''), COALESCE(organization_type, 'Business'),
				       COALESCE(city, ''), COALESCE(state, ''), COALESCE(country, 'India'), COALESCE(gst_number, ''),
				       COALESCE(source, 'MANUAL'), COALESCE(stage, 'NEW_LEAD'), COALESCE(acrio_segment, 'Active Prospect'),
				       COALESCE(tags_json, '[]'), COALESCE(groups_json, '[]'), COALESCE(opt_in_marketing, 1),
				       COALESCE(opt_out_reason, ''), assigned_owner_id, COALESCE(assigned_owner_name, ''),
				       preferred_staff_id, COALESCE(preferred_staff_name, ''),
				       COALESCE(lifetime_value_inr, 0), COALESCE(total_orders_count, 0), COALESCE(total_messages_count, 0),
				       COALESCE(notes, ''), last_contacted_at, COALESCE(created_at, ''), COALESCE(updated_at, '')
				FROM contacts.contacts `+whereSQL+` `+orderSQL+` LIMIT `+limitRef, args...)
			if err != nil {
				queryErr = err
				return err
			}
			rawContacts = make([]rawContactRow, 0)
			matchedPhonesSet := make(map[string]bool)
			matchedPhones = make([]string, 0)
			for cRows.Next() {
				var rc rawContactRow
				if cRows.Scan(
					&rc.ID, &rc.Phone, &rc.WaName, &rc.Name, &rc.Email,
					&rc.CompanyName, &rc.Designation, &rc.OrgType,
					&rc.City, &rc.State, &rc.Country, &rc.GstNumber,
					&rc.Source, &rc.Stage, &rc.Segment,
					&rc.TagsJSON, &rc.GroupsJSON, &rc.OptInInt,
					&rc.OptOutReason, &rc.OwnerID, &rc.OwnerName,
					&rc.PrefStaffID, &rc.PrefStaffName,
					&rc.LtvInr, &rc.OrdersCount, &rc.MessagesCount,
					&rc.Notes, &rc.LastContactedAt, &rc.CreatedAt, &rc.UpdatedAt,
				) == nil {
					rawContacts = append(rawContacts, rc)
					if rc.Phone != "" && !matchedPhonesSet[rc.Phone] {
						matchedPhonesSet[rc.Phone] = true
						matchedPhones = append(matchedPhones, rc.Phone)
					}
				}
			}
			cRows.Close()

			if whereSQL != "" {
				countArgs := args[:len(args)-1]
				if a.Pool.QueryRow(listEgCtx, `SELECT COUNT(*) FROM contacts.contacts `+whereSQL, countArgs...).Scan(&sqlMatchedCount) == nil {
					hasSqlMatchedCount = true
				}
			}
			return nil
		})

		if !metaHit {
			listEg.Go(func() error {
				cmVal = computeContactsMetaPG(ctx, a, poolKey)
				return nil
			})
		}

		if egErr := listEg.Wait(); egErr != nil {
			return nil, egErr
		}
		if queryErr != nil {
			return nil, queryErr
		}

		totalContacts := cmVal.totalContacts
		optedInCount := cmVal.optedInCount
		optedOutCount := cmVal.optedOutCount
		customersCount := cmVal.customersCount
		repeatAndVipCount := cmVal.repeatAndVipCount
		totalLifetimeValueInr := cmVal.totalLifetimeValueInr
		withActiveChatCount := cmVal.withActiveChatCount
		groups := cmVal.groups
		allTags := cmVal.allTags
		marketingLists := cmVal.marketingLists
		importLogs := cmVal.importLogs

	type convQuickInfo struct {
		ID            string
		Status        string
		UnreadCount   int64
		LastMessageAt string
		WindowOpen    bool
		AssignedTo    string
	}
	convByPhone := make(map[string]convQuickInfo)
	msgCountByPhone := make(map[string]int64)
	type orderAggInfo struct {
		Count int64
		Ltv   float64
	}
	ordersByPhone := make(map[string]orderAggInfo)

	nowMs := time.Now().UnixMilli()
	var chunkMu sync.Mutex
	for i := 0; i < len(matchedPhones); i += 400 {
		end := i + 400
		if end > len(matchedPhones) {
			end = len(matchedPhones)
		}
		chunk := matchedPhones[i:end]
		eg, egCtx := errgroup.WithContext(ctx)

		eg.Go(func() error {
			cvRows, e1 := a.Pool.Query(egCtx, `
				SELECT id, customer_phone, COALESCE(status, 'OPEN'), COALESCE(unread_count, 0),
				       COALESCE(last_message_at, ''), window_expires_at,
				       COALESCE(assigned_staff_name, ''), COALESCE(assigned_team_name, '')
				FROM conversations.conversations
				WHERE customer_phone = ANY($1)
			`, chunk)
			if e1 == nil {
				defer cvRows.Close()
				for cvRows.Next() {
					var cid, cph, cst, clast, cstaff, cteam string
					var cunread int64
					var cexp *string
					if cvRows.Scan(&cid, &cph, &cst, &cunread, &clast, &cexp, &cstaff, &cteam) == nil {
						winOpen := false
						if cexp != nil && strings.TrimSpace(*cexp) != "" {
							if tExp, pErr := parseISOAny(*cexp); pErr == nil {
								winOpen = tExp.UnixMilli() > nowMs
							}
						}
						chunkMu.Lock()
						convByPhone[cph] = convQuickInfo{
							ID:            cid,
							Status:        cst,
							UnreadCount:   cunread,
							LastMessageAt: clast,
							WindowOpen:    winOpen,
							AssignedTo:    firstNonEmptyStr(cstaff, cteam, "System"),
						}
						chunkMu.Unlock()
					}
				}
			}
			return nil
		})

		eg.Go(func() error {
			mRows, e2 := a.Pool.Query(egCtx, `
				SELECT c.customer_phone, COUNT(m.id)
				FROM conversations.conversations c
				LEFT JOIN conversations.messages m ON m.conversation_id = c.id AND m.direction IN ('INBOUND', 'OUTBOUND')
				WHERE c.customer_phone = ANY($1)
				GROUP BY c.customer_phone
			`, chunk)
			if e2 == nil {
				defer mRows.Close()
				for mRows.Next() {
					var ph string
					var cnt int64
					if mRows.Scan(&ph, &cnt) == nil && ph != "" {
						chunkMu.Lock()
						msgCountByPhone[ph] = cnt
						chunkMu.Unlock()
					}
				}
			}
			return nil
		})

		eg.Go(func() error {
			oRows, e3 := a.Pool.Query(egCtx, `
				SELECT customer_phone, COUNT(*), COALESCE(SUM(total_amount_inr), 0)
				FROM crm_orders.customer_orders
				WHERE customer_phone = ANY($1)
				GROUP BY customer_phone
			`, chunk)
			if e3 == nil {
				defer oRows.Close()
				for oRows.Next() {
					var ph string
					var cnt int64
					var ltv float64
					if oRows.Scan(&ph, &cnt, &ltv) == nil && ph != "" {
						chunkMu.Lock()
						ordersByPhone[ph] = orderAggInfo{Count: cnt, Ltv: ltv}
						chunkMu.Unlock()
					}
				}
			}
			return nil
		})

		_ = eg.Wait()
	}

	for _, rRow := range rawContacts {
		ordAgg, hasOrd := ordersByPhone[rRow.Phone]
		if !hasOrd {
			continue
		}
		stage := firstNonEmptyStr(rRow.Stage, "NEW_LEAD")
		maxOrders := rRow.OrdersCount
		if ordAgg.Count > maxOrders {
			maxOrders = ordAgg.Count
		}
		isBuyerStage := stage == "CUSTOMER" || stage == "REPEAT_BUYER" || stage == "VIP"
		if !(rRow.OrdersCount > 0 || isBuyerStage) && (maxOrders > 0 || isBuyerStage) {
			customersCount++
		}
		if !(stage == "REPEAT_BUYER" || stage == "VIP" || rRow.OrdersCount >= 2) &&
			(stage == "REPEAT_BUYER" || stage == "VIP" || maxOrders >= 2) {
			repeatAndVipCount++
		}
		if ordAgg.Ltv > rRow.LtvInr {
			totalLifetimeValueInr += ordAgg.Ltv - rRow.LtvInr
		}
	}

	type contactItemDTO struct {
		obj          map[string]any
		name         string
		ltv          float64
		orders       int64
		createdAt    string
		lastContact  string
	}
	filtered := make([]contactItemDTO, 0, len(rawContacts))
	for _, rRow := range rawContacts {
		tags := parseJSONStringArrayGo(rRow.TagsJSON)
		cGroups := parseJSONStringArrayGo(rRow.GroupsJSON)
		convInfo, hasConv := convByPhone[rRow.Phone]
		ordAgg := ordersByPhone[rRow.Phone]

		totOrders := rRow.OrdersCount
		if ordAgg.Count > totOrders {
			totOrders = ordAgg.Count
		}
		ltvInr := rRow.LtvInr
		if ordAgg.Ltv > ltvInr {
			ltvInr = ordAgg.Ltv
		}
		totMsgs := rRow.MessagesCount
		if mc := msgCountByPhone[rRow.Phone]; mc > totMsgs {
			totMsgs = mc
		}
		optInMarketing := rRow.OptInInt == 1
		stage := firstNonEmptyStr(rRow.Stage, "NEW_LEAD")
		orgType := firstNonEmptyStr(rRow.OrgType, "Business")
		source := firstNonEmptyStr(rRow.Source, "MANUAL")
		name := firstNonEmptyStr(rRow.Name, rRow.Phone)

		lastContacted := rRow.UpdatedAt
		if rRow.LastContactedAt != nil && *rRow.LastContactedAt != "" {
			lastContacted = *rRow.LastContactedAt
		}
		if hasConv && convInfo.LastMessageAt != "" &&
			(rRow.LastContactedAt == nil || *rRow.LastContactedAt == "" || convInfo.LastMessageAt > *rRow.LastContactedAt) {
			lastContacted = convInfo.LastMessageAt
		}

		// Final exact verification for filters
		if stageFilter == "BUYERS_ALL" {
			if totOrders == 0 && stage != "CUSTOMER" && stage != "REPEAT_BUYER" && stage != "VIP" {
				continue
			}
		} else if stageFilter != "ALL" && stage != stageFilter {
			continue
		}
		if optInFilter == "OPTED_IN" && !optInMarketing {
			continue
		}
		if optInFilter == "OPTED_OUT" && optInMarketing {
			continue
		}
		if orgFilter != "ALL" && orgType != orgFilter {
			continue
		}
		if sourceFilter != "ALL" && source != sourceFilter {
			continue
		}
		if groupFilter != "ALL" {
			foundGrp := false
			for _, g := range cGroups {
				if g == groupFilter {
					foundGrp = true
					break
				}
			}
			if !foundGrp {
				continue
			}
		}
		if tagFilter != "ALL" {
			foundTag := false
			for _, t := range tags {
				if t == tagFilter {
					foundTag = true
					break
				}
			}
			if !foundTag {
				continue
			}
		}
		if qLower != "" {
			hayParts := []string{
				name, rRow.WaName, rRow.Phone, rRow.Email, rRow.CompanyName,
				rRow.Designation, orgType, rRow.City, rRow.State, rRow.GstNumber,
				rRow.Segment, rRow.Notes,
			}
			hayParts = append(hayParts, tags...)
			hay := strings.ToLower(strings.Join(hayParts, " "))
			if !strings.Contains(hay, qLower) {
				continue
			}
		}

		var convIDPtr, chatStatusPtr any = nil, nil
		var unreadCnt int64
		var winOpen bool
		ownerAssignedName := rRow.OwnerName
		if hasConv {
			convIDPtr = convInfo.ID
			chatStatusPtr = convInfo.Status
			unreadCnt = convInfo.UnreadCount
			winOpen = convInfo.WindowOpen
			if ownerAssignedName == "" {
				ownerAssignedName = convInfo.AssignedTo
			}
		}
		prefID := rRow.PrefStaffID
		if prefID == nil {
			prefID = rRow.OwnerID
		}
		prefName := firstNonEmptyStr(rRow.PrefStaffName, rRow.OwnerName)

		itemObj := map[string]any{
			"id":                 rRow.ID,
			"phone":              rRow.Phone,
			"whatsappName":       rRow.WaName,
			"name":               name,
			"email":              rRow.Email,
			"companyName":        rRow.CompanyName,
			"designation":        rRow.Designation,
			"organizationType":   orgType,
			"city":               rRow.City,
			"state":              rRow.State,
			"country":            firstNonEmptyStr(rRow.Country, "India"),
			"gstNumber":          rRow.GstNumber,
			"source":             source,
			"stage":              stage,
			"acrioSegment":       firstNonEmptyStr(rRow.Segment, "Active Prospect"),
			"tags":               tags,
			"groups":             cGroups,
			"optInMarketing":     optInMarketing,
			"optOutReason":       rRow.OptOutReason,
			"assignedOwnerName":  ownerAssignedName,
			"preferredStaffId":   prefID,
			"preferredStaffName": prefName,
			"lifetimeValueInr":   ltvInr,
			"totalOrdersCount":   totOrders,
			"totalMessagesCount": totMsgs,
			"notes":              rRow.Notes,
			"lastContactedAt":    lastContacted,
			"createdAt":          rRow.CreatedAt,
			"updatedAt":          rRow.UpdatedAt,
			"conversationId":     convIDPtr,
			"chatStatus":         chatStatusPtr,
			"unreadCount":        unreadCnt,
			"windowOpen":         winOpen,
		}
		filtered = append(filtered, contactItemDTO{
			obj:         itemObj,
			name:        name,
			ltv:         ltvInr,
			orders:      totOrders,
			createdAt:   rRow.CreatedAt,
			lastContact: lastContacted,
		})
	}

	sort.SliceStable(filtered, func(i, j int) bool {
		switch sortBy {
		case "name":
			return filtered[i].name < filtered[j].name
		case "ltv":
			return filtered[i].ltv > filtered[j].ltv
		case "orders":
			return filtered[i].orders > filtered[j].orders
		case "created":
			return filtered[i].createdAt > filtered[j].createdAt
		default:
			return filtered[i].lastContact > filtered[j].lastContact
		}
	})

	contactsOut := make([]map[string]any, len(filtered))
	for i, f := range filtered {
		contactsOut[i] = f.obj
	}

	allStaff := listActiveNonClientStaffPG(ctx, a)
	staffList := make([]activeStaffOption, 0, len(allStaff))
	for _, s := range allStaff {
		if s.Role != "DEV" || user.Role == "DEV" {
			staffList = append(staffList, s)
		}
	}

	optInRatePct := int64(0)
	if totalContacts > 0 {
		optInRatePct = (optedInCount*100 + totalContacts/2) / totalContacts
	}
	totalCount := totalContacts
	if len(rawContacts) < limit {
		totalCount = int64(len(contactsOut))
	} else if hasSqlMatchedCount {
		totalCount = sqlMatchedCount
	}

		return map[string]any{
			"ok": true,
			"permissions": map[string]any{
				"canManage":      auth.HasPermission(user.Role, "contacts:manage", user.Status),
				"canDelete":      auth.HasPermission(user.Role, "contacts:delete", user.Status),
				"canManageLists": auth.HasPermission(user.Role, "marketing:manage_lists", user.Status),
			},
			"totalCount": totalCount,
			"kpis": map[string]any{
				"totalContacts":         totalContacts,
				"optedInCount":          optedInCount,
				"optedOutCount":         optedOutCount,
				"optInRatePct":          optInRatePct,
				"customersCount":        customersCount,
				"repeatAndVipCount":     repeatAndVipCount,
				"totalLifetimeValueInr": totalLifetimeValueInr,
				"withActiveChatCount":   withActiveChatCount,
			},
			"groups":         groups,
			"allTags":        allTags,
			"marketingLists": marketingLists,
			"importLogs":     importLogs,
			"staffList":      staffList,
			"contacts":       contactsOut,
		}, nil
	})
	if !okResp {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to query contacts"})
	}
}

func HandleContactsPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user := a.CurrentUser(r.Context(), r, false)
	if user == nil || !auth.HasPermission(user.Role, "contacts:manage", user.Status) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "Staff permission required to manage contacts.",
		})
		return
	}
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Database unavailable"})
		return
	}
	invalidateAnalyticsCachePG(a)
	invalidateMarketingCachePG(a)

	ctx := r.Context()
	rawBytes, _ := runtime.ReadLimitedBody(r, 8<<20)
	var body map[string]any
	if err := json.Unmarshal(rawBytes, &body); err != nil || body == nil {
		body = map[string]any{}
	}
	action := strings.TrimSpace(jdCleanStr(body["action"], 100))
	nowISO := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")

	switch action {
	case "upsert_contact":
		var tags []string
		setTags := false
		if rawTags, has := body["tags"]; has && rawTags != nil {
			switch tv := rawTags.(type) {
			case []any:
				setTags = true
				for _, el := range tv {
					if t := sanitizeCsvTextGo(jdCleanStr(el, 120), 60); t != "" {
						tags = append(tags, t)
					}
				}
			case string:
				setTags = true
				for _, part := range strings.Split(tv, ",") {
					if t := sanitizeCsvTextGo(part, 60); t != "" {
						tags = append(tags, t)
					}
				}
			}
		}

		var groups []string
		setGroups := false
		if rawGroups, has := body["groups"]; has && rawGroups != nil {
			if gv, ok := rawGroups.([]any); ok {
				setGroups = true
				for _, el := range gv {
					if g := strings.TrimSpace(jdCleanStr(el, 120)); g != "" {
						groups = append(groups, g)
					}
				}
			}
		}

		var prefIDPtr, prefNamePtr *string
		if v, exists := body["preferredStaffId"]; exists && v != nil {
			s := strings.TrimSpace(jdCleanStr(v, 120))
			prefIDPtr = &s
		}
		if v, exists := body["preferredStaffName"]; exists && v != nil {
			s := sanitizeCsvTextGo(jdCleanStr(v, 160), 80)
			prefNamePtr = &s
		}
		hasPrefID := prefIDPtr != nil && *prefIDPtr != ""
		hasPrefName := prefNamePtr != nil && *prefNamePtr != ""
		if (hasPrefID || hasPrefName) && (!hasPrefID || !hasPrefName) {
			roster := listActiveNonClientStaffPG(ctx, a)
			qStr := ""
			if hasPrefID {
				qStr = *prefIDPtr
			} else {
				qStr = *prefNamePtr
			}
			if matched := resolveStaffMemberByQueryGo(qStr, roster); matched != nil {
				mID := matched.ID
				mName := matched.Name
				prefIDPtr = &mID
				prefNamePtr = &mName
			}
		}

		strCsvOpt := func(key string, maxLen int) *string {
			v, exists := body[key]
			if !exists || v == nil {
				return nil
			}
			s := sanitizeCsvTextGo(jdCleanStr(v, maxLen*2), maxLen)
			return &s
		}

		emailOpt := strCsvOpt("email", 120)
		if emailOpt != nil {
			low := strings.ToLower(*emailOpt)
			emailOpt = &low
		}
		gstOpt := strCsvOpt("gstNumber", 30)
		if gstOpt != nil {
			up := strings.ToUpper(*gstOpt)
			gstOpt = &up
		}
		var notesOpt *string
		if v, exists := body["notes"]; exists && v != nil {
			s := sanitizeNoteTextGo(jdCleanStr(v, 2000), 900)
			notesOpt = &s
		}
		var optInPtr *bool
		if v, exists := body["optInMarketing"]; exists && v != nil {
			b := jsonBoolOr(v, true)
			optInPtr = &b
		}
		nameVal := ""
		if v, exists := body["name"]; exists && v != nil {
			nameVal = sanitizeCsvTextGo(jdCleanStr(v, 200), 140)
		}
		waNameOpt := strCsvOpt("whatsappName", 140)

		id, phone, isNew, ok, errMsg := upsertSyncedContactFullPG(ctx, a, syncedContactInput{
			Phone:              jdCleanStr(body["phone"], 100),
			Name:               nameVal,
			WhatsAppName:       waNameOpt,
			EmailOpt:           emailOpt,
			CompanyNameOpt:     strCsvOpt("companyName", 160),
			Designation:        strCsvOpt("designation", 80),
			OrganizationType:   strCsvOpt("organizationType", 60),
			CityOpt:            strCsvOpt("city", 80),
			State:              strCsvOpt("state", 60),
			Country:            strCsvOpt("country", 60),
			GstNumber:          gstOpt,
			Source:             jdCleanStr(body["source"], 80),
			Stage:              jdCleanStr(body["stage"], 80),
			AcrioSegment:       jdCleanStr(body["acrioSegment"], 120),
			Tags:               tags,
			SetTags:            setTags,
			Groups:             groups,
			SetGroups:          setGroups,
			PreferredStaffID:   prefIDPtr,
			PreferredStaffName: prefNamePtr,
			OptInMarketing:     optInPtr,
			OptOutReason:       strCsvOpt("optOutReason", 200),
			Notes:              notesOpt,
		})
		if !ok {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": errMsg})
			return
		}
		invalidateContactsMetaRedisPG(ctx, a)
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":    true,
			"id":    id,
			"phone": phone,
			"isNew": isNew,
		})
		return

	case "bulk_import":
		rawText := strings.TrimSpace(jdCleanStr(body["csvText"], 5<<20))
		if rawText == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "Please paste or upload at least one contact row.",
			})
			return
		}
		defaultGroupID := strings.TrimSpace(jdCleanStr(body["groupId"], 120))
		defaultTag := strings.TrimSpace(jdCleanStr(body["defaultTag"], 120))
		sourceLabel := firstNonEmptyStr(jdCleanStr(body["sourceLabel"], 200), "CSV / Bulk Paste Import")
		defaultPrefStaffID := strings.TrimSpace(jdCleanStr(body["defaultPreferredStaffId"], 120))
		prefStaffMode := "fallback"
		if strings.TrimSpace(jdCleanStr(body["preferredStaffMode"], 40)) == "override" {
			prefStaffMode = "override"
		}

		parsed := parseAndSanitizeContactsImportGo(rawText, defaultTag)
		if len(parsed.Rows) == 0 && parsed.SkippedRowCount == 0 {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "No non-empty rows found in import input.",
			})
			return
		}

		staffRoster := listActiveNonClientStaffPG(ctx, a)
		var defaultStaff *activeStaffOption
		if defaultPrefStaffID != "" {
			for i := range staffRoster {
				if staffRoster[i].ID == defaultPrefStaffID {
					defaultStaff = &staffRoster[i]
					break
				}
			}
			if defaultStaff == nil {
				defaultStaff = resolveStaffMemberByQueryGo(defaultPrefStaffID, staffRoster)
			}
		}

		normalizedMappings := make(map[string]*activeStaffOption)
		if rawMap, ok := body["staffMappings"].(map[string]any); ok {
			for rawKey, targetVal := range rawMap {
				cleanKey := strings.ToLower(sanitizeCsvTextGo(rawKey, 80))
				cleanTargetID := strings.TrimSpace(jdCleanStr(targetVal, 120))
				if cleanKey == "" || cleanTargetID == "" {
					continue
				}
				var matched *activeStaffOption
				for i := range staffRoster {
					if staffRoster[i].ID == cleanTargetID {
						matched = &staffRoster[i]
						break
					}
				}
				if matched == nil {
					matched = resolveStaffMemberByQueryGo(cleanTargetID, staffRoster)
				}
				if matched != nil {
					normalizedMappings[cleanKey] = matched
				}
			}
		}

		validPhones := make([]string, len(parsed.Rows))
		for i, rRow := range parsed.Rows {
			validPhones[i] = rRow.Phone
		}
		type existingContactMeta struct {
			name            string
			stage           string
			prefStaffID     string
			notes           string
			tags            []string
			groups          []string
			lastContactedAt string
		}
		existingByPhone := make(map[string]existingContactMeta)
		for i := 0; i < len(validPhones); i += 400 {
			end := i + 400
			if end > len(validPhones) {
				end = len(validPhones)
			}
			chunk := validPhones[i:end]
			exRows, qErr := a.Pool.Query(ctx, `
				SELECT phone, COALESCE(name, ''), COALESCE(stage, ''), COALESCE(preferred_staff_id, ''),
				       COALESCE(notes, ''), COALESCE(tags_json, '[]'), COALESCE(groups_json, '[]'), COALESCE(last_contacted_at, '')
				FROM contacts.contacts
				WHERE phone = ANY($1)
			`, chunk)
			if qErr == nil {
				for exRows.Next() {
					var ph, nm, st, pid, nts, tj, gj, lc string
					if exRows.Scan(&ph, &nm, &st, &pid, &nts, &tj, &gj, &lc) == nil {
						existingByPhone[ph] = existingContactMeta{
							name:            nm,
							stage:           st,
							prefStaffID:     pid,
							notes:           nts,
							tags:            parseJSONStringArrayGo(tj),
							groups:          parseJSONStringArrayGo(gj),
							lastContactedAt: lc,
						}
					}
				}
				exRows.Close()
			}
		}

		importedCount := 0
		updatedCount := 0
		skippedCount := parsed.SkippedRowCount
		preferredStaffAssignedCount := 0

		for _, row := range parsed.Rows {
			prev, hasPrev := existingByPhone[row.Phone]
			mergedTags := dedupStringSliceGo(append(append([]string{}, prev.tags...), row.Tags...))
			mergedGroups := append([]string{}, prev.groups...)
			if defaultGroupID != "" {
				mergedGroups = dedupStringSliceGo(append(mergedGroups, defaultGroupID))
			}
			mergedNotes := mergeUniqueNotesGo(prev.notes, row.NotesLines)
			mergedStage := pickHigherFunnelStageGo(prev.stage, row.Stage)

			csvQueryKey := strings.ToLower(strings.TrimSpace(row.PreferredStaffQuery))
			var mappedCsvStaff *activeStaffOption
			if csvQueryKey != "" {
				mappedCsvStaff = normalizedMappings[csvQueryKey]
			}
			var autoMatchedCsvStaff *activeStaffOption
			if row.PreferredStaffQuery != "" {
				autoMatchedCsvStaff = resolveStaffMemberByQueryGo(row.PreferredStaffQuery, staffRoster)
			}

			var chosenStaff *activeStaffOption
			if prefStaffMode == "override" && defaultStaff != nil {
				chosenStaff = defaultStaff
			} else if mappedCsvStaff != nil {
				chosenStaff = mappedCsvStaff
			} else if autoMatchedCsvStaff != nil {
				chosenStaff = autoMatchedCsvStaff
			} else if defaultStaff != nil && (!hasPrev || prev.prefStaffID == "") {
				chosenStaff = defaultStaff
			}

			existingRealName := ""
			if hasPrev && prev.name != "" && prev.name != row.Phone {
				existingRealName = prev.name
			}
			resolvedName := ""
			if row.Name != "" && (existingRealName == "" || len(row.Name) >= len(existingRealName)) {
				resolvedName = row.Name
			} else if existingRealName != "" {
				resolvedName = existingRealName
			} else {
				resolvedName = row.Name
			}

			latestContacted := ""
			if row.LastContactedAt != "" && (!hasPrev || prev.lastContactedAt == "" || row.LastContactedAt > prev.lastContactedAt) {
				latestContacted = row.LastContactedAt
			}

			var prefIDPtr, prefNamePtr *string
			if chosenStaff != nil {
				sID := chosenStaff.ID
				sNm := chosenStaff.Name
				prefIDPtr = &sID
				prefNamePtr = &sNm
			} else if (!hasPrev || prev.prefStaffID == "") && row.PreferredStaffQuery != "" {
				sNm := row.PreferredStaffQuery
				prefNamePtr = &sNm
			}

			var notesPtr *string
			if mergedNotes != "" {
				nCopy := mergedNotes
				notesPtr = &nCopy
			}

			_, _, isNew, ok, _ := upsertSyncedContactFullPG(ctx, a, syncedContactInput{
				Phone:              row.Phone,
				Name:               resolvedName,
				CompanyName:        row.CompanyName,
				Designation:        optStrPtr(row.Designation),
				Email:              row.Email,
				City:               row.City,
				State:              optStrPtr(row.State),
				GstNumber:          optStrPtr(row.GstNumber),
				OrganizationType:   optStrPtr(row.OrganizationType),
				Stage:              mergedStage,
				AcrioSegment:       row.AcrioSegment,
				PreferredStaffID:   prefIDPtr,
				PreferredStaffName: prefNamePtr,
				Notes:              notesPtr,
				OptInMarketing:     row.OptInMarketing,
				Tags:               mergedTags,
				SetTags:            true,
				Groups:             mergedGroups,
				SetGroups:          true,
				LastContactedAt:    latestContacted,
				Source:             "CSV_IMPORT",
			})
			if ok {
				if isNew {
					importedCount++
				} else {
					updatedCount++
				}
				if chosenStaff != nil {
					preferredStaffAssignedCount++
				}
			} else {
				skippedCount++
			}
		}

		_, _ = a.Pool.Exec(ctx, `
			INSERT INTO contacts.contact_import_logs (
				id, source_label, imported_count, updated_count, skipped_count, imported_by_name, created_at
			) VALUES ($1, $2, $3, $4, $5, $6, $7)
		`, randomHexID("imp_", 4), sourceLabel, importedCount, updatedCount, skippedCount, user.Name, nowISO)

		invalidateContactsMetaRedisPG(ctx, a)
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":                          true,
			"importedCount":               importedCount,
			"updatedCount":                updatedCount,
			"skippedCount":                skippedCount,
			"preferredStaffAssignedCount": preferredStaffAssignedCount,
			"multiNumberRowCount":         parsed.MultiNumberRowCount,
			"headerSectionsDetected":      parsed.HeaderSectionsDetected,
		})
		return

	case "sync_sources":
		importedCount := 0
		updatedCount := 0
		skippedCount := 0
		webScanned := 0

		crmRows, eCrm := a.Pool.Query(ctx, `
			SELECT phone, COALESCE(name, ''), COALESCE(email, ''), COALESCE(company_name, ''),
			       COALESCE(organization_type, ''), COALESCE(city, ''), COALESCE(gst_number, ''),
			       COALESCE(acrio_segment, ''), COALESCE(opt_in_marketing, 1),
			       COALESCE(lifetime_value_inr, 0), COALESCE(total_orders_count, 0), COALESCE(notes, '')
			FROM crm_orders.customers
		`)
		if eCrm == nil {
			type custSyncRow struct {
				phone, name, email, company, orgType, city, gst, segment, notes string
				optIn                                                          int64
				ltv                                                            float64
				orders                                                         int64
			}
			var items []custSyncRow
			for crmRows.Next() {
				var it custSyncRow
				if crmRows.Scan(&it.phone, &it.name, &it.email, &it.company, &it.orgType, &it.city, &it.gst, &it.segment, &it.optIn, &it.ltv, &it.orders, &it.notes) == nil {
					items = append(items, it)
				}
			}
			crmRows.Close()
			for _, c := range items {
				optB := c.optIn == 1
				ltvCopy := c.ltv
				ordCopy := c.orders
				_, _, isNew, ok, _ := upsertSyncedContactFullPG(ctx, a, syncedContactInput{
					Phone:            c.phone,
					Name:             c.name,
					Email:            c.email,
					CompanyName:      c.company,
					OrganizationType: optStrPtr(c.orgType),
					City:             c.city,
					GstNumber:        optStrPtr(c.gst),
					AcrioSegment:     c.segment,
					OptInMarketing:   &optB,
					LifetimeValueInr: &ltvCopy,
					TotalOrdersCount: &ordCopy,
					Notes:            optStrPtr(c.notes),
				})
				if ok {
					if isNew {
						importedCount++
					} else {
						updatedCount++
					}
				} else {
					skippedCount++
				}
			}
		}

		convRows, eConv := a.Pool.Query(ctx, `SELECT customer_phone, COALESCE(customer_name, ''), COALESCE(last_message_at, '') FROM conversations.conversations`)
		if eConv == nil {
			type convSyncRow struct {
				phone, name, lastAt string
			}
			var items []convSyncRow
			for convRows.Next() {
				var it convSyncRow
				if convRows.Scan(&it.phone, &it.name, &it.lastAt) == nil {
					items = append(items, it)
				}
			}
			convRows.Close()
			for _, cv := range items {
				waName := cv.name
				_, _, isNew, ok, _ := upsertSyncedContactFullPG(ctx, a, syncedContactInput{
					Phone:           cv.phone,
					Name:            cv.name,
					WhatsAppName:    &waName,
					Source:          "WHATSAPP_INBOUND",
					LastContactedAt: firstNonEmptyStr(cv.lastAt, nowISO),
				})
				if ok {
					if isNew {
						importedCount++
					} else {
						updatedCount++
					}
				} else {
					skippedCount++
				}
			}
		}

		eqRows, eEq := a.Pool.Query(ctx, `
			SELECT COALESCE(customer_phone, ''), COALESCE(customer_name, ''), COALESCE(customer_email, ''),
			       COALESCE(source, ''), COALESCE(brand, ''), COALESCE(message, ''), COALESCE(created_at, '')
			FROM crm_orders.ecosystem_enquiries
			WHERE customer_phone IS NOT NULL AND customer_phone != ''
			ORDER BY created_at DESC
			LIMIT 500
		`)
		if eEq == nil {
			type eqSyncRow struct {
				phone, name, email, src, brand, msg, createdAt string
			}
			var items []eqSyncRow
			for eqRows.Next() {
				var it eqSyncRow
				if eqRows.Scan(&it.phone, &it.name, &it.email, &it.src, &it.brand, &it.msg, &it.createdAt) == nil {
					items = append(items, it)
				}
			}
			eqRows.Close()
			webScanned = len(items)
			for _, eq := range items {
				isEdge := strings.Contains(strings.ToLower(eq.src), "classicedge53") || eq.brand == "CLASSIC_EDGE_53"
				seg := "Website Product Lead"
				var grps []string
				setGrps := false
				if isEdge {
					seg = "Classic Edge 53 Machine Lead"
					grps = []string{"grp_machines"}
					setGrps = true
				}
				var notePtr *string
				if eq.msg != "" {
					s := fmt.Sprintf("Website enquiry (%s): %s", eq.src, eq.msg)
					if len(s) > 260 {
						s = s[:260]
					}
					notePtr = &s
				}
				_, _, isNew, ok, _ := upsertSyncedContactFullPG(ctx, a, syncedContactInput{
					Phone:           eq.phone,
					Name:            eq.name,
					Email:           eq.email,
					Source:          "WEBSITE_ENQUIRY",
					AcrioSegment:    seg,
					Groups:          grps,
					SetGroups:       setGrps,
					Notes:           notePtr,
					LastContactedAt: firstNonEmptyStr(eq.createdAt, nowISO),
				})
				if ok {
					if isNew {
						importedCount++
					} else {
						updatedCount++
					}
				} else {
					skippedCount++
				}
			}
		}

		_, _ = a.Pool.Exec(ctx, `
			INSERT INTO contacts.contact_import_logs (
				id, source_label, imported_count, updated_count, skipped_count, imported_by_name, created_at
			) VALUES ($1, 'Chats + CRM + Website Enquiries Sync', $2, $3, $4, $5, $6)
		`, randomHexID("imp_", 4), importedCount, updatedCount, skippedCount, user.Name, nowISO)

		invalidateContactsMetaRedisPG(ctx, a)
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":                      true,
			"importedCount":           importedCount,
			"updatedCount":            updatedCount,
			"skippedCount":            skippedCount,
			"websiteEnquiriesScanned": webScanned,
		})
		return

	case "create_group":
		name := strings.TrimSpace(jdCleanStr(body["name"], 200))
		if name == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Group name is required."})
			return
		}
		desc := strings.TrimSpace(jdCleanStr(body["description"], 500))
		color := firstNonEmptyStr(jdCleanStr(body["color"], 40), "emerald")

		var existingID string
		if a.Pool.QueryRow(ctx, `SELECT id FROM contacts.contact_groups WHERE name = $1 LIMIT 1`, name).Scan(&existingID) == nil && existingID != "" {
			_, _ = a.Pool.Exec(ctx, `UPDATE contacts.contact_groups SET description = $1, color = $2, updated_at = $3 WHERE id = $4`,
				desc, color, nowISO, existingID)
			invalidateContactsMetaRedisPG(ctx, a)
			runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "id": existingID})
			return
		}

		id := randomHexID("grp_", 4)
		_, _ = a.Pool.Exec(ctx, `
			INSERT INTO contacts.contact_groups (id, name, description, color, created_by_name, created_at, updated_at)
			VALUES ($1, $2, $3, $4, $5, $6, $7)
		`, id, name, desc, color, user.Name, nowISO, nowISO)
		invalidateContactsMetaRedisPG(ctx, a)
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "id": id})
		return

	case "delete_group":
		groupID := strings.TrimSpace(jdCleanStr(body["groupId"], 120))
		if groupID != "" {
			_, _ = a.Pool.Exec(ctx, `DELETE FROM contacts.contact_groups WHERE id = $1`, groupID)
		}
		invalidateContactsMetaRedisPG(ctx, a)
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true})
		return

	case "bulk_action":
		var ids []string
		if rawIDs, ok := body["contactIds"].([]any); ok {
			for _, el := range rawIDs {
				if s := strings.TrimSpace(jdCleanStr(el, 120)); s != "" {
					ids = append(ids, s)
				}
			}
		}
		if len(ids) == 0 {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "Select at least one contact first.",
			})
			return
		}
		subAction := strings.TrimSpace(jdCleanStr(body["subAction"], 80))

		type bulkSelectedRow struct {
			id, phone, tagsJSON, groupsJSON string
			optIn                           int64
		}
		selRows, qErr := a.Pool.Query(ctx, `
			SELECT id, phone, COALESCE(opt_in_marketing, 1), COALESCE(tags_json, '[]'), COALESCE(groups_json, '[]')
			FROM contacts.contacts
			WHERE id = ANY($1)
		`, ids)
		var selected []bulkSelectedRow
		if qErr == nil {
			for selRows.Next() {
				var sr bulkSelectedRow
				if selRows.Scan(&sr.id, &sr.phone, &sr.optIn, &sr.tagsJSON, &sr.groupsJSON) == nil {
					selected = append(selected, sr)
				}
			}
			selRows.Close()
		}

		if subAction == "delete" {
			if !auth.HasPermission(user.Role, "contacts:delete", user.Status) {
				runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
					"ok":    false,
					"error": "Admin or Manager permission required to delete contacts.",
				})
				return
			}
			phones := make([]string, 0, len(selected))
			for _, sr := range selected {
				if sr.phone != "" {
					phones = append(phones, sr.phone)
				}
			}
			_, _ = a.Pool.Exec(ctx, `DELETE FROM contacts.contacts WHERE id = ANY($1)`, ids)
			if len(phones) > 0 {
				_, _ = a.Pool.Exec(ctx, `DELETE FROM crm_orders.customers WHERE phone = ANY($1)`, phones)
			}
			invalidateContactsMetaRedisPG(ctx, a)
			runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "affected": len(selected)})
			return
		}

		if subAction == "push_to_marketing_list" {
			if !auth.HasPermission(user.Role, "marketing:manage_lists", user.Status) {
				runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
					"ok":    false,
					"error": "Admin or Manager permission required to manage broadcast lists.",
				})
				return
			}
			optedInPhones := make([]string, 0, len(selected))
			for _, sr := range selected {
				if sr.optIn == 1 && sr.phone != "" {
					optedInPhones = append(optedInPhones, sr.phone)
				}
			}
			if len(optedInPhones) == 0 {
				runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
					"ok":    false,
					"error": "None of the selected contacts are opted in for broadcasts.",
				})
				return
			}
			targetListID := strings.TrimSpace(jdCleanStr(body["listId"], 120))
			if targetListID != "" && targetListID != "NEW" {
				var exPhonesJSON string
				_ = a.Pool.QueryRow(ctx, `SELECT COALESCE(member_phones_json, '[]') FROM marketing.marketing_lists WHERE id = $1 LIMIT 1`, targetListID).Scan(&exPhonesJSON)
				merged := dedupStringSliceGo(append(parseJSONStringArrayGo(exPhonesJSON), optedInPhones...))
				mergedBytes, _ := json.Marshal(merged)
				_, _ = a.Pool.Exec(ctx, `
					UPDATE marketing.marketing_lists
					SET member_phones_json = $1, members_count = $2, updated_at = $3
					WHERE id = $4
				`, string(mergedBytes), len(merged), nowISO, targetListID)
				invalidateContactsMetaRedisPG(ctx, a)
				runtime.WriteJSON(w, http.StatusOK, map[string]any{
					"ok":           true,
					"listId":       targetListID,
					"membersCount": len(merged),
				})
				return
			}

			newListName := firstNonEmptyStr(jdCleanStr(body["newListName"], 200), "Contacts Selection ("+time.Now().In(istLocation).Format("02/01/2006")+")")
			newID := randomHexID("lst_", 4)
			phonesBytes, _ := json.Marshal(optedInPhones)
			_, _ = a.Pool.Exec(ctx, `
				INSERT INTO marketing.marketing_lists (
					id, name, description, source_type, member_phones_json, members_count, created_by_name, updated_at, created_at
				) VALUES ($1, $2, 'Created from Contacts Database selection', 'MANUAL', $3, $4, $5, $6, $7)
			`, newID, newListName, string(phonesBytes), len(optedInPhones), user.Name, nowISO, nowISO)
			invalidateContactsMetaRedisPG(ctx, a)
			runtime.WriteJSON(w, http.StatusOK, map[string]any{
				"ok":           true,
				"listId":       newID,
				"membersCount": len(optedInPhones),
			})
			return
		}

		for _, sr := range selected {
			curTags := parseJSONStringArrayGo(sr.tagsJSON)
			curGroups := parseJSONStringArrayGo(sr.groupsJSON)
			switch subAction {
			case "add_tag":
				if tag := strings.TrimSpace(jdCleanStr(body["tag"], 80)); tag != "" {
					upsertSyncedContactFullPG(ctx, a, syncedContactInput{
						Phone:   sr.phone,
						Tags:    dedupStringSliceGo(append(curTags, tag)),
						SetTags: true,
					})
				}
			case "set_stage":
				stage := firstNonEmptyStr(jdCleanStr(body["stage"], 60), "QUALIFIED")
				upsertSyncedContactFullPG(ctx, a, syncedContactInput{
					Phone: sr.phone,
					Stage: stage,
				})
			case "set_opt_in":
				optIn := jsonBoolOr(body["optIn"], false)
				reason := ""
				if !optIn {
					reason = firstNonEmptyStr(jdCleanStr(body["reason"], 200), "Marked opted-out by staff")
				}
				upsertSyncedContactFullPG(ctx, a, syncedContactInput{
					Phone:          sr.phone,
					OptInMarketing: &optIn,
					OptOutReason:   &reason,
				})
			case "add_to_group":
				if gid := strings.TrimSpace(jdCleanStr(body["groupId"], 120)); gid != "" {
					upsertSyncedContactFullPG(ctx, a, syncedContactInput{
						Phone:     sr.phone,
						Groups:    dedupStringSliceGo(append(curGroups, gid)),
						SetGroups: true,
					})
				}
			case "remove_from_group":
				if gid := strings.TrimSpace(jdCleanStr(body["groupId"], 120)); gid != "" {
					var nextGroups []string
					for _, g := range curGroups {
						if g != gid {
							nextGroups = append(nextGroups, g)
						}
					}
					upsertSyncedContactFullPG(ctx, a, syncedContactInput{
						Phone:     sr.phone,
						Groups:    nextGroups,
						SetGroups: true,
					})
				}
			}
		}

		invalidateContactsMetaRedisPG(ctx, a)
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "affected": len(selected)})
		return

	case "open_or_create_chat":
		phone := normalizeWhatsAppPhoneGo(jdCleanStr(body["phone"], 100))
		if phone == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "Invalid WhatsApp phone number.",
			})
			return
		}
		contactName := firstNonEmptyStr(jdCleanStr(body["name"], 200), phone)

		var existingConvID string
		if a.Pool.QueryRow(ctx, `SELECT id FROM conversations.conversations WHERE customer_phone = $1 LIMIT 1`, phone).Scan(&existingConvID) == nil && existingConvID != "" {
			runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "conversationId": existingConvID})
			return
		}

		var custID string
		if a.Pool.QueryRow(ctx, `SELECT id FROM crm_orders.customers WHERE phone = $1 LIMIT 1`, phone).Scan(&custID) != nil || custID == "" {
			custID = randomHexID("cust_", 4)
		}

		convID := randomHexID("conv_", 4)
		_, _ = a.Pool.Exec(ctx, `
			INSERT INTO conversations.conversations (
				id, customer_phone, customer_name, customer_id, status, priority, smart_category,
				assigned_staff_id, assigned_staff_name, assigned_team_id, assigned_team_name,
				escalation_level, waiting_since, unread_count, last_message_preview, last_message_at, created_at
			) VALUES ($1, $2, $3, $4, 'ASSIGNED', 'NORMAL', 'General Enquiry', $5, $6, 'team_sales', 'Sales Team', 'P0', NULL, 0, 'Opened from Contacts Database', $7, $8)
		`, convID, phone, contactName, custID, user.ID, user.Name, nowISO, nowISO)

		_, _ = a.Pool.Exec(ctx, `
			INSERT INTO conversations.conversation_assignments (
				id, conversation_id, customer_phone, customer_name,
				from_staff_id, from_staff_name, from_team_name,
				to_staff_id, to_staff_name, to_team_id, to_team_name,
				escalation_level, assignment_source, assigned_by_name, reason, assigned_at, outcome
			) VALUES ($1, $2, $3, $4, NULL, NULL, NULL, $5, $6, 'team_sales', 'Sales Team', 'P0', 'OUTBOUND_START', $7, $8, $9, 'ACTIVE')
		`, randomHexID("asg_", 5), convID, phone, contactName, user.ID, user.Name, user.Name, "Chat opened from Contacts Database by "+user.Name, nowISO)

		invalidateContactsMetaRedisPG(ctx, a)
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "conversationId": convID})
		return

	default:
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Unsupported contacts action."})
	}
}
