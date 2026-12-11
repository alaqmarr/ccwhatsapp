package handlers

import (
	"net/http"
	"time"
)

var sharedPooledTransport = &http.Transport{
	Proxy:                 http.ProxyFromEnvironment,
	MaxIdleConns:          128,
	MaxIdleConnsPerHost:   32,
	IdleConnTimeout:       90 * time.Second,
	TLSHandshakeTimeout:   10 * time.Second,
	ExpectContinueTimeout: 1 * time.Second,
	ForceAttemptHTTP2:     true,
}

// sharedHTTPClient reuses pooled keep-alive TLS sockets while enforcing each caller's timeout.
func sharedHTTPClient(timeout time.Duration) *http.Client {
	return &http.Client{
		Transport: sharedPooledTransport,
		Timeout:   timeout,
	}
}
