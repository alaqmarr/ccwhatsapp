package handlers

import (
	"net/http"
	"time"

	"ccwhatsapp-web/internal/runtime"
)

func HandleVersionGET(a *runtime.App, w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
	w.Header().Set("Pragma", "no-cache")
	runtime.WriteJSON(w, http.StatusOK, map[string]any{
		"ok":        true,
		"buildId":   a.BuildResolver.GetBuildID(),
		"checkedAt": time.Now().UTC().Format(time.RFC3339Nano),
	})
}
