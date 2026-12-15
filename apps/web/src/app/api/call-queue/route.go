package route

import (
	"net/http"

	"ccwhatsapp-web/internal/handlers"
	"ccwhatsapp-web/internal/runtime"
)

func GET(w http.ResponseWriter, r *http.Request) {
	handlers.HandleCallQueueGET(runtime.Shared(), w, r)
}

func POST(w http.ResponseWriter, r *http.Request) {
	handlers.HandleCallQueuePOST(runtime.Shared(), w, r)
}

func PATCH(w http.ResponseWriter, r *http.Request) {
	handlers.HandleCallQueuePATCH(runtime.Shared(), w, r)
}
