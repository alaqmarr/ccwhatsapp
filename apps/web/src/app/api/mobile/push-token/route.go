package route

import (
	"net/http"

	"ccwhatsapp-web/internal/handlers"
	"ccwhatsapp-web/internal/runtime"
)

func POST(w http.ResponseWriter, r *http.Request) {
	handlers.HandleMobilePushTokenPOST(runtime.Shared(), w, r)
}

func DELETE(w http.ResponseWriter, r *http.Request) {
	handlers.HandleMobilePushTokenDELETE(runtime.Shared(), w, r)
}
