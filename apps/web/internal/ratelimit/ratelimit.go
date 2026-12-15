package ratelimit

import (
	"math"
	"net"
	"net/http"
	"os"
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

func parseRemoteIP(r *http.Request) net.IP {
	raw := strings.TrimSpace(r.RemoteAddr)
	if raw == "" {
		return nil
	}
	if host, _, err := net.SplitHostPort(raw); err == nil && host != "" {
		raw = host
	}
	return net.ParseIP(strings.TrimSpace(raw))
}

func isTrustedProxyIP(ip net.IP) bool {
	if ip == nil {
		return false
	}
	if ip.IsLoopback() {
		return true
	}
	raw := strings.TrimSpace(os.Getenv("TRUSTED_PROXY_IPS"))
	if raw == "" {
		return false
	}
	for _, entry := range strings.Split(raw, ",") {
		c := strings.TrimSpace(entry)
		if c == "" {
			continue
		}
		if strings.Contains(c, "/") {
			if _, cidr, err := net.ParseCIDR(c); err == nil && cidr != nil && cidr.Contains(ip) {
				return true
			}
		} else if parsed := net.ParseIP(c); parsed != nil && parsed.Equal(ip) {
			return true
		}
	}
	return false
}

func ExtractClientIP(r *http.Request) string {
	remoteIP := parseRemoteIP(r)
	trustProxyHeaders := remoteIP != nil && isTrustedProxyIP(remoteIP)
	if trustProxyHeaders {
		if strings.TrimSpace(os.Getenv("TRUST_CLOUDFLARE_HEADERS")) != "0" {
			if cf := strings.TrimSpace(r.Header.Get("cf-connecting-ip")); cf != "" {
				if parsed := net.ParseIP(cf); parsed != nil {
					return parsed.String()
				}
			}
		}
		if xff := strings.TrimSpace(r.Header.Get("x-forwarded-for")); xff != "" {
			parts := strings.Split(xff, ",")
			// Walk right-to-left so spoofed leftmost hops cannot override the IP seen by our trusted proxy
			for i := len(parts) - 1; i >= 0; i-- {
				cand := strings.TrimSpace(parts[i])
				if cand == "" {
					continue
				}
				if parsed := net.ParseIP(cand); parsed != nil && !isTrustedProxyIP(parsed) {
					return parsed.String()
				}
			}
			for i := len(parts) - 1; i >= 0; i-- {
				cand := strings.TrimSpace(parts[i])
				if parsed := net.ParseIP(cand); parsed != nil {
					return parsed.String()
				}
			}
		}
		if xri := strings.TrimSpace(r.Header.Get("x-real-ip")); xri != "" {
			if parsed := net.ParseIP(xri); parsed != nil {
				return parsed.String()
			}
		}
	}
	if remoteIP != nil {
		return remoteIP.String()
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
