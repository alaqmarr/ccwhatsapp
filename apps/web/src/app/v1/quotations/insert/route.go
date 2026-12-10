package route

import (
	"net/http"

	"ccwhatsapp-web/internal/handlers"
	"ccwhatsapp-web/internal/runtime"
)

func POST(w http.ResponseWriter, r *http.Request) {
	handlers.HandleQuotationsInsertPOST(runtime.Shared(), w, r)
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
