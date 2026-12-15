package handlers

import (
	"regexp"
	"strings"
	"time"
)

type csvColumnMap struct {
	IdxPhone          int
	IdxAltPhone       int
	IdxName           int
	IdxCompany        int
	IdxDesignation    int
	IdxEmail          int
	IdxCity           int
	IdxState          int
	IdxGst            int
	IdxOrgType        int
	IdxStage          int
	IdxTags           int
	IdxPreferredStaff int
	IdxSource         int
	IdxRequirement    int
	IdxQuantity       int
	IdxDate           int
	IdxNotes          int
	IdxOptIn          int
}

type parsedContactRecord struct {
	Phone               string
	AlternatePhones     []string
	Name                string
	CompanyName         string
	Designation         string
	Email               string
	City                string
	State               string
	GstNumber           string
	OrganizationType    string
	Stage               string
	AcrioSegment        string
	PreferredStaffQuery string
	Tags                []string
	NotesLines          []string
	OptInMarketing      *bool
	LastContactedAt     string
}

type contactsImportParseResult struct {
	Rows                   []parsedContactRecord
	MultiNumberRowCount    int
	SkippedRowCount        int
	HeaderSectionsDetected int
}

var (
	reMultiSpaces           = regexp.MustCompile(` {2,}`)
	reCsvTrimStart          = regexp.MustCompile(`^["',;:\s]+`)
	reCsvTrimEnd            = regexp.MustCompile(`["',;\s]+$`)
	reNoteTrimQuotes        = regexp.MustCompile(`^["']+|["']+$`)
	reNonAlnumLower         = regexp.MustCompile(`[^a-z0-9]`)
	reEmailMatch            = regexp.MustCompile(`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`)
	reEmailParens           = regexp.MustCompile(`\(\s*[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\s*\)`)
	reCollapse91Space       = regexp.MustCompile(`(\+91|91)\s+([6-9]\d{4})\s+(\d{5})\b`)
	reCollapseFiveFiveSpace = regexp.MustCompile(`\b([6-9]\d{4})\s+(\d{5})\b`)
	reCollapsePlusSpace     = regexp.MustCompile(`(\+\d{1,3})\s+`)
	rePhoneCandidate        = regexp.MustCompile(`\+?[\d][\d-]{8,16}\d`)
	reNotePhone             = regexp.MustCompile(`(?i)(?:whatsapp|whatup|wa|alt(?:ernate)?|mob(?:ile)?|phone|num(?:ber)?|call)\s*(?:no\.?|number|:|-|is)?\s*(\+?91[\s-]?)?([6-9]\d{4}[\s-]?\d{5}|[6-9]\d{9})\b`)
	reNameCompanyParen      = regexp.MustCompile(`^(.+?)\s*\(\s*([^()]{3,60})\s*\)$`)
	reOldCust               = regexp.MustCompile(`(?i)^old cust$`)
	reIgnoreParenWord       = regexp.MustCompile(`(?i)^(abdul|ram|sharma|sir|madam)$`)
	reYyyyMmDd              = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	reStageOrderClosed      = regexp.MustCompile(`(?i)(order\s*closed|closed\s*won|won|paid|booked|customer)`)
	reStageRepeat           = regexp.MustCompile(`(?i)repeat`)
	reStageVip              = regexp.MustCompile(`(?i)vip`)
	reStageQuoted           = regexp.MustCompile(`(?i)quot`)
	reStageFollowup         = regexp.MustCompile(`(?i)(follow\s*up|later|call\s*back|qualified|interested)`)
	reStageInactive         = regexp.MustCompile(`(?i)(inactive|dead|lost|drop|not\s*interested)`)
)

func stripInvisibleCharsGo(raw string) string {
	return strings.Map(func(r rune) rune {
		if (r >= 0x200B && r <= 0x200F) ||
			(r >= 0x202A && r <= 0x202E) ||
			(r >= 0x2066 && r <= 0x2069) ||
			r == 0xFEFF ||
			r == 0xFFFD ||
			(r >= 0x00 && r <= 0x08) ||
			r == 0x0B ||
			r == 0x0C ||
			(r >= 0x0E && r <= 0x1F) ||
			r == 0x7F {
			return -1
		}
		return r
	}, raw)
}

func sanitizeCsvTextGo(raw string, maxLen int) string {
	if maxLen <= 0 {
		maxLen = 220
	}
	cleaned := stripInvisibleCharsGo(raw)
	cleaned = strings.ReplaceAll(cleaned, "\r\n", " ")
	cleaned = strings.ReplaceAll(cleaned, "\n", " ")
	cleaned = strings.ReplaceAll(cleaned, "\r", " ")
	cleaned = strings.ReplaceAll(cleaned, "\t", " ")
	cleaned = reMultiSpaces.ReplaceAllString(cleaned, " ")
	cleaned = strings.TrimSpace(cleaned)

	cleaned = reCsvTrimStart.ReplaceAllString(cleaned, "")
	cleaned = reCsvTrimEnd.ReplaceAllString(cleaned, "")
	cleaned = strings.TrimSpace(cleaned)

	if idx := strings.LastIndex(cleaned, "("); idx >= 0 && !strings.Contains(cleaned[idx:], ")") {
		if len([]rune(cleaned[idx+1:])) < 12 {
			cleaned = strings.TrimSpace(cleaned[:idx])
		}
	}

	runes := []rune(cleaned)
	if len(runes) > maxLen {
		cleaned = string(runes[:maxLen])
	}
	return strings.TrimSpace(cleaned)
}

func sanitizeNoteTextGo(raw string, maxLen int) string {
	if maxLen <= 0 {
		maxLen = 900
	}
	cleaned := stripInvisibleCharsGo(raw)
	cleaned = strings.ReplaceAll(cleaned, "\r\n", " ")
	cleaned = strings.ReplaceAll(cleaned, "\n", " ")
	cleaned = strings.ReplaceAll(cleaned, "\r", " ")
	cleaned = strings.ReplaceAll(cleaned, "\t", " ")
	cleaned = reMultiSpaces.ReplaceAllString(cleaned, " ")
	cleaned = reNoteTrimQuotes.ReplaceAllString(cleaned, "")
	cleaned = strings.TrimSpace(cleaned)
	runes := []rune(cleaned)
	if len(runes) > maxLen {
		cleaned = string(runes[:maxLen])
	}
	return cleaned
}

func parseCsvRecordsGo(rawText string) (delimiter rune, records [][]string) {
	cleaned := stripInvisibleCharsGo(rawText)
	cleaned = strings.ReplaceAll(cleaned, "\r\n", "\n")
	cleaned = strings.ReplaceAll(cleaned, "\r", "\n")
	cleaned = strings.TrimSpace(cleaned)
	if cleaned == "" {
		return ',', nil
	}

	firstNonEmpty := ""
	for _, l := range strings.Split(cleaned, "\n") {
		if strings.TrimSpace(l) != "" {
			firstNonEmpty = l
			break
		}
	}
	delimiter = ','
	if strings.Contains(firstNonEmpty, "\t") {
		delimiter = '\t'
	} else if strings.Contains(firstNonEmpty, ";") && !strings.Contains(firstNonEmpty, ",") {
		delimiter = ';'
	}

	var row []string
	var cell strings.Builder
	inQuotes := false

	pushRow := func() {
		row = append(row, strings.TrimSpace(cell.String()))
		hasNonEmpty := false
		for _, c := range row {
			if len(c) > 0 {
				hasNonEmpty = true
				break
			}
		}
		if hasNonEmpty {
			records = append(records, row)
		}
		row = nil
		cell.Reset()
	}

	runes := []rune(cleaned)
	for i := 0; i < len(runes); i++ {
		ch := runes[i]
		if ch == '"' {
			if inQuotes && i+1 < len(runes) && runes[i+1] == '"' {
				cell.WriteRune('"')
				i++
			} else {
				inQuotes = !inQuotes
			}
		} else if ch == delimiter && !inQuotes {
			row = append(row, strings.TrimSpace(cell.String()))
			cell.Reset()
		} else if ch == '\n' && !inQuotes {
			pushRow()
		} else {
			cell.WriteRune(ch)
		}
	}
	pushRow()
	return delimiter, records
}

func normalizeHeaderKeyGo(raw string) string {
	return reNonAlnumLower.ReplaceAllString(strings.ToLower(stripInvisibleCharsGo(raw)), "")
}

func detectCsvHeaderMapGo(cols []string) *csvColumnMap {
	norm := make([]string, len(cols))
	for i, c := range cols {
		norm[i] = normalizeHeaderKeyGo(c)
	}
	findIdx := func(candidates ...string) int {
		candSet := make(map[string]bool, len(candidates))
		for _, c := range candidates {
			candSet[c] = true
		}
		for idx, val := range norm {
			if candSet[val] {
				return idx
			}
		}
		return -1
	}

	idxPhone := findIdx(
		"phone", "mobile", "mobileno", "mobilenumber", "whatsapp", "whatsappnumber",
		"phonenumber", "contactnumber", "contactno", "number", "tel", "cell",
	)
	idxAltPhone := findIdx(
		"alternatephone", "alternatephones", "alternatenumber", "altphone", "altnumber",
		"secondaryphone", "phone2", "number2", "whatsappnumber2",
	)
	idxName := findIdx(
		"name", "fullname", "customername", "clientname", "contactname", "person", "leadname",
	)
	idxCompany := findIdx(
		"company", "companyname", "organization", "firm", "business", "businessname", "institution",
	)
	idxDesignation := findIdx("designation", "role", "jobtitle")
	idxEmail := findIdx("email", "emailaddress", "mail", "mailid")
	idxCity := findIdx("city", "location", "town", "place")
	idxState := findIdx("state", "province", "region")
	idxGst := findIdx("gst", "gstin", "gstnumber", "gstno")
	idxOrgType := findIdx("organizationtype", "orgtype", "type", "industry")
	idxStage := findIdx("stage", "status", "leadstage", "callstatus")
	idxTags := findIdx("tags", "tag", "labels", "label")
	idxPreferredStaff := findIdx(
		"preferredstaff", "preferredstaffname", "preferredstaffmember", "preferredstaffmembername",
		"staffpreference", "assignedstaff", "assignedowner", "owner", "salesperson", "representative",
		"accountmanager", "handledby", "manageby", "managedby", "empname", "employeename", "staffname", "staff",
	)
	idxSource := findIdx("leadsource", "source", "channel")
	idxRequirement := findIdx("requirment", "requirement", "requirements", "product", "interestedin")
	idxQuantity := findIdx("quantity", "qty")
	idxDate := findIdx("date", "lastcontacted", "lastcontactedat", "enquirydate", "createddate")
	idxNotes := findIdx("notes", "note", "remarks", "comment", "custvoice", "customervoice", "feedback", "summary")
	idxOptIn := findIdx("optin", "optinmarketing", "marketing", "broadcastoptin")

	matchedCore := 0
	for _, idx := range []int{
		idxPhone, idxName, idxCompany, idxEmail, idxCity,
		idxPreferredStaff, idxNotes, idxStage, idxSource, idxRequirement,
	} {
		if idx >= 0 {
			matchedCore++
		}
	}
	if (idxPhone < 0 && idxName < 0) || matchedCore < 2 {
		return nil
	}

	return &csvColumnMap{
		IdxPhone:          idxPhone,
		IdxAltPhone:       idxAltPhone,
		IdxName:           idxName,
		IdxCompany:        idxCompany,
		IdxDesignation:    idxDesignation,
		IdxEmail:          idxEmail,
		IdxCity:           idxCity,
		IdxState:          idxState,
		IdxGst:            idxGst,
		IdxOrgType:        idxOrgType,
		IdxStage:          idxStage,
		IdxTags:           idxTags,
		IdxPreferredStaff: idxPreferredStaff,
		IdxSource:         idxSource,
		IdxRequirement:    idxRequirement,
		IdxQuantity:       idxQuantity,
		IdxDate:           idxDate,
		IdxNotes:          idxNotes,
		IdxOptIn:          idxOptIn,
	}
}

func addNormalizedPhoneIfValidGo(candidate string, out *[]string, seen map[string]bool) {
	trimmed := strings.TrimSpace(candidate)
	digits := digitsOnlyGo(trimmed)
	if len(digits) < 10 {
		return
	}
	if strings.HasPrefix(trimmed, "+") && strings.HasPrefix(digits, "91") && len(digits) != 12 {
		return
	}
	if len(digits) == 10 && (digits[0] < '6' || digits[0] > '9') {
		return
	}
	if len(digits) == 12 && strings.HasPrefix(digits, "91") && (digits[2] < '6' || digits[2] > '9') {
		return
	}
	normalized := normalizeWhatsAppPhoneGo(candidate)
	if normalized == "" || seen[normalized] {
		return
	}
	seen[normalized] = true
	*out = append(*out, normalized)
}

func collapsePhoneSegmentSpacesGo(seg string) string {
	collapsed := reCollapse91Space.ReplaceAllString(seg, "$1$2$3")
	collapsed = reCollapseFiveFiveSpace.ReplaceAllString(collapsed, "$1$2")
	collapsed = reCollapsePlusSpace.ReplaceAllStringFunc(collapsed, func(m string) string {
		// Replace "+CC <digits>" with "+CC" when followed by a digit.
		return strings.TrimRight(m, " \t")
	})
	return collapsed
}

func extractPhonesAndEmailsFromCellGo(rawNumberCell, extraNotesText string) (phones []string, emails []string) {
	cleanedCell := stripInvisibleCharsGo(rawNumberCell)
	cleanedNotes := stripInvisibleCharsGo(extraNotesText)

	emailSeen := make(map[string]bool)
	for _, src := range []string{cleanedCell, cleanedNotes} {
		for _, m := range reEmailMatch.FindAllString(src, -1) {
			e := strings.ToLower(strings.TrimSpace(m))
			if e != "" && !emailSeen[e] {
				emailSeen[e] = true
				emails = append(emails, e)
			}
		}
	}

	withoutEmails := reEmailMatch.ReplaceAllString(cleanedCell, " ")
	seen := make(map[string]bool)

	segments := strings.FieldsFunc(withoutEmails, func(r rune) bool {
		switch r {
		case '.', '\'', '/', ';', '|', ',', '\n', '(', ')':
			return true
		default:
			return false
		}
	})

	for _, rawSeg := range segments {
		seg := strings.TrimSpace(rawSeg)
		if seg == "" {
			continue
		}
		collapsed := reCollapse91Space.ReplaceAllString(seg, "$1$2$3")
		collapsed = reCollapseFiveFiveSpace.ReplaceAllString(collapsed, "$1$2")
		// Collapse "+<cc> <digit>" carefully without lookahead.
		loc := reCollapsePlusSpace.FindStringIndex(collapsed)
		if loc != nil && loc[1] < len(collapsed) && collapsed[loc[1]] >= '0' && collapsed[loc[1]] <= '9' {
			collapsed = reCollapsePlusSpace.ReplaceAllString(collapsed, "$1")
		}

		matches := rePhoneCandidate.FindAllString(collapsed, -1)
		if len(matches) > 0 {
			for _, m := range matches {
				addNormalizedPhoneIfValidGo(m, &phones, seen)
			}
		} else {
			addNormalizedPhoneIfValidGo(collapsed, &phones, seen)
		}
	}

	if cleanedNotes != "" {
		for _, sm := range reNotePhone.FindAllStringSubmatch(cleanedNotes, -1) {
			if len(sm) >= 3 {
				addNormalizedPhoneIfValidGo(sm[1]+sm[2], &phones, seen)
			}
		}
	}

	return phones, emails
}

func cleanCustomerAndCompanyNamesGo(rawCustomer, rawCompany string) (name string, companyName string, embeddedEmails []string) {
	emailSeen := make(map[string]bool)
	cust := stripInvisibleCharsGo(rawCustomer)
	for _, m := range reEmailMatch.FindAllString(cust, -1) {
		e := strings.ToLower(strings.TrimSpace(m))
		if e != "" && !emailSeen[e] {
			emailSeen[e] = true
			embeddedEmails = append(embeddedEmails, e)
		}
	}
	cust = reEmailParens.ReplaceAllString(cust, " ")
	cust = reEmailMatch.ReplaceAllString(cust, " ")

	company := sanitizeCsvTextGo(rawCompany, 160)
	cust = sanitizeCsvTextGo(cust, 140)

	if pm := reNameCompanyParen.FindStringSubmatch(cust); len(pm) == 3 {
		baseName := sanitizeCsvTextGo(pm[1], 100)
		inside := sanitizeCsvTextGo(pm[2], 80)
		if inside != "" &&
			!reOldCust.MatchString(inside) &&
			(company == "" || strings.EqualFold(company, cust)) &&
			!reIgnoreParenWord.MatchString(inside) {
			company = inside
			cust = baseName
		}
	}

	if cust == "" && company != "" {
		cust = company
	}
	return cust, company, embeddedEmails
}

func mapLegacyCallStatusToStageGo(rawStageOrStatus string) (stage string, segment string) {
	s := strings.ToLower(sanitizeCsvTextGo(rawStageOrStatus, 60))
	if s == "" {
		return "", ""
	}
	if reStageOrderClosed.MatchString(s) {
		return "CUSTOMER", "Converted Customer"
	}
	if reStageRepeat.MatchString(s) {
		return "REPEAT_BUYER", ""
	}
	if reStageVip.MatchString(s) {
		return "VIP", ""
	}
	if reStageQuoted.MatchString(s) {
		return "QUOTED", ""
	}
	if reStageFollowup.MatchString(s) {
		return "QUALIFIED", ""
	}
	if reStageInactive.MatchString(s) {
		return "INACTIVE", ""
	}
	if s == "new_lead" || s == "new lead" {
		return "NEW_LEAD", ""
	}
	upper := strings.Join(strings.Fields(strings.ToUpper(s)), "_")
	switch upper {
	case "NEW_LEAD", "QUALIFIED", "QUOTED", "CUSTOMER", "REPEAT_BUYER", "VIP", "INACTIVE":
		return upper, ""
	}
	return "", ""
}

func parseImportDateToIsoGo(rawDate string) string {
	clean := sanitizeCsvTextGo(rawDate, 40)
	if clean == "" {
		return ""
	}
	if reYyyyMmDd.MatchString(clean) {
		if dt, err := time.ParseInLocation("2006-01-02", clean, istLocation); err == nil {
			dt = time.Date(dt.Year(), dt.Month(), dt.Day(), 10, 0, 0, 0, istLocation)
			return dt.UTC().Format("2006-01-02T15:04:05.000Z")
		}
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02 15:04:05", "02/01/2006", "02-01-2006"} {
		if dt, err := time.Parse(layout, clean); err == nil {
			if dt.Year() >= 2015 && dt.Year() <= 2035 {
				return dt.UTC().Format("2006-01-02T15:04:05.000Z")
			}
		}
	}
	return ""
}

var csvStagePriority = map[string]int{
	"INACTIVE":     0,
	"NEW_LEAD":     1,
	"QUALIFIED":    2,
	"QUOTED":       3,
	"CUSTOMER":     4,
	"REPEAT_BUYER": 5,
	"VIP":          6,
}

func pickHigherFunnelStageGo(existingStage, incomingStage string) string {
	a := strings.ToUpper(strings.TrimSpace(existingStage))
	b := strings.ToUpper(strings.TrimSpace(incomingStage))
	if a == "" {
		return b
	}
	if b == "" {
		return a
	}
	pa, okA := csvStagePriority[a]
	if !okA {
		pa = 1
	}
	pb, okB := csvStagePriority[b]
	if !okB {
		pb = 1
	}
	if pb >= pa {
		return b
	}
	return a
}

func mergeUniqueNotesGo(existingNotes string, newLines []string) string {
	seen := make(map[string]bool)
	var merged []string
	pushLine := func(line string) {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			return
		}
		key := strings.ToLower(trimmed)
		if seen[key] {
			return
		}
		seen[key] = true
		merged = append(merged, trimmed)
	}
	cleanExisting := strings.ReplaceAll(existingNotes, "\r\n", "\n")
	for _, line := range strings.Split(cleanExisting, "\n") {
		pushLine(line)
	}
	for _, line := range newLines {
		pushLine(line)
	}
	out := strings.Join(merged, "\n")
	if runes := []rune(out); len(runes) > 3500 {
		out = string(runes[:3500])
	}
	return out
}

func dedupStringSliceGo(vals []string) []string {
	if len(vals) == 0 {
		return []string{}
	}
	seen := make(map[string]bool, len(vals))
	out := make([]string, 0, len(vals))
	for _, v := range vals {
		if v == "" || seen[v] {
			continue
		}
		seen[v] = true
		out = append(out, v)
	}
	return out
}

func parseAndSanitizeContactsImportGo(rawText, defaultTagRaw string) contactsImportParseResult {
	_, records := parseCsvRecordsGo(rawText)
	defaultTag := sanitizeCsvTextGo(defaultTagRaw, 60)

	var activeMap *csvColumnMap
	headerSectionsDetected := 0
	multiNumberRowCount := 0
	skippedRowCount := 0

	var phoneOrder []string
	byPhone := make(map[string]*parsedContactRecord)

	upsertIntoBatch := func(rec parsedContactRecord) {
		prev, exists := byPhone[rec.Phone]
		if !exists {
			r := rec
			r.AlternatePhones = dedupStringSliceGo(r.AlternatePhones)
			r.Tags = dedupStringSliceGo(r.Tags)
			r.NotesLines = dedupStringSliceGo(r.NotesLines)
			byPhone[rec.Phone] = &r
			phoneOrder = append(phoneOrder, rec.Phone)
			return
		}

		cleanPrev := ""
		if prev.Name != "" && prev.Name != prev.Phone {
			cleanPrev = prev.Name
		}
		cleanNext := ""
		if rec.Name != "" && rec.Name != rec.Phone {
			cleanNext = rec.Name
		}
		if cleanPrev == "" && cleanNext != "" {
			prev.Name = cleanNext
		} else if cleanNext != "" && cleanPrev != "" &&
			len(cleanNext) > len(cleanPrev) &&
			strings.Contains(strings.ToLower(cleanNext), strings.ToLower(cleanPrev)) {
			prev.Name = cleanNext
		}

		if prev.CompanyName == "" && rec.CompanyName != "" {
			prev.CompanyName = rec.CompanyName
		}
		if prev.Designation == "" && rec.Designation != "" {
			prev.Designation = rec.Designation
		}
		if prev.Email == "" && rec.Email != "" {
			prev.Email = rec.Email
		}
		if prev.City == "" && rec.City != "" {
			prev.City = rec.City
		}
		if prev.State == "" && rec.State != "" {
			prev.State = rec.State
		}
		if prev.GstNumber == "" && rec.GstNumber != "" {
			prev.GstNumber = rec.GstNumber
		}
		if prev.OrganizationType == "" && rec.OrganizationType != "" {
			prev.OrganizationType = rec.OrganizationType
		}
		if prev.PreferredStaffQuery == "" && rec.PreferredStaffQuery != "" {
			prev.PreferredStaffQuery = rec.PreferredStaffQuery
		}
		prev.Stage = pickHigherFunnelStageGo(prev.Stage, rec.Stage)
		if rec.AcrioSegment == "Converted Customer" {
			prev.AcrioSegment = "Converted Customer"
		}
		if rec.OptInMarketing != nil {
			v := *rec.OptInMarketing
			prev.OptInMarketing = &v
		}
		if rec.LastContactedAt != "" && (prev.LastContactedAt == "" || rec.LastContactedAt > prev.LastContactedAt) {
			prev.LastContactedAt = rec.LastContactedAt
		}
		prev.AlternatePhones = dedupStringSliceGo(append(prev.AlternatePhones, rec.AlternatePhones...))
		prev.Tags = dedupStringSliceGo(append(prev.Tags, rec.Tags...))
		prev.NotesLines = dedupStringSliceGo(append(prev.NotesLines, rec.NotesLines...))
	}

	for _, cols := range records {
		if detectedHeader := detectCsvHeaderMapGo(cols); detectedHeader != nil {
			activeMap = detectedHeader
			headerSectionsDetected++
			continue
		}

		colAt := func(idx int) string {
			if idx >= 0 && idx < len(cols) {
				return cols[idx]
			}
			return ""
		}

		var rawPhoneCell, rawAltPhoneCell, rawCustomerCell, rawCompanyCell string
		if activeMap != nil {
			rawPhoneCell = colAt(activeMap.IdxPhone)
			rawAltPhoneCell = colAt(activeMap.IdxAltPhone)
			rawCustomerCell = colAt(activeMap.IdxName)
			rawCompanyCell = colAt(activeMap.IdxCompany)
		} else if len(cols) == 1 {
			rawPhoneCell = cols[0]
		} else {
			c0Digits := digitsOnlyGo(stripInvisibleCharsGo(colAt(0)))
			c1Digits := digitsOnlyGo(stripInvisibleCharsGo(colAt(1)))
			if len(c0Digits) >= 10 && len(c1Digits) < 10 {
				rawPhoneCell = colAt(0)
				rawCustomerCell = colAt(1)
			} else {
				rawCustomerCell = colAt(0)
				rawPhoneCell = colAt(1)
			}
			rawCompanyCell = colAt(2)
		}

		rawNotes := ""
		if activeMap != nil {
			rawNotes = sanitizeNoteTextGo(colAt(activeMap.IdxNotes), 900)
		}
		var phoneInputs []string
		if rawPhoneCell != "" {
			phoneInputs = append(phoneInputs, rawPhoneCell)
		}
		if rawAltPhoneCell != "" {
			phoneInputs = append(phoneInputs, rawAltPhoneCell)
		}
		combinedPhoneInput := strings.Join(phoneInputs, " / ")
		phones, cellEmails := extractPhonesAndEmailsFromCellGo(combinedPhoneInput, rawNotes)
		if len(phones) == 0 {
			skippedRowCount++
			continue
		}

		name, companyName, embeddedEmails := cleanCustomerAndCompanyNamesGo(rawCustomerCell, rawCompanyCell)

		rawEmailCol := ""
		if activeMap != nil {
			rawEmailCol = strings.ToLower(sanitizeCsvTextGo(colAt(activeMap.IdxEmail), 120))
		}
		email := ""
		if rawEmailCol != "" && strings.Contains(rawEmailCol, "@") {
			email = rawEmailCol
		} else if len(embeddedEmails) > 0 {
			email = embeddedEmails[0]
		} else if len(cellEmails) > 0 {
			email = cellEmails[0]
		}

		city := sanitizeCsvTextGo(colAt(4), 80)
		state := ""
		designation := ""
		gstNumber := ""
		organizationType := ""
		rawStage := ""
		rawSource := ""
		rawReq := ""
		rawQty := ""
		rawDate := ""
		preferredStaffQuery := ""
		rawTagsCol := ""
		optInRaw := ""

		if activeMap != nil {
			city = sanitizeCsvTextGo(colAt(activeMap.IdxCity), 80)
			state = sanitizeCsvTextGo(colAt(activeMap.IdxState), 60)
			designation = sanitizeCsvTextGo(colAt(activeMap.IdxDesignation), 80)
			gstNumber = strings.ToUpper(sanitizeCsvTextGo(colAt(activeMap.IdxGst), 30))
			organizationType = sanitizeCsvTextGo(colAt(activeMap.IdxOrgType), 60)
			rawStage = colAt(activeMap.IdxStage)
			rawSource = sanitizeCsvTextGo(colAt(activeMap.IdxSource), 60)
			rawReq = sanitizeCsvTextGo(colAt(activeMap.IdxRequirement), 80)
			rawQty = sanitizeCsvTextGo(colAt(activeMap.IdxQuantity), 30)
			rawDate = colAt(activeMap.IdxDate)
			preferredStaffQuery = sanitizeCsvTextGo(colAt(activeMap.IdxPreferredStaff), 80)
			rawTagsCol = colAt(activeMap.IdxTags)
			optInRaw = strings.ToLower(sanitizeCsvTextGo(colAt(activeMap.IdxOptIn), 20))
		}

		stage, segment := mapLegacyCallStatusToStageGo(rawStage)
		lastContactedAt := parseImportDateToIsoGo(rawDate)

		var rowTags []string
		if rawTagsCol != "" {
			for _, part := range strings.FieldsFunc(rawTagsCol, func(r rune) bool {
				return r == '|' || r == ';' || r == ','
			}) {
				if t := sanitizeCsvTextGo(part, 45); t != "" {
					rowTags = append(rowTags, t)
				}
			}
		}
		if defaultTag != "" {
			rowTags = append(rowTags, defaultTag)
		}
		if rawSource != "" {
			rowTags = append(rowTags, rawSource)
		}
		if rawReq != "" {
			rowTags = append(rowTags, rawReq)
		}

		var optInPtr *bool
		if optInRaw == "0" || optInRaw == "false" || optInRaw == "no" || optInRaw == "optout" {
			f := false
			optInPtr = &f
		}

		var noteParts []string
		var headerMeta []string
		if rawDate != "" {
			if sd := sanitizeCsvTextGo(rawDate, 20); sd != "" {
				headerMeta = append(headerMeta, sd)
			}
		}
		if rawSource != "" {
			headerMeta = append(headerMeta, rawSource)
		}
		if rawStage != "" {
			if ss := sanitizeCsvTextGo(rawStage, 30); ss != "" {
				headerMeta = append(headerMeta, ss)
			}
		}
		if rawReq != "" {
			reqPart := "Req: " + rawReq
			if rawQty != "" {
				reqPart += " (" + rawQty + ")"
			}
			headerMeta = append(headerMeta, reqPart)
		}
		prefix := ""
		if len(headerMeta) > 0 {
			prefix = "[" + strings.Join(headerMeta, " | ") + "] "
		}
		if rawNotes != "" {
			noteParts = append(noteParts, prefix+rawNotes)
		} else if prefix != "" {
			noteParts = append(noteParts, strings.TrimSpace(prefix))
		}

		if len(phones) > 1 {
			multiNumberRowCount++
		}

		primaryPhone := phones[0]
		for i, thisPhone := range phones {
			var otherPhones []string
			for _, p := range phones {
				if p != thisPhone {
					otherPhones = append(otherPhones, p)
				}
			}
			linkedNotes := append([]string{}, noteParts...)
			tagsForRec := append([]string{}, rowTags...)
			if len(otherPhones) > 0 {
				label := firstNonEmptyStr(name, companyName, "contact")
				if i == 0 {
					linkedNotes = append(linkedNotes, "Alternate number(s) for "+label+": "+strings.Join(otherPhones, ", "))
				} else {
					linkedDetail := primaryPhone
					if name != "" {
						linkedDetail += " (" + name + ")"
					}
					linkedNotes = append(linkedNotes, "Linked to primary number "+linkedDetail)
				}
				tagsForRec = append(tagsForRec, "Multi-Number")
			}

			upsertIntoBatch(parsedContactRecord{
				Phone:               thisPhone,
				AlternatePhones:     otherPhones,
				Name:                name,
				CompanyName:         companyName,
				Designation:         designation,
				Email:               email,
				City:                city,
				State:               state,
				GstNumber:           gstNumber,
				OrganizationType:    organizationType,
				Stage:               stage,
				AcrioSegment:        segment,
				PreferredStaffQuery: preferredStaffQuery,
				Tags:                tagsForRec,
				NotesLines:          linkedNotes,
				OptInMarketing:      optInPtr,
				LastContactedAt:     lastContactedAt,
			})
		}
	}

	rows := make([]parsedContactRecord, 0, len(phoneOrder))
	for _, ph := range phoneOrder {
		if r := byPhone[ph]; r != nil {
			rows = append(rows, *r)
		}
	}

	return contactsImportParseResult{
		Rows:                   rows,
		MultiNumberRowCount:    multiNumberRowCount,
		SkippedRowCount:        skippedRowCount,
		HeaderSectionsDetected: headerSectionsDetected,
	}
}
