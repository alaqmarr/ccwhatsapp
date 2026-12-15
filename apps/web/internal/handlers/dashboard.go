package handlers

import (
	"context"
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

type dashboardTeamSnapshot struct {
	openRows         []dashConvRow
	recentChatRows   []dashConvRow
	resolvedAggs     []dashResolvedAgg
	assignStaffIDs   []string
	assignFirstResps []*int64
	outboundAggs     []dashOutboundAgg
	inboundDates     []string
	newTodayCount    int64
	callbacks        []dashCallbackRow
	staffAccounts    []auth.FullUser
	enquiries        []map[string]any
}

type dashConvRow struct {
	id                string
	customerName      string
	customerPhone     string
	status            string
	priority          string
	smartCategory     string
	assignedStaffID   string
	assignedStaffName string
	assignedTeamName  string
	waitingSince      *string
	unreadCount       int64
	lastMsgPreview    string
	lastMsgAt         string
}

type dashResolvedAgg struct {
	name string
	c30d int64
	c7d  int64
	cTod int64
}

type dashOutboundAgg struct {
	name string
	c7d  int64
	cTod int64
}

type dashCallbackRow struct {
	id                string
	conversationID    string
	customerPhone     string
	customerName      string
	preferredSlot     string
	topic             string
	status            string
	assignedStaffName string
	handledBy         string
	createdAt         string
	updatedAt         string
}

func loadDashboardTeamSnapshotPG(ctx context.Context, a *runtime.App, todayStartISO, cutoff7, cutoff30 string) dashboardTeamSnapshot {
	snapKey := poolCacheKeyPrefix(a) + todayStartISO
	if cached, ok := dashboardTeamCache.Get(snapKey); ok {
		return cached
	}
	v, _, _ := dashboardTeamSF.Do(snapKey, func() (any, error) {
		if cachedInner, ok := dashboardTeamCache.Get(snapKey); ok {
			return cachedInner, nil
		}
		bgCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 12*time.Second)
		defer cancel()

		var (
			snap   dashboardTeamSnapshot
			dataMu sync.Mutex
		)
		g, gCtx := errgroup.WithContext(bgCtx)

		g.Go(func() error {
			rows, err := a.Pool.Query(gCtx, `
				SELECT id, COALESCE(customer_name, ''), COALESCE(customer_phone, ''), COALESCE(status, 'OPEN'),
				       COALESCE(priority, 'NORMAL'), COALESCE(smart_category, 'General Enquiry'),
				       COALESCE(assigned_staff_id, ''), COALESCE(assigned_staff_name, ''), COALESCE(assigned_team_name, ''),
				       waiting_since, COALESCE(unread_count, 0), COALESCE(last_message_preview, ''), COALESCE(last_message_at, '')
				FROM conversations.conversations
				WHERE status != 'RESOLVED'
				ORDER BY last_message_at DESC
				LIMIT 500
			`)
			if err != nil {
				return nil
			}
			defer rows.Close()
			var list []dashConvRow
			for rows.Next() {
				var c dashConvRow
				if rows.Scan(&c.id, &c.customerName, &c.customerPhone, &c.status, &c.priority, &c.smartCategory,
					&c.assignedStaffID, &c.assignedStaffName, &c.assignedTeamName, &c.waitingSince,
					&c.unreadCount, &c.lastMsgPreview, &c.lastMsgAt) == nil {
					list = append(list, c)
				}
			}
			dataMu.Lock()
			snap.openRows = list
			dataMu.Unlock()
			return nil
		})

		g.Go(func() error {
			rows, err := a.Pool.Query(gCtx, `
				SELECT id, COALESCE(customer_name, ''), COALESCE(customer_phone, ''), COALESCE(status, 'OPEN'),
				       COALESCE(priority, 'NORMAL'), COALESCE(smart_category, 'General Enquiry'),
				       COALESCE(assigned_staff_id, ''), COALESCE(assigned_staff_name, ''), COALESCE(assigned_team_name, ''),
				       waiting_since, COALESCE(unread_count, 0), COALESCE(last_message_preview, ''), COALESCE(last_message_at, '')
				FROM conversations.conversations
				ORDER BY last_message_at DESC
				LIMIT 12
			`)
			if err != nil {
				return nil
			}
			defer rows.Close()
			var list []dashConvRow
			for rows.Next() {
				var c dashConvRow
				if rows.Scan(&c.id, &c.customerName, &c.customerPhone, &c.status, &c.priority, &c.smartCategory,
					&c.assignedStaffID, &c.assignedStaffName, &c.assignedTeamName, &c.waitingSince,
					&c.unreadCount, &c.lastMsgPreview, &c.lastMsgAt) == nil {
					list = append(list, c)
				}
			}
			dataMu.Lock()
			snap.recentChatRows = list
			dataMu.Unlock()
			return nil
		})

		g.Go(func() error {
			rows, err := a.Pool.Query(gCtx, `
				SELECT COALESCE(resolved_by_name, ''),
				       COUNT(*),
				       SUM(CASE WHEN resolved_at >= $1 THEN 1 ELSE 0 END),
				       SUM(CASE WHEN resolved_at >= $2 THEN 1 ELSE 0 END)
				FROM conversations.conversations
				WHERE status = 'RESOLVED' AND resolved_at >= $3
				GROUP BY resolved_by_name
			`, cutoff7, todayStartISO, cutoff30)
			if err != nil {
				return nil
			}
			defer rows.Close()
			var list []dashResolvedAgg
			for rows.Next() {
				var aRow dashResolvedAgg
				if rows.Scan(&aRow.name, &aRow.c30d, &aRow.c7d, &aRow.cTod) == nil {
					list = append(list, aRow)
				}
			}
			dataMu.Lock()
			snap.resolvedAggs = list
			dataMu.Unlock()
			return nil
		})

		g.Go(func() error {
			rows, err := a.Pool.Query(gCtx, `
				SELECT COALESCE(to_staff_id, ''), first_response_seconds
				FROM conversations.conversation_assignments
				WHERE assigned_at >= $1
			`, cutoff30)
			if err != nil {
				return nil
			}
			defer rows.Close()
			var sids []string
			var secs []*int64
			for rows.Next() {
				var sid string
				var sec *int64
				if rows.Scan(&sid, &sec) == nil {
					sids = append(sids, sid)
					secs = append(secs, sec)
				}
			}
			dataMu.Lock()
			snap.assignStaffIDs = sids
			snap.assignFirstResps = secs
			dataMu.Unlock()
			return nil
		})

		g.Go(func() error {
			rows, err := a.Pool.Query(gCtx, `
				SELECT COALESCE(sender_name, ''),
				       COUNT(*),
				       SUM(CASE WHEN created_at >= $1 THEN 1 ELSE 0 END)
				FROM conversations.messages
				WHERE direction = 'OUTBOUND' AND billing_category != 'ACRIO' AND sender_name != 'ACRIO' AND created_at >= $2
				GROUP BY sender_name
			`, todayStartISO, cutoff7)
			if err != nil {
				return nil
			}
			defer rows.Close()
			var list []dashOutboundAgg
			for rows.Next() {
				var o dashOutboundAgg
				if rows.Scan(&o.name, &o.c7d, &o.cTod) == nil {
					list = append(list, o)
				}
			}
			dataMu.Lock()
			snap.outboundAggs = list
			dataMu.Unlock()
			return nil
		})

		g.Go(func() error {
			rows, err := a.Pool.Query(gCtx, `
				SELECT created_at
				FROM conversations.messages
				WHERE direction = 'INBOUND' AND created_at >= $1
			`, cutoff7)
			if err != nil {
				return nil
			}
			defer rows.Close()
			var list []string
			for rows.Next() {
				var ts string
				if rows.Scan(&ts) == nil {
					list = append(list, ts)
				}
			}
			dataMu.Lock()
			snap.inboundDates = list
			dataMu.Unlock()
			return nil
		})

		g.Go(func() error {
			var c int64
			_ = a.Pool.QueryRow(gCtx, `SELECT COUNT(*) FROM conversations.conversations WHERE created_at >= $1`, todayStartISO).Scan(&c)
			dataMu.Lock()
			snap.newTodayCount = c
			dataMu.Unlock()
			return nil
		})

		g.Go(func() error {
			rows, err := a.Pool.Query(gCtx, `
				SELECT id, COALESCE(conversation_id, ''), COALESCE(customer_phone, ''), COALESCE(customer_name, ''),
				       COALESCE(preferred_slot, ''), COALESCE(topic, ''), COALESCE(status, 'PENDING'),
				       COALESCE(assigned_staff_name, ''), COALESCE(handled_by, ''), COALESCE(created_at, ''), COALESCE(updated_at, '')
				FROM conversations.callback_requests
				ORDER BY created_at DESC
				LIMIT 200
			`)
			if err != nil {
				return nil
			}
			defer rows.Close()
			var list []dashCallbackRow
			for rows.Next() {
				var cb dashCallbackRow
				if rows.Scan(&cb.id, &cb.conversationID, &cb.customerPhone, &cb.customerName,
					&cb.preferredSlot, &cb.topic, &cb.status, &cb.assignedStaffName, &cb.handledBy,
					&cb.createdAt, &cb.updatedAt) == nil {
					list = append(list, cb)
				}
			}
			dataMu.Lock()
			snap.callbacks = list
			dataMu.Unlock()
			return nil
		})

		g.Go(func() error {
			accs, err := a.Sessions.ListAllStaffAccounts(gCtx)
			if err == nil {
				dataMu.Lock()
				snap.staffAccounts = accs
				dataMu.Unlock()
			}
			return nil
		})

		g.Go(func() error {
			rows, err := a.Pool.Query(gCtx, `
				SELECT id, COALESCE(brand, ''), COALESCE(customer_name, ''), COALESCE(customer_email, ''),
				       COALESCE(customer_phone, ''), COALESCE(product_name, ''), COALESCE(message, ''),
				       COALESCE(status, 'New'), COALESCE(created_at, ''), COALESCE(replied_by_name, '')
				FROM crm_orders.ecosystem_enquiries
				ORDER BY created_at DESC
				LIMIT 50
			`)
			if err != nil {
				return nil
			}
			defer rows.Close()
			var list []map[string]any
			for rows.Next() {
				var id, brand, custName, custEmail, custPhone, prodName, msg, status, createdAt, repliedBy string
				if rows.Scan(&id, &brand, &custName, &custEmail, &custPhone, &prodName, &msg, &status, &createdAt, &repliedBy) == nil {
					msgShort := msg
					if len([]rune(msgShort)) > 140 {
						msgShort = string([]rune(msgShort)[:140])
					}
					list = append(list, map[string]any{
						"id":            id,
						"brand":         brand,
						"customerName":  custName,
						"customerEmail": custEmail,
						"customerPhone": custPhone,
						"productName":   prodName,
						"message":       msgShort,
						"status":        status,
						"createdAt":     createdAt,
						"repliedByName": repliedBy,
					})
				}
			}
			dataMu.Lock()
			snap.enquiries = list
			dataMu.Unlock()
			return nil
		})

		_ = g.Wait()
		dashboardTeamCache.Set(snapKey, snap, 8*time.Second)
		return snap, nil
	})
	if res, ok := v.(dashboardTeamSnapshot); ok {
		return res
	}
	return dashboardTeamSnapshot{}
}

type dashboardStaffMetricsDTO struct {
	StaffID                string `json:"staffId"`
	Name                   string `json:"name"`
	Role                   string `json:"role"`
	OpenChats              int64  `json:"openChats"`
	WaitingChats           int64  `json:"waitingChats"`
	ResolvedToday          int64  `json:"resolvedToday"`
	Resolved7d             int64  `json:"resolved7d"`
	Resolved30d            int64  `json:"resolved30d"`
	AvgFirstResponseSec    *int64 `json:"avgFirstResponseSec"`
	MedianFirstResponseSec *int64 `json:"medianFirstResponseSec"`
	RepliesToday           int64  `json:"repliesToday"`
	Replies7d              int64  `json:"replies7d"`
	Assignments30d         int64  `json:"assignments30d"`
	CallbacksDone30d       int64  `json:"callbacksDone30d"`
}

func int64AverageGo(nums []int64) *int64 {
	if len(nums) == 0 {
		return nil
	}
	var sum int64
	for _, n := range nums {
		sum += n
	}
	v := int64(math.Round(float64(sum) / float64(len(nums))))
	return &v
}

func int64MedianGo(nums []int64) *int64 {
	if len(nums) == 0 {
		return nil
	}
	cp := make([]int64, len(nums))
	copy(cp, nums)
	sort.Slice(cp, func(i, j int) bool { return cp[i] < cp[j] })
	mid := len(cp) / 2
	var v int64
	if len(cp)%2 == 0 {
		v = int64(math.Round(float64(cp[mid-1]+cp[mid]) / 2.0))
	} else {
		v = cp[mid]
	}
	return &v
}

func HandleDashboardGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user, ok := requirePermission(a, w, r, "inbox:view")
	if !ok {
		return
	}

	canSeeTeam := auth.HasPermission(user.Role, "analytics:view", user.Status)
	teamFlag := "0"
	if canSeeTeam {
		teamFlag = "1"
	}
	now := time.Now().UTC()
	nowMs := now.UnixMilli()
	nowISO := now.Format(time.RFC3339Nano)
	nowIst := now.In(istLocation)
	todayStartISO := time.Date(nowIst.Year(), nowIst.Month(), nowIst.Day(), 0, 0, 0, 0, istLocation).UTC().Format("2006-01-02T15:04:05.000Z")
	todayEndISO := time.Date(nowIst.Year(), nowIst.Month(), nowIst.Day(), 23, 59, 59, 999_000_000, istLocation).UTC().Format("2006-01-02T15:04:05.000Z")
	cutoff7 := now.Add(-7 * 24 * time.Hour).Format("2006-01-02T15:04:05.000Z")
	cutoff30 := now.Add(-30 * 24 * time.Hour).Format("2006-01-02T15:04:05.000Z")

	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{
			"ok":    false,
			"error": "Database unavailable.",
		})
		return
	}

	cacheKey := "dashboard:" + poolCacheKeyPrefix(a) + user.ID + "|" + teamFlag
	_ = getOrComputeJSONCache(r.Context(), w, cacheKey, 6*time.Second, func(ctx context.Context) (any, error) {

	var (
		teamSnap         dashboardTeamSnapshot
		userUnreadByConv map[string]int64
		notifications    []StaffNotificationDTO
		unreadNotifCount int64
		myTasks          []map[string]any
		myCallQueue      []map[string]any
		dataMu           sync.Mutex
	)

	g, gCtx := errgroup.WithContext(ctx)

	g.Go(func() error {
		teamSnap = loadDashboardTeamSnapshotPG(gCtx, a, todayStartISO, cutoff7, cutoff30)
		return nil
	})

	g.Go(func() error {
		m := loadUserConvUnreadMapPG(gCtx, a, user.ID)
		dataMu.Lock()
		userUnreadByConv = m
		dataMu.Unlock()
		return nil
	})

	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT id, staff_id, type, conversation_id, COALESCE(message_id, ''),
			       COALESCE(from_name, ''), COALESCE(customer_name, ''), COALESCE(text, ''),
			       COALESCE(is_read, 0), COALESCE(is_archived, 0), archived_at, COALESCE(created_at, '')
			FROM conversations.staff_notifications
			WHERE staff_id = $1 AND COALESCE(is_archived, 0) = 0
			ORDER BY created_at DESC
			LIMIT 8
		`, user.ID)
		var list []StaffNotificationDTO
		if err == nil {
			for rows.Next() {
				var n StaffNotificationDTO
				var isReadInt, isArchInt int64
				if rows.Scan(&n.ID, &n.StaffID, &n.Type, &n.ConversationID, &n.MessageID,
					&n.FromName, &n.CustomerName, &n.Text, &isReadInt, &isArchInt, &n.ArchivedAt, &n.CreatedAt) == nil {
					n.IsRead = isReadInt == 1
					n.IsArchived = isArchInt == 1
					list = append(list, n)
				}
			}
			rows.Close()
		}
		var unread int64
		_ = a.Pool.QueryRow(gCtx, `
			SELECT COUNT(*) FROM conversations.staff_notifications
			WHERE staff_id = $1 AND COALESCE(is_read, 0) = 0 AND COALESCE(is_archived, 0) = 0
		`, user.ID).Scan(&unread)
		dataMu.Lock()
		notifications = list
		unreadNotifCount = unread
		dataMu.Unlock()
		return nil
	})

	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT id, conversation_id, COALESCE(customer_name, ''), COALESCE(customer_phone, ''),
			       COALESCE(title, ''), COALESCE(priority, 'NORMAL'), due_at, COALESCE(due_label, ''),
			       COALESCE(auto_send_to_client, 0)
			FROM conversations.staff_tasks
			WHERE assigned_staff_id = $1
			  AND status = 'PENDING'
			  AND due_at IS NOT NULL
			  AND due_at <= $2
			ORDER BY due_at ASC
			LIMIT 8
		`, user.ID, todayEndISO)
		if err != nil {
			return nil
		}
		defer rows.Close()
		var list []map[string]any
		for rows.Next() {
			var id, custName, custPhone, title, prio, dueLabel string
			var convID, dueAt *string
			var autoSend int64
			if rows.Scan(&id, &convID, &custName, &custPhone, &title, &prio, &dueAt, &dueLabel, &autoSend) == nil {
				isOverdue := false
				if dueAt != nil && *dueAt != "" {
					if dt, err := parseISOAny(*dueAt); err == nil && dt.UnixMilli() < nowMs {
						isOverdue = true
					}
				}
				list = append(list, map[string]any{
					"id":               id,
					"conversationId":   convID,
					"customerName":     firstNonEmptyStr(custName, custPhone),
					"customerPhone":    custPhone,
					"title":            title,
					"priority":         prio,
					"dueAt":            dueAt,
					"dueLabel":         dueLabel,
					"isOverdue":        isOverdue,
					"autoSendToClient": autoSend != 0,
				})
			}
		}
		dataMu.Lock()
		myTasks = list
		dataMu.Unlock()
		return nil
	})

	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT id, COALESCE(customer_name, ''), COALESCE(customer_phone, ''),
			       COALESCE(source, 'Direct Call'), COALESCE(product_topic, ''),
			       COALESCE(priority, 'NORMAL'), COALESCE(status, 'PENDING'),
			       conversation_id, COALESCE(created_at, '')
			FROM conversations.call_dispatch_queue
			WHERE status != 'RESOLVED'
			  AND (assigned_staff_id = $1 OR assigned_staff_id IS NULL OR BTRIM(assigned_staff_id) = '')
			ORDER BY CASE priority WHEN 'URGENT' THEN 0 WHEN 'HIGH' THEN 1 ELSE 2 END, created_at DESC
			LIMIT 6
		`, user.ID)
		if err != nil {
			return nil
		}
		defer rows.Close()
		var list []map[string]any
		for rows.Next() {
			var id, custName, custPhone, source, topic, prio, status, createdAt string
			var convID *string
			if rows.Scan(&id, &custName, &custPhone, &source, &topic, &prio, &status, &convID, &createdAt) == nil {
				list = append(list, map[string]any{
					"id":             id,
					"customerName":   firstNonEmptyStr(custName, custPhone, "Caller"),
					"customerPhone":  custPhone,
					"source":         source,
					"productTopic":   topic,
					"priority":       prio,
					"status":         status,
					"conversationId": convID,
					"createdAt":      firstNonEmptyStr(createdAt, nowISO),
				})
			}
		}
		dataMu.Lock()
		myCallQueue = list
		dataMu.Unlock()
		return nil
	})

	_ = g.Wait()

	openRows := teamSnap.openRows
	recentChatRows := teamSnap.recentChatRows
	resolvedAggs := teamSnap.resolvedAggs
	assignStaffIDs := teamSnap.assignStaffIDs
	assignFirstResps := teamSnap.assignFirstResps
	outboundAggs := teamSnap.outboundAggs
	inboundDates := teamSnap.inboundDates
	newTodayCount := teamSnap.newTodayCount
	callbacks := teamSnap.callbacks
	staffAccounts := teamSnap.staffAccounts
	enquiries := teamSnap.enquiries

	nameByID := make(map[string]string)
	byName := make(map[string]string)
	metricsByStaff := make(map[string]*dashboardStaffMetricsDTO)
	ensureMetric := func(id, name, role string) *dashboardStaffMetricsDTO {
		if m, ok := metricsByStaff[id]; ok {
			return m
		}
		m := &dashboardStaffMetricsDTO{
			StaffID: id,
			Name:    name,
			Role:    role,
		}
		metricsByStaff[id] = m
		return m
	}

	for _, acc := range staffAccounts {
		if acc.Status == "ACTIVE" && acc.Role != "CLIENT" {
			nameByID[acc.ID] = acc.Name
			byName[acc.Name] = acc.ID
			ensureMetric(acc.ID, acc.Name, acc.Role)
		}
	}

	for _, r := range openRows {
		if r.assignedStaffID == "" || r.assignedStaffID == "ACRIO" {
			continue
		}
		m := ensureMetric(r.assignedStaffID, firstNonEmptyStr(nameByID[r.assignedStaffID], r.assignedStaffName, r.assignedStaffID), "STAFF")
		m.OpenChats++
		if r.waitingSince != nil && *r.waitingSince != "" {
			m.WaitingChats++
		}
	}

	for _, r := range resolvedAggs {
		sid, ok := byName[r.name]
		if !ok {
			continue
		}
		m := metricsByStaff[sid]
		m.Resolved30d += r.c30d
		m.Resolved7d += r.c7d
		m.ResolvedToday += r.cTod
	}

	respByStaff := make(map[string][]int64)
	for idx, sid := range assignStaffIDs {
		if sid == "" || sid == "ACRIO" {
			continue
		}
		m := ensureMetric(sid, firstNonEmptyStr(nameByID[sid], sid), "STAFF")
		m.Assignments30d++
		if sec := assignFirstResps[idx]; sec != nil {
			respByStaff[sid] = append(respByStaff[sid], *sec)
		}
	}
	for sid, arr := range respByStaff {
		m := metricsByStaff[sid]
		m.AvgFirstResponseSec = int64AverageGo(arr)
		m.MedianFirstResponseSec = int64MedianGo(arr)
	}

	for _, r := range outboundAggs {
		sid, ok := byName[r.name]
		if !ok {
			continue
		}
		m := metricsByStaff[sid]
		m.Replies7d += r.c7d
		m.RepliesToday += r.cTod
	}

	callbackConvIDs := make(map[string]bool)
	var pendingCallbacks []dashCallbackRow
	callbacksDoneToday := 0
	for _, cb := range callbacks {
		if cb.status == "PENDING" {
			callbackConvIDs[cb.conversationID] = true
			pendingCallbacks = append(pendingCallbacks, cb)
		} else if cb.status == "DONE" {
			if sid, ok := byName[cb.handledBy]; ok && cb.updatedAt >= cutoff30 {
				metricsByStaff[sid].CallbacksDone30d++
			}
			if cb.updatedAt >= todayStartISO {
				callbacksDoneToday++
			}
		}
	}

	myMetrics := metricsByStaff[user.ID]
	if myMetrics == nil {
		myMetrics = ensureMetric(user.ID, user.Name, user.Role)
	}

	type leadSortable struct {
		payload        map[string]any
		heat           string
		waitingSeconds *int64
		lastMessageAt  string
		owner          string
		category       string
		isAcrio        bool
		unread         int64
	}
	heatRank := map[string]int{"HOT": 0, "WARM": 1, "NEW": 2}
	openLeadSort := make([]leadSortable, 0, len(openRows))
	convOwnerMap := make(map[string]string, len(openRows))
	acrioOpen := 0
	waitingForHuman := 0
	var unreadTotal int64
	hotLeadsCount := 0

	for _, r := range openRows {
		owner := firstNonEmptyStr(r.assignedStaffName, "ACRIO")
		convOwnerMap[r.id] = owner
		teamLower := strings.ToLower(r.assignedTeamName)
		pinged := strings.Contains(teamLower, "sales pinged") || strings.Contains(teamLower, "callback")
		hasCb := callbackConvIDs[r.id]
		hasWait := r.waitingSince != nil && *r.waitingSince != ""
		heat := "NEW"
		if hasCb || r.priority == "URGENT" || r.priority == "HIGH" || pinged {
			heat = "HOT"
			hotLeadsCount++
		} else if hasWait {
			heat = "WARM"
		}
		var waitSecs *int64
		if hasWait {
			if wt, err := parseISOAny(*r.waitingSince); err == nil {
				s := (nowMs - wt.UnixMilli()) / 1000
				if s < 0 {
					s = 0
				}
				waitSecs = &s
			}
		}
		ownerID := r.assignedStaffID
		isAcrio := ownerID == "" || ownerID == "ACRIO"
		if isAcrio {
			acrioOpen++
		} else if waitSecs != nil {
			waitingForHuman++
		}
		effUnread := r.unreadCount
		if uVal, hasUserState := userUnreadByConv[r.id]; hasUserState {
			effUnread = uVal
		}
		unreadTotal += effUnread

		preview := r.lastMsgPreview
		if len([]rune(preview)) > 140 {
			preview = string([]rune(preview)[:140])
		}
		openLeadSort = append(openLeadSort, leadSortable{
			heat:           heat,
			waitingSeconds: waitSecs,
			lastMessageAt:  r.lastMsgAt,
			owner:          owner,
			category:       firstNonEmptyStr(r.smartCategory, "General Enquiry"),
			isAcrio:        isAcrio,
			unread:         effUnread,
			payload: map[string]any{
				"id":             r.id,
				"customerName":   firstNonEmptyStr(r.customerName, r.customerPhone),
				"customerPhone":  r.customerPhone,
				"category":       firstNonEmptyStr(r.smartCategory, "General Enquiry"),
				"priority":       firstNonEmptyStr(r.priority, "NORMAL"),
				"owner":          owner,
				"ownerId":        ownerID,
				"isMine":         ownerID == user.ID,
				"isAcrio":        isAcrio,
				"waitingSince":   r.waitingSince,
				"waitingSeconds": waitSecs,
				"unread":         effUnread,
				"lastMessage":    preview,
				"lastMessageAt":  r.lastMsgAt,
				"hasCallback":    hasCb,
				"heat":           heat,
			},
		})
	}
	sort.Slice(openLeadSort, func(i, j int) bool {
		if heatRank[openLeadSort[i].heat] != heatRank[openLeadSort[j].heat] {
			return heatRank[openLeadSort[i].heat] < heatRank[openLeadSort[j].heat]
		}
		wi, wj := int64(-1), int64(-1)
		if openLeadSort[i].waitingSeconds != nil {
			wi = *openLeadSort[i].waitingSeconds
		}
		if openLeadSort[j].waitingSeconds != nil {
			wj = *openLeadSort[j].waitingSeconds
		}
		if wi != wj {
			return wi > wj
		}
		return openLeadSort[i].lastMessageAt > openLeadSort[j].lastMessageAt
	})

	openLeadsLimit := len(openLeadSort)
	if openLeadsLimit > 60 {
		openLeadsLimit = 60
	}
	openLeadsOut := make([]map[string]any, 0, openLeadsLimit)
	for i := 0; i < openLeadsLimit; i++ {
		openLeadsOut = append(openLeadsOut, openLeadSort[i].payload)
	}

	callReqList := make([]map[string]any, 0, len(pendingCallbacks))
	type cbSortable struct {
		payload map[string]any
		ageSecs int64
	}
	var cbSorted []cbSortable
	for _, cb := range pendingCallbacks {
		convOwner := firstNonEmptyStr(convOwnerMap[cb.conversationID], "ACRIO")
		asgName := strings.TrimSpace(cb.assignedStaffName)
		if asgName == "" && convOwner != "ACRIO" {
			asgName = convOwner
		}
		if asgName == "" {
			asgName = "Pending assignment"
		}
		var ageSecs int64
		if ct, err := parseISOAny(cb.createdAt); err == nil {
			ageSecs = (nowMs - ct.UnixMilli()) / 1000
			if ageSecs < 0 {
				ageSecs = 0
			}
		}
		cbSorted = append(cbSorted, cbSortable{
			ageSecs: ageSecs,
			payload: map[string]any{
				"id":                cb.id,
				"conversationId":    cb.conversationID,
				"customerName":      cb.customerName,
				"customerPhone":     cb.customerPhone,
				"slot":              cb.preferredSlot,
				"topic":             cb.topic,
				"createdAt":         cb.createdAt,
				"ownerName":         convOwner,
				"assignedStaffName": asgName,
				"ageSeconds":        ageSecs,
			},
		})
	}
	sort.Slice(cbSorted, func(i, j int) bool { return cbSorted[i].ageSecs > cbSorted[j].ageSecs })
	for _, item := range cbSorted {
		callReqList = append(callReqList, item.payload)
	}

	days := make([]string, 7)
	inboundByDay := make(map[string]int64, 7)
	for i := 6; i >= 0; i-- {
		dKey := now.Add(time.Duration(-i) * 24 * time.Hour).In(istLocation).Format("2006-01-02")
		days[6-i] = dKey
		inboundByDay[dKey] = 0
	}
	for _, ts := range inboundDates {
		if t, err := parseISOAny(ts); err == nil {
			dKey := t.In(istLocation).Format("2006-01-02")
			if _, ok := inboundByDay[dKey]; ok {
				inboundByDay[dKey]++
			}
		}
	}
	inboundLast7Days := make([]map[string]any, 0, 7)
	for _, dKey := range days {
		inboundLast7Days = append(inboundLast7Days, map[string]any{"day": dKey, "count": inboundByDay[dKey]})
	}

	recentChatsOut := make([]map[string]any, 0, len(recentChatRows))
	for _, r := range recentChatRows {
		owner := firstNonEmptyStr(r.assignedStaffName, "ACRIO")
		status := firstNonEmptyStr(r.status, "OPEN")
		var waitSecs *int64
		if r.waitingSince != nil && *r.waitingSince != "" {
			if wt, err := parseISOAny(*r.waitingSince); err == nil {
				s := (nowMs - wt.UnixMilli()) / 1000
				if s < 0 {
					s = 0
				}
				waitSecs = &s
			}
		}
		heat := "WARM"
		if status == "RESOLVED" {
			heat = "NEW"
		}
		preview := r.lastMsgPreview
		if len([]rune(preview)) > 140 {
			preview = string([]rune(preview)[:140])
		}
		ownerID := r.assignedStaffID
		isAcrio := ownerID == "" || ownerID == "ACRIO"
		effUnread := r.unreadCount
		if uVal, hasUserState := userUnreadByConv[r.id]; hasUserState {
			effUnread = uVal
		}
		recentChatsOut = append(recentChatsOut, map[string]any{
			"id":             r.id,
			"customerName":   firstNonEmptyStr(r.customerName, r.customerPhone),
			"customerPhone":  r.customerPhone,
			"category":       firstNonEmptyStr(r.smartCategory, "General Enquiry"),
			"priority":       firstNonEmptyStr(r.priority, "NORMAL"),
			"status":         status,
			"owner":          owner,
			"isMine":         ownerID == user.ID,
			"isAcrio":        isAcrio,
			"waitingSeconds": waitSecs,
			"unread":         effUnread,
			"lastMessage":    preview,
			"lastMessageAt":  r.lastMsgAt,
			"hasCallback":    callbackConvIDs[r.id],
			"heat":           heat,
		})
	}

	catCounts := make(map[string]int64)
	for _, l := range openLeadSort {
		catCounts[l.category]++
	}
	if len(catCounts) == 0 {
		for _, c := range recentChatsOut {
			catCounts[anyToStr(c["category"])]++
		}
		for _, eq := range enquiries {
			cat := anyToStr(eq["productName"])
			if cat == "" {
				if anyToStr(eq["brand"]) == "CLASSIC_EDGE_53" {
					cat = "Classic Edge 53"
				} else {
					cat = "Website Enquiry"
				}
			}
			catCounts[cat]++
		}
	}
	type catCountPair struct {
		Category string `json:"category"`
		Count    int64  `json:"count"`
	}
	leadsByCategory := make([]catCountPair, 0, len(catCounts))
	for cat, cnt := range catCounts {
		leadsByCategory = append(leadsByCategory, catCountPair{Category: cat, Count: cnt})
	}
	sort.Slice(leadsByCategory, func(i, j int) bool {
		if leadsByCategory[i].Count != leadsByCategory[j].Count {
			return leadsByCategory[i].Count > leadsByCategory[j].Count
		}
		return leadsByCategory[i].Category < leadsByCategory[j].Category
	})

	teamOut := make([]*dashboardStaffMetricsDTO, 0)
	if canSeeTeam {
		for _, m := range metricsByStaff {
			teamOut = append(teamOut, m)
		}
		sort.Slice(teamOut, func(i, j int) bool {
			if teamOut[i].Resolved30d != teamOut[j].Resolved30d {
				return teamOut[i].Resolved30d > teamOut[j].Resolved30d
			}
			return teamOut[i].OpenChats > teamOut[j].OpenChats
		})
	}

	newEnquiriesCount := 0
	for _, eq := range enquiries {
		if anyToStr(eq["status"]) == "New" {
			newEnquiriesCount++
		}
	}
	recentEnquiriesLimit := len(enquiries)
	if recentEnquiriesLimit > 6 {
		recentEnquiriesLimit = 6
	}
	recentEnquiriesOut := enquiries[:recentEnquiriesLimit]
	if recentEnquiriesOut == nil {
		recentEnquiriesOut = []map[string]any{}
	}
	if notifications == nil {
		notifications = []StaffNotificationDTO{}
	}
	if myTasks == nil {
		myTasks = []map[string]any{}
	}
	if myCallQueue == nil {
		myCallQueue = []map[string]any{}
	}

		return map[string]any{
			"ok":         true,
			"generatedAt": nowISO,
			"viewer":     map[string]any{"id": user.ID, "name": user.Name, "role": user.Role},
			"canSeeTeam": canSeeTeam,
			"me":         myMetrics,
			"snapshot": map[string]any{
				"openChats":             len(openLeadSort),
				"newChatsToday":         newTodayCount,
				"waitingForHuman":       waitingForHuman,
				"acrioHandling":         acrioOpen,
				"unreadMessages":        unreadTotal,
				"callbacksPending":      len(callReqList),
				"callbacksDoneToday":    callbacksDoneToday,
				"hotLeads":              hotLeadsCount,
				"websiteEnquiriesNew":   newEnquiriesCount,
				"websiteEnquiriesTotal": len(enquiries),
			},
			"openLeads":           openLeadsOut,
			"recentChats":         recentChatsOut,
			"recentEnquiries":     recentEnquiriesOut,
			"callRequests":        callReqList,
			"myTasks":             myTasks,
			"myCallQueue":         myCallQueue,
			"team":                teamOut,
			"notifications":       notifications,
			"unreadNotifications": unreadNotifCount,
			"inboundLast7Days":    inboundLast7Days,
			"leadsByCategory":     leadsByCategory,
		}, nil
	})
}
