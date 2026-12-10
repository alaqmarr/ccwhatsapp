package route

import (
	"net/http"

	"ccwhatsapp-web/internal/handlers"
	"ccwhatsapp-web/internal/runtime"
)

func POST(w http.ResponseWriter, r *http.Request) {
	handlers.HandleOrdersUpdatePOST(runtime.Shared(), w, r, r.PathValue("id"))
}

func GET(w http.ResponseWriter, r *http.Request) {
	handlers.HandleExternalPostOnlyMethodNotAllowed(w)
}

func PUT(w http.ResponseWriter, r *http.Request) {
	handlers.HandleExternalPostOnlyMethodNotAllowed(w)
}

func PATCH(w http.ResponseWriter, r *http.Request) {
	handlers.HandleExternalPostOnlyMethodNotAllowed(w)
}

func DELETE(w http.ResponseWriter, r *http.Request) {
	handlers.HandleExternalPostOnlyMethodNotAllowed(w)
}
