package route

import (
	"net/http"

	"ccwhatsapp-web/internal/handlers"
	"ccwhatsapp-web/internal/runtime"
)

func GET(w http.ResponseWriter, r *http.Request) {
	handlers.HandleTeamsGET(runtime.Shared(), w, r)
}

func POST(w http.ResponseWriter, r *http.Request) {
	handlers.HandleTeamsPOST(runtime.Shared(), w, r)
}
