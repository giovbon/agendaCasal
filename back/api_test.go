package back

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
	"time"
)

func TestDecodeBodyRejectsOversizedPayload(t *testing.T) {
	body := strings.NewReader(strings.Repeat("x", maxBodyBytes+1))
	r := httptest.NewRequest("POST", "/api/test", body)
	var out map[string]any
	err := decodeBody(r, &out)
	if err == nil || !strings.Contains(err.Error(), "muito grandes") {
		t.Fatalf("esperava erro de corpo grande, veio %v", err)
	}
}

func TestRateLimiterRemovesIdleBuckets(t *testing.T) {
	rl := newRateLimiter(5, time.Minute)
	rl.buckets["antigo"] = &tokenBucket{
		tokens:     1,
		lastRefill: time.Now().Add(-3 * time.Minute),
	}
	rl.lastCleanup = time.Time{} // força a limpeza preguiçosa

	if !rl.allow("novo") {
		t.Fatal("a primeira requisição deveria ser permitida")
	}
	if _, ok := rl.buckets["antigo"]; ok {
		t.Fatal("bucket ocioso deveria ter sido removido")
	}
	if _, ok := rl.buckets["novo"]; !ok {
		t.Fatal("bucket da requisição atual deveria existir")
	}
}

func TestGetClientIPOnlyTrustsProxyHeadersWhenEnabled(t *testing.T) {
	r := httptest.NewRequest("POST", "/api/login", nil)
	r.RemoteAddr = "203.0.113.9:54321"
	r.Header.Set("CF-Connecting-IP", "198.51.100.7")
	r.Header.Set("X-Forwarded-For", "192.0.2.5, 10.0.0.1")

	if got := getClientIP(r, false); got != "203.0.113.9" {
		t.Errorf("sem TRUST_PROXY, veio %q; queria o RemoteAddr", got)
	}
	if got := getClientIP(r, true); got != "198.51.100.7" {
		t.Errorf("com TRUST_PROXY, veio %q; queria CF-Connecting-IP", got)
	}

	// Sem CF-Connecting-IP, vale o último item do X-Forwarded-For: é o que o
	// proxy mais próximo acrescentou e o cliente não consegue forjar.
	r.Header.Del("CF-Connecting-IP")
	if got := getClientIP(r, true); got != "10.0.0.1" {
		t.Errorf("X-Forwarded-For deveria usar o último item; veio %q", got)
	}
}

func TestGetClientIPIgnoresInvalidProxyHeaders(t *testing.T) {
	r := httptest.NewRequest("POST", "/api/login", nil)
	r.RemoteAddr = "[2001:db8::1]:443"
	r.Header.Set("CF-Connecting-IP", "não-é-ip")
	r.Header.Set("X-Forwarded-For", "também-não")

	if got := getClientIP(r, true); got != "2001:db8::1" {
		t.Errorf("headers inválidos deveriam cair no RemoteAddr; veio %q", got)
	}
}

func TestCopiedFinMonthRemapsIDsDatesAndTotals(t *testing.T) {
	src := FinMonth{
		YM: "2026-01",
		Rows: []FinRow{
			{ID: "r1", Date: "2026-01-31", Label: "Aluguel", Kind: "fixo", Value: 1200, Provisional: true},
			{ID: "r2", Date: "2026-01-05", Label: "Luz", Value: -180},
		},
		Totals: []FinTotal{{ID: "t1", Label: "Casa", RowIDs: []string{"r1", "r2"}}},
	}

	got := copiedFinMonth(src, "2026-02")
	if got.YM != "2026-02" {
		t.Fatalf("YM = %q", got.YM)
	}
	if len(got.Rows) != 2 || len(got.Totals) != 1 {
		t.Fatalf("cópia incompleta: %+v", got)
	}
	if got.Rows[0].ID == "r1" || got.Rows[1].ID == "r2" {
		t.Error("ids deveriam ser novos para não colidir com o mês de origem")
	}
	if got.Rows[0].Date != "2026-02-28" {
		t.Errorf("dia 31 deveria virar o último dia de fevereiro; veio %q", got.Rows[0].Date)
	}
	if got.Rows[1].Date != "2026-02-05" {
		t.Errorf("dia deveria ser preservado; veio %q", got.Rows[1].Date)
	}
	if !got.Rows[0].Provisional || got.Rows[0].Value != 1200 {
		t.Errorf("provisão/valor não preservados: %+v", got.Rows[0])
	}
	if len(got.Totals[0].RowIDs) != 2 ||
		got.Totals[0].RowIDs[0] != got.Rows[0].ID ||
		got.Totals[0].RowIDs[1] != got.Rows[1].ID {
		t.Errorf("soma não aponta para as linhas copiadas: %+v", got.Totals[0])
	}
}

// A cópia precisa substituir o mês inteiro de forma atômica, sem deixar
// lançamentos antigos para trás nem tocar no mês de origem.
func TestFinCopyReplacesTargetMonth(t *testing.T) {
	s := newTestStore(t)
	if _, err := s.SaveFinMonth(FinMonth{
		YM: "2026-01",
		Rows: []FinRow{
			{ID: "r1", Date: "2026-01-10", Label: "Salário", Value: 5000},
			{ID: "r2", Date: "2026-01-20", Label: "Mercado", Value: -300},
		},
		Totals: []FinTotal{{ID: "t1", Label: "Saldo", RowIDs: []string{"r1", "r2"}}},
	}); err != nil {
		t.Fatalf("SaveFinMonth origem: %v", err)
	}
	if _, err := s.SaveFinMonth(FinMonth{
		YM:   "2026-02",
		Rows: []FinRow{{ID: "old", Date: "2026-02-01", Label: "Antigo", Value: 1}},
	}); err != nil {
		t.Fatalf("SaveFinMonth destino: %v", err)
	}

	src, ok := s.FinMonth("2026-01")
	if !ok {
		t.Fatal("mês de origem sumiu")
	}
	if _, err := s.SaveFinMonth(copiedFinMonth(src, "2026-02")); err != nil {
		t.Fatalf("cópia: %v", err)
	}

	got, ok := s.FinMonth("2026-02")
	if !ok {
		t.Fatal("mês de destino não existe")
	}
	if len(got.Rows) != 2 {
		t.Fatalf("destino deveria ter 2 linhas, veio %+v", got.Rows)
	}
	for _, r := range got.Rows {
		if r.ID == "old" {
			t.Error("linha antiga do destino sobreviveu à cópia")
		}
		if !strings.HasPrefix(r.Date, "2026-02") {
			t.Errorf("data fora do mês de destino: %q", r.Date)
		}
	}
	if len(got.Totals) != 1 || len(got.Totals[0].RowIDs) != 2 {
		t.Fatalf("somas não foram copiadas: %+v", got.Totals)
	}

	orig, _ := s.FinMonth("2026-01")
	if len(orig.Rows) != 2 || orig.Rows[0].ID != "r1" {
		t.Errorf("mês de origem foi alterado: %+v", orig.Rows)
	}
}

func TestStaticHandlerDoesNotMaskMissingAssets(t *testing.T) {
	h := staticHandler(http.FS(fstest.MapFS{
		"index.html": &fstest.MapFile{Data: []byte("<!doctype html><title>ok</title>")},
		"app.js":     &fstest.MapFile{Data: []byte("console.log(1)")},
	}))

	cases := []struct {
		path string
		code int
		body string
	}{
		{"/", http.StatusOK, "ok"},
		{"/app.js", http.StatusOK, "console.log"},
		{"/nao-existe.js", http.StatusNotFound, ""},
		{"/api/nao-existe", http.StatusNotFound, "rota não encontrada"},
		// Navegação sem extensão continua caindo no index (via redirect).
		{"/algum-caminho", http.StatusMovedPermanently, ""},
	}
	for _, c := range cases {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest("GET", c.path, nil))
		if rec.Code != c.code {
			t.Errorf("%s: status %d, queria %d", c.path, rec.Code, c.code)
		}
		if c.body != "" && !strings.Contains(rec.Body.String(), c.body) {
			t.Errorf("%s: corpo %q não contém %q", c.path, rec.Body.String(), c.body)
		}
	}
}
