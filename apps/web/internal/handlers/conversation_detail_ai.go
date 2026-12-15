package handlers

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"ccwhatsapp-web/internal/runtime"
)

type convLangHint struct {
	IsNonEnglish bool
	LanguageCode string
	LanguageName string
	Script       string // NATIVE | ROMANIZED | ENGLISH
}

var (
	reAiURLToken          = regexp.MustCompile(`https?://\S+`)
	reAiNumberToken       = regexp.MustCompile(`\b\d+(?:\.\d+)?\b`)
	reAiRomanHindiMarkers = regexp.MustCompile(`(?i)\b(?:namaste|mujhe|chahiye|chahie|banwana|bataiye|batao|kitna|kitne|kitni|kimat|keemat|kya|bhej|bhejo|bhaiya|karna|karega|karenge|milega|milegi|aap|aapka|aapko|hamara|mein|hain|nahi|nahin|jayega|hoga|hogi|lagta|chalega|pata|pura|kyunki|kyun|woh|uske|abhi|bahut|sirf|bhi|toh|kuch|raha|rahi|diya|dega|denge|liye|wala|wali|wale|lekin|agar|yaha|waha|kaha|kaise|sakta|sakti|sakte|ji)\b`)
	reAiRomanMarathiMark  = regexp.MustCompile(`(?i)\b(?:mala|pahije|aahe|tumhi|amhi|sanga|pathva|marathi|kimmat|mahiti|kiti|kasa|hava|have|krupaya|dhanyawad|tumche|amche)\b`)
	reAiRomanTeluguMark   = regexp.MustCompile(`(?i)\b(?:kavali|entha|cheppandi|pampandi|pampinchandi|telugu|meeru|nenu|memu|unnaya|undha|undi|unnaru|unnam|namaskaram|dhara|eroju|iroju|e rju|repu|repa|pampista|pampistha|pampistunna|pampincha|chesta|chestha|chestunna|cheyandi|chesa|chesanu|ledhu|ledu|ante|aypothe|ayipothe|ayindi|ayyindi|avtundi|avthundi|garu|andi|miku|meeku|naku|naaku|vachindi|vastundi|vasthundi|ivvandi|chudandi|koncham|ippudu|tarvata|ninna|monna|enti|emiti|ela|eppudu|ekkada|enduku|mari|inka|kuda|aithe|ayithe|sare|cheppu|matladali|matladandi|teliyadu|dhanyavadalu)\b`)
	reAiRomanTamilMark    = regexp.MustCompile(`(?i)\b(?:venum|evlo|evvalavu|sollunga|anuppunga|tamil|neenga|irukka|vanakkam|vilai)\b`)
	reAiRomanKannadaMark  = regexp.MustCompile(`(?i)\b(?:beku|eshtu|heli|kalisi|kannada|neevu|ide|illa|bele|namaskara)\b`)
	reAiRomanMalayalamMrk = regexp.MustCompile(`(?i)\b(?:venam|ethra|parayu|ayakkamo|malayalam|ningal|undo|vila|namaskaram)\b`)
	reAiRomanGujaratiMark = regexp.MustCompile(`(?i)\b(?:joie|ketla|moklo|gujarati|tame|chhe|nathi|bhav|kem)\b`)
	reAiRomanBengaliMark  = regexp.MustCompile(`(?i)\b(?:lagbe|koto|bolun|pathan|bangla|bengali|apni|ache|daam|nomoshkar)\b`)
	reAiRomanEuroMark     = regexp.MustCompile(`(?i)\b(?:hola|gracias|quiero|precio|cuanto|buenos|buenas|necesito|bonjour|merci|beaucoup|voudrais|devis|combien|danke|bitte|ich|brauche|preis|obrigado|obrigada|preciso|ciao|grazie|prezzo|terima|kasih|harga|berapa)\b`)
	reAiAlphaWord         = regexp.MustCompile(`[a-z]{2,}`)
	reAiEmailToken        = regexp.MustCompile(`\b[\w.+-]+@[\w-]+\.[\w.-]+\b`)
	reAiMentionToken      = regexp.MustCompile(`@[a-zA-Z0-9_.-]+`)
	reAiCleanSpaces       = regexp.MustCompile(`\s+`)
)

var strongSingleForeignLangGo = map[string]struct {
	code string
	name string
}{
	"eroju":        {"te", "Telugu"},
	"iroju":        {"te", "Telugu"},
	"aypothe":      {"te", "Telugu"},
	"ayipothe":     {"te", "Telugu"},
	"pampista":     {"te", "Telugu"},
	"pampistha":    {"te", "Telugu"},
	"pampistunna":  {"te", "Telugu"},
	"pampinchandi": {"te", "Telugu"},
	"pampandi":     {"te", "Telugu"},
	"chesta":       {"te", "Telugu"},
	"chestha":      {"te", "Telugu"},
	"chestunna":    {"te", "Telugu"},
	"cheyandi":     {"te", "Telugu"},
	"ledhu":        {"te", "Telugu"},
	"repu":         {"te", "Telugu"},
	"repa":         {"te", "Telugu"},
	"kavali":       {"te", "Telugu"},
	"cheppandi":    {"te", "Telugu"},
	"dhanyavadalu": {"te", "Telugu"},
	"namaskaram":   {"te", "Telugu"},
	"chudandi":     {"te", "Telugu"},
	"ivvandi":      {"te", "Telugu"},
	"avtundi":      {"te", "Telugu"},
	"avthundi":     {"te", "Telugu"},
	"chahiye":      {"hi", "Hindi"},
	"chahie":       {"hi", "Hindi"},
	"namaste":      {"hi", "Hindi"},
	"dhanyawad":    {"hi", "Hindi"},
	"shukriya":     {"hi", "Hindi"},
	"bataiye":      {"hi", "Hindi"},
	"bhejo":        {"hi", "Hindi"},
	"bhejenge":     {"hi", "Hindi"},
	"bhaiya":       {"hi", "Hindi"},
	"mujhe":        {"hi", "Hindi"},
	"banwana":      {"hi", "Hindi"},
	"venum":        {"ta", "Tamil"},
	"sollunga":     {"ta", "Tamil"},
	"anuppunga":    {"ta", "Tamil"},
	"vanakkam":     {"ta", "Tamil"},
	"evvalavu":     {"ta", "Tamil"},
	"eshtu":        {"kn", "Kannada"},
	"namaskara":    {"kn", "Kannada"},
	"pahije":       {"mr", "Marathi"},
	"pathva":       {"mr", "Marathi"},
	"tumhi":        {"mr", "Marathi"},
	"ketla":        {"gu", "Gujarati"},
	"moklo":        {"gu", "Gujarati"},
	"gracias":      {"es", "Spanish"},
	"bonjour":      {"fr", "French"},
	"merci":        {"fr", "French"},
	"obrigado":     {"pt", "Portuguese"},
	"obrigada":     {"pt", "Portuguese"},
	"danke":        {"de", "German"},
}

var commonEnglishWordsGo = map[string]bool{
	"the": true, "be": true, "to": true, "of": true, "and": true, "a": true, "in": true, "that": true, "have": true,
	"it": true, "for": true, "not": true, "on": true, "with": true, "he": true, "as": true, "you": true, "do": true, "at": true,
	"this": true, "but": true, "his": true, "by": true, "from": true, "they": true, "we": true, "say": true, "her": true, "she": true,
	"or": true, "an": true, "will": true, "my": true, "one": true, "all": true, "would": true, "there": true, "their": true,
	"what": true, "so": true, "up": true, "out": true, "if": true, "about": true, "who": true, "get": true, "which": true, "go": true,
	"me": true, "when": true, "make": true, "can": true, "like": true, "time": true, "no": true, "just": true, "him": true,
	"know": true, "take": true, "people": true, "into": true, "year": true, "your": true, "good": true, "some": true, "could": true,
	"them": true, "see": true, "other": true, "than": true, "then": true, "now": true, "look": true, "only": true, "come": true,
	"its": true, "over": true, "think": true, "also": true, "back": true, "after": true, "use": true, "two": true, "how": true,
	"our": true, "work": true, "first": true, "well": true, "way": true, "even": true, "new": true, "want": true, "because": true,
	"any": true, "these": true, "give": true, "day": true, "most": true, "us": true, "is": true, "are": true, "was": true,
	"were": true, "been": true, "being": true, "has": true, "had": true, "did": true, "does": true, "done": true, "am": true,
	"may": true, "might": true, "must": true, "shall": true, "should": true, "very": true, "much": true, "more": true, "many": true,
	"such": true, "here": true, "where": true, "why": true, "each": true, "every": true, "both": true, "few": true, "same": true,
	"own": true, "still": true, "too": true, "yes": true, "ok": true, "okay": true, "hi": true, "hello": true, "hey": true,
	"sir": true, "mam": true, "madam": true, "team": true, "dear": true, "please": true, "pls": true, "plz": true, "thanks": true,
	"thank": true, "welcome": true, "sorry": true, "regards": true, "today": true, "tomorrow": true, "yesterday": true,
	"morning": true, "afternoon": true, "evening": true, "night": true, "soon": true, "later": true, "right": true, "away": true,
	"help": true, "need": true, "needs": true, "needed": true, "share": true, "shared": true, "sharing": true, "send": true,
	"sent": true, "sending": true, "check": true, "checked": true, "checking": true, "confirm": true, "confirmed": true,
	"confirmation": true, "order": true, "orders": true, "ordered": true, "quote": true, "quotation": true, "quoted": true,
	"price": true, "prices": true, "pricing": true, "cost": true, "rate": true, "rates": true, "amount": true, "total": true,
	"gst": true, "tax": true, "bill": true, "invoice": true, "payment": true, "paid": true, "pay": true, "pending": true,
	"due": true, "advance": true, "balance": true, "shipping": true, "ship": true, "shipped": true, "dispatch": true,
	"dispatched": true, "delivery": true, "deliver": true, "delivered": true, "tracking": true, "track": true, "courier": true,
	"package": true, "box": true, "crate": true, "packing": true, "packed": true, "size": true, "sizes": true, "dimension": true,
	"dimensions": true, "height": true, "width": true, "length": true, "depth": true, "thickness": true, "mm": true, "cm": true,
	"inch": true, "inches": true, "feet": true, "ft": true, "clear": true, "frosted": true, "black": true, "white": true,
	"gold": true, "silver": true, "led": true, "light": true, "acrylic": true, "sheet": true, "sheets": true, "podium": true,
	"podiums": true, "stand": true, "stands": true, "award": true, "awards": true, "trophy": true, "trophies": true,
	"memento": true, "mementos": true, "plaque": true, "plaques": true, "sign": true, "signage": true, "display": true,
	"frame": true, "frames": true, "logo": true, "design": true, "designs": true, "sample": true, "samples": true, "photo": true,
	"photos": true, "image": true, "images": true, "video": true, "videos": true, "pdf": true, "file": true, "files": true,
	"document": true, "documents": true, "catalog": true, "catalogue": true, "link": true, "links": true, "website": true,
	"url": true, "number": true, "phone": true, "call": true, "calling": true, "called": true, "whatsapp": true, "message": true,
	"messages": true, "reply": true, "replied": true, "wait": true, "waiting": true, "ready": true, "stock": true,
	"available": true, "custom": true, "customized": true, "print": true, "printed": true, "printing": true, "uv": true,
	"laser": true, "cut": true, "cutting": true, "engrave": true, "engraved": true, "engraving": true, "polish": true,
	"polishing": true, "machine": true, "machines": true, "diamond": true, "tool": true, "tools": true, "bender": true,
	"quality": true, "best": true, "great": true, "nice": true, "fine": true, "sure": true, "noted": true, "update": true,
	"updated": true, "status": true, "details": true, "detail": true, "info": true, "information": true, "address": true,
	"pincode": true, "city": true, "state": true, "hyderabad": true, "india": true, "mumbai": true, "delhi": true,
	"bangalore": true, "chennai": true, "kolkata": true, "pune": true, "classic": true, "concepts": true, "edge": true,
	"product": true, "products": true, "model": true, "models": true, "item": true, "items": true, "piece": true,
	"pieces": true, "pcs": true, "qty": true, "quantity": true, "bulk": true, "discount": true, "minimum": true, "moq": true,
	"days": true, "hours": true, "week": true, "month": true, "within": true, "before": true, "until": true, "around": true,
	"approx": true, "maximum": true, "final": true, "exact": true, "yet": true, "already": true, "once": true, "again": true,
	"forward": true, "further": true, "regarding": true, "question": true, "query": true, "enquiry": true, "inquiry": true,
	"request": true, "requested": true, "looking": true, "buy": true, "purchase": true, "buying": true, "let": true,
	"keep": true, "hold": true, "made": true, "making": true, "manufacture": true, "manufacturer": true, "factory": true,
	"direct": true, "workshop": true, "office": true, "sales": true, "support": true, "customer": true, "client": true,
	"partner": true, "company": true, "business": true, "name": true, "mail": true, "email": true, "receipt": true, "slip": true,
	"screenshot": true, "attach": true, "attached": true, "attachment": true, "voice": true, "note": true, "audio": true,
	"read": true, "seen": true, "open": true, "closed": true, "window": true, "template": true, "approved": true,
	"trying": true, "try": true, "issue": true, "problem": true, "error": true, "failed": true, "working": true, "works": true,
	"possible": true, "impossible": true, "different": true, "similar": true, "small": true, "medium": true, "large": true,
	"big": true, "tall": true, "short": true, "wide": true, "heavy": true, "weight": true, "kg": true, "kgs": true,
	"gram": true, "grams": true, "pack": true, "set": true, "unit": true, "units": true, "per": true, "via": true,
	"through": true, "between": true, "under": true, "above": true, "below": true, "next": true, "previous": true, "last": true,
	"current": true, "recent": true, "early": true, "late": true, "fast": true, "quick": true, "quickly": true, "urgently": true,
	"urgent": true, "immediately": true, "asap": true, "find": true, "found": true, "given": true, "taken": true,
	"getting": true, "coming": true, "going": true, "having": true, "telling": true, "asked": true, "asking": true, "told": true,
	"tell": true, "saying": true, "said": true, "talk": true, "talked": true, "talking": true, "spoke": true, "speak": true,
	"speaking": true, "meet": true, "meeting": true, "visit": true, "visiting": true, "pick": true, "pickup": true, "drop": true,
	"dropped": true, "collect": true, "collected": true, "receive": true, "received": true, "receiving": true, "start": true,
	"started": true, "starting": true, "finish": true, "finished": true, "finishing": true, "complete": true, "completed": true,
	"completing": true, "process": true, "processing": true, "production": true, "craft": true, "crafted": true, "approve": true,
	"approval": true, "cancel": true, "cancelled": true, "change": true, "changed": true, "modify": true, "modified": true,
	"fix": true, "fixed": true, "resolve": true, "resolved": true, "solve": true, "solved": true, "connect": true,
	"connected": true, "connecting": true,
}

func isCommonEnglishWordGo(word string) bool {
	if word == "" {
		return false
	}
	if commonEnglishWordsGo[word] {
		return true
	}
	for _, suf := range []string{"ing", "ed", "es", "ly", "tion", "ment", "ness", "able", "ful", "less", "er", "est", "s"} {
		if len(word) > len(suf)+2 && strings.HasSuffix(word, suf) {
			stem := word[:len(word)-len(suf)]
			if commonEnglishWordsGo[stem] || commonEnglishWordsGo[stem+"e"] {
				return true
			}
		}
	}
	return false
}

func tokenizeDevanagariWordsGo(text string) map[string]bool {
	tokens := map[string]bool{}
	for _, f := range strings.FieldsFunc(text, func(r rune) bool {
		return r <= ' ' || r == '।' || r == ',' || r == '.' || r == '?' || r == '!' || r == ':' || r == ';' || r == '(' || r == ')' || r == '"' || r == '\''
	}) {
		if f != "" {
			tokens[f] = true
		}
	}
	return tokens
}

func detectDevanagariLangGo(text string) convLangHint {
	toks := tokenizeDevanagariWordsGo(text)
	marathiWords := []string{
		"मराठी", "आहे", "आहेत", "तुम्ही", "पाहिजे", "मला", "सांगा", "आम्ही",
		"कसे", "किती", "काय", "कुठे", "पाठवा", "किंमत", "माहिती",
		"नक्की", "होय", "नाही", "हवे", "लागेल", "तुमचे", "आमचे", "घ्या", "द्या", "करायचे",
	}
	nepaliWords := []string{"नेपाली", "छैन", "हुन्छ", "तपाईं", "कति", "पठाउनुहोस्", "चाहियो"}
	hindiWords := []string{
		"हिंदी", "हिन्दी", "है", "हैं", "मुझे", "चाहिए", "कितना", "कितने",
		"बताइए", "बताओ", "क्या", "नहीं", "भेजो", "भेजिए", "आपका", "हमारा", "कैसे", "कीमत", "मेरा", "मेरी", "मेरे", "सकते",
	}
	mrScore, neScore, hiScore := 0, 0, 0
	if strings.ContainsRune(text, 'ळ') {
		mrScore += 2
	}
	for _, w := range marathiWords {
		if toks[w] {
			mrScore++
		}
	}
	for _, w := range nepaliWords {
		if toks[w] {
			neScore++
		}
	}
	for _, w := range hindiWords {
		if toks[w] {
			hiScore++
		}
	}
	if mrScore > hiScore && mrScore >= neScore {
		return convLangHint{IsNonEnglish: true, LanguageCode: "mr", LanguageName: "Marathi", Script: "NATIVE"}
	}
	if neScore > hiScore && neScore > mrScore {
		return convLangHint{IsNonEnglish: true, LanguageCode: "ne", LanguageName: "Nepali", Script: "NATIVE"}
	}
	if hiScore > 0 {
		return convLangHint{IsNonEnglish: true, LanguageCode: "hi", LanguageName: "Hindi", Script: "NATIVE"}
	}
	return convLangHint{IsNonEnglish: true, LanguageCode: "und", LanguageName: "Devanagari (Hindi / Marathi / Nepali)", Script: "NATIVE"}
}

func detectLangHintGo(raw string) convLangHint {
	text := strings.TrimSpace(raw)
	if text == "" {
		return convLangHint{LanguageCode: "en", LanguageName: "English", Script: "ENGLISH"}
	}
	var devanagari, telugu, tamil, kannada, malayalam, gujarati, bengali, odia, gurmukhi, arabic, sinhala, cyrillic, hangul, kana, cjk, thai, greek, hebrew, latinExt int
	for _, r := range text {
		switch {
		case r >= 0x0900 && r <= 0x097F:
			devanagari++
		case r >= 0x0C00 && r <= 0x0C7F:
			telugu++
		case r >= 0x0B80 && r <= 0x0BFF:
			tamil++
		case r >= 0x0C80 && r <= 0x0CFF:
			kannada++
		case r >= 0x0D00 && r <= 0x0D7F:
			malayalam++
		case r >= 0x0A80 && r <= 0x0AFF:
			gujarati++
		case r >= 0x0980 && r <= 0x09FF:
			bengali++
		case r >= 0x0B00 && r <= 0x0B7F:
			odia++
		case r >= 0x0A00 && r <= 0x0A7F:
			gurmukhi++
		case r >= 0x0600 && r <= 0x06FF:
			arabic++
		case r >= 0x0D80 && r <= 0x0DFF:
			sinhala++
		case r >= 0x0400 && r <= 0x04FF:
			cyrillic++
		case r >= 0xAC00 && r <= 0xD7AF:
			hangul++
		case r >= 0x3040 && r <= 0x30FF:
			kana++
		case r >= 0x4E00 && r <= 0x9FFF:
			cjk++
		case r >= 0x0E00 && r <= 0x0E7F:
			thai++
		case r >= 0x0370 && r <= 0x03FF:
			greek++
		case r >= 0x0590 && r <= 0x05FF:
			hebrew++
		case (r >= 0x00C0 && r <= 0x00D6) || (r >= 0x00D8 && r <= 0x00F6) || (r >= 0x00F8 && r <= 0x024F) || (r >= 0x1E00 && r <= 0x1EFF):
			latinExt++
		}
	}
	bestName, bestCode, bestCount := "", "", 0
	checks := []struct {
		cnt  int
		code string
		name string
	}{
		{devanagari, "devanagari", "Devanagari"},
		{telugu, "te", "Telugu"},
		{tamil, "ta", "Tamil"},
		{kannada, "kn", "Kannada"},
		{malayalam, "ml", "Malayalam"},
		{gujarati, "gu", "Gujarati"},
		{bengali, "bn", "Bengali"},
		{odia, "or", "Odia"},
		{gurmukhi, "pa", "Punjabi"},
		{arabic, "ar", "Arabic"},
		{sinhala, "si", "Sinhala"},
		{cyrillic, "ru", "Russian"},
		{hangul, "ko", "Korean"},
		{kana, "ja", "Japanese"},
		{cjk, "zh", "Chinese"},
		{thai, "th", "Thai"},
		{greek, "el", "Greek"},
		{hebrew, "he", "Hebrew"},
		{latinExt, "und", "Non-English"},
	}
	for _, ch := range checks {
		if ch.cnt > bestCount {
			bestCount = ch.cnt
			bestCode = ch.code
			bestName = ch.name
		}
	}
	if bestCount > 0 {
		switch bestCode {
		case "devanagari":
			return detectDevanagariLangGo(text)
		case "bn":
			if strings.ContainsRune(text, 'ৰ') || strings.ContainsRune(text, 'ৱ') || strings.Contains(text, "অসমীয়া") {
				return convLangHint{IsNonEnglish: true, LanguageCode: "as", LanguageName: "Assamese", Script: "NATIVE"}
			}
		case "ar":
			if strings.ContainsAny(text, "ٹڈڑئےہںکگپچژ") {
				return convLangHint{IsNonEnglish: true, LanguageCode: "ur", LanguageName: "Urdu", Script: "NATIVE"}
			}
		}
		return convLangHint{IsNonEnglish: true, LanguageCode: bestCode, LanguageName: bestName, Script: "NATIVE"}
	}
	romanChecks := []struct {
		re   *regexp.Regexp
		code string
		name string
	}{
		{reAiRomanMarathiMark, "mr", "Marathi"},
		{reAiRomanTeluguMark, "te", "Telugu"},
		{reAiRomanTamilMark, "ta", "Tamil"},
		{reAiRomanKannadaMark, "kn", "Kannada"},
		{reAiRomanMalayalamMrk, "ml", "Malayalam"},
		{reAiRomanGujaratiMark, "gu", "Gujarati"},
		{reAiRomanBengaliMark, "bn", "Bengali"},
		{reAiRomanHindiMarkers, "hi", "Hindi (Hinglish)"},
		{reAiRomanEuroMark, "und", "Non-English"},
	}
	for _, rc := range romanChecks {
		if matches := rc.re.FindAllString(text, -1); len(matches) >= 2 {
			return convLangHint{IsNonEnglish: true, LanguageCode: rc.code, LanguageName: rc.name, Script: "ROMANIZED"}
		}
	}
	scrubbed := strings.ToLower(reAiMentionToken.ReplaceAllString(reAiEmailToken.ReplaceAllString(reAiURLToken.ReplaceAllString(text, " "), " "), " "))
	alphaWords := reAiAlphaWord.FindAllString(scrubbed, -1)
	for _, tok := range alphaWords {
		if hit, ok := strongSingleForeignLangGo[tok]; ok {
			return convLangHint{IsNonEnglish: true, LanguageCode: hit.code, LanguageName: hit.name, Script: "ROMANIZED"}
		}
	}
	totalAlphaChars := 0
	englishHits := 0
	for _, w := range alphaWords {
		totalAlphaChars += len(w)
		if isCommonEnglishWordGo(w) {
			englishHits++
		}
	}
	if len(alphaWords) >= 3 && totalAlphaChars >= 12 && float64(englishHits)/float64(len(alphaWords)) <= 0.45 {
		return convLangHint{IsNonEnglish: true, LanguageCode: "und", LanguageName: "Non-English", Script: "ROMANIZED"}
	}
	return convLangHint{IsNonEnglish: false, LanguageCode: "en", LanguageName: "English", Script: "ENGLISH"}
}

func isGenuineEnglishCandidateGo(sourceText, englishText string) bool {
	en := strings.TrimSpace(englishText)
	if en == "" {
		return false
	}
	for _, r := range en {
		if (r >= 0x0900 && r <= 0x0DFF) ||
			(r >= 0x0600 && r <= 0x06FF) ||
			(r >= 0x0400 && r <= 0x04FF) ||
			(r >= 0x0E00 && r <= 0x0E7F) ||
			(r >= 0x3040 && r <= 0x30FF) ||
			(r >= 0x4E00 && r <= 0x9FFF) ||
			(r >= 0xAC00 && r <= 0xD7AF) {
			return false
		}
	}
	if !isGenuineEnglishCandidateGo("probe", en) {
		return false
	}
	if detectLangHintGo(en).IsNonEnglish {
		return false
	}
	if strings.EqualFold(strings.TrimSpace(sourceText), en) {
		return !detectLangHintGo(sourceText).IsNonEnglish
	}
	return true
}

func detectConversationCustomerLangPG(ctx context.Context, a *runtime.App, convID string) *convLangHint {
	if a == nil || a.Pool == nil {
		return nil
	}
	rows, err := a.Pool.Query(ctx, `
		SELECT COALESCE(body, ''), metadata_json
		FROM conversations.messages
		WHERE conversation_id = $1
		  AND direction IN ('INBOUND', 'INTERNAL')
		  AND sender_name != 'ACRIO'
		ORDER BY CASE WHEN direction = 'INBOUND' THEN 0 ELSE 1 END ASC, created_at DESC
		LIMIT 20
	`, convID)
	if err != nil {
		return nil
	}
	defer rows.Close()
	for rows.Next() {
		var body string
		var metaRaw *string
		if rows.Scan(&body, &metaRaw) != nil {
			continue
		}
		meta := map[string]any{}
		if metaRaw != nil && strings.TrimSpace(*metaRaw) != "" {
			_ = json.Unmarshal([]byte(*metaRaw), &meta)
		}
		if tr, ok := meta["aiTranslation"].(map[string]any); ok {
			srcCode := strings.ToLower(strings.TrimSpace(anyToStr(tr["sourceLanguageCode"])))
			srcName := strings.TrimSpace(anyToStr(tr["sourceLanguage"]))
			if srcName != "" && srcCode != "" && srcCode != "en" {
				h := detectLangHintGo(body)
				scr := "NATIVE"
				if h.IsNonEnglish {
					scr = h.Script
				}
				return &convLangHint{IsNonEnglish: true, LanguageCode: srcCode, LanguageName: srcName, Script: scr}
			}
		}
		if body != "" {
			h := detectLangHintGo(body)
			if h.IsNonEnglish {
				return &h
			}
		}
	}
	return nil
}

func deterministicPolishStaffDraftGo(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	var urls []string
	masked := reAiURLToken.ReplaceAllStringFunc(trimmed, func(m string) string {
		idx := len(urls)
		urls = append(urls, m)
		return fmt.Sprintf("__URL_%d__", idx)
	})
	reps := []struct {
		re   *regexp.Regexp
		repl string
	}{
		{regexp.MustCompile(`(?i)\bgud\b`), "good"},
		{regexp.MustCompile(`(?i)\bgm\b`), "Good morning"},
		{regexp.MustCompile(`(?i)\bga\b`), "Good afternoon"},
		{regexp.MustCompile(`(?i)\bge\b`), "Good evening"},
		{regexp.MustCompile(`(?i)\bu\b`), "you"},
		{regexp.MustCompile(`(?i)\bur\b`), "your"},
		{regexp.MustCompile(`(?i)\br\b`), "are"},
		{regexp.MustCompile(`(?i)\b(?:plz|pls)\b`), "please"},
		{regexp.MustCompile(`(?i)\b(?:thx|thnx|tq)\b`), "thank you"},
		{regexp.MustCompile(`(?i)\bchk\b`), "check"},
		{regexp.MustCompile(`(?i)\bmsg\b`), "message"},
		{regexp.MustCompile(`(?i)\b(?:wtsp|whatup|whatsap)\b`), "WhatsApp"},
		{regexp.MustCompile(`(?i)\b(?:deitlas|detilas|dtls)\b`), "details"},
		{regexp.MustCompile(`(?i)\b(?:requried|reqrd|reqd)\b`), "required"},
		{regexp.MustCompile(`(?i)\bqty\b`), "quantity"},
		{regexp.MustCompile(`(?i)\bqtn\b`), "quotation"},
		{regexp.MustCompile(`(?i)\b(?:delvry|delvery)\b`), "delivery"},
		{regexp.MustCompile(`(?i)\bcatalog\b`), "catalogue"},
		{regexp.MustCompile(`\bi\b`), "I"},
		{regexp.MustCompile(`(?i)\bok\b`), "Okay"},
	}
	for _, rp := range reps {
		masked = rp.re.ReplaceAllString(masked, rp.repl)
	}
	masked = sanitizePlainEnglishGo(masked)
	if len(masked) > 0 && masked[0] >= 'a' && masked[0] <= 'z' {
		masked = strings.ToUpper(masked[:1]) + masked[1:]
	}
	if len(masked) > 0 {
		last := masked[len(masked)-1]
		if last != '.' && last != '!' && last != '?' && !strings.HasSuffix(masked, "__") {
			masked += "."
		}
	}
	for i, u := range urls {
		masked = strings.ReplaceAll(masked, fmt.Sprintf("__URL_%d__", i), u)
	}
	return formatWhatsAppOutboundTextGo(masked)
}

func preservesURLsAndNumbersGo(orig, cand string) bool {
	for _, u := range reAiURLToken.FindAllString(orig, -1) {
		if !strings.Contains(cand, u) {
			return false
		}
	}
	for _, n := range reAiNumberToken.FindAllString(orig, -1) {
		if !strings.Contains(cand, n) {
			return false
		}
	}
	return true
}

func translateToEnglishClaudeGo(ctx context.Context, a *runtime.App, text string, hint convLangHint) map[string]any {
	cleanText := strings.TrimSpace(text)
	if cleanText == "" {
		return nil
	}
	apiKey, _ := resolveSharedAnthropicAPIKeyPG(ctx, a, "client")
	if apiKey == "" {
		return nil
	}
	sys := "Translate the customer's WhatsApp message accurately into simple everyday business English. Always detect the true source language from the message text itself (for Devanagari distinguish Marathi, Hindi, and Nepali carefully; also support Telugu, Tamil, Kannada, Malayalam, Gujarati, Bengali, Punjabi, Odia, Assamese, Urdu, Sinhala, Arabic, Spanish, French, German, Portuguese, Russian, Chinese, Japanese, Korean, Thai, etc. and never blindly copy any script hint). Keep every number, thickness, SKU, rupee amount, and URL untouched. Never return Romanized transliteration. Return ONLY JSON: {\"sourceLanguage\":\"LanguageName\",\"sourceLanguageCode\":\"iso\",\"englishText\":\"English translation\"}"
	hintLabel := fmt.Sprintf("Hint: %s (%s)", hint.LanguageName, hint.LanguageCode)
	if hint.LanguageCode == "und" {
		hintLabel = "Script Hint: " + hint.LanguageName + " (identify exact language from wording)"
	}
	prompt := fmt.Sprintf("%s\nMessage:\n%s", hintLabel, cleanText)
	res := callClaudeHaikuMessagesGo(ctx, claudeCallParams{
		APIKey:          apiKey,
		System:          sys,
		Messages:        []claudeMessageInput{{Role: "user", Content: prompt}},
		MaxTokens:       512,
		DisableThinking: true,
		TimeoutMs:       18000,
	})
	if !res.Ok {
		return nil
	}
	var out struct {
		SourceLanguage     string `json:"sourceLanguage"`
		SourceLanguageCode string `json:"sourceLanguageCode"`
		EnglishText        string `json:"englishText"`
	}
	if !parseClaudeJSONGo(res.Text, &out) || strings.TrimSpace(out.EnglishText) == "" {
		return nil
	}
	en := formatWhatsAppOutboundTextGo(sanitizePlainEnglishGo(out.EnglishText))
	if !isGenuineEnglishCandidateGo(cleanText, en) {
		return nil
	}
	return map[string]any{
		"sourceLanguage":     firstNonEmptyStr(strings.TrimSpace(out.SourceLanguage), hint.LanguageName, "Customer Language"),
		"sourceLanguageCode": strings.ToLower(firstNonEmptyStr(strings.TrimSpace(out.SourceLanguageCode), hint.LanguageCode, "und")),
		"englishText":        en,
		"translatedAt":       time.Now().UTC().Format(time.RFC3339Nano),
	}
}

func translateReplyToLangClaudeGo(ctx context.Context, a *runtime.App, text, targetLang, targetCode, script, custName string) (translated string, source string, durationMs int64) {
	cleanText := strings.TrimSpace(text)
	apiKey, _ := resolveSharedAnthropicAPIKeyPG(ctx, a, "client")
	if apiKey == "" || cleanText == "" {
		return cleanText, "FALLBACK", 0
	}
	sys := "Translate this WhatsApp customer support reply politely and naturally into the target language using respectful everyday business register appropriate for that language (e.g. 'आप / जी' in Hindi, 'तुम्ही' in Marathi, 'మీరు' in Telugu, 'நீங்கள்' in Tamil, 'ನೀವು' in Kannada, 'നിങ്ങൾ' in Malayalam, 'તમે' in Gujarati, 'আপনি' in Bengali, 'ਤੁਸੀਂ' in Punjabi, 'ଆପଣ' in Odia). Keep all product SKUs, numbers, dimensions, rupee amounts, and https:// URLs completely intact. Preserve *single-asterisk* bold. Zero em-dashes. Return ONLY JSON: {\"translatedText\":\"...\"}"
	msg := fmt.Sprintf("Target Language: %s (%s, script=%s)\nCustomer: %s\nStaff Reply:\n%s", targetLang, targetCode, script, custName, cleanText)
	res := callClaudeHaikuMessagesGo(ctx, claudeCallParams{
		APIKey:          apiKey,
		System:          sys,
		Messages:        []claudeMessageInput{{Role: "user", Content: msg}},
		MaxTokens:       700,
		DisableThinking: true,
		TimeoutMs:       18000,
	})
	if !res.Ok {
		return cleanText, "FALLBACK", res.DurationMs
	}
	var out struct {
		TranslatedText string `json:"translatedText"`
	}
	if !parseClaudeJSONGo(res.Text, &out) || strings.TrimSpace(out.TranslatedText) == "" {
		return cleanText, "FALLBACK", res.DurationMs
	}
	tr := formatWhatsAppOutboundTextGo(sanitizePlainEnglishGo(out.TranslatedText))
	if !preservesURLsAndNumbersGo(cleanText, tr) {
		return cleanText, "FALLBACK", res.DurationMs
	}
	return tr, "CLAUDE_CACHED", res.DurationMs
}

func handleConvPolishMessagePG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx) {
	started := time.Now()
	rawText := strings.TrimSpace(anyToStr(ac.Body["text"]))
	if rawText == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Message text cannot be empty."})
		return
	}

	inputHint := detectLangHintGo(rawText)
	custName := strings.TrimSpace(ac.Conv.CustomerName)
	enhancedText := deterministicPolishStaffDraftGo(rawText)
	source := "LOCAL_FALLBACK"

	apiKey, _ := resolveSharedAnthropicAPIKeyPG(ctx, a, "client")
	if apiKey != "" {
		sys := "You are a fast WhatsApp proofreader for Classic Concepts. Fix spelling, shorthand, and punctuation in simple everyday English without adding unstated facts or altering any numbers or URLs. Zero em-dashes or buzzwords. Return ONLY JSON: {\"polished\":\"...\"}"
		res := callClaudeHaikuMessagesGo(ctx, claudeCallParams{
			APIKey:          apiKey,
			System:          sys,
			Messages:        []claudeMessageInput{{Role: "user", Content: rawText}},
			MaxTokens:       512,
			DisableThinking: true,
			TimeoutMs:       15000,
		})
		if res.Ok {
			var parsed struct {
				Polished string `json:"polished"`
			}
			if parseClaudeJSONGo(res.Text, &parsed) && strings.TrimSpace(parsed.Polished) != "" {
				cand := formatWhatsAppOutboundTextGo(sanitizePlainEnglishGo(parsed.Polished))
				if preservesURLsAndNumbersGo(rawText, cand) {
					enhancedText = cand
					source = "CLAUDE_CACHED"
				}
			}
		}
	}

	reqLang := strings.TrimSpace(anyToStr(ac.Body["targetLanguage"]))
	reqCode := strings.ToLower(strings.TrimSpace(anyToStr(ac.Body["targetLanguageCode"])))
	var customerLang map[string]any
	var langObj *convLangHint
	if reqLang != "" && reqCode != "" && reqCode != "en" {
		langObj = &convLangHint{IsNonEnglish: true, LanguageName: reqLang, LanguageCode: reqCode, Script: "NATIVE"}
	} else if det := detectConversationCustomerLangPG(ctx, a, ac.ID); det != nil {
		langObj = det
	} else if inputHint.IsNonEnglish {
		langObj = &inputHint
	}
	if langObj != nil {
		customerLang = map[string]any{
			"languageName": langObj.LanguageName,
			"languageCode": langObj.LanguageCode,
			"script":       langObj.Script,
		}
	}

	var nativeText *string
	if inputHint.IsNonEnglish {
		nt := firstNonEmptyStr(enhancedText, rawText)
		if inputHint.Script == "ROMANIZED" && langObj != nil && langObj.LanguageCode != "en" && langObj.Script == "NATIVE" {
			trNat, _, _ := translateReplyToLangClaudeGo(ctx, a, rawText, langObj.LanguageName, langObj.LanguageCode, "NATIVE", custName)
			if strings.TrimSpace(trNat) != "" {
				nt = strings.TrimSpace(trNat)
			}
		}
		nativeText = &nt
		trEn := translateToEnglishClaudeGo(ctx, a, rawText, inputHint)
		enCand := strings.TrimSpace(anyToStr(trEn["englishText"]))
		if isGenuineEnglishCandidateGo(nt, enCand) {
			enhancedText = enCand
		} else {
			enhancedText = ""
		}
	} else if langObj != nil && langObj.LanguageCode != "en" {
		trNat, _, _ := translateReplyToLangClaudeGo(ctx, a, enhancedText, langObj.LanguageName, langObj.LanguageCode, langObj.Script, custName)
		if strings.TrimSpace(trNat) != "" {
			nt := strings.TrimSpace(trNat)
			nativeText = &nt
		}
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":               true,
		"originalText":     rawText,
		"enhancedText":     enhancedText,
		"changed":          enhancedText != rawText,
		"customerLanguage": customerLang,
		"nativeText":       nativeText,
		"source":           source,
		"durationMs":       time.Since(started).Milliseconds(),
	})
}

func normalizeTranslationTextKeyGo(raw string) string {
	return strings.Join(strings.Fields(strings.ToLower(strings.TrimSpace(raw))), " ")
}

func handleConvTranslateMessagesPG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx) {
	force, _ := ac.Body["force"].(bool)
	reqIDs := anyToStrSlice(ac.Body["messageIds"])
	if len(reqIDs) > 10 {
		reqIDs = reqIDs[:10]
	}

	type noteCapItem struct {
		MessageID       string
		AttachmentIndex int
		Text            string
	}
	var noteCaps []noteCapItem
	switch rawCaps := ac.Body["noteAttachmentCaptions"].(type) {
	case map[string]any:
		for mid, arrVal := range rawCaps {
			cleanMid := strings.TrimSpace(mid)
			if cleanMid == "" {
				continue
			}
			for idx, txt := range anyToStrSlice(arrVal) {
				if txt != "" {
					noteCaps = append(noteCaps, noteCapItem{MessageID: cleanMid, AttachmentIndex: idx, Text: txt})
				}
			}
		}
	case []any:
		for _, item := range rawCaps {
			if m, ok := item.(map[string]any); ok {
				mid := strings.TrimSpace(anyToStr(m["messageId"]))
				txt := strings.TrimSpace(anyToStr(m["text"]))
				idx := 0
				if iv, ok := anyToFloat64(m["attachmentIndex"]); ok {
					idx = int(iv)
				}
				if mid != "" && txt != "" {
					noteCaps = append(noteCaps, noteCapItem{MessageID: mid, AttachmentIndex: idx, Text: txt})
				}
			}
		}
	}

	type msgRow struct {
		id      string
		body    string
		dir     string
		metaRaw *string
	}
	var msgRows []msgRow
	if len(reqIDs) > 0 {
		rows, err := a.Pool.Query(ctx, `
			SELECT id, COALESCE(body, ''), direction, metadata_json
			FROM conversations.messages
			WHERE conversation_id = $1 AND id = ANY($2)
		`, ac.ID, reqIDs)
		if err == nil {
			defer rows.Close()
			for rows.Next() {
				var r msgRow
				if rows.Scan(&r.id, &r.body, &r.dir, &r.metaRaw) == nil {
					msgRows = append(msgRows, r)
				}
			}
		}
	} else {
		rows, err := a.Pool.Query(ctx, `
			SELECT id, COALESCE(body, ''), direction, metadata_json
			FROM conversations.messages
			WHERE conversation_id = $1
			  AND direction IN ('INBOUND', 'OUTBOUND', 'INTERNAL')
			  AND sender_name != 'ACRIO'
			ORDER BY created_at DESC
			LIMIT 12
		`, ac.ID)
		if err == nil {
			defer rows.Close()
			for rows.Next() {
				var r msgRow
				if rows.Scan(&r.id, &r.body, &r.dir, &r.metaRaw) == nil {
					msgRows = append(msgRows, r)
				}
			}
		}
	}

	translations := map[string]any{}
	attTransByMsgID := map[string]map[string]any{}
	failedIDs := make([]string, 0)
	reqSet := map[string]bool{}
	for _, rid := range reqIDs {
		reqSet[rid] = true
	}

	translatedCount := 0
	for _, r := range msgRows {
		meta := map[string]any{}
		if r.metaRaw != nil && strings.TrimSpace(*r.metaRaw) != "" {
			_ = json.Unmarshal([]byte(*r.metaRaw), &meta)
		}
		if existing, ok := meta["aiTranslation"].(map[string]any); ok && !force {
			en := anyToStr(existing["englishText"])
			if isGenuineEnglishCandidateGo(r.body, en) {
				translations[r.id] = existing
				continue
			}
		}
		hint := detectLangHintGo(r.body)
		shouldTr := hint.IsNonEnglish || reqSet[r.id] || force
		if !shouldTr || len(strings.TrimSpace(r.body)) < 2 || translatedCount >= 6 {
			continue
		}
		tr := translateToEnglishClaudeGo(ctx, a, r.body, hint)
		translatedCount++
		if tr == nil {
			failedIDs = append(failedIDs, r.id)
			continue
		}
		dirTag := "INBOUND_TO_EN"
		if r.dir == "OUTBOUND" {
			dirTag = "OUTBOUND_NATIVE"
		}
		tr["direction"] = dirTag
		translations[r.id] = tr
		meta["aiTranslation"] = tr
		mb, _ := json.Marshal(meta)
		_, _ = a.Pool.Exec(ctx, `UPDATE conversations.messages SET metadata_json = $1 WHERE id = $2 AND conversation_id = $3`, string(mb), r.id, ac.ID)
	}

	for _, capItem := range noteCaps {
		if translatedCount >= 8 {
			break
		}
		var metaRaw *string
		if a.Pool.QueryRow(ctx, `SELECT metadata_json FROM conversations.messages WHERE id = $1 AND conversation_id = $2 LIMIT 1`, capItem.MessageID, ac.ID).Scan(&metaRaw) != nil {
			continue
		}
		meta := map[string]any{}
		if metaRaw != nil && strings.TrimSpace(*metaRaw) != "" {
			_ = json.Unmarshal([]byte(*metaRaw), &meta)
		}
		attTrans, _ := meta["attachmentTranslations"].(map[string]any)
		if attTrans == nil {
			attTrans = map[string]any{}
		}
		normKey := normalizeTranslationTextKeyGo(capItem.Text)
		idxKey := strconv.Itoa(capItem.AttachmentIndex)
		var existing map[string]any
		if m, ok := attTrans[normKey].(map[string]any); ok {
			existing = m
		} else if m, ok := attTrans[idxKey].(map[string]any); ok {
			existing = m
		}
		if existing != nil && !force {
			en := anyToStr(existing["englishText"])
			if isGenuineEnglishCandidateGo(capItem.Text, en) {
				if attTransByMsgID[capItem.MessageID] == nil {
					attTransByMsgID[capItem.MessageID] = map[string]any{}
				}
				attTransByMsgID[capItem.MessageID][normKey] = existing
				continue
			}
		}
		hint := detectLangHintGo(capItem.Text)
		tr := translateToEnglishClaudeGo(ctx, a, capItem.Text, hint)
		translatedCount++
		if tr == nil {
			failedIDs = append(failedIDs, capItem.MessageID)
			continue
		}
		tr["direction"] = "INBOUND_TO_EN"
		attTrans[normKey] = tr
		meta["attachmentTranslations"] = attTrans
		mb, _ := json.Marshal(meta)
		_, _ = a.Pool.Exec(ctx, `UPDATE conversations.messages SET metadata_json = $1 WHERE id = $2 AND conversation_id = $3`, string(mb), capItem.MessageID, ac.ID)
		if attTransByMsgID[capItem.MessageID] == nil {
			attTransByMsgID[capItem.MessageID] = map[string]any{}
		}
		attTransByMsgID[capItem.MessageID][normKey] = tr
	}
	if translatedCount > 0 {
		invalidateConversationDetailCachePG(a, ac.ID)
	}

	var customerLang any
	if det := detectConversationCustomerLangPG(ctx, a, ac.ID); det != nil {
		customerLang = map[string]any{
			"languageCode": det.LanguageCode,
			"languageName": det.LanguageName,
			"script":       det.Script,
		}
	}

	resp := map[string]any{
		"ok":                            true,
		"translations":                  translations,
		"attachmentTranslationsByMsgId": attTransByMsgID,
		"customerLanguage":              customerLang,
		"failedIds":                     failedIDs,
	}
	if force && (len(reqIDs) > 0 || len(noteCaps) > 0) && len(translations) == 0 && len(attTransByMsgID) == 0 {
		resp["error"] = "Translation service is busy or unavailable right now. Please try again."
	}
	runtime.WriteJSON(w, http.StatusOK, resp)
}

func handleConvTranslateDraftPG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx) {
	rawText := strings.TrimSpace(anyToStr(ac.Body["text"]))
	if rawText == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Reply text cannot be empty."})
		return
	}

	targetLang := strings.TrimSpace(anyToStr(ac.Body["targetLanguage"]))
	targetCode := strings.ToLower(strings.TrimSpace(anyToStr(ac.Body["targetLanguageCode"])))
	script := strings.ToUpper(strings.TrimSpace(anyToStr(ac.Body["script"])))
	if targetLang == "" || targetCode == "" {
		if det := detectConversationCustomerLangPG(ctx, a, ac.ID); det != nil {
			targetLang = firstNonEmptyStr(targetLang, det.LanguageName)
			targetCode = firstNonEmptyStr(targetCode, det.LanguageCode)
			script = firstNonEmptyStr(script, det.Script)
		}
	}
	targetLang = firstNonEmptyStr(targetLang, "Hindi")
	targetCode = firstNonEmptyStr(targetCode, "hi")
	if script != "ROMANIZED" {
		script = "NATIVE"
	}

	if targetCode == "en" {
		tr := translateToEnglishClaudeGo(ctx, a, rawText, detectLangHintGo(rawText))
		enText := rawText
		src := "FALLBACK"
		if tr != nil && anyToStr(tr["englishText"]) != "" {
			enText = anyToStr(tr["englishText"])
			src = "CLAUDE_CACHED"
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":                 true,
			"translatedText":     enText,
			"targetLanguage":     "English",
			"targetLanguageCode": "en",
			"source":             src,
		})
		return
	}

	trText, src, durMs := translateReplyToLangClaudeGo(ctx, a, rawText, targetLang, targetCode, script, ac.Conv.CustomerName)
	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":                 true,
		"translatedText":     trText,
		"targetLanguage":     targetLang,
		"targetLanguageCode": targetCode,
		"source":             src,
		"durationMs":         durMs,
	})
}

func resolveMessageMediaBytesGo(ctx context.Context, a *runtime.App, meta map[string]any) (data []byte, fileName string, mimeType string, caption string, ok bool) {
	nested, _ := meta["media"].(map[string]any)
	rawURL := firstNonEmptyStr(anyToStr(nested["downloadUrl"]), anyToStr(nested["download_url"]), anyToStr(nested["url"]))
	mediaID := firstNonEmptyStr(anyToStr(nested["mediaId"]), anyToStr(nested["media_id"]), anyToStr(meta["mediaId"]), anyToStr(meta["media_id"]))
	if mediaID == "" && strings.Contains(rawURL, "/api/media/") {
		idx := strings.Index(strings.ToLower(rawURL), "/api/media/")
		part := rawURL[idx+len("/api/media/"):]
		if q := strings.IndexAny(part, "?#/"); q >= 0 {
			part = part[:q]
		}
		if dec, err := url.PathUnescape(part); err == nil {
			mediaID = strings.TrimSpace(dec)
		} else {
			mediaID = strings.TrimSpace(part)
		}
	}
	fileName = firstNonEmptyStr(anyToStr(nested["filename"]), anyToStr(nested["fileName"]), anyToStr(meta["filename"]), anyToStr(meta["fileName"]), mediaID, "attachment")
	mimeType = firstNonEmptyStr(anyToStr(nested["mimeType"]), anyToStr(nested["mime_type"]), anyToStr(meta["mimeType"]), anyToStr(meta["mime_type"]), "application/octet-stream")
	caption = firstNonEmptyStr(anyToStr(nested["caption"]), anyToStr(meta["caption"]))
	if mediaID == "" {
		return nil, fileName, mimeType, caption, false
	}

	if strings.Contains(mediaID, "..") || strings.ContainsAny(mediaID, `/\`) {
		return nil, fileName, mimeType, caption, false
	}
	safeID := reSafeFilenameChars.ReplaceAllString(mediaID, "_")
	if a.Cfg != nil && a.Cfg.UploadsDir != "" && safeID != "" {
		for _, candidate := range []string{safeID} {
			metaPath := filepath.Join(a.Cfg.UploadsDir, candidate+".json")
			if rawMeta, err := os.ReadFile(metaPath); err == nil {
				var lm localMediaMeta
				if json.Unmarshal(rawMeta, &lm) == nil && lm.StoredFileName != "" {
					if bin, err := os.ReadFile(filepath.Join(a.Cfg.UploadsDir, filepath.Base(lm.StoredFileName))); err == nil {
						return bin, firstNonEmptyStr(lm.FileName, fileName), firstNonEmptyStr(lm.MimeType, mimeType), caption, true
					}
				}
			}
		}
	}

	if !strings.HasPrefix(mediaID, "local_") && !strings.HasPrefix(mediaID, "sim_") {
		fb := a.GetFacebookConfig(ctx)
		token := strings.TrimSpace(fb.SystemUserAccessToken)
		if token != "" {
			reqCtx, cancel := context.WithTimeout(ctx, 18*time.Second)
			defer cancel()
			infoReq, _ := http.NewRequestWithContext(reqCtx, http.MethodGet, "https://graph.facebook.com/v21.0/"+url.PathEscape(mediaID), nil)
			if infoReq != nil {
				infoReq.Header.Set("Authorization", "Bearer "+token)
				client := sharedHTTPClient(18 * time.Second)
				if infoResp, err := client.Do(infoReq); err == nil {
					var info struct {
						URL      string `json:"url"`
						MimeType string `json:"mime_type"`
					}
					_ = json.NewDecoder(io.LimitReader(infoResp.Body, 256*1024)).Decode(&info)
					_ = infoResp.Body.Close()
					if info.URL != "" && isAllowedMetaCdnURL(info.URL) {
						dlReq, _ := http.NewRequestWithContext(reqCtx, http.MethodGet, info.URL, nil)
						if dlReq != nil {
							dlReq.Header.Set("Authorization", "Bearer "+token)
							if dlResp, err := client.Do(dlReq); err == nil && dlResp.StatusCode >= 200 && dlResp.StatusCode < 300 {
								bin, err := io.ReadAll(io.LimitReader(dlResp.Body, 32<<20))
								_ = dlResp.Body.Close()
								if err == nil && len(bin) > 0 {
									mm := firstNonEmptyStr(info.MimeType, mimeType)
									if a.Cfg != nil && a.Cfg.UploadsDir != "" {
										persistMediaAsync(a.Cfg.UploadsDir, safeID, fileName, mm, bin)
									}
									return bin, fileName, mm, caption, true
								}
							}
						}
					}
				}
			}
		}
	}

	return nil, fileName, mimeType, caption, false
}

func resolveVoiceSttKeysPG(ctx context.Context, a *runtime.App) (groqKey, openAiKey string) {
	if a != nil && a.Pool != nil {
		var rawJSON string
		if a.Pool.QueryRow(ctx, `SELECT value_json FROM core_auth.setup_state WHERE key = 'voice_stt_config' LIMIT 1`).Scan(&rawJSON) == nil && rawJSON != "" {
			var parsed struct {
				OpenAIKey string `json:"openaiApiKey"`
				GroqKey   string `json:"groqApiKey"`
			}
			if json.Unmarshal([]byte(rawJSON), &parsed) == nil {
				groqKey = strings.TrimSpace(parsed.GroqKey)
				openAiKey = strings.TrimSpace(parsed.OpenAIKey)
			}
		}
	}
	if a != nil && a.Cfg != nil {
		if groqKey == "" {
			groqKey = strings.TrimSpace(a.Cfg.GroqApiKey)
		}
		if openAiKey == "" {
			openAiKey = strings.TrimSpace(a.Cfg.OpenAiApiKey)
		}
	}
	return groqKey, openAiKey
}

func callWhisperSttGo(ctx context.Context, endpoint, apiKey, model string, audioBytes []byte, fileName, mimeType string) (string, error) {
	var buf bytes.Buffer
	mw := multipart.NewWriter(&buf)
	_ = mw.WriteField("model", model)
	_ = mw.WriteField("prompt", "Classic Concepts Acrylic, Classic Edge 53. Acrylic sheet, PMMA, thickness in mm, podium, display stand, quotation, Hyderabad.")
	h := make(textproto.MIMEHeader)
	cleanFN := filepath.Base(firstNonEmptyStr(fileName, "voice.ogg"))
	h.Set("Content-Disposition", fmt.Sprintf(`form-data; name="file"; filename="%s"`, strings.ReplaceAll(cleanFN, `"`, "")))
	h.Set("Content-Type", firstNonEmptyStr(strings.Split(mimeType, ";")[0], "audio/ogg"))
	part, err := mw.CreatePart(h)
	if err != nil {
		return "", err
	}
	if _, err := part.Write(audioBytes); err != nil {
		return "", err
	}
	_ = mw.Close()

	reqCtx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, endpoint, &buf)
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)
	req.Header.Set("Content-Type", mw.FormDataContentType())

	client := sharedHTTPClient(45 * time.Second)
	resp, err := client.Do(req)
	if err != nil {
		return "", err
	}
	respBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	_ = resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("STT HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(respBytes)))
	}
	var parsed struct {
		Text string `json:"text"`
	}
	if json.Unmarshal(respBytes, &parsed) != nil || strings.TrimSpace(parsed.Text) == "" {
		return "", fmt.Errorf("Empty STT transcript returned")
	}
	return strings.TrimSpace(parsed.Text), nil
}

func handleConvTranscribeVoiceNotePG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx) {
	msgID := strings.TrimSpace(anyToStr(ac.Body["messageId"]))
	if msgID == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "messageId is required."})
		return
	}
	var metaRaw *string
	if a.Pool.QueryRow(ctx, `SELECT metadata_json FROM conversations.messages WHERE id = $1 AND conversation_id = $2 LIMIT 1`, msgID, ac.ID).Scan(&metaRaw) != nil {
		runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Message not found."})
		return
	}
	meta := map[string]any{}
	if metaRaw != nil && strings.TrimSpace(*metaRaw) != "" {
		_ = json.Unmarshal([]byte(*metaRaw), &meta)
	}

	audioBytes, fileName, mimeType, _, foundBytes := resolveMessageMediaBytesGo(ctx, a, meta)
	existingVT, _ := meta["voiceTranscript"].(map[string]any)
	rawTranscript := strings.TrimSpace(anyToStr(existingVT["transcript"]))
	sttModel := firstNonEmptyStr(anyToStr(existingVT["model"]), lockedClaudeModel)

	if foundBytes {
		groqKey, openAiKey := resolveVoiceSttKeysPG(ctx, a)
		if groqKey == "" && openAiKey == "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":               false,
				"needsProviderKey": true,
				"error":            "Add a Groq or OpenAI voice key in Settings to transcribe voice notes.",
			})
			return
		}
		var sttErr error
		if groqKey != "" {
			rawTranscript, sttErr = callWhisperSttGo(ctx, "https://api.groq.com/openai/v1/audio/transcriptions", groqKey, "whisper-large-v3-turbo", audioBytes, fileName, mimeType)
			sttModel = "whisper-large-v3-turbo"
		}
		if (rawTranscript == "" || sttErr != nil) && openAiKey != "" {
			rawTranscript, sttErr = callWhisperSttGo(ctx, "https://api.openai.com/v1/audio/transcriptions", openAiKey, "gpt-4o-mini-transcribe", audioBytes, fileName, mimeType)
			sttModel = "gpt-4o-mini-transcribe"
		}
		if sttErr != nil && rawTranscript == "" {
			runtime.WriteJSON(w, http.StatusBadGateway, map[string]any{
				"ok":    false,
				"error": sttErr.Error(),
			})
			return
		}
	} else if rawTranscript == "" {
		runtime.WriteJSON(w, http.StatusNotFound, map[string]any{
			"ok":    false,
			"error": "Voice note audio file is not available locally.",
		})
		return
	}

	hint := detectLangHintGo(rawTranscript)
	engSummary := sanitizePlainEnglishGo(rawTranscript)
	engTranslation := engSummary
	detectedLang := hint.LanguageName
	var keySpecs []string
	apiKey, _ := resolveSharedAnthropicAPIKeyPG(ctx, a, "client")
	if apiKey != "" {
		sys := "Clean and translate this voice note transcript into simple everyday English for Classic Concepts staff. Fix phonetic errors on acrylic specs carefully without inventing numbers. Zero em-dashes or AI buzzwords. Return ONLY JSON: {\"detectedLanguage\":\"...\",\"englishSummary\":\"2 crisp sentences\",\"englishTranslation\":\"Complete English translation\",\"keySpecs\":[]}"
		res := callClaudeHaikuMessagesGo(ctx, claudeCallParams{
			APIKey:          apiKey,
			System:          sys,
			Messages:        []claudeMessageInput{{Role: "user", Content: rawTranscript}},
			MaxTokens:       1024,
			DisableThinking: true,
			TimeoutMs:       24000,
		})
		if res.Ok {
			var parsed struct {
				DetectedLanguage   string   `json:"detectedLanguage"`
				EnglishSummary     string   `json:"englishSummary"`
				EnglishTranslation string   `json:"englishTranslation"`
				KeySpecs           []string `json:"keySpecs"`
			}
			if parseClaudeJSONGo(res.Text, &parsed) {
				detectedLang = firstNonEmptyStr(strings.TrimSpace(parsed.DetectedLanguage), detectedLang)
				engSummary = firstNonEmptyStr(sanitizePlainEnglishGo(parsed.EnglishSummary), engSummary)
				engTranslation = firstNonEmptyStr(sanitizePlainEnglishGo(parsed.EnglishTranslation), engSummary)
				for _, s := range parsed.KeySpecs {
					if cs := sanitizePlainEnglishGo(strings.TrimSpace(s)); cs != "" {
						keySpecs = append(keySpecs, cs)
					}
				}
			}
		}
	}

	nextVT := map[string]any{
		"transcript":         rawTranscript,
		"englishSummary":     engSummary,
		"requirementSummary": engSummary,
		"englishTranslation": engTranslation,
		"detectedLanguage":   detectedLang,
		"needsTranslation":   hint.IsNonEnglish,
		"keySpecs":           keySpecs,
		"transcribedAt":      time.Now().UTC().Format(time.RFC3339Nano),
		"model":              sttModel,
	}
	meta["voiceTranscript"] = nextVT
	mb, _ := json.Marshal(meta)
	_, _ = a.Pool.Exec(ctx, `UPDATE conversations.messages SET metadata_json = $1 WHERE id = $2`, string(mb), msgID)
	invalidateConversationDetailCachePG(a, ac.ID)
	if a.Hub != nil {
		a.Hub.Emit("conversation:updated", map[string]any{"conversationId": ac.ID})
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":              true,
		"voiceTranscript": nextVT,
	})
}

func detectImageOrPdfMimeGo(bin []byte) string {
	if len(bin) >= 4 && bin[0] == 0x25 && bin[1] == 0x50 && bin[2] == 0x44 && bin[3] == 0x46 {
		return "application/pdf"
	}
	if len(bin) >= 3 && bin[0] == 0xff && bin[1] == 0xd8 && bin[2] == 0xff {
		return "image/jpeg"
	}
	if len(bin) >= 8 && bin[0] == 0x89 && bin[1] == 0x50 && bin[2] == 0x4e && bin[3] == 0x47 &&
		bin[4] == 0x0d && bin[5] == 0x0a && bin[6] == 0x1a && bin[7] == 0x0a {
		return "image/png"
	}
	if len(bin) >= 12 && string(bin[:4]) == "RIFF" && string(bin[8:12]) == "WEBP" {
		return "image/webp"
	}
	if len(bin) >= 6 && (string(bin[:6]) == "GIF87a" || string(bin[:6]) == "GIF89a") {
		return "image/gif"
	}
	return ""
}

func handleConvExtractMediaSpecsPG(ctx context.Context, a *runtime.App, w http.ResponseWriter, ac *convActionCtx) {
	msgID := strings.TrimSpace(anyToStr(ac.Body["messageId"]))
	if msgID == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "messageId is required."})
		return
	}
	var body string
	var metaRaw *string
	if a.Pool.QueryRow(ctx, `SELECT COALESCE(body, ''), metadata_json FROM conversations.messages WHERE id = $1 AND conversation_id = $2 LIMIT 1`, msgID, ac.ID).Scan(&body, &metaRaw) != nil {
		runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Message not found."})
		return
	}
	meta := map[string]any{}
	if metaRaw != nil && strings.TrimSpace(*metaRaw) != "" {
		_ = json.Unmarshal([]byte(*metaRaw), &meta)
	}
	bin, fileName, mimeType, caption, found := resolveMessageMediaBytesGo(ctx, a, meta)
	if !found {
		runtime.WriteJSON(w, http.StatusNotFound, map[string]any{"ok": false, "error": "Attachment file is not available locally."})
		return
	}

	apiKey, _ := resolveSharedAnthropicAPIKeyPG(ctx, a, "client")
	if apiKey == "" {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Anthropic API key is not configured."})
		return
	}

	b64Data := base64.StdEncoding.EncodeToString(bin)
	if len(b64Data) > 5*1024*1024 {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
			"ok":    false,
			"error": "This file is larger than 3.7 MB, so it cannot be scanned automatically. Please upload a smaller image or PDF.",
		})
		return
	}

	sniffedMime := detectImageOrPdfMimeGo(bin)
	baseMime := sniffedMime
	if baseMime == "" {
		baseMime = strings.ToLower(strings.TrimSpace(strings.Split(mimeType, ";")[0]))
		if baseMime == "image/jpg" {
			baseMime = "image/jpeg"
		}
	}
	blockType := "image"
	switch baseMime {
	case "application/pdf":
		blockType = "document"
	case "image/jpeg", "image/png", "image/webp", "image/gif":
	default:
		if strings.HasSuffix(strings.ToLower(fileName), ".pdf") {
			baseMime = "application/pdf"
			blockType = "document"
		} else {
			baseMime = "image/jpeg"
		}
	}

	payload := map[string]any{
		"model":      lockedClaudeModel,
		"max_tokens": 900,
		"system":     "Extract acrylic fabrication specs from this customer sketch/photo/PDF in simple everyday English. Leave blank for missing details. Return ONLY JSON: {\"productType\":\"\",\"material\":\"\",\"thickness\":\"\",\"dimensions\":\"\",\"quantity\":\"\",\"finishOrColor\":\"\",\"deliveryCity\":\"\",\"customNotes\":\"\",\"missingDetails\":[]}",
		"messages": []map[string]any{
			{
				"role": "user",
				"content": []map[string]any{
					{
						"type": blockType,
						"source": map[string]any{
							"type":       "base64",
							"media_type": baseMime,
							"data":       b64Data,
						},
					},
					{
						"type": "text",
						"text": fmt.Sprintf("Filename: %s\nCaption: %s", fileName, firstNonEmptyStr(caption, body)),
					},
				},
			},
		},
	}
	rawBody, _ := json.Marshal(payload)
	reqCtx, cancel := context.WithTimeout(ctx, 28*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, "https://api.anthropic.com/v1/messages", bytes.NewReader(rawBody))
	if err != nil {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("x-api-key", apiKey)
	req.Header.Set("anthropic-version", "2023-06-01")

	client := sharedHTTPClient(28 * time.Second)
	resp, err := client.Do(req)
	if err != nil {
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	respBytes, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	_ = resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		var errEnv struct {
			Error struct {
				Message string `json:"message"`
				Type    string `json:"type"`
			} `json:"error"`
		}
		_ = json.Unmarshal(respBytes, &errEnv)
		detail := strings.TrimSpace(errEnv.Error.Message)
		log.Printf("[extract_media_specs] Anthropic HTTP %d (msgId=%s mime=%s): %s", resp.StatusCode, msgID, baseMime, firstNonEmptyStr(detail, string(respBytes)))
		msg := fmt.Sprintf("Could not read this file right now (AI error %d).", resp.StatusCode)
		if detail != "" {
			msg = fmt.Sprintf("Could not read this file: %s", detail)
		}
		runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": msg})
		return
	}

	var parsed struct {
		Content []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"content"`
	}
	_ = json.Unmarshal(respBytes, &parsed)
	combinedText := ""
	for _, c := range parsed.Content {
		if c.Type == "text" {
			combinedText += c.Text
		}
	}
	specs := map[string]any{
		"productType":    "",
		"material":       "",
		"thickness":      "",
		"dimensions":     "",
		"quantity":       "",
		"finishOrColor":  "",
		"deliveryCity":   "",
		"customNotes":    "",
		"missingDetails": []string{},
		"extractedAt":    time.Now().UTC().Format(time.RFC3339Nano),
		"model":          lockedClaudeModel,
	}
	var parsedSpecs map[string]any
	if parseClaudeJSONGo(combinedText, &parsedSpecs) {
		for _, k := range []string{"productType", "material", "thickness", "dimensions", "quantity", "finishOrColor", "deliveryCity", "customNotes"} {
			if s := sanitizePlainEnglishGo(anyToStr(parsedSpecs[k])); s != "" {
				specs[k] = s
			}
		}
		if md := anyToStrSlice(parsedSpecs["missingDetails"]); len(md) > 0 {
			cleanMd := make([]string, 0, len(md))
			for _, item := range md {
				if s := sanitizePlainEnglishGo(item); s != "" {
					cleanMd = append(cleanMd, s)
				}
			}
			specs["missingDetails"] = cleanMd
		}
	}

	meta["extractedSpecs"] = specs
	mb, _ := json.Marshal(meta)
	_, _ = a.Pool.Exec(ctx, `UPDATE conversations.messages SET metadata_json = $1 WHERE id = $2`, string(mb), msgID)
	invalidateConversationDetailCachePG(a, ac.ID)
	if a.Hub != nil {
		a.Hub.Emit("conversation:updated", map[string]any{"conversationId": ac.ID})
	}
	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":             true,
		"extractedSpecs": specs,
	})
}
