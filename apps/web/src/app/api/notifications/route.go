package route

import (
	"net/http"

	"ccwhatsapp-web/internal/handlers"
	"ccwhatsapp-web/internal/runtime"
)

func GET(w http.ResponseWriter, r *http.Request) {
	handlers.HandleNotificationsGET(runtime.Shared(), w, r)
}

func POST(w http.ResponseWriter, r *http.Request) {
	handlers.HandleNotificationsPOST(runtime.Shared(), w, r)
}

func PATCH(w http.ResponseWriter, r *http.Request) {
	handlers.HandleNotificationsPATCH(runtime.Shared(), w, r)
}

func DELETE(w http.ResponseWriter, r *http.Request) {
	handlers.HandleNotificationsDELETE(runtime.Shared(), w, r)
}
