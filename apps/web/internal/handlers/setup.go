package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"strings"
	"time"

	"golang.org/x/crypto/bcrypt"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

type setupStepsCompleted struct {
	MetaBusinessVerified bool `json:"metaBusinessVerified"`
	WhatsappAppCreated   bool `json:"whatsappAppCreated"`
	PhoneRegistered      bool `json:"phoneRegistered"`
	WebhookSubscribed    bool `json:"webhookSubscribed"`
	SystemTokenSaved     bool `json:"systemTokenSaved"`
}

type setupFacebookConfigDTO struct {
	Mode                  string              `json:"mode"`
	BusinessPortfolioID   string              `json:"businessPortfolioId"`
	VerifiedName          string              `json:"verifiedName"`
	MetaAppID             string              `json:"metaAppId"`
	MetaAppSecret         string              `json:"metaAppSecret"`
	WabaID                string              `json:"wabaId"`
	PhoneNumberID         string              `json:"phoneNumberId"`
	BusinessDisplayPhone  string              `json:"businessDisplayPhone"`
	SystemUserAccessToken string              `json:"systemUserAccessToken"`
	WebhookVerifyToken    string              `json:"webhookVerifyToken"`
	StepsCompleted        setupStepsCompleted `json:"stepsCompleted"`
}

func isValidMetaTokenStr(v string) bool {
	s := strings.TrimSpace(v)
	if len(s) < 40 {
		return false
	}
	lower := strings.ToLower(s)
	for _, bad := range []string{"stress", "dummy", "mock", "_test", "placeholder"} {
		if strings.Contains(lower, bad) {
			return false
		}
	}
	return true
}

func maskAnthropicKeyForSetup(k string) string {
	clean := strings.TrimSpace(k)
	if clean == "" {
		return ""
	}
	if len(clean) <= 15 {
		return clean[:min(4, len(clean))] + "..."
	}
	return clean[:11] + "..." + clean[len(clean)-4:]
}

func loadSetupFacebookConfigPG(ctx context.Context, a *runtime.App) setupFacebookConfigDTO {
	var envPortfolio, envWaba, envPhone, envDisp, envVer, envAppID, envSecret, envTok, envVerify, envMode string
	if a != nil && a.Cfg != nil {
		envPortfolio = strings.TrimSpace(a.Cfg.MetaBusinessPortfolioID)
		envWaba = strings.TrimSpace(a.Cfg.WhatsAppWabaID)
		envPhone = strings.TrimSpace(a.Cfg.WhatsAppPhoneNumberID)
		envDisp = strings.TrimSpace(a.Cfg.WhatsAppDisplayPhone)
		envVer = strings.TrimSpace(a.Cfg.WhatsAppVerifiedName)
		envAppID = strings.TrimSpace(a.Cfg.MetaAppID)
		envSecret = strings.TrimSpace(a.Cfg.MetaAppSecret)
		envTok = strings.TrimSpace(a.Cfg.MetaAccessToken)
		envVerify = strings.TrimSpace(a.Cfg.WebhookVerifyToken)
		envMode = strings.TrimSpace(a.Cfg.WhatsAppMode)
	}
	if envDisp == "" {
		envDisp = "+91 73372 20568"
	}
	if envVer == "" {
		envVer = "Classic Concepts Acrylic Private Limited"
	}
	if envVerify == "" {
		envVerify = "cc_whatsapp_verify_2026"
	}
	hasLiveEnv := envPhone != "" && envTok != ""
	if envMode == "" {
		if hasLiveEnv {
			envMode = "LIVE_META_CLOUD"
		} else {
			envMode = "SANDBOX_SIMULATOR"
		}
	}

	cfg := setupFacebookConfigDTO{
		Mode:                  envMode,
		BusinessPortfolioID:   envPortfolio,
		VerifiedName:          envVer,
		MetaAppID:             envAppID,
		MetaAppSecret:         envSecret,
		WabaID:                envWaba,
		PhoneNumberID:         envPhone,
		BusinessDisplayPhone:  envDisp,
		SystemUserAccessToken: envTok,
		WebhookVerifyToken:    envVerify,
		StepsCompleted: setupStepsCompleted{
			MetaBusinessVerified: envPortfolio != "" || envWaba != "",
			WhatsappAppCreated:   hasLiveEnv,
			PhoneRegistered:      envPhone != "",
			WebhookSubscribed:    hasLiveEnv,
			SystemTokenSaved:     envTok != "",
		},
	}

	if a != nil && a.Pool != nil {
		var rawJSON string
		if err := a.Pool.QueryRow(ctx, `SELECT value_json FROM core_auth.setup_state WHERE key = 'facebook_whatsapp_config' LIMIT 1`).Scan(&rawJSON); err == nil && strings.TrimSpace(rawJSON) != "" {
			var dbCfg setupFacebookConfigDTO
			if json.Unmarshal([]byte(rawJSON), &dbCfg) == nil {
				pick := func(dbV, envV string, check func(string) bool) string {
					d := strings.TrimSpace(dbV)
					e := strings.TrimSpace(envV)
					if d != "" && (!hasLiveEnv || check == nil || check(d)) {
						return d
					}
					if e != "" {
						return e
					}
					return d
				}
				dbValidPair := isValidNumericIDStr(dbCfg.PhoneNumberID) && isValidMetaTokenStr(dbCfg.SystemUserAccessToken)
				mode := cfg.Mode
				if hasLiveEnv && (!dbValidPair || dbCfg.Mode == "LIVE_META_CLOUD") {
					mode = "LIVE_META_CLOUD"
				} else if strings.TrimSpace(dbCfg.Mode) != "" {
					mode = strings.TrimSpace(dbCfg.Mode)
				}
				disp := strings.TrimSpace(dbCfg.BusinessDisplayPhone)
				if disp == "" || disp == "+91 73372 22876" {
					disp = envDisp
				}
				cfg = setupFacebookConfigDTO{
					Mode:                  mode,
					BusinessPortfolioID:   pick(dbCfg.BusinessPortfolioID, envPortfolio, isValidNumericIDStr),
					VerifiedName:          firstNonEmptyStr(dbCfg.VerifiedName, envVer),
					MetaAppID:             pick(dbCfg.MetaAppID, envAppID, isValidNumericIDStr),
					MetaAppSecret:         firstNonEmptyStr(dbCfg.MetaAppSecret, envSecret),
					WabaID:                pick(dbCfg.WabaID, envWaba, isValidNumericIDStr),
					PhoneNumberID:         pick(dbCfg.PhoneNumberID, envPhone, isValidNumericIDStr),
					BusinessDisplayPhone:  disp,
					SystemUserAccessToken: pick(dbCfg.SystemUserAccessToken, envTok, isValidMetaTokenStr),
					WebhookVerifyToken:    firstNonEmptyStr(dbCfg.WebhookVerifyToken, envVerify, "cc_whatsapp_verify_2026"),
					StepsCompleted: setupStepsCompleted{
						MetaBusinessVerified: dbCfg.StepsCompleted.MetaBusinessVerified || (envPortfolio != "" || envWaba != ""),
						WhatsappAppCreated:   dbCfg.StepsCompleted.WhatsappAppCreated || hasLiveEnv,
						PhoneRegistered:      dbCfg.StepsCompleted.PhoneRegistered || envPhone != "",
						WebhookSubscribed:    dbCfg.StepsCompleted.WebhookSubscribed || hasLiveEnv,
						SystemTokenSaved:     dbCfg.StepsCompleted.SystemTokenSaved || envTok != "",
					},
				}
			}
		}
	}
	return cfg
}

func isValidNumericIDStr(v string) bool {
	s := strings.TrimSpace(v)
	if len(s) < 8 || len(s) > 25 {
		return false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

func saveSetupFacebookConfigPG(ctx context.Context, a *runtime.App, patch map[string]any) (setupFacebookConfigDTO, error) {
	current := loadSetupFacebookConfigPG(ctx, a)
	patchBytes, _ := json.Marshal(patch)
	var pDTO setupFacebookConfigDTO
	_ = json.Unmarshal(patchBytes, &pDTO)

	if patch != nil {
		if _, has := patch["mode"]; has {
			current.Mode = pDTO.Mode
		}
		if _, has := patch["businessPortfolioId"]; has {
			current.BusinessPortfolioID = pDTO.BusinessPortfolioID
		}
		if _, has := patch["verifiedName"]; has {
			current.VerifiedName = pDTO.VerifiedName
		}
		if _, has := patch["metaAppId"]; has {
			current.MetaAppID = pDTO.MetaAppID
		}
		if _, has := patch["metaAppSecret"]; has {
			current.MetaAppSecret = pDTO.MetaAppSecret
		}
		if _, has := patch["wabaId"]; has {
			current.WabaID = pDTO.WabaID
		}
		if _, has := patch["phoneNumberId"]; has {
			current.PhoneNumberID = pDTO.PhoneNumberID
		}
		if _, has := patch["businessDisplayPhone"]; has {
			current.BusinessDisplayPhone = pDTO.BusinessDisplayPhone
		}
		if _, has := patch["systemUserAccessToken"]; has {
			current.SystemUserAccessToken = pDTO.SystemUserAccessToken
		}
		if _, has := patch["webhookVerifyToken"]; has {
			current.WebhookVerifyToken = pDTO.WebhookVerifyToken
		}
		if sc, has := patch["stepsCompleted"].(map[string]any); has {
			if b, ok := sc["metaBusinessVerified"].(bool); ok {
				current.StepsCompleted.MetaBusinessVerified = b
			}
			if b, ok := sc["whatsappAppCreated"].(bool); ok {
				current.StepsCompleted.WhatsappAppCreated = b
			}
			if b, ok := sc["phoneRegistered"].(bool); ok {
				current.StepsCompleted.PhoneRegistered = b
			}
			if b, ok := sc["webhookSubscribed"].(bool); ok {
				current.StepsCompleted.WebhookSubscribed = b
			}
			if b, ok := sc["systemTokenSaved"].(bool); ok {
				current.StepsCompleted.SystemTokenSaved = b
			}
		}
		if _, hasMode := patch["mode"]; !hasMode && current.MetaAppID != "" && current.PhoneNumberID != "" && current.SystemUserAccessToken != "" {
			current.Mode = "LIVE_META_CLOUD"
		}
	}

	if a.Pool != nil {
		rawBytes, _ := json.Marshal(current)
		nowISO := time.Now().UTC().Format(time.RFC3339Nano)
		_, err := a.Pool.Exec(ctx, `
			INSERT INTO core_auth.setup_state (key, value_json, updated_at)
			VALUES ('facebook_whatsapp_config', $1, $2)
			ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = EXCLUDED.updated_at
		`, string(rawBytes), nowISO)
		if err != nil {
			return current, err
		}
	}
	a.InvalidateFacebookConfigCache()
	return current, nil
}

func saveAnthropicKeysPG(ctx context.Context, a *runtime.App, clientKey, adminKey string) {
	if a == nil || a.Pool == nil {
		return
	}
	cleanClient := strings.TrimSpace(clientKey)
	cleanAdmin := strings.TrimSpace(adminKey)
	if cleanAdmin == "" {
		cleanAdmin = cleanClient
	}
	raw, _ := json.Marshal(map[string]any{
		"anthropicApiKey": cleanClient,
		"clientApiKey":    cleanClient,
		"adminApiKey":     cleanAdmin,
		"model":           "claude-haiku-5-5",
	})
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)
	_, _ = a.Pool.Exec(ctx, `
		INSERT INTO core_auth.setup_state (key, value_json, updated_at)
		VALUES ('ai_config', $1, $2)
		ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = EXCLUDED.updated_at
	`, string(raw), nowISO)
}

func loadAcrioKeysStatusPG(ctx context.Context, a *runtime.App) (clientKey, clientSrc, adminKey, adminSrc string) {
	if a != nil && a.Cfg != nil {
		if strings.HasPrefix(a.Cfg.AnthropicClientAPIKey, "sk-ant-") {
			clientKey = a.Cfg.AnthropicClientAPIKey
			clientSrc = "env"
		}
		if strings.HasPrefix(a.Cfg.AnthropicAdminAPIKey, "sk-ant-") {
			adminKey = a.Cfg.AnthropicAdminAPIKey
			adminSrc = "env"
		}
	}
	if (clientKey == "" || adminKey == "") && a != nil && a.Pool != nil {
		var rawJSON string
		if err := a.Pool.QueryRow(ctx, `SELECT value_json FROM core_auth.setup_state WHERE key = 'ai_config' LIMIT 1`).Scan(&rawJSON); err == nil && rawJSON != "" {
			var parsed struct {
				AnthropicAPIKey string `json:"anthropicApiKey"`
				ClientAPIKey    string `json:"clientApiKey"`
				AdminAPIKey     string `json:"adminApiKey"`
			}
			if json.Unmarshal([]byte(rawJSON), &parsed) == nil {
				if clientKey == "" {
					cand := firstNonEmptyStr(parsed.ClientAPIKey, parsed.AnthropicAPIKey)
					if strings.HasPrefix(cand, "sk-ant-") {
						clientKey = cand
						clientSrc = "whatsapp_settings"
					}
				}
				if adminKey == "" {
					cand := firstNonEmptyStr(parsed.AdminAPIKey, parsed.AnthropicAPIKey)
					if strings.HasPrefix(cand, "sk-ant-") {
						adminKey = cand
						adminSrc = "whatsapp_settings"
					}
				}
			}
		}
	}
	if clientSrc == "" {
		clientSrc = "none"
	}
	if adminSrc == "" {
		adminSrc = "none"
	}
	return clientKey, clientSrc, adminKey, adminSrc
}

func HandleSetupGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Database unavailable"})
		return
	}

	var devCount int64
	if err := a.Pool.QueryRow(ctx, `SELECT COUNT(*) FROM core_auth.users WHERE role = 'DEV'`).Scan(&devCount); err != nil {
		runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "Database unavailable"})
		return
	}
	hasDevAccount := devCount > 0

	user := a.CurrentUser(ctx, r, false)
	var fullCurrentUser *auth.FullUser
	if user != nil {
		fullCurrentUser, _ = a.Sessions.GetFullUserByID(ctx, user.ID)
	}
	isDev := user != nil && auth.IsDevRole(user.Role)

	fbCfg := loadSetupFacebookConfigPG(ctx, a)
	allStepsDone := fbCfg.StepsCompleted.MetaBusinessVerified &&
		fbCfg.StepsCompleted.WhatsappAppCreated &&
		fbCfg.StepsCompleted.PhoneRegistered &&
		fbCfg.StepsCompleted.WebhookSubscribed &&
		fbCfg.StepsCompleted.SystemTokenSaved

	if !isDev {
		fbCfg.MetaAppSecret = ""
		fbCfg.SystemUserAccessToken = ""
		fbCfg.WebhookVerifyToken = ""
	}
	if hasDevAccount && !isDev {
		fbCfg.BusinessPortfolioID = ""
		fbCfg.MetaAppID = ""
		fbCfg.WabaID = ""
		fbCfg.PhoneNumberID = ""
		fbCfg.BusinessDisplayPhone = ""
	}

	clientKey, clientSrc, adminKey, adminSrc := loadAcrioKeysStatusPG(ctx, a)
	clientMasked := ""
	adminMasked := ""
	safeClientSrc := ""
	safeAdminSrc := ""
	if !hasDevAccount || isDev {
		clientMasked = maskAnthropicKeyForSetup(clientKey)
		adminMasked = maskAnthropicKeyForSetup(adminKey)
		safeClientSrc = clientSrc
		safeAdminSrc = adminSrc
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"hasDevAccount":        hasDevAccount,
		"allFacebookStepsDone": allStepsDone,
		"facebookConfig":       fbCfg,
		"aiConnected":          clientKey != "" || adminKey != "",
		"aiMaskedKey":          clientMasked,
		"aiKeys": map[string]any{
			"clientConnected": clientKey != "",
			"clientMasked":    clientMasked,
			"clientSource":    safeClientSrc,
			"adminConnected":  adminKey != "",
			"adminMasked":     adminMasked,
			"adminSource":     safeAdminSrc,
		},
		"currentUser": fullCurrentUser,
	})
}

func HandleSetupPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	if a.Pool == nil {
		runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Database unavailable"})
		return
	}

	raw, _ := runtime.ReadLimitedBody(r, 256*1024)
	var body map[string]any
	if err := json.Unmarshal(raw, &body); err != nil || body == nil {
		body = map[string]any{}
	}
	action := firstNonEmptyStr(jdCleanStr(body["action"], 64), "create_dev")

	bootstrapSecret := strings.TrimSpace(os.Getenv("SETUP_BOOTSTRAP_SECRET"))
	checkBootstrapSecret := func() bool {
		if bootstrapSecret == "" {
			return true
		}
		provided := strings.TrimSpace(r.Header.Get("x-setup-secret"))
		if provided == "" {
			provided = strings.TrimSpace(jdCleanStr(body["setupSecret"], 256))
		}
		return provided != "" && provided == bootstrapSecret
	}

	if action == "create_dev" {
		if !checkBootstrapSecret() {
			runtime.WriteJSON(w, http.StatusUnauthorized, map[string]any{
				"ok":    false,
				"error": "Valid setup bootstrap secret is required.",
			})
			return
		}
		cleanName := firstNonEmptyStr(strings.TrimSpace(jdCleanStr(body["name"], 255)), "Lead Developer")
		cleanEmail := strings.ToLower(strings.TrimSpace(jdCleanStr(body["email"], 255)))
		if !strings.Contains(cleanEmail, "@") {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Please enter a valid email address."})
			return
		}
		validPhone, e164Phone, _, phoneErr := auth.NormalizeWhatsAppNumber(jdCleanStr(body["whatsappNumber"], 64))
		if !validPhone {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": phoneErr})
			return
		}
		password := jdCleanStr(body["password"], 255)
		if len(password) < 6 {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Password must be at least 6 characters."})
			return
		}
		if len([]byte(password)) > 72 {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Password must be at most 72 bytes."})
			return
		}

		hashBytes, err := bcrypt.GenerateFromPassword([]byte(password), 10)
		if err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to hash password"})
			return
		}

		userID := randomHexID("usr_dev_", 4)
		nowISO := time.Now().UTC().Format(time.RFC3339Nano)
		tx, txErr := a.Pool.Begin(ctx)
		if txErr != nil {
			runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "Database unavailable"})
			return
		}
		defer func() { _ = tx.Rollback(ctx) }()
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(77202601)`); err != nil {
			runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "Database unavailable"})
			return
		}
		var devCount int64
		if err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM core_auth.users WHERE role = 'DEV'`).Scan(&devCount); err != nil {
			runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "Database unavailable"})
			return
		}
		if devCount > 0 {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{
				"ok":    false,
				"error": "Primary DEV account already exists. Sign in as DEV to manage /setup.",
			})
			return
		}
		_, err = tx.Exec(ctx, `
			INSERT INTO core_auth.users (
				id, name, email, whatsapp_number, password_hash, role, status,
				department, email_verified_at, approved_by_id, approved_by_name, approved_at, created_at
			) VALUES ($1, $2, $3, $4, $5, 'DEV', 'ACTIVE', 'Platform Engineering & Superadmin', $6, $7, 'System /setup', $8, $9)
		`, userID, cleanName, cleanEmail, e164Phone, string(hashBytes), nowISO, userID, nowISO, nowISO)
		if err != nil {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Could not create DEV account."})
			return
		}
		if err := tx.Commit(ctx); err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to finalize DEV account."})
			return
		}

		if fbPatch, ok := body["facebookConfig"].(map[string]any); ok && len(fbPatch) > 0 {
			_, _ = saveSetupFacebookConfigPG(ctx, a, fbPatch)
		}
		if cKey := strings.TrimSpace(jdCleanStr(body["anthropicApiKey"], 255)); cKey != "" {
			aKey := strings.TrimSpace(jdCleanStr(body["anthropicAdminApiKey"], 255))
			saveAnthropicKeysPG(ctx, a, cKey, aKey)
		}

		sesToken, err := createSessionForUserPG(ctx, a, userID)
		if err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Could not create DEV account session."})
			return
		}
		createdUser, _ := a.Sessions.GetFullUserByID(ctx, userID)
		setSessionCookieForRequest(w, r, sesToken)
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "user": createdUser})
		return
	}

	if action == "update_facebook" {
		var devCount int64
		if err := a.Pool.QueryRow(ctx, `SELECT COUNT(*) FROM core_auth.users WHERE role = 'DEV'`).Scan(&devCount); err != nil {
			runtime.WriteJSON(w, http.StatusServiceUnavailable, map[string]any{"ok": false, "error": "Database unavailable"})
			return
		}
		if devCount > 0 {
			if _, ok := requireRole(a, w, r, "Only a DEV account can modify Facebook Cloud API setup.", "DEV"); !ok {
				return
			}
		} else if !checkBootstrapSecret() {
			runtime.WriteJSON(w, http.StatusUnauthorized, map[string]any{
				"ok":    false,
				"error": "Valid setup bootstrap secret is required.",
			})
			return
		}

		fbPatch, _ := body["facebookConfig"].(map[string]any)
		if fbPatch == nil {
			fbPatch = map[string]any{}
		}
		updated, err := saveSetupFacebookConfigPG(ctx, a, fbPatch)
		if err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Failed to save Facebook setup."})
			return
		}
		if cKey := strings.TrimSpace(jdCleanStr(body["anthropicApiKey"], 255)); cKey != "" {
			aKey := strings.TrimSpace(jdCleanStr(body["anthropicAdminApiKey"], 255))
			saveAnthropicKeysPG(ctx, a, cKey, aKey)
		}
		runtime.WriteJSON(w, http.StatusOK, map[string]any{"ok": true, "facebookConfig": updated})
		return
	}

	runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Invalid setup action."})
}
