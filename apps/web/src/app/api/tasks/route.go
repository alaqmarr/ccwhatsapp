package route

import (
	"net/http"

	"ccwhatsapp-web/internal/handlers"
	"ccwhatsapp-web/internal/runtime"
)

func GET(w http.ResponseWriter, r *http.Request) {
	handlers.HandleTasksGET(runtime.Shared(), w, r)
}

func POST(w http.ResponseWriter, r *http.Request) {
	handlers.HandleTasksPOST(runtime.Shared(), w, r)
}

func PATCH(w http.ResponseWriter, r *http.Request) {
	handlers.HandleTasksPATCH(runtime.Shared(), w, r)
}

func DELETE(w http.ResponseWriter, r *http.Request) {
	handlers.HandleTasksDELETE(runtime.Shared(), w, r)
}
