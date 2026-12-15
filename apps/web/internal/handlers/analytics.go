package handlers

import (
	"context"
	"fmt"
	"math"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"golang.org/x/sync/errgroup"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

func formatHourLabelGo(h int) string {
	if h == 0 {
		return "12 AM"
	}
	if h < 12 {
		return fmt.Sprintf("%d AM", h)
	}
	if h == 12 {
		return "12 PM"
	}
	return fmt.Sprintf("%d PM", h-12)
}

func resolveAnalyticsCutoffGo(rawRange string, now time.Time) (normRange string, cutoffISO string, daysSpan int) {
	lower := strings.ToLower(strings.TrimSpace(rawRange))
	if lower == "" {
		lower = "30d"
	}
	switch lower {
	case "today":
		istNow := now.In(istLocation)
		startLocal := time.Date(istNow.Year(), istNow.Month(), istNow.Day(), 0, 0, 0, 0, istLocation)
		return "today", startLocal.UTC().Format("2006-01-02T15:04:05.000Z"), 1
	case "7d":
		return "7d", now.UTC().Add(-7 * 24 * time.Hour).Format("2006-01-02T15:04:05.000Z"), 7
	case "30d":
		return "30d", now.UTC().Add(-30 * 24 * time.Hour).Format("2006-01-02T15:04:05.000Z"), 30
	case "90d":
		return "90d", now.UTC().Add(-90 * 24 * time.Hour).Format("2006-01-02T15:04:05.000Z"), 90
	case "all":
		return "all", "1970-01-01T00:00:00.000Z", 30
	default:
		return "all", "1970-01-01T00:00:00.000Z", 30
	}
}

func toIstDateKeyGo(iso string) string {
	t, err := parseISOAny(strings.TrimSpace(iso))
	if err != nil {
		return ""
	}
	return t.In(istLocation).Format("2006-01-02")
}

func toIstHourGo(iso string) (int, bool) {
	t, err := parseISOAny(strings.TrimSpace(iso))
	if err != nil {
		return 0, false
	}
	return t.In(istLocation).Hour(), true
}

func canViewCostBreakdownGo(role string) bool {
	return role == "DEV" || role == "SUPERADMIN" || role == "CLIENT"
}

func formatContactSourceLabelGo(src string) string {
	switch strings.ToUpper(strings.TrimSpace(src)) {
	case "WHATSAPP_INBOUND":
		return "WhatsApp Inbound"
	case "WEBSITE_ENQUIRY":
		return "Website Enquiry"
	case "CSV_IMPORT":
		return "CSV / Legacy CRM Import"
	case "MANUAL":
		return "Manual Entry"
	case "CRM_ORDERS":
		return "Orders Sync"
	default:
		if src == "" {
			return "Other"
		}
		return src
	}
}

func HandleAnalyticsGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user, ok := requirePermission(a, w, r, "analytics:view")
	if !ok {
		return
	}

	q := r.URL.Query()
	scope := q.Get("scope")
	if scope == "dev" && !auth.IsDevRole(user.Role) {
		runtime.WriteJSON(w, http.StatusForbidden, map[string]any{
			"ok":    false,
			"error": "Dev profit & cost analytics reserved strictly for DEV.",
		})
		return
	}

	teamFilter := firstNonEmptyStr(q.Get("teamId"), "ALL")
	hasTeamFilter := teamFilter != "ALL"
	now := time.Now().UTC()
	nowMs := now.UnixMilli()
	normRange, cutoffISO, daysSpan := resolveAnalyticsCutoffGo(q.Get("range"), now)

	canViewBilling := canViewCostBreakdownGo(user.Role)
	isClientRole := strings.ToUpper(strings.TrimSpace(user.Role)) == "CLIENT"
	isDevPricing := auth.IsDevRole(user.Role) && scope == "dev"
	pricingMode := "hidden"
	if isDevPricing {
		pricingMode = "dev_actual_and_margin"
	} else if canViewBilling {
		pricingMode = "client_set_pricing"
	}

	chartDays := daysSpan
	if chartDays > 30 {
		chartDays = 30
	}
	clientScopeTag := ""
	if isClientRole {
		clientScopeTag = "|client"
	}
	cacheKey := ""
	if q.Get("refresh") != "1" && len(teamFilter) <= 64 {
		cacheKey = "analytics:" + poolCacheKeyPrefix(a) + normRange + "|" + teamFilter + "|" + pricingMode + clientScopeTag
	}
	startDayIst := now.Add(time.Duration(-(chartDays - 1)) * 24 * time.Hour).In(istLocation)
	chartStartISO := time.Date(startDayIst.Year(), startDayIst.Month(), startDayIst.Day(), 0, 0, 0, 0, istLocation).UTC().Format("2006-01-02T15:04:05.000Z")
	dailyCutoff := cutoffISO
	if chartStartISO > dailyCutoff {
		dailyCutoff = chartStartISO
	}

	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{
			"ok":    false,
			"error": "Database unavailable.",
		})
		return
	}

	_ = getOrComputeJSONCache(r.Context(), w, cacheKey, 15*time.Second, func(ctx context.Context) (any, error) {

	type convStatusRow struct {
		status, staffID, escLevel, resByID, resByName string
		isWaiting                                     int64
		cnt                                           int64
	}
	type catPriRow struct {
		cat, pri string
		cnt      int64
	}
	type msgSumRow struct {
		dir, mType, bCat, dStat, sStaffID, sName string
		cnt                                      int64
	}
	type msgTimeBucket struct {
		halfHourUTC, dir         string
		inCutoffCnt, inDailyCnt  int64
	}
	type assignAggRow struct {
		toStaffID, toStaffName, toTeamName, source, outcome string
		cnt, respCnt, under5Cnt, sumResp                    int64
		minResp, maxResp                                    *int64
	}
	type assignTimeBucket struct {
		halfHourUTC  string
		inDailyCnt   int64
		dailyRespCnt int64
		dailySumResp int64
		slaTotal     int64
		slaOver5     int64
	}
	type convTimeBucket struct {
		halfHourUTC string
		cnt         int64
	}
	type assignMedianRow struct {
		toStaffID, toStaffName string
		medianResp             *float64
	}
	type teamRow struct {
		id, name, brandScope string
		p0Wait, p1Wait       int64
	}
	type teamAssignAgg struct {
		teamID                                     string
		asgCnt, respCnt, p2Cnt, p1Cnt, p0Cnt, esc  int64
		avgResp                                    *float64
	}
	type teamConvAgg struct {
		teamID           string
		openCnt, waitCnt int64
	}
	type linkRow struct {
		id, code, title, targetURL, linkType string
		clicks                               int64
		lastClickedAt                        *string
	}
	type tplRow struct {
		id, name, cat, appStatus, qualScore string
		sentCnt                             int64
	}
	type ledgerAggRow struct {
		cat                      string
		rowCnt, liveCnt          int64
		clientBilledSum          float64
	}
	type userSimple struct {
		id, name, role, dept string
	}

	var (
		convStatuses     []convStatusRow
		convCatPris      []catPriRow
		convNewBuckets   []convTimeBucket
		convResBuckets   []convTimeBucket
		msgSummaries     []msgSumRow
		msgTimeBuckets   []msgTimeBucket
		assignAggs       []assignAggRow
		assignMedians    []assignMedianRow
		humanMedianResp  *int64
		acrioConvsCnt     int64
		acrioAutonCnt     int64
		assignmentLogs    []map[string]any
		teamAssignAggs    []teamAssignAgg
		teamConvAggs      []teamConvAgg
		teamsList         []teamRow
		linksList         []linkRow
		totalCustomers    int64
		optedInCust       int64
		optedOutCust      int64
		segmentCounts     = make(map[string]int64)
		ordersCnt         int64
		ordersRev         float64
		paidRev           float64
		topTemplates      []tplRow
		bcAgg             struct {
			campaigns, recipients, sent, delivered, read, skipped, failed int64
		}
		ledgerAggs           []ledgerAggRow
		cfgMetaMkt           = 0.8631
		cfgMetaUtil          = 0.115
		cfgMetaAuth          = 0.115
		cfgMetaSrv           = 0.0
		gstRatePct           = 18.0
		usdToInrRate         = 93.4
		usersList            []userSimple
		tplInsights          []map[string]any
		leadSources          []map[string]any
		prefMissingCnt       int64
		staleHotCnt          int64
		staleHotLeads       []map[string]any
		expiringCnt         int64
		expiringChats       []map[string]any
		assignTimeBuckets   []assignTimeBucket
		mu                  sync.Mutex
	)

	nowISO := now.Format(time.RFC3339Nano)
	plus2hISO := now.Add(2 * time.Hour).Format(time.RFC3339Nano)
	staleCutoffISO := now.Add(-3 * 24 * time.Hour).Format("2006-01-02T15:04:05.000Z")

	g, gCtx := errgroup.WithContext(ctx)
	g.SetLimit(6)

	g.Go(func() error {
		qStr := `
			SELECT COALESCE(NULLIF(status, ''), 'OPEN'),
			       COALESCE(NULLIF(assigned_staff_id, ''), 'ACRIO'),
			       COALESCE(NULLIF(escalation_level, ''), 'P0'),
			       CASE WHEN waiting_since IS NOT NULL AND waiting_since != '' THEN 1 ELSE 0 END,
			       COALESCE(resolved_by_id, ''),
			       COALESCE(resolved_by_name, ''),
			       COUNT(*)
			FROM conversations.conversations
		`
		args := []any{}
		if hasTeamFilter {
			qStr += ` WHERE assigned_team_id = $1 `
			args = append(args, teamFilter)
		}
		qStr += ` GROUP BY 1, 2, 3, 4, 5, 6`
		rows, err := a.Pool.Query(gCtx, qStr, args...)
		if err != nil {
			return nil
		}
		defer rows.Close()
		var out []convStatusRow
		for rows.Next() {
			var r convStatusRow
			if rows.Scan(&r.status, &r.staffID, &r.escLevel, &r.isWaiting, &r.resByID, &r.resByName, &r.cnt) == nil {
				out = append(out, r)
			}
		}
		mu.Lock()
		convStatuses = out
		mu.Unlock()
		return nil
	})

	g.Go(func() error {
		args := []any{cutoffISO}
		whereTeam := ""
		if hasTeamFilter {
			args = append(args, teamFilter)
			whereTeam = ` assigned_team_id = $2 AND `
		}
		rows, err := a.Pool.Query(gCtx, `
			SELECT COALESCE(NULLIF(smart_category, ''), 'General Enquiry'),
			       COALESCE(NULLIF(priority, ''), 'NORMAL'),
			       COUNT(*)
			FROM conversations.conversations
			WHERE `+whereTeam+` (COALESCE(NULLIF(last_message_at, ''), created_at) >= $1 OR created_at >= $1)
			GROUP BY smart_category, priority
		`, args...)
		if err != nil {
			return nil
		}
		defer rows.Close()
		var out []catPriRow
		for rows.Next() {
			var c catPriRow
			if rows.Scan(&c.cat, &c.pri, &c.cnt) == nil {
				out = append(out, c)
			}
		}
		mu.Lock()
		convCatPris = out
		mu.Unlock()
		return nil
	})

	g.Go(func() error {
		args := []any{chartStartISO}
		whereTeam := ""
		if hasTeamFilter {
			args = append(args, teamFilter)
			whereTeam = ` assigned_team_id = $2 AND `
		}
		rows, err := a.Pool.Query(gCtx, `
			SELECT CASE
			         WHEN LENGTH(created_at) >= 16 THEN LEFT(created_at, 14) || CASE WHEN SUBSTRING(created_at, 15, 2) < '30' THEN '00' ELSE '30' END
			         ELSE created_at
			       END,
			       COUNT(*)
			FROM conversations.conversations
			WHERE `+whereTeam+` created_at >= $1
			GROUP BY 1
		`, args...)
		if err == nil {
			var out []convTimeBucket
			for rows.Next() {
				var b convTimeBucket
				if rows.Scan(&b.halfHourUTC, &b.cnt) == nil {
					out = append(out, b)
				}
			}
			rows.Close()
			mu.Lock()
			convNewBuckets = out
			mu.Unlock()
		}

		rows2, err2 := a.Pool.Query(gCtx, `
			SELECT CASE
			         WHEN LENGTH(resolved_at) >= 16 THEN LEFT(resolved_at, 14) || CASE WHEN SUBSTRING(resolved_at, 15, 2) < '30' THEN '00' ELSE '30' END
			         ELSE resolved_at
			       END,
			       COUNT(*)
			FROM conversations.conversations
			WHERE `+whereTeam+` resolved_at IS NOT NULL AND resolved_at != '' AND resolved_at >= $1
			GROUP BY 1
		`, args...)
		if err2 == nil {
			var out2 []convTimeBucket
			for rows2.Next() {
				var b convTimeBucket
				if rows2.Scan(&b.halfHourUTC, &b.cnt) == nil {
					out2 = append(out2, b)
				}
			}
			rows2.Close()
			mu.Lock()
			convResBuckets = out2
			mu.Unlock()
		}
		return nil
	})

	g.Go(func() error {
		joinSQL := ""
		teamCond := ""
		args := []any{cutoffISO}
		if hasTeamFilter {
			joinSQL = ` INNER JOIN conversations.conversations c ON c.id = m.conversation_id `
			args = append(args, teamFilter)
			teamCond = ` AND c.assigned_team_id = $2 `
		}
		rows, err := a.Pool.Query(gCtx, `
			SELECT COALESCE(m.direction, ''), COALESCE(m.message_type, 'TEXT'), COALESCE(m.billing_category, 'UTILITY'),
			       UPPER(COALESCE(NULLIF(m.delivery_status, ''), 'SENT')),
			       COALESCE(m.sender_staff_id, ''), COALESCE(m.sender_name, ''), COUNT(*)
			FROM conversations.messages m
			`+joinSQL+`
			WHERE m.created_at >= $1`+teamCond+`
			GROUP BY m.direction, m.message_type, m.billing_category, UPPER(COALESCE(NULLIF(m.delivery_status, ''), 'SENT')), m.sender_staff_id, m.sender_name
		`, args...)
		if err != nil {
			return nil
		}
		defer rows.Close()
		var out []msgSumRow
		for rows.Next() {
			var m msgSumRow
			if rows.Scan(&m.dir, &m.mType, &m.bCat, &m.dStat, &m.sStaffID, &m.sName, &m.cnt) == nil {
				out = append(out, m)
			}
		}
		mu.Lock()
		msgSummaries = out
		mu.Unlock()
		return nil
	})

	g.Go(func() error {
		minCutoff := cutoffISO
		if dailyCutoff < minCutoff {
			minCutoff = dailyCutoff
		}
		joinSQL := ""
		teamCond := ""
		args := []any{minCutoff, cutoffISO, dailyCutoff}
		if hasTeamFilter {
			joinSQL = ` INNER JOIN conversations.conversations c ON c.id = m.conversation_id `
			args = append(args, teamFilter)
			teamCond = ` AND c.assigned_team_id = $4 `
		}
		rows, err := a.Pool.Query(gCtx, `
			SELECT LEFT(m.created_at, 14) || CASE WHEN SUBSTRING(m.created_at, 15, 2) < '30' THEN '00' ELSE '30' END,
			       m.direction,
			       COALESCE(SUM(CASE WHEN m.created_at >= $2 THEN 1 ELSE 0 END), 0),
			       COALESCE(SUM(CASE WHEN m.created_at >= $3 THEN 1 ELSE 0 END), 0)
			FROM conversations.messages m
			`+joinSQL+`
			WHERE m.created_at >= $1 AND m.direction IN ('INBOUND', 'OUTBOUND')`+teamCond+`
			GROUP BY 1, 2`, args...)
		if err != nil {
			return nil
		}
		defer rows.Close()
		var out []msgTimeBucket
		for rows.Next() {
			var b msgTimeBucket
			if rows.Scan(&b.halfHourUTC, &b.dir, &b.inCutoffCnt, &b.inDailyCnt) == nil {
				out = append(out, b)
			}
		}
		mu.Lock()
		msgTimeBuckets = out
		mu.Unlock()
		return nil
	})

	g.Go(func() error {
		args := []any{cutoffISO}
		teamCond := ""
		if hasTeamFilter {
			args = append(args, teamFilter)
			teamCond = ` AND to_team_id = $2 `
		}
		rows, err := a.Pool.Query(gCtx, `
			SELECT COALESCE(to_staff_id, ''), COALESCE(to_staff_name, ''), COALESCE(to_team_name, ''),
			       COALESCE(assignment_source, ''), COALESCE(outcome, ''),
			       COUNT(*),
			       SUM(CASE WHEN first_response_at IS NOT NULL AND first_response_at != '' AND first_response_seconds IS NOT NULL THEN 1 ELSE 0 END),
			       SUM(CASE WHEN first_response_at IS NOT NULL AND first_response_at != '' AND first_response_seconds IS NOT NULL AND first_response_seconds <= 300 THEN 1 ELSE 0 END),
			       COALESCE(SUM(CASE WHEN first_response_at IS NOT NULL AND first_response_at != '' AND first_response_seconds IS NOT NULL THEN first_response_seconds ELSE 0 END), 0),
			       MIN(CASE WHEN first_response_at IS NOT NULL AND first_response_at != '' AND first_response_seconds IS NOT NULL THEN first_response_seconds ELSE NULL END),
			       MAX(CASE WHEN first_response_at IS NOT NULL AND first_response_at != '' AND first_response_seconds IS NOT NULL THEN first_response_seconds ELSE NULL END)
			FROM conversations.conversation_assignments
			WHERE assigned_at >= $1`+teamCond+`
			GROUP BY to_staff_id, to_staff_name, to_team_name, assignment_source, outcome
		`, args...)
		if err == nil {
			var out []assignAggRow
			for rows.Next() {
				var r assignAggRow
				if rows.Scan(&r.toStaffID, &r.toStaffName, &r.toTeamName, &r.source, &r.outcome,
					&r.cnt, &r.respCnt, &r.under5Cnt, &r.sumResp, &r.minResp, &r.maxResp) == nil {
					out = append(out, r)
				}
			}
			rows.Close()
			mu.Lock()
			assignAggs = out
			mu.Unlock()
		}

		minCutoff := cutoffISO
		if dailyCutoff < minCutoff {
			minCutoff = dailyCutoff
		}
		argsDaily := []any{minCutoff, dailyCutoff, cutoffISO}
		slaTeamCond := ""
		if hasTeamFilter {
			argsDaily = append(argsDaily, teamFilter)
			slaTeamCond = ` AND to_team_id = $4 `
		}
		rowsD, errD := a.Pool.Query(gCtx, `
			SELECT CASE
			         WHEN LENGTH(assigned_at) >= 16 THEN LEFT(assigned_at, 14) || CASE WHEN SUBSTRING(assigned_at, 15, 2) < '30' THEN '00' ELSE '30' END
			         ELSE assigned_at
			       END,
			       COALESCE(SUM(CASE WHEN assigned_at >= $2 THEN 1 ELSE 0 END), 0),
			       COALESCE(SUM(CASE WHEN assigned_at >= $2 AND first_response_seconds IS NOT NULL THEN 1 ELSE 0 END), 0),
			       COALESCE(SUM(CASE WHEN assigned_at >= $2 AND first_response_seconds IS NOT NULL THEN first_response_seconds ELSE 0 END), 0),
			       COALESCE(SUM(CASE WHEN assigned_at >= $3 THEN 1 ELSE 0 END), 0),
			       COALESCE(SUM(CASE WHEN assigned_at >= $3 AND (first_response_seconds IS NULL OR first_response_seconds > 300) THEN 1 ELSE 0 END), 0)
			FROM conversations.conversation_assignments
			WHERE assigned_at >= $1 AND COALESCE(to_staff_id, '') != 'ACRIO'`+slaTeamCond+`
			GROUP BY 1
		`, argsDaily...)
		if errD == nil {
			var dOut []assignTimeBucket
			for rowsD.Next() {
				var b assignTimeBucket
				if rowsD.Scan(&b.halfHourUTC, &b.inDailyCnt, &b.dailyRespCnt, &b.dailySumResp, &b.slaTotal, &b.slaOver5) == nil {
					dOut = append(dOut, b)
				}
			}
			rowsD.Close()
			mu.Lock()
			assignTimeBuckets = dOut
			mu.Unlock()
		}

		var overallPct *float64
		_ = a.Pool.QueryRow(gCtx, `
			SELECT PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY first_response_seconds)::float8
			FROM conversations.conversation_assignments
			WHERE assigned_at >= $1`+teamCond+`
			  AND COALESCE(to_staff_id, '') != 'ACRIO'
			  AND first_response_at IS NOT NULL AND first_response_at != '' AND first_response_seconds IS NOT NULL
		`, args...).Scan(&overallPct)

		rowsR, errR := a.Pool.Query(gCtx, `
			SELECT COALESCE(to_staff_id, ''), COALESCE(to_staff_name, ''),
			       PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY first_response_seconds)::float8
			FROM conversations.conversation_assignments
			WHERE assigned_at >= $1`+teamCond+`
			  AND COALESCE(to_staff_id, '') != 'ACRIO'
			  AND first_response_at IS NOT NULL AND first_response_at != '' AND first_response_seconds IS NOT NULL
			GROUP BY COALESCE(to_staff_id, ''), COALESCE(to_staff_name, '')
		`, args...)
		var rOut []assignMedianRow
		if errR == nil {
			for rowsR.Next() {
				var rr assignMedianRow
				if rowsR.Scan(&rr.toStaffID, &rr.toStaffName, &rr.medianResp) == nil {
					rOut = append(rOut, rr)
				}
			}
			rowsR.Close()
		}
		mu.Lock()
		if overallPct != nil {
			v := int64(math.Round(*overallPct))
			humanMedianResp = &v
		}
		assignMedians = rOut
		mu.Unlock()

		var aConvs, aAuton int64
		_ = a.Pool.QueryRow(gCtx, `
			SELECT COALESCE(SUM(has_acrio), 0),
			       COALESCE(SUM(CASE WHEN has_acrio = 1 AND has_human = 0 THEN 1 ELSE 0 END), 0)
			FROM (
				SELECT conversation_id,
				       MAX(CASE WHEN COALESCE(to_staff_id, '') = 'ACRIO' THEN 1 ELSE 0 END) AS has_acrio,
				       MAX(CASE WHEN COALESCE(to_staff_id, '') != 'ACRIO' THEN 1 ELSE 0 END) AS has_human
				FROM conversations.conversation_assignments
				WHERE assigned_at >= $1`+teamCond+`
				GROUP BY conversation_id
			) sub
		`, args...).Scan(&aConvs, &aAuton)
		mu.Lock()
		acrioConvsCnt = aConvs
		acrioAutonCnt = aAuton
		mu.Unlock()

		rowsLogs, errL := a.Pool.Query(gCtx, `
			SELECT id, conversation_id, COALESCE(customer_phone, ''), COALESCE(customer_name, ''),
			       from_staff_name, from_team_name, to_staff_id, COALESCE(to_staff_name, ''),
			       to_team_id, COALESCE(to_team_name, ''), COALESCE(escalation_level, 'P0'),
			       COALESCE(assignment_source, 'MANUAL_ASSIGN'), COALESCE(assigned_by_name, 'System'),
			       COALESCE(reason, ''), assigned_at, first_response_at, first_response_seconds, ended_at, COALESCE(outcome, 'ACTIVE')
			FROM conversations.conversation_assignments
			WHERE assigned_at >= $1`+teamCond+`
			ORDER BY assigned_at DESC
			LIMIT 120
		`, args...)
		if errL == nil {
			var logs []map[string]any
			for rowsLogs.Next() {
				var (
					id, convID, cPhone, cName, toSName, toTName, escLvl, src, byName, reason, asgAt, outcome string
					fromSName, fromTName, toSID, toTID, firstRespAt, endedAt                                 *string
					firstRespSec                                                                             *int64
				)
				if rowsLogs.Scan(&id, &convID, &cPhone, &cName, &fromSName, &fromTName, &toSID, &toSName,
					&toTID, &toTName, &escLvl, &src, &byName, &reason, &asgAt, &firstRespAt, &firstRespSec, &endedAt, &outcome) == nil {
					logs = append(logs, map[string]any{
						"id":                   id,
						"conversationId":       convID,
						"customerPhone":        cPhone,
						"customerName":         cName,
						"fromStaffName":        fromSName,
						"fromTeamName":         fromTName,
						"toStaffId":            toSID,
						"toStaffName":          toSName,
						"toTeamId":             toTID,
						"toTeamName":           toTName,
						"escalationLevel":      escLvl,
						"assignmentSource":     src,
						"assignedByName":       byName,
						"reason":               reason,
						"assignedAt":           asgAt,
						"firstResponseAt":      firstRespAt,
						"firstResponseSeconds": firstRespSec,
						"endedAt":              endedAt,
						"outcome":              outcome,
					})
				}
			}
			rowsLogs.Close()
			mu.Lock()
			assignmentLogs = logs
			mu.Unlock()
		}
		return nil
	})

	g.Go(func() error {
		rowsTA, err := a.Pool.Query(gCtx, `
			SELECT to_team_id,
			       COUNT(*),
			       SUM(CASE WHEN first_response_at IS NOT NULL AND first_response_at != '' AND first_response_seconds IS NOT NULL THEN 1 ELSE 0 END),
			       AVG(CASE WHEN first_response_at IS NOT NULL AND first_response_at != '' AND first_response_seconds IS NOT NULL THEN first_response_seconds ELSE NULL END)::float8,
			       SUM(CASE WHEN COALESCE(NULLIF(escalation_level, ''), 'P0') = 'P2' THEN 1 ELSE 0 END),
			       SUM(CASE WHEN COALESCE(NULLIF(escalation_level, ''), 'P0') = 'P1' THEN 1 ELSE 0 END),
			       SUM(CASE WHEN COALESCE(NULLIF(escalation_level, ''), 'P0') NOT IN ('P1', 'P2') THEN 1 ELSE 0 END),
			       SUM(CASE WHEN outcome = 'ESCALATED' THEN 1 ELSE 0 END)
			FROM conversations.conversation_assignments
			WHERE assigned_at >= $1 AND to_team_id IS NOT NULL AND to_team_id != ''
			GROUP BY to_team_id
		`, cutoffISO)
		if err == nil {
			var out []teamAssignAgg
			for rowsTA.Next() {
				var t teamAssignAgg
				if rowsTA.Scan(&t.teamID, &t.asgCnt, &t.respCnt, &t.avgResp, &t.p2Cnt, &t.p1Cnt, &t.p0Cnt, &t.esc) == nil {
					out = append(out, t)
				}
			}
			rowsTA.Close()
			mu.Lock()
			teamAssignAggs = out
			mu.Unlock()
		}

		rowsTC, errC := a.Pool.Query(gCtx, `
			SELECT assigned_team_id,
			       COUNT(*),
			       SUM(CASE WHEN waiting_since IS NOT NULL AND waiting_since != '' THEN 1 ELSE 0 END)
			FROM conversations.conversations
			WHERE status != 'RESOLVED' AND assigned_team_id IS NOT NULL AND assigned_team_id != ''
			GROUP BY assigned_team_id
		`)
		if errC == nil {
			var outC []teamConvAgg
			for rowsTC.Next() {
				var t teamConvAgg
				if rowsTC.Scan(&t.teamID, &t.openCnt, &t.waitCnt) == nil {
					outC = append(outC, t)
				}
			}
			rowsTC.Close()
			mu.Lock()
			teamConvAggs = outC
			mu.Unlock()
		}

		rowsT, errT := a.Pool.Query(gCtx, `
			SELECT id, COALESCE(name, ''), COALESCE(brand_scope, 'ALL'), COALESCE(p0_wait_minutes, 5), COALESCE(p1_wait_minutes, 12)
			FROM conversations.teams
			ORDER BY COALESCE(priority_rank, 10) ASC, name ASC
		`)
		if errT == nil {
			var outT []teamRow
			for rowsT.Next() {
				var t teamRow
				if rowsT.Scan(&t.id, &t.name, &t.brandScope, &t.p0Wait, &t.p1Wait) == nil {
					outT = append(outT, t)
				}
			}
			rowsT.Close()
			mu.Lock()
			teamsList = outT
			mu.Unlock()
		}
		return nil
	})

	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT id, code, title, target_url, COALESCE(link_type, 'PRODUCT'), COALESCE(clicks_count, 0), last_clicked_at
			FROM conversations.custom_links
			ORDER BY clicks_count DESC, created_at DESC
			LIMIT 6
		`)
		if err == nil {
			var out []linkRow
			for rows.Next() {
				var l linkRow
				if rows.Scan(&l.id, &l.code, &l.title, &l.targetURL, &l.linkType, &l.clicks, &l.lastClickedAt) == nil {
					out = append(out, l)
				}
			}
			rows.Close()
			mu.Lock()
			linksList = out
			mu.Unlock()
		}
		return nil
	})

	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT COALESCE(NULLIF(organization_type, ''), 'Business'),
			       CASE WHEN COALESCE(opt_in_marketing, 1) = 1 THEN 1 ELSE 0 END,
			       COUNT(*)
			FROM crm_orders.customers
			GROUP BY COALESCE(NULLIF(organization_type, ''), 'Business'), CASE WHEN COALESCE(opt_in_marketing, 1) = 1 THEN 1 ELSE 0 END
		`)
		if err == nil {
			for rows.Next() {
				var seg string
				var optIn, cnt int64
				if rows.Scan(&seg, &optIn, &cnt) == nil {
					mu.Lock()
					totalCustomers += cnt
					if optIn == 1 {
						optedInCust += cnt
					} else {
						optedOutCust += cnt
					}
					segmentCounts[seg] += cnt
					mu.Unlock()
				}
			}
			rows.Close()
		}

		var oc int64
		var orv, prv float64
		_ = a.Pool.QueryRow(gCtx, `
			SELECT COUNT(*),
			       COALESCE(SUM(COALESCE(total_amount_inr, 0)), 0),
			       COALESCE(SUM(CASE WHEN payment_status IN ('PAID', 'ADVANCE_PAID') THEN COALESCE(total_amount_inr, 0) ELSE 0 END), 0)
			FROM crm_orders.customer_orders
			WHERE ordered_at >= $1
		`, cutoffISO).Scan(&oc, &orv, &prv)
		mu.Lock()
		ordersCnt, ordersRev, paidRev = oc, orv, prv
		mu.Unlock()
		return nil
	})

	g.Go(func() error {
		rowsT, err := a.Pool.Query(gCtx, `
			SELECT id, name, category, COALESCE(approval_status, 'APPROVED'), COALESCE(meta_quality_score, 'GREEN'), COALESCE(sent_count, 0)
			FROM marketing.templates
			ORDER BY sent_count DESC, name ASC
			LIMIT 6
		`)
		if err == nil {
			var out []tplRow
			for rowsT.Next() {
				var t tplRow
				if rowsT.Scan(&t.id, &t.name, &t.cat, &t.appStatus, &t.qualScore, &t.sentCnt) == nil {
					out = append(out, t)
				}
			}
			rowsT.Close()
			mu.Lock()
			topTemplates = out
			mu.Unlock()
		}

		_ = a.Pool.QueryRow(gCtx, `
			SELECT COUNT(*),
			       COALESCE(SUM(COALESCE(total_recipients, 0)), 0),
			       COALESCE(SUM(COALESCE(sent_count, 0)), 0),
			       COALESCE(SUM(COALESCE(delivered_count, 0)), 0),
			       COALESCE(SUM(COALESCE(read_count, 0)), 0),
			       COALESCE(SUM(COALESCE(skipped_count, 0)), 0),
			       COALESCE(SUM(COALESCE(failed_count, 0)), 0)
			FROM marketing.broadcasts
			WHERE created_at >= $1
		`, cutoffISO).Scan(&bcAgg.campaigns, &bcAgg.recipients, &bcAgg.sent, &bcAgg.delivered, &bcAgg.read, &bcAgg.skipped, &bcAgg.failed)
		return nil
	})

	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT UPPER(COALESCE(NULLIF(category, ''), 'UTILITY')),
			       COUNT(*),
			       SUM(CASE WHEN COALESCE(delivery_mode, 'LIVE_META_CLOUD') = 'LIVE_META_CLOUD' THEN 1 ELSE 0 END),
			       COALESCE(SUM(COALESCE(client_unit_rate_inr, 0)), 0)::float8
			FROM billing_ops.message_billing_ledger
			WHERE billed_at >= $1
			GROUP BY UPPER(COALESCE(NULLIF(category, ''), 'UTILITY'))
		`, cutoffISO)
		if err == nil {
			var out []ledgerAggRow
			for rows.Next() {
				var l ledgerAggRow
				if rows.Scan(&l.cat, &l.rowCnt, &l.liveCnt, &l.clientBilledSum) == nil {
					out = append(out, l)
				}
			}
			rows.Close()
			mu.Lock()
			ledgerAggs = out
			mu.Unlock()
		}

		var mMkt, mUtil, mAuth, mSrv, gst, usd *float64
		if a.Pool.QueryRow(gCtx, `
			SELECT actual_meta_marketing_rate_inr, actual_meta_utility_rate_inr,
			       actual_meta_auth_rate_inr, actual_meta_service_rate_inr,
			       gst_rate_pct, usd_to_inr_rate
			FROM billing_ops.pricing_config WHERE id = 'default' LIMIT 1
		`).Scan(&mMkt, &mUtil, &mAuth, &mSrv, &gst, &usd) == nil {
			mu.Lock()
			if mMkt != nil {
				cfgMetaMkt = *mMkt
			}
			if mUtil != nil {
				cfgMetaUtil = *mUtil
			}
			if mAuth != nil {
				cfgMetaAuth = *mAuth
			}
			if mSrv != nil {
				cfgMetaSrv = *mSrv
			}
			if gst != nil {
				gstRatePct = *gst
			}
			if usd != nil {
				usdToInrRate = *usd
			}
			mu.Unlock()
		}
		return nil
	})

	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT id, name, role, COALESCE(department, 'Sales Team')
			FROM core_auth.users
			WHERE status = 'ACTIVE' AND role != 'CLIENT'
			ORDER BY name ASC
		`)
		if err == nil {
			var out []userSimple
			for rows.Next() {
				var u userSimple
				if rows.Scan(&u.id, &u.name, &u.role, &u.dept) == nil {
					out = append(out, u)
				}
			}
			rows.Close()
			mu.Lock()
			usersList = out
			mu.Unlock()
		}
		return nil
	})

	// Business insights queries
	g.Go(func() error {
		joinSQL := ""
		teamCond := ""
		args := []any{cutoffISO}
		if hasTeamFilter {
			joinSQL = ` INNER JOIN conversations.conversations c ON c.id = m.conversation_id `
			args = append(args, teamFilter)
			teamCond = ` AND c.assigned_team_id = $2 `
		}
		rows, err := a.Pool.Query(gCtx, `
			SELECT m.template_name,
			       COUNT(*) AS sent_cnt,
			       SUM(CASE WHEN UPPER(COALESCE(m.delivery_status, '')) IN ('DELIVERED', 'READ') THEN 1 ELSE 0 END) AS deliv_cnt,
			       SUM(CASE WHEN UPPER(COALESCE(m.delivery_status, '')) = 'READ' THEN 1 ELSE 0 END) AS read_cnt,
			       SUM(CASE WHEN UPPER(COALESCE(m.delivery_status, '')) = 'FAILED' THEN 1 ELSE 0 END) AS fail_cnt,
			       SUM(CASE WHEN COALESCE(m.metadata_json, '') LIKE '%131049%' THEN 1 ELSE 0 END) AS err131049,
			       SUM(CASE WHEN EXISTS (
			           SELECT 1 FROM conversations.messages r
			           WHERE r.conversation_id = m.conversation_id AND r.direction = 'INBOUND' AND r.created_at > m.created_at
			       ) THEN 1 ELSE 0 END) AS replied_cnt
			FROM conversations.messages m
			`+joinSQL+`
			WHERE m.direction = 'OUTBOUND' AND m.template_name IS NOT NULL AND m.template_name != '' AND m.created_at >= $1`+teamCond+`
			GROUP BY m.template_name
			ORDER BY sent_cnt DESC
			LIMIT 8
		`, args...)
		if err == nil {
			var out []map[string]any
			for rows.Next() {
				var tName string
				var sCnt, dCnt, rCnt, fCnt, eCnt, repCnt int64
				if rows.Scan(&tName, &sCnt, &dCnt, &rCnt, &fCnt, &eCnt, &repCnt) == nil {
					readPct, repPct := int64(0), int64(0)
					if sCnt > 0 {
						readPct = int64(math.Round(float64(rCnt) / float64(sCnt) * 100))
						repPct = int64(math.Round(float64(repCnt) / float64(sCnt) * 100))
					}
					out = append(out, map[string]any{
						"templateName":   tName,
						"sentCount":      sCnt,
						"deliveredCount": dCnt,
						"readCount":      rCnt,
						"failedCount":    fCnt,
						"err131049Count": eCnt,
						"repliedCount":   repCnt,
						"readRatePct":    readPct,
						"replyRatePct":   repPct,
					})
				}
			}
			rows.Close()
			mu.Lock()
			tplInsights = out
			mu.Unlock()
		}

		rowsL, errL := a.Pool.Query(gCtx, `
			SELECT UPPER(COALESCE(NULLIF(source, ''), 'MANUAL')),
			       COUNT(*) AS total_cnt,
			       SUM(CASE WHEN COALESCE(opt_in_marketing, 1) = 1 THEN 1 ELSE 0 END),
			       SUM(CASE WHEN COALESCE(total_orders_count, 0) > 0 OR stage IN ('CUSTOMER', 'REPEAT_BUYER', 'VIP') THEN 1 ELSE 0 END),
			       COALESCE(SUM(COALESCE(lifetime_value_inr, 0)), 0)::float8
			FROM contacts.contacts
			GROUP BY UPPER(COALESCE(NULLIF(source, ''), 'MANUAL'))
			ORDER BY total_cnt DESC
		`)
		if errL == nil {
			var outL []map[string]any
			for rowsL.Next() {
				var src string
				var totCnt, optCnt, convCnt int64
				var ltv float64
				if rowsL.Scan(&src, &totCnt, &optCnt, &convCnt, &ltv) == nil {
					convPct := int64(0)
					if totCnt > 0 {
						convPct = int64(math.Round(float64(convCnt) / float64(totCnt) * 100))
					}
					outL = append(outL, map[string]any{
						"source":            src,
						"label":             formatContactSourceLabelGo(src),
						"totalContacts":     totCnt,
						"optedInCount":      optCnt,
						"convertedCount":    convCnt,
						"conversionRatePct": convPct,
						"lifetimeValueInr":  roundToDigits(ltv, 2),
					})
				}
			}
			rowsL.Close()
			mu.Lock()
			leadSources = outL
			mu.Unlock()
		}

		_ = a.Pool.QueryRow(gCtx, `SELECT COUNT(*) FROM contacts.contacts WHERE preferred_staff_id IS NULL OR BTRIM(preferred_staff_id) = ''`).Scan(&prefMissingCnt)
		_ = a.Pool.QueryRow(gCtx, `
			SELECT COUNT(*) FROM contacts.contacts
			WHERE stage IN ('NEW_LEAD', 'QUALIFIED', 'NEGOTIATION', 'QUOTED')
			  AND COALESCE(NULLIF(last_contacted_at, ''), updated_at) <= $1
		`, staleCutoffISO).Scan(&staleHotCnt)

		rowsSt, errSt := a.Pool.Query(gCtx, `
			SELECT id, COALESCE(name, ''), COALESCE(phone, ''), COALESCE(stage, 'NEW_LEAD'),
			       COALESCE(preferred_staff_name, ''), last_contacted_at, updated_at
			FROM contacts.contacts
			WHERE stage IN ('NEW_LEAD', 'QUALIFIED', 'NEGOTIATION', 'QUOTED')
			  AND COALESCE(NULLIF(last_contacted_at, ''), updated_at) <= $1
			ORDER BY COALESCE(NULLIF(last_contacted_at, ''), updated_at) ASC
			LIMIT 6
		`, staleCutoffISO)
		if errSt == nil {
			type rawStale struct {
				id, name, phone, stage, prefName string
				lastContact, updatedAt           *string
			}
			var tmp []rawStale
			var phones []string
			for rowsSt.Next() {
				var r rawStale
				if rowsSt.Scan(&r.id, &r.name, &r.phone, &r.stage, &r.prefName, &r.lastContact, &r.updatedAt) == nil {
					tmp = append(tmp, r)
					if r.phone != "" {
						phones = append(phones, r.phone)
					}
				}
			}
			rowsSt.Close()
			convByPhone := make(map[string]string)
			if len(phones) > 0 {
				cRows, cErr := a.Pool.Query(gCtx, `SELECT id, customer_phone FROM conversations.conversations WHERE customer_phone = ANY($1)`, phones)
				if cErr == nil {
					for cRows.Next() {
						var cid, cp string
						if cRows.Scan(&cid, &cp) == nil {
							convByPhone[cp] = cid
						}
					}
					cRows.Close()
				}
			}
			var outSt []map[string]any
			for _, r := range tmp {
				var cidPtr *string
				if c, ok := convByPhone[r.phone]; ok {
					cidPtr = &c
				}
				lastTS := r.lastContact
				if lastTS == nil {
					lastTS = r.updatedAt
				}
				outSt = append(outSt, map[string]any{
					"contactId":          r.id,
					"name":               firstNonEmptyStr(r.name, r.phone, "Contact"),
					"phone":              r.phone,
					"stage":              r.stage,
					"preferredStaffName": r.prefName,
					"conversationId":     cidPtr,
					"lastContactedAt":    lastTS,
				})
			}
			mu.Lock()
			staleHotLeads = outSt
			mu.Unlock()
		}

		expArgs := []any{nowISO, plus2hISO}
		expTeamCond := ""
		if hasTeamFilter {
			expArgs = append(expArgs, teamFilter)
			expTeamCond = ` AND assigned_team_id = $3 `
		}
		_ = a.Pool.QueryRow(gCtx, `
			SELECT COUNT(*) FROM conversations.conversations
			WHERE status != 'RESOLVED' AND window_expires_at IS NOT NULL AND window_expires_at > $1 AND window_expires_at <= $2`+expTeamCond, expArgs...).Scan(&expiringCnt)

		rowsExp, errExp := a.Pool.Query(gCtx, `
			SELECT id, COALESCE(customer_name, ''), COALESCE(customer_phone, ''), COALESCE(assigned_staff_name, 'Unassigned'), window_expires_at
			FROM conversations.conversations
			WHERE status != 'RESOLVED' AND window_expires_at IS NOT NULL AND window_expires_at > $1 AND window_expires_at <= $2`+expTeamCond+`
			ORDER BY window_expires_at ASC
			LIMIT 6
		`, expArgs...)
		if errExp == nil {
			var outExp []map[string]any
			for rowsExp.Next() {
				var id, cName, cPhone, sName, expISO string
				if rowsExp.Scan(&id, &cName, &cPhone, &sName, &expISO) == nil {
					mins := 0
					if t, err := parseISOAny(expISO); err == nil {
						mins = int(math.Round(float64(t.UnixMilli()-nowMs) / 60000.0))
						if mins < 1 {
							mins = 1
						}
					}
					outExp = append(outExp, map[string]any{
						"conversationId":    id,
						"customerName":      firstNonEmptyStr(cName, cPhone, "Customer"),
						"customerPhone":     cPhone,
						"assignedStaffName": sName,
						"minutesRemaining":  mins,
						"windowExpiresAt":   expISO,
					})
				}
			}
			rowsExp.Close()
			mu.Lock()
			expiringChats = outExp
			mu.Unlock()
		}
		return nil
	})

	_ = g.Wait()

	// Build leaderboard, team breakdown, metrics, dailySeries, hourlyIst in Go
	userIDByLowerName := make(map[string]string, len(usersList))
	teamNamesLower := make(map[string]bool, len(teamsList))
	for _, u := range usersList {
		userIDByLowerName[strings.ToLower(strings.TrimSpace(u.name))] = u.id
	}
	for _, t := range teamsList {
		teamNamesLower[strings.ToLower(strings.TrimSpace(t.name))] = true
	}

	var totalConvsCount, openChatsCount, assignedChatsCount, resolvedChatsCount int64
	var waitingNowCount, waitingP0Count, waitingP1Count, waitingP2Count, acrioLiveChatsCount int64
	openLoadByStaff := make(map[string]int64)
	resolvedByStaffName := make(map[string]int64)
	resolvedByStaffID := make(map[string]int64)

	for _, r := range convStatuses {
		totalConvsCount += r.cnt
		if r.status == "RESOLVED" {
			resolvedChatsCount += r.cnt
			rn := strings.TrimSpace(r.resByName)
			if rn != "" {
				resolvedByStaffName[rn] += r.cnt
			}
			mappedUID := r.resByID
			if mappedUID == "" && rn != "" {
				mappedUID = userIDByLowerName[strings.ToLower(rn)]
			}
			if mappedUID != "" {
				resolvedByStaffID[mappedUID] += r.cnt
			}
		} else {
			if r.status == "ASSIGNED" {
				assignedChatsCount += r.cnt
			} else {
				openChatsCount += r.cnt
			}
			openLoadByStaff[r.staffID] += r.cnt
			if r.staffID == "ACRIO" {
				acrioLiveChatsCount += r.cnt
			}
			if r.isWaiting == 1 && r.staffID != "ACRIO" {
				waitingNowCount += r.cnt
				switch r.escLevel {
				case "P2":
					waitingP2Count += r.cnt
				case "P1":
					waitingP1Count += r.cnt
				default:
					waitingP0Count += r.cnt
				}
			}
		}
	}

	catCounts := make(map[string]int64)
	priCounts := make(map[string]int64)
	for _, cp := range convCatPris {
		catCounts[cp.cat] += cp.cnt
		priCounts[cp.pri] += cp.cnt
	}

	var humanAsgCnt, acrioAsgCnt, humanRespCnt, humanSumResp, humanUnder5Cnt, autoEscCnt, acrioRespCnt, acrioSumResp int64
	var humanMinResp, humanMaxResp *int64
	for _, aRow := range assignAggs {
		if aRow.toStaffID == "ACRIO" {
			acrioAsgCnt += aRow.cnt
			acrioRespCnt += aRow.respCnt
			acrioSumResp += aRow.sumResp
		} else {
			humanAsgCnt += aRow.cnt
			if aRow.source == "AUTO_ESCALATION" {
				autoEscCnt += aRow.cnt
			}
			humanRespCnt += aRow.respCnt
			humanSumResp += aRow.sumResp
			humanUnder5Cnt += aRow.under5Cnt
			if aRow.respCnt > 0 && aRow.minResp != nil {
				v := *aRow.minResp
				if humanMinResp == nil || v < *humanMinResp {
					humanMinResp = &v
				}
			}
			if aRow.respCnt > 0 && aRow.maxResp != nil {
				v := *aRow.maxResp
				if humanMaxResp == nil || v > *humanMaxResp {
					humanMaxResp = &v
				}
			}
		}
	}

	var avgHumanFirstResp *int64
	if humanRespCnt > 0 {
		v := int64(math.Round(float64(humanSumResp) / float64(humanRespCnt)))
		avgHumanFirstResp = &v
	}
	var acrioAvgResp *int64
	if acrioRespCnt > 0 {
		v := int64(math.Round(float64(acrioSumResp) / float64(acrioRespCnt)))
		acrioAvgResp = &v
	}

	var inboundCnt, outboundCnt, freeStaffCnt, acrioRepliesCnt, tplMsgsCnt, internalNotesCnt int64
	tickCounts := struct {
		sending, sent, delivered, read, failed int64
	}{}
	staffOutByName := make(map[string]int64)
	staffOutByID := make(map[string]int64)

	for _, m := range msgSummaries {
		switch {
		case m.dir == "INBOUND":
			inboundCnt += m.cnt
		case m.dir == "OUTBOUND":
			outboundCnt += m.cnt
			if m.bCat == "ACRIO" {
				acrioRepliesCnt += m.cnt
			} else if m.mType == "TEMPLATE" {
				tplMsgsCnt += m.cnt
			} else {
				freeStaffCnt += m.cnt
			}
			sn := strings.TrimSpace(m.sName)
			sid := m.sStaffID
			if sid == "" && sn != "" {
				sid = userIDByLowerName[strings.ToLower(sn)]
			}
			if sn != "" {
				staffOutByName[sn] += m.cnt
			}
			if sid != "" {
				staffOutByID[sid] += m.cnt
			}
			switch m.dStat {
			case "SENDING":
				tickCounts.sending += m.cnt
			case "SENT":
				tickCounts.sent += m.cnt
			case "DELIVERED":
				tickCounts.delivered += m.cnt
			case "READ":
				tickCounts.read += m.cnt
			case "FAILED":
				tickCounts.failed += m.cnt
			default:
				tickCounts.delivered += m.cnt
			}
		case m.mType == "INTERNAL_NOTE":
			internalNotesCnt += m.cnt
		}
	}

	type hourlyBucket struct {
		Hour          int    `json:"hour"`
		Label         string `json:"label"`
		InboundCount  int64  `json:"inboundCount"`
		OutboundCount int64  `json:"outboundCount"`
	}
	hourlyIst := make([]hourlyBucket, 24)
	for h := 0; h < 24; h++ {
		hourlyIst[h] = hourlyBucket{Hour: h, Label: formatHourLabelGo(h)}
	}

	type dailyBucket struct {
		Date                    string `json:"date"`
		Label                   string `json:"label"`
		InboundMessages         int64  `json:"inboundMessages"`
		OutboundMessages        int64  `json:"outboundMessages"`
		NewConversations        int64  `json:"newConversations"`
		ResolvedConversations   int64  `json:"resolvedConversations"`
		HumanAssignments        int64  `json:"humanAssignments"`
		AvgFirstResponseSeconds *int64 `json:"avgFirstResponseSeconds"`
	}
	dailyKeys := make([]string, 0, chartDays)
	dailyMap := make(map[string]*dailyBucket, chartDays)
	dailyAssignSum := make(map[string]int64, chartDays)
	dailyAssignRespCnt := make(map[string]int64, chartDays)

	for i := chartDays - 1; i >= 0; i-- {
		dIst := now.Add(time.Duration(-i) * 24 * time.Hour).In(istLocation)
		k := dIst.Format("2006-01-02")
		lbl := dIst.Format("2 Jan")
		dailyKeys = append(dailyKeys, k)
		dailyMap[k] = &dailyBucket{Date: k, Label: lbl}
	}

	for _, m := range msgTimeBuckets {
		bucketISO := m.halfHourUTC
		if len(bucketISO) == 16 {
			bucketISO += ":00Z"
		}
		if m.inCutoffCnt > 0 {
			if hr, ok := toIstHourGo(bucketISO); ok && hr >= 0 && hr <= 23 {
				if m.dir == "INBOUND" {
					hourlyIst[hr].InboundCount += m.inCutoffCnt
				} else if m.dir == "OUTBOUND" {
					hourlyIst[hr].OutboundCount += m.inCutoffCnt
				}
			}
		}
		if m.inDailyCnt > 0 {
			if dk := toIstDateKeyGo(bucketISO); dk != "" {
				if b, ok := dailyMap[dk]; ok {
					if m.dir == "INBOUND" {
						b.InboundMessages += m.inDailyCnt
					} else if m.dir == "OUTBOUND" {
						b.OutboundMessages += m.inDailyCnt
					}
				}
			}
		}
	}
	for _, bkt := range convNewBuckets {
		bucketISO := bkt.halfHourUTC
		if len(bucketISO) == 16 {
			bucketISO += ":00Z"
		}
		if b, ok := dailyMap[toIstDateKeyGo(bucketISO)]; ok {
			b.NewConversations += bkt.cnt
		}
	}
	for _, bkt := range convResBuckets {
		bucketISO := bkt.halfHourUTC
		if len(bucketISO) == 16 {
			bucketISO += ":00Z"
		}
		if b, ok := dailyMap[toIstDateKeyGo(bucketISO)]; ok {
			b.ResolvedConversations += bkt.cnt
		}
	}
	type slaHourAcc struct {
		total, over5 int64
	}
	slaByHour := make(map[int]*slaHourAcc)
	for _, s := range assignTimeBuckets {
		bucketISO := s.halfHourUTC
		if len(bucketISO) == 16 {
			bucketISO += ":00Z"
		}
		if s.inDailyCnt > 0 {
			if b, ok := dailyMap[toIstDateKeyGo(bucketISO)]; ok {
				b.HumanAssignments += s.inDailyCnt
				dailyAssignSum[b.Date] += s.dailySumResp
				dailyAssignRespCnt[b.Date] += s.dailyRespCnt
			}
		}
		if s.slaTotal > 0 {
			if hr, ok := toIstHourGo(bucketISO); ok && hr >= 0 && hr <= 23 {
				acc := slaByHour[hr]
				if acc == nil {
					acc = &slaHourAcc{}
					slaByHour[hr] = acc
				}
				acc.total += s.slaTotal
				acc.over5 += s.slaOver5
			}
		}
	}
	dailySeries := make([]dailyBucket, 0, len(dailyKeys))
	for _, k := range dailyKeys {
		b := dailyMap[k]
		if c := dailyAssignRespCnt[k]; c > 0 {
			avg := int64(math.Round(float64(dailyAssignSum[k]) / float64(c)))
			b.AvgFirstResponseSeconds = &avg
		}
		dailySeries = append(dailySeries, *b)
	}

	type slaHourDTO struct {
		Hour             int    `json:"hour"`
		Label            string `json:"label"`
		AssignmentsCount int64  `json:"assignmentsCount"`
		Over5MinCount    int64  `json:"over5MinCount"`
		BreachRatePct    int64  `json:"breachRatePct"`
	}
	slaBreachHoursIst := make([]slaHourDTO, 0)
	for hr, acc := range slaByHour {
		if acc.over5 > 0 {
			pct := int64(math.Round(float64(acc.over5) / float64(acc.total) * 100))
			slaBreachHoursIst = append(slaBreachHoursIst, slaHourDTO{
				Hour:             hr,
				Label:            formatHourLabelGo(hr),
				AssignmentsCount: acc.total,
				Over5MinCount:    acc.over5,
				BreachRatePct:    pct,
			})
		}
	}
	sort.Slice(slaBreachHoursIst, func(i, j int) bool {
		if slaBreachHoursIst[i].Over5MinCount != slaBreachHoursIst[j].Over5MinCount {
			return slaBreachHoursIst[i].Over5MinCount > slaBreachHoursIst[j].Over5MinCount
		}
		return slaBreachHoursIst[i].AssignmentsCount > slaBreachHoursIst[j].AssignmentsCount
	})
	if len(slaBreachHoursIst) > 6 {
		slaBreachHoursIst = slaBreachHoursIst[:6]
	}

	// Build Agent Leaderboard
	type agStats struct {
		staffID, staffName, role, dept string
		isSystem                       bool
		assignmentsCount, respondedCnt int64
		sumRespSec                     int64
		minRespSec, maxRespSec         *int64
		medianRespSec                  *int64
		under5MinCnt, escCnt, reasCnt  int64
	}
	agentMap := map[string]*agStats{
		"ACRIO": {
			staffID: "ACRIO", staffName: "System (ACRIO)", role: "SYSTEM_AI",
			dept: "Automated Concierge", isSystem: true,
		},
	}
	for _, u := range usersList {
		agentMap[u.id] = &agStats{
			staffID: u.id, staffName: u.name, role: u.role, dept: u.dept,
		}
	}
	resolveStaffID := func(rawSid, sName string) string {
		if rawSid != "" {
			return rawSid
		}
		trimName := strings.TrimSpace(sName)
		if trimName != "" && !teamNamesLower[strings.ToLower(trimName)] {
			return userIDByLowerName[strings.ToLower(trimName)]
		}
		return ""
	}
	for _, aRow := range assignAggs {
		sName := strings.TrimSpace(aRow.toStaffName)
		sid := resolveStaffID(aRow.toStaffID, sName)
		if sid == "" || sid == "UNASSIGNED" || teamNamesLower[strings.ToLower(sName)] {
			continue
		}
		st := agentMap[sid]
		if st == nil {
			role := "STAFF"
			if sid == "ACRIO" {
				role = "SYSTEM_AI"
			}
			st = &agStats{
				staffID: sid, staffName: firstNonEmptyStr(sName, "Team Member"),
				role: role, dept: firstNonEmptyStr(aRow.toTeamName, "Sales Team"), isSystem: sid == "ACRIO",
			}
			agentMap[sid] = st
		}
		st.assignmentsCount += aRow.cnt
		st.respondedCnt += aRow.respCnt
		st.under5MinCnt += aRow.under5Cnt
		st.sumRespSec += aRow.sumResp
		if aRow.respCnt > 0 && aRow.minResp != nil {
			v := *aRow.minResp
			if st.minRespSec == nil || v < *st.minRespSec {
				st.minRespSec = &v
			}
		}
		if aRow.respCnt > 0 && aRow.maxResp != nil {
			v := *aRow.maxResp
			if st.maxRespSec == nil || v > *st.maxRespSec {
				st.maxRespSec = &v
			}
		}
		if aRow.outcome == "ESCALATED" {
			st.escCnt += aRow.cnt
		} else if aRow.outcome == "REASSIGNED" {
			st.reasCnt += aRow.cnt
		}
	}
	for _, rRow := range assignMedians {
		sid := resolveStaffID(rRow.toStaffID, rRow.toStaffName)
		if sid == "" || sid == "UNASSIGNED" || teamNamesLower[strings.ToLower(strings.TrimSpace(rRow.toStaffName))] {
			continue
		}
		if st := agentMap[sid]; st != nil && rRow.medianResp != nil {
			v := int64(math.Round(*rRow.medianResp))
			st.medianRespSec = &v
		}
	}

	type agentLeaderRow struct {
		StaffID                    string `json:"staffId"`
		StaffName                  string `json:"staffName"`
		Role                       string `json:"role"`
		Department                 string `json:"department"`
		IsSystem                   bool   `json:"isSystem"`
		AssignmentsCount           int64  `json:"assignmentsCount"`
		RespondedCount             int64  `json:"respondedCount"`
		ResponseRatePct            int64  `json:"responseRatePct"`
		AvgFirstResponseSeconds    *int64 `json:"avgFirstResponseSeconds"`
		MedianFirstResponseSeconds *int64 `json:"medianFirstResponseSeconds"`
		FastestFirstResponseSeconds *int64 `json:"fastestFirstResponseSeconds"`
		SlowestFirstResponseSeconds *int64 `json:"slowestFirstResponseSeconds"`
		Under5MinPct               int64  `json:"under5MinPct"`
		EscalatedCount             int64  `json:"escalatedCount"`
		ReassignedCount            int64  `json:"reassignedCount"`
		ActiveOpenChats            int64  `json:"activeOpenChats"`
		OutboundRepliesSent        int64  `json:"outboundRepliesSent"`
		ResolvedCount              int64  `json:"resolvedCount"`
	}
	leaderboard := make([]agentLeaderRow, 0, len(agentMap))
	for _, ag := range agentMap {
		respRate := int64(0)
		if ag.assignmentsCount > 0 {
			respRate = int64(math.Round(float64(ag.respondedCnt) / float64(ag.assignmentsCount) * 100))
		}
		under5Pct := int64(0)
		if ag.respondedCnt > 0 {
			under5Pct = int64(math.Round(float64(ag.under5MinCnt) / float64(ag.respondedCnt) * 100))
		}
		var avgSec *int64
		if ag.respondedCnt > 0 {
			v := int64(math.Round(float64(ag.sumRespSec) / float64(ag.respondedCnt)))
			avgSec = &v
		}
		repliesSent := acrioRepliesCnt
		if !ag.isSystem {
			if c, ok := staffOutByID[ag.staffID]; ok {
				repliesSent = c
			} else {
				repliesSent = staffOutByName[ag.staffName]
			}
		}
		resolvedCnt := resolvedByStaffName["ACRIO Smart Resolution"]
		if !ag.isSystem {
			if c, ok := resolvedByStaffID[ag.staffID]; ok {
				resolvedCnt = c
			} else {
				resolvedCnt = resolvedByStaffName[ag.staffName]
			}
		}
		leaderboard = append(leaderboard, agentLeaderRow{
			StaffID:                     ag.staffID,
			StaffName:                   ag.staffName,
			Role:                        ag.role,
			Department:                  ag.dept,
			IsSystem:                    ag.isSystem,
			AssignmentsCount:            ag.assignmentsCount,
			RespondedCount:              ag.respondedCnt,
			ResponseRatePct:             respRate,
			AvgFirstResponseSeconds:     avgSec,
			MedianFirstResponseSeconds:  ag.medianRespSec,
			FastestFirstResponseSeconds: ag.minRespSec,
			SlowestFirstResponseSeconds: ag.maxRespSec,
			Under5MinPct:                under5Pct,
			EscalatedCount:              ag.escCnt,
			ReassignedCount:             ag.reasCnt,
			ActiveOpenChats:             openLoadByStaff[ag.staffID],
			OutboundRepliesSent:         repliesSent,
			ResolvedCount:               resolvedCnt,
		})
	}
	sort.Slice(leaderboard, func(i, j int) bool {
		if leaderboard[i].IsSystem != leaderboard[j].IsSystem {
			return !leaderboard[i].IsSystem
		}
		if leaderboard[i].AssignmentsCount != leaderboard[j].AssignmentsCount {
			return leaderboard[i].AssignmentsCount > leaderboard[j].AssignmentsCount
		}
		return leaderboard[i].OutboundRepliesSent > leaderboard[j].OutboundRepliesSent
	})

	// Build Team Breakdown
	taByID := make(map[string]teamAssignAgg)
	for _, ta := range teamAssignAggs {
		taByID[ta.teamID] = ta
	}
	tcByID := make(map[string]teamConvAgg)
	for _, tc := range teamConvAggs {
		tcByID[tc.teamID] = tc
	}
	teamBreakdown := make([]map[string]any, 0, len(teamsList))
	teamsSimple := make([]map[string]any, 0, len(teamsList))
	for _, t := range teamsList {
		teamsSimple = append(teamsSimple, map[string]any{"id": t.id, "name": t.name})
		ta := taByID[t.id]
		tc := tcByID[t.id]
		var avgRespPtr *int64
		if ta.respCnt > 0 && ta.avgResp != nil {
			v := int64(math.Round(*ta.avgResp))
			avgRespPtr = &v
		}
		teamBreakdown = append(teamBreakdown, map[string]any{
			"teamId":                  t.id,
			"teamName":                t.name,
			"brandScope":              t.brandScope,
			"p0WaitMinutes":           t.p0Wait,
			"p1WaitMinutes":           t.p1Wait,
			"assignmentsCount":        ta.asgCnt,
			"respondedCount":          ta.respCnt,
			"avgFirstResponseSeconds": avgRespPtr,
			"p0Count":                 ta.p0Cnt,
			"p1Count":                 ta.p1Cnt,
			"p2Count":                 ta.p2Cnt,
			"escalatedCount":          ta.esc,
			"openChatsCount":          tc.openCnt,
			"currentlyWaitingCount":   tc.waitCnt,
		})
	}

	// Billing and AI summary (strict confidentiality for non-DEV!)
	metaRateForCat := func(cat string) float64 {
		switch strings.ToUpper(cat) {
		case "MARKETING":
			return cfgMetaMkt
		case "UTILITY":
			return cfgMetaUtil
		case "AUTHENTICATION":
			return cfgMetaAuth
		case "ACRIO", "SERVICE":
			return cfgMetaSrv
		default:
			return cfgMetaUtil
		}
	}

	billingByCat := map[string]map[string]any{
		"FREE_CHAT":      {"count": freeStaffCnt, "clientBilledInr": 0.0},
		"ACRIO":          {"count": int64(0), "clientBilledInr": 0.0},
		"MARKETING":      {"count": int64(0), "clientBilledInr": 0.0},
		"UTILITY":        {"count": int64(0), "clientBilledInr": 0.0},
		"AUTHENTICATION": {"count": int64(0), "clientBilledInr": 0.0},
	}
	if isDevPricing {
		for _, m := range billingByCat {
			m["actualMetaCostInr"] = 0.0
			m["marginInr"] = 0.0
		}
	}

	var totalClientBilledInr, totalActualMetaCostInr, totalPeriodMetaBaseInr float64
	for _, l := range ledgerAggs {
		cat := strings.ToUpper(l.cat)
		metaAmt := metaRateForCat(cat) * float64(l.liveCnt)
		metaWithGst := metaAmt * (1.0 + gstRatePct/100.0)
		marginAmt := l.clientBilledSum - metaWithGst
		totalClientBilledInr += l.clientBilledSum
		totalPeriodMetaBaseInr += metaAmt
		totalActualMetaCostInr += metaWithGst

		bkt := billingByCat[cat]
		if bkt == nil {
			bkt = map[string]any{"count": int64(0), "clientBilledInr": 0.0}
			if isDevPricing {
				bkt["actualMetaCostInr"] = 0.0
				bkt["marginInr"] = 0.0
			}
			billingByCat[cat] = bkt
		}
		bkt["count"] = bkt["count"].(int64) + l.rowCnt
		bkt["clientBilledInr"] = roundToDigits(bkt["clientBilledInr"].(float64)+l.clientBilledSum, 2)
		if isDevPricing {
			bkt["actualMetaCostInr"] = roundToDigits(bkt["actualMetaCostInr"].(float64)+metaWithGst, 4)
			bkt["marginInr"] = roundToDigits(bkt["marginInr"].(float64)+marginAmt, 4)
		}
	}

	aiReport := readAiTraceLogsForAnalyticsPG(ctx, a, cutoffISO, 5000)
	periodAiCosts := computeClaudeAiCostBreakdownSummaryGo(aiReport, usdToInrRate, gstRatePct)
	aiLiveCalls := aiReport.LiveAiRequestCount
	if aiLiveCalls == 0 && len(aiReport.Entries) > 0 {
		for _, e := range aiReport.Entries {
			if e.OutcomeSource == "LIVE_AI" {
				aiLiveCalls++
			}
		}
	}

	var liveAnthropicSnap *liveAnthropicActualCostsSnapshot
	if isDevPricing {
		startArg, endArg := "", ""
		if normRange != "all" {
			startArg = cutoffISO
			endArg = now.Format(time.RFC3339Nano)
		}
		liveAnthropicSnap = fetchLiveAnthropicActualCostsSnapshotGo(ctx, a, startArg, endArg, usdToInrRate, gstRatePct)
	}

	periodMetaWithGstInr := roundToDigits(totalActualMetaCostInr, 2)
	periodMetaGstInr := roundToDigits(totalPeriodMetaBaseInr*(gstRatePct/100.0), 2)
	waActualWithGstInr := periodAiCosts.WhatsappHub.TotalWithGstInr
	if waActualWithGstInr <= 0 && liveAnthropicSnap != nil && liveAnthropicSnap.Configured {
		waActualWithGstInr = liveAnthropicSnap.ClientKeyWithGst
	}
	periodCombinedCostWithGstInr := roundToDigits(periodMetaWithGstInr+waActualWithGstInr, 2)
	periodNetProfitWithGstInr := roundToDigits(totalClientBilledInr-periodCombinedCostWithGstInr, 2)

	if isDevPricing && billingByCat["ACRIO"] != nil {
		prevAcrio := billingByCat["ACRIO"]["actualMetaCostInr"].(float64) + waActualWithGstInr
		nextAcrio := roundToDigits(prevAcrio, 2)
		billingByCat["ACRIO"]["actualMetaCostInr"] = nextAcrio
		billingByCat["ACRIO"]["marginInr"] = roundToDigits(billingByCat["ACRIO"]["clientBilledInr"].(float64)-nextAcrio, 2)
	}

	resolutionRatePct := int64(0)
	if totalConvsCount > 0 {
		resolutionRatePct = int64(math.Round(float64(resolvedChatsCount) / float64(totalConvsCount) * 100))
	}
	humanResponseRatePct := int64(0)
	if humanAsgCnt > 0 {
		humanResponseRatePct = int64(math.Round(float64(humanRespCnt) / float64(humanAsgCnt) * 100))
	}
	var slaUnder5MinPct *int64
	if humanRespCnt > 0 {
		v := int64(math.Round(float64(humanUnder5Cnt) / float64(humanRespCnt) * 100))
		slaUnder5MinPct = &v
	}
	escalationRatePct := int64(0)
	if humanAsgCnt > 0 {
		escalationRatePct = int64(math.Round(float64(autoEscCnt) / float64(humanAsgCnt) * 100))
	}
	acrioAutonRatePct := int64(0)
	if acrioConvsCnt > 0 {
		acrioAutonRatePct = int64(math.Round(float64(acrioAutonCnt) / float64(acrioConvsCnt) * 100))
	}
	deliveredOrRead := tickCounts.delivered + tickCounts.read
	outboundDeliveryPct, outboundReadPct := int64(0), int64(0)
	if outboundCnt > 0 {
		outboundDeliveryPct = int64(math.Round(float64(deliveredOrRead) / float64(outboundCnt) * 100))
		outboundReadPct = int64(math.Round(float64(tickCounts.read) / float64(outboundCnt) * 100))
	}

	kpis := map[string]any{
		"totalConversations":               totalConvsCount,
		"openConversations":                openChatsCount,
		"assignedConversations":            assignedChatsCount,
		"resolvedConversations":            resolvedChatsCount,
		"resolutionRatePct":                resolutionRatePct,
		"acrioLiveChatsCount":              acrioLiveChatsCount,
		"waitingNowCount":                  waitingNowCount,
		"waitingP0Count":                   waitingP0Count,
		"waitingP1Count":                   waitingP1Count,
		"waitingP2Count":                   waitingP2Count,
		"humanAssignmentsCount":            humanAsgCnt,
		"humanRespondedCount":              humanRespCnt,
		"humanResponseRatePct":             humanResponseRatePct,
		"avgHumanFirstResponseSeconds":     avgHumanFirstResp,
		"medianHumanFirstResponseSeconds":  humanMedianResp,
		"fastestHumanFirstResponseSeconds": humanMinResp,
		"slowestHumanFirstResponseSeconds": humanMaxResp,
		"slaUnder5MinPct":                  slaUnder5MinPct,
		"autoEscalationsCount":             autoEscCnt,
		"escalationRatePct":                escalationRatePct,
		"acrioAssignmentsCount":            acrioAsgCnt,
		"acrioAutonomousChats":             acrioAutonCnt,
		"acrioAutonomousRatePct":           acrioAutonRatePct,
		"acrioAvgResponseSeconds":          acrioAvgResp,
		"aiTokensIn":                       periodAiCosts.AllEcosystem.InputTokens,
		"aiTokensOut":                      periodAiCosts.AllEcosystem.OutputTokens,
		"aiTokensTotal":                    periodAiCosts.AllEcosystem.InputTokens + periodAiCosts.AllEcosystem.OutputTokens,
		"aiCacheReadTokens":                periodAiCosts.AllEcosystem.CacheReadTokens,
		"aiLiveCallsCount":                 aiLiveCalls,
		"inboundMessagesCount":             inboundCnt,
		"outboundMessagesCount":            outboundCnt,
		"freeStaffRepliesCount":            freeStaffCnt,
		"acrioRepliesCount":                acrioRepliesCnt,
		"templateMessagesCount":            tplMsgsCnt,
		"internalNotesCount":               internalNotesCnt,
		"outboundDeliveryRatePct":          outboundDeliveryPct,
		"outboundReadRatePct":              outboundReadPct,
		"totalCustomers":                   totalCustomers,
		"optedInCustomers":                 optedInCust,
		"optedOutCustomers":                optedOutCust,
		"ordersCount":                      ordersCnt,
		"ordersRevenueInr":                 roundToDigits(ordersRev, 2),
		"paidOrdersRevenueInr":             roundToDigits(paidRev, 2),
	}
	if canViewBilling {
		kpis["clientBilledInr"] = roundToDigits(totalClientBilledInr, 2)
	}
	if isDevPricing {
		ecoWithGst := periodAiCosts.AllEcosystem.TotalWithGstInr
		if liveAnthropicSnap != nil && liveAnthropicSnap.Configured && liveAnthropicSnap.TotalWithGstInr > ecoWithGst {
			ecoWithGst = liveAnthropicSnap.TotalWithGstInr
		}
		kpis["metaWholesaleBaseInr"] = roundToDigits(totalPeriodMetaBaseInr, 2)
		kpis["metaWholesaleGstInr"] = periodMetaGstInr
		kpis["metaWholesaleWithGstInr"] = periodMetaWithGstInr
		kpis["whatsappAiCostWithGstInr"] = waActualWithGstInr
		kpis["ecosystemAiCostWithGstInr"] = ecoWithGst
		kpis["actualMetaCostInr"] = periodCombinedCostWithGstInr
		kpis["netMarginInr"] = periodNetProfitWithGstInr
	}

	aiTokenSummary := map[string]any{
		"periodTokensIn":         periodAiCosts.AllEcosystem.InputTokens,
		"periodTokensOut":        periodAiCosts.AllEcosystem.OutputTokens,
		"periodTokensTotal":      periodAiCosts.AllEcosystem.InputTokens + periodAiCosts.AllEcosystem.OutputTokens,
		"periodCacheReadTokens":  periodAiCosts.AllEcosystem.CacheReadTokens,
		"periodCacheWriteTokens": periodAiCosts.AllEcosystem.CacheWriteTokens,
		"periodLiveAiCalls":      aiLiveCalls,
		"periodTotalTraces":      max(aiReport.TotalRequestCount, int64(len(aiReport.Entries))),
		"allTimeTokensIn":        aiReport.AllTimeInputTokens,
		"allTimeTokensOut":       aiReport.AllTimeOutputTokens,
		"allTimeTokensTotal":     aiReport.AllTimeCombinedTokens,
		"byWebsite": map[string]any{
			"WHATSAPP_HUB": map[string]any{
				"inputTokens":  periodAiCosts.WhatsappHub.InputTokens,
				"outputTokens": periodAiCosts.WhatsappHub.OutputTokens,
				"calls":        periodAiCosts.WhatsappHub.BilledCalls,
			},
			"CLASSIC_CONCEPTS": map[string]any{
				"inputTokens":  periodAiCosts.ClassicConcepts.InputTokens,
				"outputTokens": periodAiCosts.ClassicConcepts.OutputTokens,
				"calls":        periodAiCosts.ClassicConcepts.BilledCalls,
			},
			"CLASSIC_EDGE_53": map[string]any{
				"inputTokens":  periodAiCosts.ClassicEdge53.InputTokens,
				"outputTokens": periodAiCosts.ClassicEdge53.OutputTokens,
				"calls":        periodAiCosts.ClassicEdge53.BilledCalls,
			},
		},
	}
	if isDevPricing {
		aiTokenSummary["periodAiCosts"] = periodAiCosts
	}

	mapToSortedNameCount := func(m map[string]int64) []map[string]any {
		out := make([]map[string]any, 0, len(m))
		type kv struct {
			k string
			v int64
		}
		var arr []kv
		for k, v := range m {
			arr = append(arr, kv{k: k, v: v})
		}
		sort.Slice(arr, func(i, j int) bool {
			if arr[i].v != arr[j].v {
				return arr[i].v > arr[j].v
			}
			return arr[i].k < arr[j].k
		})
		for _, item := range arr {
			out = append(out, map[string]any{"name": item.k, "count": item.v})
		}
		return out
	}

	topTplsOut := make([]map[string]any, 0, len(topTemplates))
	for _, t := range topTemplates {
		topTplsOut = append(topTplsOut, map[string]any{
			"id":             t.id,
			"name":           t.name,
			"category":       t.cat,
			"approvalStatus": t.appStatus,
			"qualityScore":   t.qualScore,
			"sentCount":      t.sentCnt,
		})
	}
	topLnksOut := make([]map[string]any, 0, len(linksList))
	for _, l := range linksList {
		topLnksOut = append(topLnksOut, map[string]any{
			"id":            l.id,
			"code":          l.code,
			"title":         l.title,
			"targetUrl":     l.targetURL,
			"linkType":      l.linkType,
			"clicksCount":   l.clicks,
			"lastClickedAt": l.lastClickedAt,
		})
	}

	if tplInsights == nil {
		tplInsights = []map[string]any{}
	}
	if leadSources == nil {
		leadSources = []map[string]any{}
	}
	if expiringChats == nil || isClientRole {
		expiringChats = []map[string]any{}
	}
	if staleHotLeads == nil || isClientRole {
		staleHotLeads = []map[string]any{}
	}
	if assignmentLogs == nil || isClientRole {
		assignmentLogs = []map[string]any{}
	}
	if isClientRole {
		expiringCnt = 0
		prefMissingCnt = 0
		staleHotCnt = 0
	}

	payload := map[string]any{
		"ok":               true,
		"range":            normRange,
		"teamFilter":       teamFilter,
		"pricingMode":      pricingMode,
		"canViewBilling":   canViewBilling,
		"generatedAt":      now.Format(time.RFC3339Nano),
		"teams":            teamsSimple,
		"kpis":             kpis,
		"aiTokenSummary":   aiTokenSummary,
		"tickFunnel": map[string]any{
			"sending":         tickCounts.sending,
			"sent":            tickCounts.sent,
			"delivered":       tickCounts.delivered,
			"read":            tickCounts.read,
			"failed":          tickCounts.failed,
			"totalOutbound":   outboundCnt,
			"deliveryRatePct": outboundDeliveryPct,
			"readRatePct":     outboundReadPct,
		},
		"dailySeries":      dailySeries,
		"hourlyIst":        hourlyIst,
		"agentLeaderboard": leaderboard,
		"teamBreakdown":    teamBreakdown,
		"categories":       mapToSortedNameCount(catCounts),
		"priorities":       mapToSortedNameCount(priCounts),
		"segments":         mapToSortedNameCount(segmentCounts),
		"broadcastSummary": map[string]any{
			"campaignsCount":  bcAgg.campaigns,
			"totalRecipients": bcAgg.recipients,
			"sent":            bcAgg.sent,
			"delivered":       bcAgg.delivered,
			"read":            bcAgg.read,
			"skipped":         bcAgg.skipped,
			"failed":          bcAgg.failed,
		},
		"topTemplates":   topTplsOut,
		"topLinks":       topLnksOut,
		"assignmentLogs": assignmentLogs,
		"businessInsights": map[string]any{
			"templateInsights":    tplInsights,
			"leadSourceBreakdown": leadSources,
			"followUpInsights": map[string]any{
				"expiringWindowCount":        expiringCnt,
				"expiringWindowChats":        expiringChats,
				"missingPreferredStaffCount": prefMissingCnt,
				"staleHotLeadsCount":         staleHotCnt,
				"staleHotLeads":              staleHotLeads,
			},
			"slaBreachHoursIst": slaBreachHoursIst,
		},
	}
		if canViewBilling {
			payload["billingByCategory"] = billingByCat
		}

		return payload, nil
	})
}
