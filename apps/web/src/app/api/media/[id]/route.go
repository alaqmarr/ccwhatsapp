package route

import (
	"net/http"

	"ccwhatsapp-web/internal/handlers"
	"ccwhatsapp-web/internal/runtime"
)

func GET(w http.ResponseWriter, r *http.Request) {
	handlers.HandleMediaGET(runtime.Shared(), w, r, r.PathValue("id"))
}

func HEAD(w http.ResponseWriter, r *http.Request) {
	handlers.HandleMediaGET(runtime.Shared(), w, r, r.PathValue("id"))
}
