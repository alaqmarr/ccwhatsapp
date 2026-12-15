package handlers

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"mime"
	"net"
	"net/http"
	"net/smtp"
	"regexp"
	"strconv"
	"strings"
	"time"

	"ccwhatsapp-web/internal/runtime"
)

type smtpResolvedConfig struct {
	Configured bool
	Source     string
	Host       string
	Port       int
	User       string
	Pass       string
	From       string
}

type smtpConfigSummaryDTO struct {
	Configured bool   `json:"configured"`
	Source     string `json:"source"`
	Host       string `json:"host"`
	Port       int    `json:"port"`
	UserMasked string `json:"userMasked"`
	From       string `json:"from"`
}

type emailDispatchLogDTO struct {
	ID             string  `json:"id"`
	DispatchType   string  `json:"dispatchType"`
	RecipientEmail string  `json:"recipientEmail"`
	RecipientName  string  `json:"recipientName"`
	Subject        string  `json:"subject"`
	ConversationID *string `json:"conversationId"`
	Status         string  `json:"status"`
	ErrorMessage   *string `json:"errorMessage"`
	CreatedAt      string  `json:"createdAt"`
}

func resolveDirectSmtpCredentialsPG(ctx context.Context, a *runtime.App) smtpResolvedConfig {
	// 1. Check setup_state ('smtp_config')
	if a != nil && a.Pool != nil {
		var rawJSON string
		err := a.Pool.QueryRow(ctx, `SELECT value_json FROM core_auth.setup_state WHERE key = 'smtp_config' LIMIT 1`).Scan(&rawJSON)
		if err == nil && strings.TrimSpace(rawJSON) != "" {
			var parsed struct {
				Host string `json:"host"`
				Port int    `json:"port"`
				User string `json:"user"`
				Pass string `json:"pass"`
				From string `json:"from"`
			}
			if json.Unmarshal([]byte(rawJSON), &parsed) == nil {
				h := strings.TrimSpace(parsed.Host)
				u := strings.TrimSpace(parsed.User)
				p := strings.TrimSpace(parsed.Pass)
				if h != "" && u != "" && p != "" {
					port := parsed.Port
					if port <= 0 {
						port = 587
					}
					from := strings.TrimSpace(parsed.From)
					if from == "" {
						from = fmt.Sprintf(`"Classic Concepts WhatsApp Desk" <%s>`, u)
					}
					return smtpResolvedConfig{
						Configured: true,
						Source:     "whatsapp_db",
						Host:       h,
						Port:       port,
						User:       u,
						Pass:       p,
						From:       from,
					}
				}
			}
		}
	}

	// 2. Check environment config
	if a != nil && a.Cfg != nil {
		h := strings.TrimSpace(a.Cfg.SmtpHost)
		u := strings.TrimSpace(a.Cfg.SmtpUser)
		p := strings.TrimSpace(a.Cfg.SmtpPass)
		if h != "" && u != "" && p != "" {
			port := a.Cfg.SmtpPort
			if port <= 0 {
				port = 587
			}
			from := strings.TrimSpace(a.Cfg.SmtpFrom)
			if from == "" {
				from = fmt.Sprintf(`"Classic Concepts WhatsApp Desk" <%s>`, u)
			}
			return smtpResolvedConfig{
				Configured: true,
				Source:     "whatsapp_env",
				Host:       h,
				Port:       port,
				User:       u,
				Pass:       p,
				From:       from,
			}
		}
	}

	return smtpResolvedConfig{
		Configured: false,
		Source:     "none",
		Port:       587,
	}
}

func maskEmailAddressGo(u string) string {
	at := strings.IndexByte(u, '@')
	if len(u) > 5 && at >= 3 {
		return u[:3] + "***" + u[at:]
	}
	return u
}

func getSmtpConfigSummaryPG(ctx context.Context, a *runtime.App) smtpConfigSummaryDTO {
	direct := resolveDirectSmtpCredentialsPG(ctx, a)
	if direct.Configured {
		return smtpConfigSummaryDTO{
			Configured: true,
			Source:     direct.Source,
			Host:       direct.Host,
			Port:       direct.Port,
			UserMasked: maskEmailAddressGo(direct.User),
			From:       direct.From,
		}
	}

	if a != nil && a.Cfg != nil {
		candidates := []struct {
			url   string
			label string
		}{
			{url: a.Cfg.ClassicConceptsInternalURL, label: "bridge_3003"},
			{url: a.Cfg.ClassicEdgeInternalURL, label: "bridge_3002"},
		}
		client := sharedHTTPClient(1800 * time.Millisecond)
		for _, c := range candidates {
			if strings.TrimSpace(c.url) == "" {
				continue
			}
			req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(c.url, "/")+"/api/internal/bridge?action=health", nil)
			if err != nil {
				continue
			}
			req.Header.Set("x-cc-bridge-key", a.Cfg.EcosystemBridgeKey)
			resp, err := client.Do(req)
			if err != nil {
				continue
			}
			var body struct {
				SmtpConfigured bool `json:"smtpConfigured"`
			}
			_ = json.NewDecoder(resp.Body).Decode(&body)
			_ = resp.Body.Close()
			if resp.StatusCode >= 200 && resp.StatusCode < 300 && body.SmtpConfigured {
				return smtpConfigSummaryDTO{
					Configured: true,
					Source:     c.label,
					Host:       c.url + " (Shared Ecosystem SMTP Relay)",
					Port:       587,
					UserMasked: "Connected via Website SMTP",
					From:       "Classic Concepts Ecosystem Mailer",
				}
			}
		}
	}

	return smtpConfigSummaryDTO{
		Configured: false,
		Source:     "none",
		Port:       587,
	}
}

func saveSmtpConfigPG(ctx context.Context, a *runtime.App, host string, port int, user string, pass string, from string) error {
	if a == nil || a.Pool == nil {
		return errors.New("database pool unavailable")
	}
	var prevPass string
	var prevJSON string
	if err := a.Pool.QueryRow(ctx, `SELECT value_json FROM core_auth.setup_state WHERE key = 'smtp_config' LIMIT 1`).Scan(&prevJSON); err == nil {
		var parsed struct {
			Pass string `json:"pass"`
		}
		if json.Unmarshal([]byte(prevJSON), &parsed) == nil {
			prevPass = parsed.Pass
		}
	}
	finalPass := strings.TrimSpace(pass)
	if finalPass == "" {
		finalPass = prevPass
	}
	if port <= 0 {
		port = 587
	}
	payloadBytes, _ := json.Marshal(map[string]any{
		"host": strings.TrimSpace(host),
		"port": port,
		"user": strings.TrimSpace(user),
		"pass": finalPass,
		"from": strings.TrimSpace(from),
	})
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)
	_, err := a.Pool.Exec(ctx, `
		INSERT INTO core_auth.setup_state (key, value_json, updated_at)
		VALUES ('smtp_config', $1, $2)
		ON CONFLICT (key) DO UPDATE SET
			value_json = EXCLUDED.value_json,
			updated_at = EXCLUDED.updated_at
	`, string(payloadBytes), nowISO)
	return err
}

func extractHeaderAddress(fromHdr string, fallback string) string {
	lt := strings.LastIndexByte(fromHdr, '<')
	gt := strings.LastIndexByte(fromHdr, '>')
	if lt >= 0 && gt > lt {
		addr := strings.TrimSpace(fromHdr[lt+1 : gt])
		if strings.Contains(addr, "@") {
			return addr
		}
	}
	trimmed := strings.TrimSpace(fromHdr)
	if strings.Contains(trimmed, "@") && !strings.ContainsAny(trimmed, " <>") {
		return trimmed
	}
	return strings.TrimSpace(fallback)
}

func sanitizeMIMEHeaderValue(s string) string {
	s = strings.ReplaceAll(s, "\r", "")
	s = strings.ReplaceAll(s, "\n", " ")
	return strings.TrimSpace(s)
}

func buildMimeMessage(fromHdr, toAddr, replyTo, subject, textBody, htmlBody string) []byte {
	var buf bytes.Buffer
	encodedSubj := mime.QEncoding.Encode("UTF-8", sanitizeMIMEHeaderValue(subject))
	buf.WriteString("From: " + sanitizeMIMEHeaderValue(fromHdr) + "\r\n")
	buf.WriteString("To: " + sanitizeMIMEHeaderValue(toAddr) + "\r\n")
	if cleanReply := sanitizeMIMEHeaderValue(replyTo); cleanReply != "" {
		buf.WriteString("Reply-To: " + cleanReply + "\r\n")
	}
	buf.WriteString("Subject: " + encodedSubj + "\r\n")
	buf.WriteString("MIME-Version: 1.0\r\n")
	if strings.TrimSpace(htmlBody) != "" {
		rb := make([]byte, 8)
		_, _ = rand.Read(rb)
		boundary := "ccwa_" + hex.EncodeToString(rb)
		buf.WriteString(fmt.Sprintf("Content-Type: multipart/alternative; boundary=%q\r\n\r\n", boundary))
		buf.WriteString("--" + boundary + "\r\n")
		buf.WriteString("Content-Type: text/plain; charset=UTF-8\r\n\r\n")
		buf.WriteString(textBody + "\r\n")
		buf.WriteString("--" + boundary + "\r\n")
		buf.WriteString("Content-Type: text/html; charset=UTF-8\r\n\r\n")
		buf.WriteString(htmlBody + "\r\n")
		buf.WriteString("--" + boundary + "--\r\n")
	} else {
		buf.WriteString("Content-Type: text/plain; charset=UTF-8\r\n\r\n")
		buf.WriteString(textBody + "\r\n")
	}
	return buf.Bytes()
}

func sendDirectSmtpGo(cfg smtpResolvedConfig, toAddr, replyTo, subject, textBody, htmlBody string) error {
	addr := net.JoinHostPort(cfg.Host, strconv.Itoa(cfg.Port))
	fromAddr := extractHeaderAddress(cfg.From, cfg.User)
	msgBytes := buildMimeMessage(cfg.From, toAddr, replyTo, subject, textBody, htmlBody)

	var client *smtp.Client
	var err error
	tlsCfg := &tls.Config{ServerName: cfg.Host, MinVersion: tls.VersionTLS12}

	if cfg.Port == 465 {
		dialer := &net.Dialer{Timeout: 8 * time.Second}
		conn, dialErr := tls.DialWithDialer(dialer, "tcp", addr, tlsCfg)
		if dialErr != nil {
			return dialErr
		}
		client, err = smtp.NewClient(conn, cfg.Host)
		if err != nil {
			_ = conn.Close()
			return err
		}
	} else {
		conn, dialErr := net.DialTimeout("tcp", addr, 8*time.Second)
		if dialErr != nil {
			return dialErr
		}
		client, err = smtp.NewClient(conn, cfg.Host)
		if err != nil {
			_ = conn.Close()
			return err
		}
		if ok, _ := client.Extension("STARTTLS"); ok {
			if tlsErr := client.StartTLS(tlsCfg); tlsErr != nil {
				_ = client.Close()
				return tlsErr
			}
		}
	}
	defer client.Close()

	if cfg.User != "" && cfg.Pass != "" {
		auth := smtp.PlainAuth("", cfg.User, cfg.Pass, cfg.Host)
		if authErr := client.Auth(auth); authErr != nil {
			return authErr
		}
	}
	if err := client.Mail(fromAddr); err != nil {
		return err
	}
	if err := client.Rcpt(toAddr); err != nil {
		return err
	}
	wc, err := client.Data()
	if err != nil {
		return err
	}
	if _, err := wc.Write(msgBytes); err != nil {
		_ = wc.Close()
		return err
	}
	if err := wc.Close(); err != nil {
		return err
	}
	return client.Quit()
}

func relayEmailViaBridgesGo(ctx context.Context, a *runtime.App, to, subject, text, htmlBody, replyTo string) (bool, string, string) {
	if a == nil || a.Cfg == nil {
		return false, "none", "No active SMTP relay found on :3003 or :3002."
	}
	targets := []struct {
		url string
		via string
	}{
		{url: a.Cfg.ClassicConceptsInternalURL, via: "bridge_3003"},
		{url: a.Cfg.ClassicEdgeInternalURL, via: "bridge_3002"},
	}
	payloadMap := map[string]any{
		"action":  "send_smtp_mail",
		"to":      to,
		"subject": subject,
		"text":    text,
	}
	if htmlBody != "" {
		payloadMap["html"] = htmlBody
	}
	if replyTo != "" {
		payloadMap["replyTo"] = replyTo
	}
	rawPayload, _ := json.Marshal(payloadMap)
	httpClient := sharedHTTPClient(4 * time.Second)

	for _, t := range targets {
		if strings.TrimSpace(t.url) == "" {
			continue
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(t.url, "/")+"/api/internal/bridge", bytes.NewReader(rawPayload))
		if err != nil {
			continue
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("x-cc-bridge-key", a.Cfg.EcosystemBridgeKey)
		resp, err := httpClient.Do(req)
		if err != nil {
			continue
		}
		var out struct {
			Ok bool `json:"ok"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&out)
		_ = resp.Body.Close()
		if resp.StatusCode >= 200 && resp.StatusCode < 300 && out.Ok {
			return true, t.via, ""
		}
	}
	return false, "none", "No active SMTP relay found on :3003 or :3002."
}

type systemEmailInput struct {
	To             string
	RecipientName  string
	Subject        string
	Text           string
	HTML           string
	ReplyTo        string
	DispatchType   string
	ConversationID string
}

type systemEmailResult struct {
	Ok    bool
	Via   string
	Error string
}

func dispatchSystemEmailPG(ctx context.Context, a *runtime.App, in systemEmailInput) systemEmailResult {
	cleanTo := strings.TrimSpace(in.To)
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)

	logAttempt := func(status, via, errText string) {
		if a == nil || a.Pool == nil {
			return
		}
		toCol := cleanTo
		if toCol == "" {
			toCol = "unknown"
		}
		subjCol := fmt.Sprintf("%s [%s]", in.Subject, via)
		if len(subjCol) > 200 {
			subjCol = subjCol[:200]
		}
		var convArg *string
		if strings.TrimSpace(in.ConversationID) != "" {
			c := strings.TrimSpace(in.ConversationID)
			convArg = &c
		}
		var errArg *string
		if strings.TrimSpace(errText) != "" {
			e := strings.TrimSpace(errText)
			errArg = &e
		}
		dType := firstNonEmptyStr(in.DispatchType, "STAFF_ASSIGNMENT")
		_, _ = a.Pool.Exec(ctx, `
			INSERT INTO core_auth.email_dispatch_logs (
				id, recipient_email, recipient_name, dispatch_type, conversation_id,
				subject, status, transport_source, error_message, created_at
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
		`, randomHexID("emlog_", 5), toCol, strings.TrimSpace(in.RecipientName), dType, convArg, subjCol, status, via, errArg, nowISO)
	}

	if cleanTo == "" || !strings.Contains(cleanTo, "@") {
		logAttempt("FAILED", "validation", "Missing valid recipient email.")
		return systemEmailResult{Ok: false, Via: "none", Error: "Missing valid recipient email."}
	}

	direct := resolveDirectSmtpCredentialsPG(ctx, a)
	if direct.Configured {
		if err := sendDirectSmtpGo(direct, cleanTo, in.ReplyTo, in.Subject, in.Text, in.HTML); err == nil {
			logAttempt("SENT", direct.Source, "")
			return systemEmailResult{Ok: true, Via: direct.Source}
		} else {
			directErr := err.Error()
			if ok, via, _ := relayEmailViaBridgesGo(ctx, a, cleanTo, in.Subject, in.Text, in.HTML, in.ReplyTo); ok {
				logAttempt("SENT", via, "")
				return systemEmailResult{Ok: true, Via: via}
			}
			logAttempt("FAILED", direct.Source, directErr)
			return systemEmailResult{Ok: false, Via: direct.Source, Error: directErr}
		}
	}

	if ok, via, bErr := relayEmailViaBridgesGo(ctx, a, cleanTo, in.Subject, in.Text, in.HTML, in.ReplyTo); ok {
		logAttempt("SENT", via, "")
		return systemEmailResult{Ok: true, Via: via}
	} else {
		errMsg := firstNonEmptyStr(bErr, "SMTP credentials not configured yet.")
		logAttempt("QUEUED_NO_SMTP", "none", errMsg)
		return systemEmailResult{
			Ok:  false,
			Via: "none",
			Error: firstNonEmptyStr(
				bErr,
				"SMTP is not configured yet. Add SMTP credentials in Teams -> Email Notifications or .env.production.",
			),
		}
	}
}

func listRecentEmailDispatchLogsPG(ctx context.Context, a *runtime.App, limit int) []emailDispatchLogDTO {
	if a == nil || a.Pool == nil {
		return []emailDispatchLogDTO{}
	}
	if limit < 1 {
		limit = 1
	}
	if limit > 100 {
		limit = 100
	}
	rows, err := a.Pool.Query(ctx, `
		SELECT id, COALESCE(dispatch_type, ''), COALESCE(recipient_email, ''),
		       COALESCE(recipient_name, ''), COALESCE(subject, ''), conversation_id,
		       COALESCE(status, ''), error_message, COALESCE(created_at, '')
		FROM core_auth.email_dispatch_logs
		ORDER BY created_at DESC
		LIMIT $1
	`, limit)
	if err != nil {
		return []emailDispatchLogDTO{}
	}
	defer rows.Close()

	out := make([]emailDispatchLogDTO, 0)
	for rows.Next() {
		var row emailDispatchLogDTO
		if rows.Scan(
			&row.ID, &row.DispatchType, &row.RecipientEmail, &row.RecipientName,
			&row.Subject, &row.ConversationID, &row.Status, &row.ErrorMessage, &row.CreatedAt,
		) == nil {
			out = append(out, row)
		}
	}
	return out
}

func cleanMetaTemplateParamGo(raw string, maxLen int) string {
	s := strings.NewReplacer("\r", " ", "\n", " ", "\t", " ").Replace(raw)
	fields := strings.Fields(s)
	cleaned := strings.Join(fields, " ")
	if maxLen > 0 && len([]rune(cleaned)) > maxLen {
		cleaned = string([]rune(cleaned)[:maxLen])
	}
	cleaned = strings.TrimSpace(cleaned)
	if cleaned == "" {
		return "-"
	}
	return cleaned
}

var (
	quoteTriggerRe = regexp.MustCompile(`(?i)\b(quote|quotation|price|pricing|cost|rate|rates|estimate|bulk|qty|quantity|proforma|rfq|requirements?|how\s+much|give\s+me\s+(?:the\s+)?best)\b`)
	qtyUnitRe      = regexp.MustCompile(`(?i)\b(\d{1,5}\s*(?:nos|pcs|pieces|units|podiums?|machines?|chairs?|tables?|sheets?|awards?|trophies?|boxes?|sets?))\b`)
	qtyExplicitRe  = regexp.MustCompile(`(?i)\b(?:qty|quantity)\s*[:=-]?\s*(\d{1,5}(?:\s*(?:nos|pcs|pieces|units|sets?))?)\b`)
	skuExtractRe   = regexp.MustCompile(`(?i)\b(CCP\d{2,4}[A-Z]?|YN-[A-Z0-9-]+|JW-?\d+[A-Z]?|ZD-?\d+)\b`)
)

func extractQuoteRequestDetailsGo(text, smartCategory, productName, explicitQty string) (bool, string, string) {
	raw := strings.TrimSpace(text)
	explicitProd := strings.TrimSpace(productName)
	isQuote := explicitProd != "" || quoteTriggerRe.MatchString(raw) || qtyUnitRe.MatchString(raw)

	qty := strings.TrimSpace(explicitQty)
	if qty == "" {
		if m := qtyExplicitRe.FindStringSubmatch(raw); len(m) > 1 {
			qty = strings.TrimSpace(m[1])
		} else if m := qtyUnitRe.FindStringSubmatch(raw); len(m) > 1 {
			qty = strings.TrimSpace(m[1])
		} else {
			qty = "As requested"
		}
	}

	prod := explicitProd
	if prod == "" {
		if m := skuExtractRe.FindStringSubmatch(raw); len(m) > 1 {
			prod = strings.ToUpper(m[1])
		} else if smartCategory != "" && smartCategory != "General Enquiry" {
			prod = smartCategory
		} else if raw != "" {
			if len(raw) > 80 {
				prod = raw[:80]
			} else {
				prod = raw
			}
		} else {
			prod = "Acrylic / Machine Requirement"
		}
	}
	return isQuote, prod, qty
}

type staffAssignmentAlertInput struct {
	StaffID        string
	StaffEmail     string
	StaffWhatsApp  string
	StaffName      string
	CustomerName   string
	CustomerPhone  string
	SmartCategory  string
	Priority       string
	EscalationTier string
	TeamName       string
	Reason         string
	LatestMessage  string
	QuoteProduct   string
	QuoteQuantity  string
	SendWhatsApp   *bool
	ConversationID string
	IsEscalation   bool
}

func sendStaffAssignmentAlertPG(ctx context.Context, a *runtime.App, in staffAssignmentAlertInput) {
	if a == nil || a.Pool == nil {
		return
	}
	targetEmail := strings.TrimSpace(in.StaffEmail)
	targetWA := strings.TrimSpace(in.StaffWhatsApp)
	alertsDisabled := false

	if in.StaffID != "" && in.StaffID != "ACRIO" {
		var uEmail, uWA, uStatus string
		err := a.Pool.QueryRow(ctx, `
			SELECT COALESCE(email, ''), COALESCE(whatsapp_number, ''), COALESCE(status, '')
			FROM core_auth.users WHERE id = $1 LIMIT 1
		`, in.StaffID).Scan(&uEmail, &uWA, &uStatus)
		if err != nil || uStatus != "ACTIVE" {
			return
		}
		if targetEmail == "" {
			targetEmail = strings.TrimSpace(uEmail)
		}
		if targetWA == "" {
			targetWA = strings.TrimSpace(uWA)
		}
		var enabledInt int64 = 1
		if a.Pool.QueryRow(ctx, `SELECT COALESCE(email_alerts_enabled, 1) FROM conversations.team_members WHERE staff_id = $1 LIMIT 1`, in.StaffID).Scan(&enabledInt) == nil {
			if enabledInt == 0 {
				alertsDisabled = true
			}
		}
	}

	wantWA := in.SendWhatsApp == nil || *in.SendWhatsApp
	if wantWA && targetWA != "" && !alertsDisabled {
		isQuote, prod, qty := extractQuoteRequestDetailsGo(
			strings.TrimSpace(in.LatestMessage+" "+in.Reason),
			in.SmartCategory,
			in.QuoteProduct,
			in.QuoteQuantity,
		)
		if isQuote {
			staffVar := cleanMetaTemplateParamGo(in.StaffName, 80)
			custDisplay := in.CustomerName
			if in.CustomerPhone != "" {
				custDisplay = fmt.Sprintf("%s (%s)", firstNonEmptyStr(in.CustomerName, in.CustomerPhone), in.CustomerPhone)
			}
			custVar := cleanMetaTemplateParamGo(custDisplay, 120)
			prodVar := cleanMetaTemplateParamGo(prod, 140)
			qtyVar := cleanMetaTemplateParamGo(qty, 80)
			_ = sendWhatsAppCloudTemplatePG(ctx, a, sendWhatsAppTemplateInput{
				ToPhone:               targetWA,
				BodyText:              fmt.Sprintf("New Quote Request Received\n\nHello %s,\n\nA new *quote request* just came in from %s.\n\n* Product: %s\n* Quantity: %s", staffVar, custVar, prodVar, qtyVar),
				TemplateName:          "cc_quote_request_alert",
				LanguageCode:          "en",
				RecordBillingCategory: "UTILITY",
				RecordSenderName:      "ACRIO • Quote Alert",
				RecordMetadata: map[string]any{
					"alertType":          "QUOTE_REQUEST",
					"alertCustomerPhone": in.CustomerPhone,
					"alertCustomerName":  in.CustomerName,
					"alertProductName":   prod,
				},
				TemplateComponents: []map[string]any{
					{
						"type": "body",
						"parameters": []map[string]any{
							{"type": "text", "text": staffVar},
							{"type": "text", "text": custVar},
							{"type": "text", "text": prodVar},
							{"type": "text", "text": qtyVar},
						},
					},
				},
			})
		} else {
			staffVar := cleanMetaTemplateParamGo(in.StaffName, 80)
			clientVar := cleanMetaTemplateParamGo(firstNonEmptyStr(in.CustomerName, in.CustomerPhone), 100)
			phoneVar := cleanMetaTemplateParamGo(firstNonEmptyStr(in.CustomerPhone, "Not provided"), 100)
			bodyParams := []map[string]any{
				{"type": "text", "text": staffVar},
				{"type": "text", "text": clientVar},
				{"type": "text", "text": phoneVar},
			}
			res := sendWhatsAppCloudTemplatePG(ctx, a, sendWhatsAppTemplateInput{
				ToPhone:               targetWA,
				BodyText:              fmt.Sprintf("Ticket Assignment Update\n\nHello %s,\n\nA customer ticket has been assigned to your queue on Classic Concepts.\n\n*Customer Name:* %s\n*Customer Phone:* %s", staffVar, clientVar, phoneVar),
				TemplateName:          "cc_staff_assignment_notice",
				LanguageCode:          "en",
				RecordBillingCategory: "UTILITY",
				RecordSenderName:      "ACRIO • Assignment Alert",
				RecordMetadata: map[string]any{
					"alertType":          "STAFF_ASSIGNMENT",
					"alertCustomerPhone": in.CustomerPhone,
					"alertCustomerName":  in.CustomerName,
				},
				TemplateComponents: []map[string]any{
					{"type": "body", "parameters": bodyParams},
				},
			})
			if !res.Ok && (res.MetaErrorCode == 132001 || strings.Contains(strings.ToLower(res.Error), "132001") || strings.Contains(strings.ToLower(res.Error), "not approved")) {
				_ = sendWhatsAppCloudTemplatePG(ctx, a, sendWhatsAppTemplateInput{
					ToPhone:               targetWA,
					BodyText:              fmt.Sprintf("New Client Assigned to You\n\nHello %s,\n\nA new client has been assigned to you in Classic Concepts.\n\n*Client Name:* %s\n*Client Phone:* %s", staffVar, clientVar, phoneVar),
					TemplateName:          "cc_staff_client_assignment",
					LanguageCode:          "en",
					RecordBillingCategory: "MARKETING",
					RecordSenderName:      "ACRIO • Assignment Alert",
					RecordMetadata: map[string]any{
						"alertType":          "STAFF_ASSIGNMENT",
						"alertCustomerPhone": in.CustomerPhone,
						"alertCustomerName":  in.CustomerName,
					},
					TemplateComponents: []map[string]any{
						{"type": "body", "parameters": bodyParams},
					},
				})
			}
		}
	}

	if alertsDisabled || targetEmail == "" {
		return
	}

	origin := "https://chat.ccapl.cc"
	if a.Cfg != nil && a.Cfg.WebAppOrigin != "" {
		origin = a.Cfg.WebAppOrigin
	}
	openURL := origin + "/dashboard/inbox"
	if in.ConversationID != "" {
		openURL += "?chat=" + in.ConversationID
	}
	tier := firstNonEmptyStr(in.EscalationTier, "P0")
	team := firstNonEmptyStr(in.TeamName, "Sales Team")
	prio := firstNonEmptyStr(in.Priority, "NORMAL")
	cat := firstNonEmptyStr(in.SmartCategory, "General Enquiry")

	badge := fmt.Sprintf("[%s CHAT ASSIGNED]", prio)
	if in.IsEscalation {
		badge = fmt.Sprintf("[ESCALATED %s]", tier)
	}
	subject := fmt.Sprintf("%s %s (%s) - Classic Concepts WhatsApp", badge, in.CustomerName, in.CustomerPhone)
	preview := firstNonEmptyStr(in.LatestMessage, "Customer waiting for your reply.")
	if len([]rune(preview)) > 420 {
		preview = string([]rune(preview)[:420])
	}

	leadLine := fmt.Sprintf("A WhatsApp customer chat has been assigned to you (%s - %s).", team, tier)
	if in.IsEscalation {
		leadLine = fmt.Sprintf("A WhatsApp customer chat has been escalated to you (%s in %s).", tier, team)
	}
	noteLine := ""
	if strings.TrimSpace(in.Reason) != "" {
		noteLine = "Assignment Note: " + strings.TrimSpace(in.Reason) + "\n"
	}
	textBody := fmt.Sprintf("Hello %s,\n\n%s\n\nCustomer: %s (%s)\nCategory: %s | Priority: %s\n%s\nLatest Customer Message:\n\"%s\"\n\nOpen Chat Directly:\n%s",
		in.StaffName, leadLine, in.CustomerName, in.CustomerPhone, cat, prio, noteLine, preview, openURL)

	hdrBg := "#075e54"
	hdrLabel := fmt.Sprintf("WhatsApp Chat Assigned (%s)", html.EscapeString(team))
	if in.IsEscalation {
		hdrBg = "#b45309"
		hdrLabel = fmt.Sprintf("Wait-Time Escalation (%s)", html.EscapeString(tier))
	}
	reasonHTML := html.EscapeString(firstNonEmptyStr(in.Reason, "This customer conversation is now assigned to you and waiting for a response."))
	htmlBody := fmt.Sprintf(`<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden; background: #ffffff;"><div style="background: %s; color: #ffffff; padding: 16px 20px;"><div style="font-size: 11px; text-transform: uppercase; letter-spacing: 0.08em; opacity: 0.9;">%s</div><div style="font-size: 18px; font-weight: 700; margin-top: 4px;">%s <span style="font-weight: 400; font-size: 14px;">(%s)</span></div></div><div style="padding: 20px; color: #1e293b; font-size: 14px; line-height: 1.55;"><p style="margin: 0 0 12px;">Hello <strong>%s</strong>,</p><p style="margin: 0 0 14px;">%s</p><div style="background: #f8fafc; border-left: 4px solid #10b981; padding: 12px 14px; border-radius: 6px; margin-bottom: 16px;"><div style="font-size: 11px; color: #64748b; font-weight: 600; margin-bottom: 4px;">%s * Priority: %s</div><div style="white-space: pre-wrap; color: #0f172a;">%s</div></div><a href="%s" style="display: inline-block; background: #10b981; color: #ffffff; font-weight: 600; text-decoration: none; padding: 11px 20px; border-radius: 8px;">Open Chat in WhatsApp Inbox</a></div></div>`,
		hdrBg, hdrLabel, html.EscapeString(in.CustomerName), html.EscapeString(in.CustomerPhone),
		html.EscapeString(in.StaffName), reasonHTML, html.EscapeString(cat), html.EscapeString(prio),
		html.EscapeString(preview), html.EscapeString(openURL))

	dType := "STAFF_ASSIGNMENT"
	if in.IsEscalation {
		dType = "STAFF_ESCALATION"
	}
	_ = dispatchSystemEmailPG(ctx, a, systemEmailInput{
		To:             targetEmail,
		RecipientName:  in.StaffName,
		Subject:        subject,
		Text:           textBody,
		HTML:           htmlBody,
		DispatchType:   dType,
		ConversationID: in.ConversationID,
	})
}

func sendStaffVerificationEmailPG(ctx context.Context, a *runtime.App, email, staffName, otpCode string) (bool, string) {
	res := dispatchSystemEmailPG(ctx, a, systemEmailInput{
		To:            email,
		RecipientName: staffName,
		Subject:       fmt.Sprintf("%s is your Classic Concepts Staff Verification Code", otpCode),
		Text:          fmt.Sprintf("Hello %s,\n\nYour 6-digit email verification code for Classic Concepts WhatsApp Staff Hub is: %s\n\nThis code is valid for 15 minutes. Once verified, your account will be sent to a Superadmin/Dev for final activation.\n", staffName, otpCode),
		DispatchType:  "STAFF_OTP",
	})
	if res.Ok {
		return true, ""
	}
	return false, otpCode
}

func sendEmailChangeOtpEmailPG(ctx context.Context, a *runtime.App, toEmail, staffName, otpCode, which, oldEmail, newEmail string) bool {
	intro := fmt.Sprintf("This address (%s) was entered as the new login email for the Classic Concepts WhatsApp Hub account of %s.", newEmail, staffName)
	whichLabel := "new email"
	if which == "OLD" {
		intro = fmt.Sprintf("Someone (hopefully you) asked to change the login email on your Classic Concepts WhatsApp Hub account from %s to %s.", oldEmail, newEmail)
		whichLabel = "current email"
	}
	res := dispatchSystemEmailPG(ctx, a, systemEmailInput{
		To:            toEmail,
		RecipientName: staffName,
		Subject:       fmt.Sprintf("%s is your email change code (%s)", otpCode, whichLabel),
		Text:          fmt.Sprintf("Hello %s,\n\n%s\n\nYour 6-digit code is: %s\n\nIt is valid for 10 minutes. You need the codes from BOTH the old and the new email to finish. If you did not ask for this, ignore this email and your login email stays the same.\n", staffName, intro, otpCode),
		DispatchType:  "EMAIL_CHANGE_OTP",
	})
	return res.Ok
}

func sendEmailChangedNoticeEmailPG(ctx context.Context, a *runtime.App, toEmail, staffName, oldEmail, newEmail string) {
	_ = dispatchSystemEmailPG(ctx, a, systemEmailInput{
		To:            toEmail,
		RecipientName: staffName,
		Subject:       "Your Classic Concepts login email was changed",
		Text:          fmt.Sprintf("Hello %s,\n\nThe login email on your Classic Concepts WhatsApp Hub account was changed from %s to %s.\n\nIf this was not you, contact a Superadmin right away.\n", staffName, oldEmail, newEmail),
		DispatchType:  "EMAIL_CHANGED_NOTICE",
	})
}
