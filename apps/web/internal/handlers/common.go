package handlers

import (
	"crypto/rand"
	"encoding/hex"
	"strings"
	"time"
)

var istLocation = time.FixedZone("Asia/Kolkata", 5*3600+30*60)

func parseISOAny(raw string) (time.Time, error) {
	if t, err := time.Parse(time.RFC3339Nano, raw); err == nil {
		return t, nil
	}
	if t, err := time.Parse(time.RFC3339, raw); err == nil {
		return t, nil
	}
	return time.Parse("2006-01-02 15:04:05", raw)
}

func endOfTodayIstUtcIso(now time.Time) string {
	local := now.In(istLocation)
	endLocal := time.Date(local.Year(), local.Month(), local.Day(), 23, 59, 59, 999_000_000, istLocation)
	return endLocal.UTC().Format("2006-01-02T15:04:05.000Z")
}

func phoneSuffix10(raw string) string {
	var b strings.Builder
	for i := 0; i < len(raw); i++ {
		c := raw[i]
		if c >= '0' && c <= '9' {
			b.WriteByte(c)
		}
	}
	digits := b.String()
	if len(digits) >= 10 {
		return digits[len(digits)-10:]
	}
	return digits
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

func randomHexID(prefix string, numBytes int) string {
	b := make([]byte, numBytes)
	_, _ = rand.Read(b)
	return prefix + hex.EncodeToString(b)
}

func anyToStrSlice(v any) []string {
	raw, ok := v.([]any)
	if !ok {
		return nil
	}
	out := make([]string, 0, len(raw))
	for _, item := range raw {
		if item == nil {
			continue
		}
		if s := strings.TrimSpace(anyToStr(item)); s != "" {
			out = append(out, s)
		}
	}
	return out
}
