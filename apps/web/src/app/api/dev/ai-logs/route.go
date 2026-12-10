package route

import (
	"net/http"

	"ccwhatsapp-web/internal/handlers"
	"ccwhatsapp-web/internal/runtime"
)

func GET(w http.ResponseWriter, r *http.Request) {
	handlers.HandleDevAiLogsGET(runtime.Shared(), w, r)
}

func DELETE(w http.ResponseWriter, r *http.Request) {
	handlers.HandleDevAiLogsDELETE(runtime.Shared(), w, r)
}
