package handlers

import (
	"net/http"
	"net/url"
	"strings"

	"golang.org/x/sync/errgroup"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

type GlobalSearchHit struct {
	ID       string `json:"id"`
	Kind     string `json:"kind"`
	Title    string `json:"title"`
	Subtitle string `json:"subtitle"`
	Href     string `json:"href"`
	Badge    string `json:"badge,omitempty"`
}

func HandleSearchGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user, ok := requireActiveInternalUser(a, w, r)
	if !ok {
		return
	}

	rawQ := strings.TrimSpace(r.URL.Query().Get("q"))
	if len([]rune(rawQ)) < 2 || a.Pool == nil {
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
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

	canInbox := auth.HasPermission(user.Role, "inbox:view", user.Status)
	canContacts := auth.HasPermission(user.Role, "contacts:view", user.Status)
	canOrders := auth.HasPermission(user.Role, "crm:view_customer_360", user.Status)
	canEnquiries := auth.HasPermission(user.Role, "enquiries:view", user.Status)

	like := "%" + rawQ + "%"
	chats := make([]GlobalSearchHit, 0)
	contacts := make([]GlobalSearchHit, 0)
	orders := make([]GlobalSearchHit, 0)
	justdialHits := make([]GlobalSearchHit, 0)
	ecoHits := make([]GlobalSearchHit, 0)
	tasks := make([]GlobalSearchHit, 0)

	g, gCtx := errgroup.WithContext(r.Context())

	if canInbox {
		g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT id, COALESCE(customer_name, ''), COALESCE(customer_phone, ''),
			       COALESCE(last_message_preview, ''), COALESCE(status, 'OPEN')
			FROM conversations.conversations
			WHERE customer_name ILIKE $1
			   OR customer_phone ILIKE $1
			   OR last_message_preview ILIKE $1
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
	}

	if canContacts {
		g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT id, COALESCE(name, ''), COALESCE(phone, ''), COALESCE(company_name, ''), COALESCE(city, '')
			FROM contacts.contacts
			WHERE name ILIKE $1
			   OR phone ILIKE $1
			   OR company_name ILIKE $1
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
	}

	if canOrders {
		g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT id, COALESCE(orderno, ''), COALESCE(order_number, ''),
			       COALESCE(custname, ''), COALESCE(customer_phone, ''), COALESCE(custmobile, ''),
			       COALESCE(itemname, ''), COALESCE(items_summary, ''),
			       COALESCE(awb_no, ''), COALESCE(orderstatus, ''), COALESCE(fulfillment_status, '')
			FROM crm_orders.customer_orders
			WHERE orderno ILIKE $1
			   OR order_number ILIKE $1
			   OR custname ILIKE $1
			   OR custmobile ILIKE $1
			   OR customer_phone ILIKE $1
			   OR itemname ILIKE $1
			   OR items_summary ILIKE $1
			   OR salesperson ILIKE $1
			   OR courier_name ILIKE $1
			   OR awb_no ILIKE $1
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
	}

	if canEnquiries {
		g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT id, COALESCE(customer_name, ''), COALESCE(customer_phone, ''),
			       COALESCE(product_name, ''), COALESCE(status, 'New'), COALESCE(brand, '')
			FROM crm_orders.ecosystem_enquiries
			WHERE customer_name ILIKE $1
			   OR customer_phone ILIKE $1
			   OR product_name ILIKE $1
			   OR message ILIKE $1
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
	}

	if canEnquiries {
		g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT id, COALESCE(leadid, ''), COALESCE(name, ''), COALESCE(mobile, ''),
			       COALESCE(company, ''), COALESCE(category, ''), COALESCE(status, 'New')
			FROM crm_orders.justdial_leads
			WHERE name ILIKE $1
			   OR mobile ILIKE $1
			   OR phone ILIKE $1
			   OR company ILIKE $1
			   OR category ILIKE $1
			   OR leadid ILIKE $1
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
	}

	if canInbox {
		g.Go(func() error {
		rows, err := a.Pool.Query(gCtx, `
			SELECT id, COALESCE(title, ''), COALESCE(customer_name, ''), COALESCE(customer_phone, ''),
			       COALESCE(status, 'PENDING'), COALESCE(due_label, ''), COALESCE(conversation_id, '')
			FROM conversations.staff_tasks
			WHERE title ILIKE $1
			   OR customer_name ILIKE $1
			   OR customer_phone ILIKE $1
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
	}

	_ = g.Wait()

	enquiries := append(justdialHits, ecoHits...)
	if len(enquiries) > 6 {
		enquiries = enquiries[:6]
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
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
