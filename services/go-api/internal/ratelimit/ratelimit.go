package ratelimit

import (
	"math"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

const maxRateLimitKeys = 10000

type bucketEntry struct {
	count   int
	resetAt time.Time
}

type Limiter struct {
	mu      sync.Mutex
	buckets map[string]*bucketEntry
}

func NewLimiter() *Limiter {
	return &Limiter{
		buckets: make(map[string]*bucketEntry),
	}
}

func ExtractClientIP(r *http.Request) string {
	if cf := strings.TrimSpace(r.Header.Get("cf-connecting-ip")); cf != "" {
		return cf
	}
	if xff := strings.TrimSpace(r.Header.Get("x-forwarded-for")); xff != "" {
		parts := strings.Split(xff, ",")
		if len(parts) > 0 {
			if first := strings.TrimSpace(parts[0]); first != "" {
				return first
			}
		}
	}
	if xri := strings.TrimSpace(r.Header.Get("x-real-ip")); xri != "" {
		return xri
	}
	if host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr)); err == nil && host != "" {
		return host
	}
	return "127.0.0.1"
}

// Allow returns (allowed, retryAfterSeconds).
func (l *Limiter) Allow(bucket string, ip string, maxRequests int, window time.Duration) (bool, int) {
	now := time.Now()
	key := bucket + ":" + ip

	l.mu.Lock()
	defer l.mu.Unlock()

	entry, ok := l.buckets[key]
	if !ok || !now.Before(entry.resetAt) {
		if len(l.buckets) >= maxRateLimitKeys {
			for k, v := range l.buckets {
				if !now.Before(v.resetAt) {
					delete(l.buckets, k)
				}
				if len(l.buckets) < int(float64(maxRateLimitKeys)*0.8) {
					break
				}
			}
			for k := range l.buckets {
				if len(l.buckets) < maxRateLimitKeys {
					break
				}
				delete(l.buckets, k)
			}
		}
		l.buckets[key] = &bucketEntry{
			count:   1,
			resetAt: now.Add(window),
		}
		return true, 0
	}

	entry.count++
	if entry.count > maxRequests {
		retryAfter := int(math.Ceil(entry.resetAt.Sub(now).Seconds()))
		if retryAfter < 1 {
			retryAfter = 1
		}
		return false, retryAfter
	}
	return true, 0
}
