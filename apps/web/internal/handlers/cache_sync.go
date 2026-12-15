package handlers

import (
	"crypto/subtle"
	"encoding/json"
	"net/http"
	"os"
	"strings"

	"ccwhatsapp-web/internal/auth"
	"ccwhatsapp-web/internal/runtime"
)

func maskAiKeyShortGo(k string) string {
	clean := strings.TrimSpace(k)
	if clean == "" {
		return ""
	}
	if len(clean) <= 14 {
		return clean[:minInt(10, len(clean))] + "..."
	}
	return clean[:10] + "..." + clean[len(clean)-4:]
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func isAuthorizedCacheSyncBridgeGo(a *runtime.App, r *http.Request) bool {
	hdr := strings.TrimSpace(firstNonEmptyStr(r.Header.Get("x-cc-bridge-key"), r.Header.Get("x-bridge-secret")))
	if hdr == "" {
		return false
	}
	candidates := []string{
		strings.TrimSpace(os.Getenv("CC_ECOSYSTEM_BRIDGE_KEY")),
		"cc_internal_bridge_2026",
	}
	if a != nil && a.Cfg != nil && a.Cfg.EcosystemBridgeKey != "" {
		candidates = append(candidates, a.Cfg.EcosystemBridgeKey)
	}
	for _, exp := range candidates {
		if exp != "" && len(hdr) == len(exp) && subtle.ConstantTimeCompare([]byte(hdr), []byte(exp)) == 1 {
			return true
		}
	}
	return false
}

func HandleCacheSyncGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	user, ok := requirePermission(a, w, r, "inbox:view")
	if !ok {
		return
	}

	catalog := getCachedEcosystemCatalogGo(ctx, a)
	aiKey, aiSrc := resolveSharedAnthropicAPIKeyPG(ctx, a, "client")

	machinesCnt := 0
	consumablesCnt := 0
	for _, it := range catalog.ClassicEdgeItems {
		if it.ItemType == "MACHINE" {
			machinesCnt++
		} else if it.ItemType == "CONSUMABLE" {
			consumablesCnt++
		}
	}
	shortCnt := 0
	for _, it := range catalog.AllItems {
		if strings.TrimSpace(it.ShortCode) != "" {
			shortCnt++
		}
	}

	canViewKeyDetails := auth.IsSuperAdminCapable(user.Role) || auth.IsDevRole(user.Role)
	maskedKey := ""
	safeKeySrc := ""
	if canViewKeyDetails {
		maskedKey = maskAiKeyShortGo(aiKey)
		safeKeySrc = aiSrc
	}

	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":                          true,
		"classicConceptsCount":        len(catalog.ClassicConceptsProducts),
		"classicEdgeMachinesCount":    machinesCnt,
		"classicEdgeConsumablesCount": consumablesCnt,
		"autoShortLinksCount":         shortCnt,
		"lastSyncedAt":                catalog.LastSyncedAt,
		"aiConnected":                 aiKey != "",
		"aiKeySource":                 safeKeySrc,
		"aiMaskedKey":                 maskedKey,
	})
}

func HandleCacheSyncPOST(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	isBridge := isAuthorizedCacheSyncBridgeGo(a, r)
	var user *auth.AuthenticatedUser
	if !isBridge {
		var ok bool
		user, ok = requireActiveInternalUser(a, w, r)
		if !ok {
			return
		}
	}

	rawBytes, _ := runtime.ReadLimitedBody(r, 1<<20)
	var body map[string]any
	_ = json.Unmarshal(rawBytes, &body)
	if body == nil {
		body = map[string]any{}
	}

	action := firstNonEmptyStr(jdCleanStr(body["action"], 60), "sync")
	if action == "save_ai_key" {
		if isBridge || user == nil || (user.Role != "DEV" && user.Role != "SUPERADMIN" && user.Role != "ADMIN") {
			runtime.WriteJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "Admin access required."})
			return
		}
		rawKey := strings.TrimSpace(jdCleanStr(body["anthropicApiKey"], 400))
		if rawKey != "" && !strings.HasPrefix(rawKey, "sk-ant-") {
			runtime.WriteJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "Anthropic API key should start with sk-ant-"})
			return
		}
		existingAdminKey, _ := resolveSharedAnthropicAPIKeyPG(ctx, a, "admin")
		if err := saveSharedAnthropicAPIKeyPG(ctx, a, rawKey, existingAdminKey); err != nil {
			runtime.WriteJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "Could not save Anthropic API key."})
			return
		}
		updatedKey, updatedSrc := resolveSharedAnthropicAPIKeyPG(ctx, a, "client")
		runtime.WriteJSON(w, http.StatusOK, map[string]any{
			"ok":          true,
			"aiConnected": updatedKey != "",
			"aiKeySource": updatedSrc,
			"aiMaskedKey": maskAiKeyShortGo(updatedKey),
		})
		return
	}

	rawBrand := strings.ToUpper(strings.TrimSpace(jdCleanStr(body["brand"], 60)))
	brand := "ALL"
	if rawBrand == "CLASSIC_CONCEPTS" || rawBrand == "CLASSIC_EDGE_53" {
		brand = rawBrand
	}

	synced := syncEcosystemCatalogGo(ctx, a, brand)
	synced["ok"] = true
	if isBridge {
		synced["source"] = "ecosystem-bridge"
	} else {
		synced["source"] = "admin-session"
	}
	runtime.WriteJSON(w, http.StatusOK, synced)
}
