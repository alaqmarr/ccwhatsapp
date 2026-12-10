package route

import (
	"net/http"

	"ccwhatsapp-web/internal/handlers"
	"ccwhatsapp-web/internal/runtime"
)

func GET(w http.ResponseWriter, r *http.Request) {
	handlers.HandleJustdialLeadsGET(runtime.Shared(), w, r)
}

func POST(w http.ResponseWriter, r *http.Request) {
	handlers.HandleJustdialLeadsPOST(runtime.Shared(), w, r)
}

func PUT(w http.ResponseWriter, r *http.Request) {
	handlers.HandleJustdialLeadsMethodNotAllowed(w)
}

func PATCH(w http.ResponseWriter, r *http.Request) {
	handlers.HandleJustdialLeadsMethodNotAllowed(w)
}

func DELETE(w http.ResponseWriter, r *http.Request) {
	handlers.HandleJustdialLeadsMethodNotAllowed(w)
}
