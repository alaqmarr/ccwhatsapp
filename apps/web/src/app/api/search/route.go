package route

import (
	"net/http"

	"ccwhatsapp-web/internal/handlers"
	"ccwhatsapp-web/internal/runtime"
)

func GET(w http.ResponseWriter, r *http.Request) {
	handlers.HandleSearchGET(runtime.Shared(), w, r)
}
