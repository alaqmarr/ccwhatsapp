package route

import (
	"net/http"

	"ccwhatsapp-web/internal/handlers"
	"ccwhatsapp-web/internal/runtime"
)

func POST(w http.ResponseWriter, r *http.Request) {
	handlers.HandleProfilePasswordPOST(runtime.Shared(), w, r)
}
