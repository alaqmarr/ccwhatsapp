package route

import (
	"net/http"

	"ccwhatsapp-web/internal/handlers"
	"ccwhatsapp-web/internal/runtime"
)

func GET(w http.ResponseWriter, r *http.Request) {
	handlers.HandleProfileGET(runtime.Shared(), w, r)
}

func PATCH(w http.ResponseWriter, r *http.Request) {
	handlers.HandleProfilePATCH(runtime.Shared(), w, r)
}
