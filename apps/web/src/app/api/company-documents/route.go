package route

import (
	"net/http"

	"ccwhatsapp-web/internal/handlers"
	"ccwhatsapp-web/internal/runtime"
)

func GET(w http.ResponseWriter, r *http.Request) {
	handlers.HandleCompanyDocumentsGET(runtime.Shared(), w, r)
}

func POST(w http.ResponseWriter, r *http.Request) {
	handlers.HandleCompanyDocumentsPOST(runtime.Shared(), w, r)
}

func DELETE(w http.ResponseWriter, r *http.Request) {
	handlers.HandleCompanyDocumentsDELETE(runtime.Shared(), w, r)
}
