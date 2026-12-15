package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"strings"
	"time"

	"ccwhatsapp-web/internal/runtime"
)

const (
	platformSettingsKey = "platform_settings"
	voiceSttConfigKey   = "voice_stt_config"
)

type storedVoiceSttRow struct {
	ProviderMode  string  `json:"providerMode,omitempty"`
	OpenAiApiKey  string  `json:"openaiApiKey"`
	GroqApiKey    string  `json:"groqApiKey"`
	UpdatedAt     *string `json:"updatedAt"`
	UpdatedByName *string `json:"updatedByName"`
}

type voiceSttConfigStatus struct {
	ProviderMode    string  `json:"providerMode"`
	OpenAiConnected bool    `json:"openaiConnected"`
	OpenAiSource    string  `json:"openaiSource"`
	OpenAiMasked    string  `json:"openaiMasked"`
	GroqConnected   bool    `json:"groqConnected"`
	GroqSource      string  `json:"groqSource"`
	GroqMasked      string  `json:"groqMasked"`
	OpenAiModel     string  `json:"openaiModel"`
	GroqModel       string  `json:"groqModel"`
	UpdatedAt       *string `json:"updatedAt"`
	UpdatedByName   *string `json:"updatedByName"`
}

func maskProviderKey(raw string) string {
	clean := strings.TrimSpace(raw)
	if clean == "" {
		return ""
	}
	if len(clean) <= 4 {
		return "***"
	}
	if len(clean) <= 12 {
		return clean[:4] + "..."
	}
	return clean[:8] + "..." + clean[len(clean)-4:]
}

func ratingOriginFromApp(a *runtime.App) string {
	if a.Cfg != nil && a.Cfg.RatingPublicOrigin != "" {
		return a.Cfg.RatingPublicOrigin
	}
	return "https://rate.ccapl.cc"
}

func loadPlatformSettingsPG(ctx context.Context, a *runtime.App) platformSettingsRecord {
	rec := platformSettingsRecord{}
	if a.Pool == nil {
		return rec
	}
	var rawJSON, updatedAt string
	err := a.Pool.QueryRow(ctx, `SELECT value_json, COALESCE(updated_at, '') FROM core_auth.setup_state WHERE key = $1 LIMIT 1`, platformSettingsKey).Scan(&rawJSON, &updatedAt)
	if err != nil || strings.TrimSpace(rawJSON) == "" {
		return rec
	}
	_ = json.Unmarshal([]byte(rawJSON), &rec)
	rec.RatingRedirectURL = strings.TrimSpace(rec.RatingRedirectURL)
	if rec.RatingClickCount < 0 {
		rec.RatingClickCount = 0
	}
	if rec.UpdatedAt == nil && updatedAt != "" {
		u := updatedAt
		rec.UpdatedAt = &u
	}
	return rec
}

func loadStoredVoiceSttPG(ctx context.Context, a *runtime.App) storedVoiceSttRow {
	var row storedVoiceSttRow
	if a.Pool == nil {
		return row
	}
	var rawJSON, updatedAt string
	err := a.Pool.QueryRow(ctx, `SELECT value_json, COALESCE(updated_at, '') FROM core_auth.setup_state WHERE key = $1 LIMIT 1`, voiceSttConfigKey).Scan(&rawJSON, &updatedAt)
	if err != nil || strings.TrimSpace(rawJSON) == "" {
		return row
	}
	_ = json.Unmarshal([]byte(rawJSON), &row)
	if row.UpdatedAt == nil && updatedAt != "" {
		u := updatedAt
		row.UpdatedAt = &u
	}
	return row
}

func buildVoiceSttStatus(a *runtime.App, stored storedVoiceSttRow) voiceSttConfigStatus {
	dbOpenAi := strings.TrimSpace(stored.OpenAiApiKey)
	envOpenAi := ""
	if a.Cfg != nil && a.Cfg.OpenAiApiKey != "" {
		envOpenAi = a.Cfg.OpenAiApiKey
	} else {
		envOpenAi = strings.TrimSpace(os.Getenv("OPENAI_API_KEY"))
	}
	openaiKey := dbOpenAi
	openaiSource := "none"
	if dbOpenAi != "" {
		openaiSource = "settings"
	} else if envOpenAi != "" {
		openaiKey = envOpenAi
		openaiSource = "env"
	}

	dbGroq := strings.TrimSpace(stored.GroqApiKey)
	envGroq := ""
	if a.Cfg != nil && a.Cfg.GroqApiKey != "" {
		envGroq = a.Cfg.GroqApiKey
	} else {
		envGroq = strings.TrimSpace(os.Getenv("GROQ_API_KEY"))
	}
	groqKey := dbGroq
	groqSource := "none"
	if dbGroq != "" {
		groqSource = "settings"
	} else if envGroq != "" {
		groqKey = envGroq
		groqSource = "env"
	}

	return voiceSttConfigStatus{
		ProviderMode:    "LOWEST_COST_FIRST",
		OpenAiConnected: openaiKey != "",
		OpenAiSource:    openaiSource,
		OpenAiMasked:    maskProviderKey(openaiKey),
		GroqConnected:   groqKey != "",
		GroqSource:      groqSource,
		GroqMasked:      maskProviderKey(groqKey),
		OpenAiModel:     "gpt-4o-mini-transcribe",
		GroqModel:       "whisper-large-v3-turbo",
		UpdatedAt:       stored.UpdatedAt,
		UpdatedByName:   stored.UpdatedByName,
	}
}

func validateVoiceSttInput(prev storedVoiceSttRow, clearOpenAi, clearGroq bool, openaiKey, groqKey, actorName string) (storedVoiceSttRow, string) {
	nextOpenAi := strings.TrimSpace(prev.OpenAiApiKey)
	if clearOpenAi {
		nextOpenAi = ""
	} else if clean := strings.TrimSpace(openaiKey); clean != "" {
		if strings.ContainsAny(clean, " \t\r\n\x00") || !strings.HasPrefix(clean, "sk-") || len(clean) < 20 {
			return storedVoiceSttRow{}, "OpenAI key must start with sk- and contain no spaces."
		}
		nextOpenAi = clean
	}

	nextGroq := strings.TrimSpace(prev.GroqApiKey)
	if clearGroq {
		nextGroq = ""
	} else if clean := strings.TrimSpace(groqKey); clean != "" {
		if strings.ContainsAny(clean, " \t\r\n\x00") || !strings.HasPrefix(clean, "gsk_") || len(clean) < 20 {
			return storedVoiceSttRow{}, "Groq key must start with gsk_ and contain no spaces."
		}
		nextGroq = clean
	}

	nowISO := time.Now().UTC().Format(time.RFC3339Nano)
	var byPtr *string
	if cleanActor := strings.TrimSpace(actorName); cleanActor != "" {
		byPtr = &cleanActor
	}
	return storedVoiceSttRow{
		ProviderMode:  "LOWEST_COST_FIRST",
		OpenAiApiKey:  nextOpenAi,
		GroqApiKey:    nextGroq,
		UpdatedAt:     &nowISO,
		UpdatedByName: byPtr,
	}, ""
}

func HandleSettingsGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	if _, ok := requirePermission(a, w, r, "settings:organization"); !ok {
		return
	}

	settings := loadPlatformSettingsPG(r.Context(), a)
	voiceStt := buildVoiceSttStatus(a, loadStoredVoiceSttPG(r.Context(), a))

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":           true,
		"ratingOrigin": ratingOriginFromApp(a),
		"settings":     settings,
		"voiceStt":     voiceStt,
	})
}

func HandleSettingsSave(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	user, ok := requirePermission(a, w, r, "settings:organization")
	if !ok {
		return
	}

	raw, _ := runtime.ReadLimitedBody(r, 128*1024)
	var body struct {
		RatingRedirectURL *string `json:"ratingRedirectUrl"`
		ResetRatingClicks bool    `json:"resetRatingClicks"`
		VoiceStt          *struct {
			OpenAiApiKey string `json:"openaiApiKey"`
			GroqApiKey   string `json:"groqApiKey"`
			ClearOpenAi  bool   `json:"clearOpenAiKey"`
			ClearGroq    bool   `json:"clearGroqKey"`
		} `json:"voiceStt"`
	}
	if strings.TrimSpace(string(raw)) != "" {
		if err := json.Unmarshal(raw, &body); err != nil {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "Invalid JSON settings payload.",
			})
			return
		}
	}

	var voiceSttOut *voiceSttConfigStatus
	if body.VoiceStt != nil {
		prev := loadStoredVoiceSttPG(r.Context(), a)
		nextRow, errMsg := validateVoiceSttInput(
			prev,
			body.VoiceStt.ClearOpenAi,
			body.VoiceStt.ClearGroq,
			body.VoiceStt.OpenAiApiKey,
			body.VoiceStt.GroqApiKey,
			user.Name,
		)
		if errMsg != "" {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": errMsg,
			})
			return
		}
		if a.Pool != nil {
			encoded, _ := json.Marshal(nextRow)
			updatedAt := time.Now().UTC().Format(time.RFC3339Nano)
			if nextRow.UpdatedAt != nil {
				updatedAt = *nextRow.UpdatedAt
			}
			if _, err := a.Pool.Exec(r.Context(), `
				INSERT INTO core_auth.setup_state (key, value_json, updated_at)
				VALUES ($1, $2, $3)
				ON CONFLICT (key) DO UPDATE SET
					value_json = EXCLUDED.value_json,
					updated_at = EXCLUDED.updated_at
			`, voiceSttConfigKey, string(encoded), updatedAt); err != nil {
				runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{
					"ok":    false,
					"error": "Could not save voice settings right now.",
				})
				return
			}
		}
		status := buildVoiceSttStatus(a, nextRow)
		voiceSttOut = &status
	}

	hasRatingUpdate := body.RatingRedirectURL != nil || body.ResetRatingClicks
	var settings platformSettingsRecord
	if hasRatingUpdate || body.VoiceStt == nil {
		if body.RatingRedirectURL != nil {
			if _, errMsg := validateRatingRedirectURLWithError(*body.RatingRedirectURL); errMsg != "" {
				runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
					"ok":    false,
					"error": errMsg,
				})
				return
			}
		}
		if a.Pool != nil {
			tx, txErr := a.Pool.Begin(r.Context())
			if txErr != nil {
				runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{
					"ok":    false,
					"error": "Could not save platform settings right now.",
				})
				return
			}
			defer func() { _ = tx.Rollback(r.Context()) }()

			var lockedRaw string
			_ = tx.QueryRow(r.Context(), `
				SELECT value_json FROM core_auth.setup_state
				WHERE key = $1
				FOR UPDATE
			`, platformSettingsKey).Scan(&lockedRaw)

			settings = loadPlatformSettingsPG(r.Context(), a)
			if strings.TrimSpace(lockedRaw) != "" {
				var parsedLocked platformSettingsRecord
				if json.Unmarshal([]byte(lockedRaw), &parsedLocked) == nil {
					if strings.TrimSpace(parsedLocked.RatingRedirectURL) != "" {
						settings.RatingRedirectURL = parsedLocked.RatingRedirectURL
					}
					settings.RatingClickCount = parsedLocked.RatingClickCount
					settings.LastRatingClickAt = parsedLocked.LastRatingClickAt
					settings.UpdatedAt = parsedLocked.UpdatedAt
					settings.UpdatedByName = parsedLocked.UpdatedByName
				}
			}

			nextURL := settings.RatingRedirectURL
			if body.RatingRedirectURL != nil {
				norm, _ := validateRatingRedirectURLWithError(*body.RatingRedirectURL)
				nextURL = norm
			}
			nowISO := time.Now().UTC().Format(time.RFC3339Nano)
			clicks := settings.RatingClickCount
			lastClick := settings.LastRatingClickAt
			if body.ResetRatingClicks {
				clicks = 0
				lastClick = nil
			}
			byName := settings.UpdatedByName
			if cleanActor := strings.TrimSpace(user.Name); cleanActor != "" {
				byName = &cleanActor
			}
			settings = platformSettingsRecord{
				RatingRedirectURL: nextURL,
				RatingClickCount:  clicks,
				LastRatingClickAt: lastClick,
				UpdatedAt:         &nowISO,
				UpdatedByName:     byName,
			}
			encoded, _ := json.Marshal(settings)
			if _, err := tx.Exec(r.Context(), `
				INSERT INTO core_auth.setup_state (key, value_json, updated_at)
				VALUES ($1, $2, $3)
				ON CONFLICT (key) DO UPDATE SET
					value_json = EXCLUDED.value_json,
					updated_at = EXCLUDED.updated_at
			`, platformSettingsKey, string(encoded), nowISO); err != nil {
				runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{
					"ok":    false,
					"error": "Could not save platform settings right now.",
				})
				return
			}
			if err := tx.Commit(r.Context()); err != nil {
				runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{
					"ok":    false,
					"error": "Could not save platform settings right now.",
				})
				return
			}
		} else {
			settings = loadPlatformSettingsPG(r.Context(), a)
		}
	} else {
		settings = loadPlatformSettingsPG(r.Context(), a)
	}

	if voiceSttOut == nil {
		status := buildVoiceSttStatus(a, loadStoredVoiceSttPG(r.Context(), a))
		voiceSttOut = &status
	}

	if a.Hub != nil {
		a.Hub.Emit("settings:updated", map[string]any{
			"settings": settings,
			"voiceStt": *voiceSttOut,
		})
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":           true,
		"ratingOrigin": ratingOriginFromApp(a),
		"settings":     settings,
		"voiceStt":     *voiceSttOut,
	})
}
