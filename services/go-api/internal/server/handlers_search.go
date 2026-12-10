package server

import (
	"net/http"
	"net/url"
	"strings"

	"golang.org/x/sync/errgroup"
)

type GlobalSearchHit struct {
	ID       string `json:"id"`
	Kind     string `json:"kind"`
	Title    string `json:"title"`
	Subtitle string `json:"subtitle"`
	Href     string `json:"href"`
	Badge    string `json:"badge,omitempty"`
}

func joinNonEmptyBullets(parts ...string) string {
	filtered := make([]string, 0, len(parts))
	for _, p := range parts {
		if t := strings.TrimSpace(p); t != "" {
			filtered = append(filtered, t)
		}
	}
	return strings.Join(filtered, " \u2022 ")
}

func firstNonEmptyStr(vals ...string) string {
	for _, v := range vals {
		if t := strings.TrimSpace(v); t != "" {
			return t
		}
	}
	return ""
}

func (a *App) handleSearch(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		a.proxyToNext(w, r)
		return
	}

	user := a.currentUser(r.Context(), r, false)
	if user == nil || user.Status != "ACTIVE" || user.Role == "CLIENT" {
		writeJSON(w, http.StatusUnauthorized, map[string]any{"ok": false, "error": "Unauthorized"})
		return
	}

	rawQ := strings.TrimSpace(r.URL.Query().Get("q"))
	if len([]rune(rawQ)) < 2 {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok": true,
			"results": map[string]any{
				"chats":     []GlobalSearchHit{},
				"contacts":  []GlobalSearchHit{},
				"orders":    []GlobalSearchHit{},
				"enquiries": []GlobalSearchHit{},
				"tasks":     []GlobalSearchHit{},
			},
		})
		return
	}

	if a.Pool == nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"ok": true,
			"results": map[string]any{
				"chats":     []GlobalSearchHit{},
				"contacts":  []GlobalSearchHit{},
				"orders":    []GlobalSearchHit{},
				"enquiries": []GlobalSearchHit{},
				"tasks":     []GlobalSearchHit{},
			},
		})
		return
	}

	like := "%" + rawQ + "%"
	chats := make([]GlobalSearchHit, 0)
	contacts := make([]GlobalSearchHit, 0)
	orders := make([]GlobalSearchHit, 0)
	justdialHits := make([]GlobalSearchHit, 0)
	ecoHits := make([]GlobalSearchHit, 0)
	tasks := make([]GlobalSearchHit, 0)

	g, gCtx := errgroup.WithContext(r.Context())

	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT id, COALESCE(customer_name, ''), COALESCE(customer_phone, ''),
			       COALESCE(last_message_preview, ''), COALESCE(status, 'OPEN')
			FROM conversations.conversations
			WHERE COALESCE(customer_name, '') ILIKE $1
			   OR COALESCE(customer_phone, '') ILIKE $1
			   OR COALESCE(last_message_preview, '') ILIKE $1
			ORDER BY last_message_at DESC
			LIMIT 5
		`, like)
		if err != nil {
			return nil
		}
		defer rows.Close()
		for rows.Next() {
			var id, custName, custPhone, preview, status string
			if rows.Scan(&id, &custName, &custPhone, &preview, &status) == nil {
				runes := []rune(preview)
				if len(runes) > 60 {
					preview = string(runes[:60])
				}
				badge := "Open"
				if status == "RESOLVED" {
					badge = "Done"
				}
				chats = append(chats, GlobalSearchHit{
					ID:       id,
					Kind:     "chat",
					Title:    firstNonEmptyStr(custName, custPhone, "Chat"),
					Subtitle: joinNonEmptyBullets(custPhone, preview),
					Href:     "/dashboard/inbox?chat=" + url.QueryEscape(id),
					Badge:    badge,
				})
			}
		}
		return nil
	})

	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT id, COALESCE(name, ''), COALESCE(phone, ''), COALESCE(company_name, ''), COALESCE(city, '')
			FROM contacts.contacts
			WHERE COALESCE(name, '') ILIKE $1
			   OR COALESCE(phone, '') ILIKE $1
			   OR COALESCE(company_name, '') ILIKE $1
			ORDER BY updated_at DESC
			LIMIT 5
		`, like)
		if err != nil {
			return nil
		}
		defer rows.Close()
		for rows.Next() {
			var id, name, phone, company, city string
			if rows.Scan(&id, &name, &phone, &company, &city) == nil {
				contacts = append(contacts, GlobalSearchHit{
					ID:       id,
					Kind:     "contact",
					Title:    firstNonEmptyStr(name, phone, "Contact"),
					Subtitle: joinNonEmptyBullets(phone, company, city),
					Href:     "/dashboard/contacts",
				})
			}
		}
		return nil
	})

	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT id, COALESCE(orderno, ''), COALESCE(order_number, ''),
			       COALESCE(custname, ''), COALESCE(customer_phone, ''), COALESCE(custmobile, ''),
			       COALESCE(itemname, ''), COALESCE(items_summary, ''),
			       COALESCE(awb_no, ''), COALESCE(orderstatus, ''), COALESCE(fulfillment_status, '')
			FROM crm_orders.customer_orders
			WHERE COALESCE(orderno, '') ILIKE $1
			   OR COALESCE(order_number, '') ILIKE $1
			   OR COALESCE(custname, '') ILIKE $1
			   OR COALESCE(custmobile, '') ILIKE $1
			   OR COALESCE(customer_phone, '') ILIKE $1
			   OR COALESCE(itemname, '') ILIKE $1
			   OR COALESCE(items_summary, '') ILIKE $1
			   OR COALESCE(salesperson, '') ILIKE $1
			   OR COALESCE(courier_name, '') ILIKE $1
			   OR COALESCE(awb_no, '') ILIKE $1
			   OR CAST(COALESCE(external_order_id, 0) AS TEXT) ILIKE $1
			ORDER BY ordered_at DESC
			LIMIT 5
		`, like)
		if err != nil {
			return nil
		}
		defer rows.Close()
		for rows.Next() {
			var id, orderno, orderNum, custName, custPhone, custMob, itemName, itemsSum, awbNo, orderStatus, fulfillStatus string
			if rows.Scan(&id, &orderno, &orderNum, &custName, &custPhone, &custMob, &itemName, &itemsSum, &awbNo, &orderStatus, &fulfillStatus) == nil {
				dispNo := firstNonEmptyStr(orderno, orderNum)
				dispCust := firstNonEmptyStr(custName, custPhone, custMob)
				dispItems := firstNonEmptyStr(itemName, itemsSum)
				awbSub := ""
				if strings.TrimSpace(awbNo) != "" {
					awbSub = "AWB: " + strings.TrimSpace(awbNo)
				}
				href := "/dashboard/orders"
				if strings.TrimSpace(awbNo) != "" {
					href = "/dashboard/tracking"
				}
				orders = append(orders, GlobalSearchHit{
					ID:       id,
					Kind:     "order",
					Title:    dispNo + " (" + dispCust + ")",
					Subtitle: joinNonEmptyBullets(dispItems, awbSub),
					Href:     href,
					Badge:    firstNonEmptyStr(orderStatus, fulfillStatus, "Order"),
				})
			}
		}
		return nil
	})

	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT id, COALESCE(customer_name, ''), COALESCE(customer_phone, ''),
			       COALESCE(product_name, ''), COALESCE(status, 'New'), COALESCE(brand, '')
			FROM crm_orders.ecosystem_enquiries
			WHERE COALESCE(customer_name, '') ILIKE $1
			   OR COALESCE(customer_phone, '') ILIKE $1
			   OR COALESCE(product_name, '') ILIKE $1
			   OR COALESCE(message, '') ILIKE $1
			ORDER BY created_at DESC
			LIMIT 5
		`, like)
		if err != nil {
			return nil
		}
		defer rows.Close()
		for rows.Next() {
			var id, custName, custPhone, prodName, status, brand string
			if rows.Scan(&id, &custName, &custPhone, &prodName, &status, &brand) == nil {
				brandLabel := "Classic Concepts"
				if brand == "CLASSIC_EDGE_53" {
					brandLabel = "Classic Edge 53"
				}
				ecoHits = append(ecoHits, GlobalSearchHit{
					ID:       id,
					Kind:     "enquiry",
					Title:    firstNonEmptyStr(custName, custPhone, "Enquiry"),
					Subtitle: joinNonEmptyBullets(custPhone, prodName, brandLabel),
					Href:     "/dashboard/enquiries",
					Badge:    firstNonEmptyStr(status, "New"),
				})
			}
		}
		return nil
	})

	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT id, COALESCE(leadid, ''), COALESCE(name, ''), COALESCE(mobile, ''),
			       COALESCE(company, ''), COALESCE(category, ''), COALESCE(status, 'New')
			FROM crm_orders.justdial_leads
			WHERE COALESCE(name, '') ILIKE $1
			   OR COALESCE(mobile, '') ILIKE $1
			   OR COALESCE(phone, '') ILIKE $1
			   OR COALESCE(company, '') ILIKE $1
			   OR COALESCE(category, '') ILIKE $1
			   OR COALESCE(leadid, '') ILIKE $1
			ORDER BY received_at DESC
			LIMIT 5
		`, like)
		if err != nil {
			return nil
		}
		defer rows.Close()
		for rows.Next() {
			var id, leadID, name, mobile, company, category, status string
			if rows.Scan(&id, &leadID, &name, &mobile, &company, &category, &status) == nil {
				justdialHits = append(justdialHits, GlobalSearchHit{
					ID:       id,
					Kind:     "enquiry",
					Title:    firstNonEmptyStr(name, company, mobile, leadID, "Justdial Lead"),
					Subtitle: joinNonEmptyBullets(mobile, category, company),
					Href:     "/dashboard/justdial?lead=" + url.QueryEscape(id),
					Badge:    "Justdial \u2022 " + firstNonEmptyStr(status, "New"),
				})
			}
		}
		return nil
	})

	g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT id, COALESCE(title, ''), COALESCE(customer_name, ''), COALESCE(customer_phone, ''),
			       COALESCE(status, 'PENDING'), COALESCE(due_label, ''), COALESCE(conversation_id, '')
			FROM conversations.staff_tasks
			WHERE COALESCE(title, '') ILIKE $1
			   OR COALESCE(customer_name, '') ILIKE $1
			   OR COALESCE(customer_phone, '') ILIKE $1
			ORDER BY CASE status WHEN 'PENDING' THEN 0 ELSE 1 END, updated_at DESC
			LIMIT 5
		`, like)
		if err != nil {
			return nil
		}
		defer rows.Close()
		for rows.Next() {
			var id, title, custName, custPhone, status, dueLabel, convID string
			if rows.Scan(&id, &title, &custName, &custPhone, &status, &dueLabel, &convID) == nil {
				href := "/dashboard/tasks"
				if strings.TrimSpace(convID) != "" {
					href = "/dashboard/inbox?chat=" + url.QueryEscape(strings.TrimSpace(convID))
				}
				tasks = append(tasks, GlobalSearchHit{
					ID:       id,
					Kind:     "task",
					Title:    firstNonEmptyStr(title, "Task"),
					Subtitle: joinNonEmptyBullets(firstNonEmptyStr(custName, custPhone), dueLabel),
					Href:     href,
					Badge:    firstNonEmptyStr(status, "PENDING"),
				})
			}
		}
		return nil
	})

	_ = g.Wait()

	enquiries := append(justdialHits, ecoHits...)
	if len(enquiries) > 6 {
		enquiries = enquiries[:6]
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true,
		"results": map[string]any{
			"chats":     chats,
			"contacts":  contacts,
			"orders":    orders,
			"enquiries": enquiries,
			"tasks":     tasks,
		},
	})
}
