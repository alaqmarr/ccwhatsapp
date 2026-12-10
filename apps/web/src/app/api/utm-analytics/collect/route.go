package route

import (
	"net/http"

	"ccwhatsapp-web/internal/handlers"
	"ccwhatsapp-web/internal/runtime"
)

func OPTIONS(w http.ResponseWriter, r *http.Request) {
	handlers.HandleUtmCollectOPTIONS(runtime.Shared(), w, r)
}

func POST(w http.ResponseWriter, r *http.Request) {
	handlers.HandleUtmCollectPOST(runtime.Shared(), w, r)
}
