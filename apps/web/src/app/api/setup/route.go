package route

import (
	"net/http"

	"ccwhatsapp-web/internal/handlers"
	"ccwhatsapp-web/internal/runtime"
)

func GET(w http.ResponseWriter, r *http.Request) {
	handlers.HandleSetupGET(runtime.Shared(), w, r)
}

func POST(w http.ResponseWriter, r *http.Request) {
	handlers.HandleSetupPOST(runtime.Shared(), w, r)
}
