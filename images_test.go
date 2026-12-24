package main

import (
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDiagramLibrary(t *testing.T) {
	t.Parallel()
	h := assetHandler(func(int) (string, bool) { return "", true })
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "/mermaid.js", nil))
	if w.Code != 200 || w.Body.Len() < 1<<20 || !strings.HasPrefix(w.Header().Get("Content-Type"), "text/javascript") {
		t.Errorf("%d, %d bytes, %q", w.Code, w.Body.Len(), w.Header().Get("Content-Type"))
	}
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "/other", nil))
	if w.Code != 404 {
		t.Errorf("other path: %d", w.Code)
	}
}
