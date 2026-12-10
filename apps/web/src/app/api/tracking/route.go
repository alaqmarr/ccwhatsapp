package route

import (
	"net/http"

	"ccwhatsapp-web/internal/handlers"
	"ccwhatsapp-web/internal/runtime"
)

func GET(w http.ResponseWriter, r *http.Request) {
	handlers.HandleTrackingGET(runtime.Shared(), w, r)
}

func POST(w http.ResponseWriter, r *http.Request) {
	handlers.HandleTrackingPOST(runtime.Shared(), w, r)
}

func DELETE(w http.ResponseWriter, r *http.Request) {
	handlers.HandleTrackingDELETE(runtime.Shared(), w, r)
}
