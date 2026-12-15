package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"ccwhatsapp-web/internal/ratelimit"
	"ccwhatsapp-web/internal/runtime"
)

var rateClickSem = make(chan struct{}, 32)

const notConfiguredRatingHTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Classic Concepts Rating Link</title>
    <link rel="icon" type="image/png" href="/classic-concepts-icon.png" />
    <style>
      body {
        margin: 0;
        min-height: 100dvh;
        display: flex;
        align-items: center;
        justify-content: center;
        background: #fafafa;
        color: #171717;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        padding: 24px;
      }
      .card {
        width: 100%;
        max-width: 440px;
        background: #ffffff;
        border: 1px solid #e5e5e5;
        border-radius: 18px;
        padding: 28px;
        box-shadow: 0 10px 30px rgba(23, 23, 23, 0.06);
        text-align: center;
      }
      .badge {
        display: inline-block;
        padding: 4px 12px;
        border-radius: 999px;
        background: #e8f5f0;
        color: #008069;
        font-size: 12px;
        font-weight: 600;
        margin-bottom: 14px;
      }
      h1 {
        margin: 0 0 8px;
        font-size: 20px;
        font-weight: 700;
      }
      p {
        margin: 0 0 20px;
        font-size: 14px;
        line-height: 1.5;
        color: #525252;
      }
      a.btn {
        display: inline-block;
        padding: 10px 18px;
        border-radius: 10px;
        background: #008069;
        color: #ffffff;
        text-decoration: none;
        font-size: 13px;
        font-weight: 600;
      }
      a.btn:hover {
        background: #006b57;
      }
      a.btn:focus-visible {
        outline: 2px solid #008069;
        outline-offset: 2px;
      }
    </style>
  </head>
  <body>
    <main class="card">
      <div style="display:flex;align-items:center;justify-content:center;gap:12px;margin-bottom:14px;flex-wrap:wrap;">
        <img src="/classic-concepts-logo-light.png" alt="Classic Concepts" style="height:30px;width:auto;object-fit:contain;" />
        <span style="width:1px;height:20px;background:#e5e5e5;display:inline-block;"></span>
        <img src="/classic-edge-logo.png" alt="Classic Edge 53" style="height:24px;width:auto;object-fit:contain;" />
      </div>
      <div class="badge">Classic Concepts &amp; Classic Edge 53</div>
      <h1>Customer rating link is being updated</h1>
      <p>
        We are setting up our customer review destination link right now. Thank you for choosing Classic Concepts and Classic Edge 53.
      </p>
      <a class="btn" href="https://www.classicconcepts.in">Visit classicconcepts.in</a>
    </main>
  </body>
</html>`

type platformSettingsRecord struct {
	RatingRedirectURL string  `json:"ratingRedirectUrl"`
	RatingClickCount  int64   `json:"ratingClickCount"`
	LastRatingClickAt *string `json:"lastRatingClickAt"`
	UpdatedAt         *string `json:"updatedAt"`
	UpdatedByName     *string `json:"updatedByName"`
}

func validateRatingRedirectURLWithError(raw string) (string, string) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", ""
	}
	if strings.ContainsAny(trimmed, "\r\n\x00 ") {
		return "", "Please enter a valid web address without spaces."
	}
	candidate := trimmed
	if !strings.Contains(trimmed, "://") && !strings.Contains(trimmed, ":") {
		candidate = "https://" + trimmed
	}
	parsed, err := url.Parse(candidate)
	if err != nil {
		return "", "Please enter a valid link starting with https:// (for example https://g.page/r/...)."
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "https" && scheme != "http" {
		return "", "Only standard web links (https:// or http://) are allowed."
	}
	host := strings.ToLower(parsed.Hostname())
	if host == "" || (!strings.Contains(host, ".") && host != "localhost") {
		return "", "Please enter a complete website link with a domain name."
	}
	if host == "rate.ccapl.cc" || host == "rate.ccapl.in" {
		return "", "Target link cannot point back to rate.ccapl.cc. Enter your Google Review or feedback page URL instead."
	}
	return parsed.String(), ""
}

func validateRatingRedirectURL(raw string) (string, bool) {
	normalized, errMsg := validateRatingRedirectURLWithError(raw)
	return normalized, normalized != "" && errMsg == ""
}

func HandleRateGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ip := ratelimit.ExtractClientIP(r)
	if allowed, retryAfter := a.Limiter.Allow("rating-redirect", ip, 180, time.Minute); !allowed {
		runtime.WriteJSONWithHeaders(w, http.StatusTooManyRequests, map[string]string{
			"Retry-After": strconv.Itoa(retryAfter),
		}, map[string]any{
			"ok":    false,
			"error": "Too many requests. Please wait a moment and try again.",
		})
		return
	}

	skipTrack := r.URL.Query().Get("preview") == "1"
	var settings platformSettingsRecord

	if a.Pool != nil {
		var rawJSON string
		err := a.Pool.QueryRow(r.Context(), `SELECT value_json FROM core_auth.setup_state WHERE key = 'platform_settings' LIMIT 1`).Scan(&rawJSON)
		if err == nil && strings.TrimSpace(rawJSON) != "" {
			_ = json.Unmarshal([]byte(rawJSON), &settings)
			if settings.RatingClickCount < 0 {
				settings.RatingClickCount = 0
			}
		}
	}

	if targetURL, ok := validateRatingRedirectURL(settings.RatingRedirectURL); ok {
		if !skipTrack && a.Pool != nil {
			nowISO := time.Now().UTC().Format(time.RFC3339Nano)
			select {
			case rateClickSem <- struct{}{}:
				go func(app *runtime.App, redirURL, tsISO string, fallbackSettings platformSettingsRecord) {
					defer func() { <-rateClickSem }()
					bgCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
					defer cancel()
					tx, txErr := app.Pool.Begin(bgCtx)
					if txErr != nil {
						return
					}
					defer func() { _ = tx.Rollback(bgCtx) }()
					var curJSON string
					var curSettings platformSettingsRecord
					if tx.QueryRow(bgCtx, `SELECT value_json FROM core_auth.setup_state WHERE key = 'platform_settings' FOR UPDATE`).Scan(&curJSON) == nil && strings.TrimSpace(curJSON) != "" {
						_ = json.Unmarshal([]byte(curJSON), &curSettings)
					} else {
						curSettings = fallbackSettings
					}
					if curSettings.RatingClickCount < 0 {
						curSettings.RatingClickCount = 0
					}
					curSettings.RatingRedirectURL = redirURL
					curSettings.RatingClickCount++
					curSettings.LastRatingClickAt = &tsISO
					updatedAt := tsISO
					if curSettings.UpdatedAt != nil && strings.TrimSpace(*curSettings.UpdatedAt) != "" {
						updatedAt = *curSettings.UpdatedAt
					}
					if encoded, err := json.Marshal(curSettings); err == nil {
						_, _ = tx.Exec(bgCtx, `
							INSERT INTO core_auth.setup_state (key, value_json, updated_at)
							VALUES ('platform_settings', $1, $2)
							ON CONFLICT (key) DO UPDATE SET
								value_json = EXCLUDED.value_json,
								updated_at = EXCLUDED.updated_at
						`, string(encoded), updatedAt)
					}
					_ = tx.Commit(bgCtx)
				}(a, targetURL, nowISO, settings)
			default:
			}
		}
		w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate")
		http.Redirect(w, r, targetURL, http.StatusTemporaryRedirect)
		return
	}

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(notConfiguredRatingHTML))
}
