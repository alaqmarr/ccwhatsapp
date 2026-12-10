package route

import (
	"net/http"

	"ccwhatsapp-web/internal/handlers"
	"ccwhatsapp-web/internal/runtime"
)

func GET(w http.ResponseWriter, r *http.Request) {
	handlers.HandleConversationDetailGET(runtime.Shared(), w, r, r.PathValue("id"))
}

func POST(w http.ResponseWriter, r *http.Request) {
	handlers.HandleConversationDetailPOST(runtime.Shared(), w, r, r.PathValue("id"))
}
