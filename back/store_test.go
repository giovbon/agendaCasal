package back

import (
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func newTestStore(t *testing.T) *Store {
	t.Helper()
	s, err := NewStore(t.TempDir())
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	return s
}

func TestDatabaseFileIsOwnerOnly(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Chmod não controla permissões no Windows")
	}
	dir := t.TempDir()
	s, err := NewStore(dir)
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	defer s.Close()

	info, err := os.Stat(filepath.Join(dir, "agenda.db"))
	if err != nil {
		t.Fatalf("Stat: %v", err)
	}
	if perm := info.Mode().Perm(); perm != 0o600 {
		t.Errorf("permissão do banco = %o, queria 600", perm)
	}
}

func writeLegacyJSON(t *testing.T, dir string, d Data) {
	t.Helper()
	b, err := json.MarshalIndent(d, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "agenda.json"), b, 0o644); err != nil {
		t.Fatal(err)
	}
}

func legacyData() Data {
	return Data{
		Users: []User{
			{ID: "u1", Name: "Ana", Username: "ana", Salt: "s1", Hash: "h1", Color: 1},
			{ID: "u2", Name: "Beto", Username: "beto", Salt: "s2", Hash: "h2", Color: 2},
		},
		Events: []Event{
			{ID: "e2", Date: "2026-11-30", Name: "Jantar", Start: "20:00", End: "21:00", Category: "casal"},
			{ID: "e1", Date: "2026-11-30", Name: "Academia", Start: "07:00", End: "08:00", Category: "individual", UserID: "u1"},
		},
		Initialized: map[string]bool{"2026-11-30": true},
		FinMonths: []FinMonth{
			{
				YM:        "2026-11",
				UpdatedAt: "2026-11-30T12:00:00-03:00",
				Rows: []FinRow{
					{ID: "r1", Date: "2026-11-01", Label: "Salário", Kind: "entrada", Value: 5000},
					{ID: "r2", Date: "2026-11-10", Label: "Mercado", Kind: "conta", Value: -800},
				},
				Totals: []FinTotal{
					{ID: "t1", Label: "Fixos", RowIDs: []string{"r2"}},
					{ID: "t2", Label: "Tudo", RowIDs: []string{"r1", "r2"}},
				},
			},
			{
				YM:        "2026-12",
				UpdatedAt: "2026-12-05T09:00:00-03:00",
				Rows: []FinRow{
					{ID: "r3", Date: "2026-12-05", Label: "Luz", Kind: "conta", Value: -120.5, Provisional: true},
				},
				Totals: []FinTotal{},
			},
		},
	}
}

func TestImportLegacyJSON(t *testing.T) {
	dir := t.TempDir()
	writeLegacyJSON(t, dir, legacyData())

	s, err := NewStore(dir)
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}

	if s.SetupRequired() {
		t.Error("SetupRequired = true, esperava false")
	}
	users := s.Users()
	if len(users) != 2 || users[0].Name != "Ana" || users[1].Color != 2 {
		t.Fatalf("usuários importados errados: %+v", users)
	}

	events := s.EventsOn("2026-11-30")
	if len(events) != 2 {
		t.Fatalf("eventos = %d, esperava 2", len(events))
	}
	if events[0].Name != "Academia" || events[1].Name != "Jantar" {
		t.Errorf("ordem dos eventos errada: %+v", events)
	}
	if events[0].Start != "07:00" || events[0].End != "08:00" {
		t.Errorf("horários errados: %+v", events[0])
	}

	counts := s.MonthCounts("2026-11")
	if counts["2026-11-30"] != 2 {
		t.Errorf("MonthCounts = %+v", counts)
	}

	months := s.FinMonths()
	if len(months) != 2 || months[0].YM != "2026-12" || months[1].YM != "2026-11" {
		t.Fatalf("consolidados fora de ordem: %+v", months)
	}
	nov := months[1]
	if len(nov.Rows) != 2 || nov.Rows[0].Value != 5000 || nov.Rows[1].Value != -800 {
		t.Fatalf("linhas do consolidado erradas: %+v", nov.Rows)
	}
	if len(nov.Totals) != 2 {
		t.Fatalf("somas = %d, esperava 2", len(nov.Totals))
	}
	if nov.Totals[0].Label != "Fixos" || len(nov.Totals[0].RowIDs) != 1 || nov.Totals[0].RowIDs[0] != "r2" {
		t.Errorf("soma Fixos errada: %+v", nov.Totals[0])
	}
	if len(nov.Totals[1].RowIDs) != 2 || nov.Totals[1].RowIDs[0] != "r1" || nov.Totals[1].RowIDs[1] != "r2" {
		t.Errorf("ordem dos rowIds errada: %+v", nov.Totals[1])
	}
	if !months[0].Rows[0].Provisional {
		t.Errorf("provisão não foi importada: %+v", months[0].Rows[0])
	}

	// Reabrir não deve reimportar nem duplicar nada.
	s2, err := NewStore(dir)
	if err != nil {
		t.Fatalf("NewStore (reopen): %v", err)
	}
	if n := len(s2.Users()); n != 2 {
		t.Errorf("usuários após reabrir = %d", n)
	}
	if n := len(s2.EventsOn("2026-11-30")); n != 2 {
		t.Errorf("eventos após reabrir = %d", n)
	}
	if n := len(s2.FinMonths()); n != 2 {
		t.Errorf("consolidados após reabrir = %d", n)
	}

	// O JSON original continua no lugar.
	if _, err := os.Stat(filepath.Join(dir, "agenda.json")); err != nil {
		t.Errorf("agenda.json deveria ser mantido: %v", err)
	}
}

func TestEmptyStore(t *testing.T) {
	s := newTestStore(t)
	if !s.SetupRequired() {
		t.Error("SetupRequired = false em banco vazio")
	}
	if months := s.FinMonths(); len(months) != 0 {
		t.Errorf("consolidados = %d, esperava 0", len(months))
	}
	if events := s.EventsOn("2026-11-30"); len(events) != 0 {
		t.Errorf("eventos = %d, esperava 0", len(events))
	}
}

func TestEventsCRUD(t *testing.T) {
	s := newTestStore(t)

	ev, err := s.AddEvent(Event{
		Date: "2026-11-30", Name: "Academia", Start: "07:00", End: "08:00",
		Category: "individual", UserID: "u1",
	})
	if err != nil {
		t.Fatalf("AddEvent: %v", err)
	}
	if ev.ID == "" {
		t.Error("AddEvent não gerou id")
	}

	got, ok := s.EventByID(ev.ID)
	if !ok || got.Name != "Academia" {
		t.Fatalf("EventByID = %+v, %v", got, ok)
	}

	// AddEvent marca o dia como inicializado: EnsureDay não deve copiar nada.
	if src, err := s.EnsureDay("2026-11-30"); err != nil || src != "" {
		t.Errorf("EnsureDay em dia com evento = %q, %v", src, err)
	}

	updated, err := s.UpdateEvent(ev.ID, Event{
		Date: "2026-12-01", Name: "Academia", Start: "06:30", End: "07:30",
		Category: "individual", UserID: "u1",
	})
	if err != nil {
		t.Fatalf("UpdateEvent: %v", err)
	}
	if updated.Date != "2026-12-01" || updated.Start != "06:30" {
		t.Errorf("evento atualizado errado: %+v", updated)
	}
	if n := len(s.EventsOn("2026-11-30")); n != 0 {
		t.Errorf("evento antigo ainda aparece: %d", n)
	}
	if n := len(s.EventsOn("2026-12-01")); n != 1 {
		t.Errorf("evento novo não aparece: %d", n)
	}

	if err := s.DeleteEvent(ev.ID); err != nil {
		t.Fatalf("DeleteEvent: %v", err)
	}
	if _, ok := s.EventByID(ev.ID); ok {
		t.Error("evento ainda existe após DeleteEvent")
	}
	if err := s.DeleteEvent(ev.ID); err == nil {
		t.Error("DeleteEvent deveria falhar na segunda vez")
	}
	if _, err := s.UpdateEvent("nao-existe", Event{}); err == nil {
		t.Error("UpdateEvent deveria falhar para id inexistente")
	}
}

func TestEnsureDayMaterializesChain(t *testing.T) {
	s := newTestStore(t)

	if _, err := s.AddEvent(Event{
		Date: "2026-01-05", Name: "Academia", Start: "07:00", End: "08:00",
		Category: "individual", UserID: "u1",
	}); err != nil {
		t.Fatal(err)
	}

	src, err := s.EnsureDay("2026-01-12")
	if err != nil {
		t.Fatalf("EnsureDay: %v", err)
	}
	if src != "2026-01-05" {
		t.Errorf("origem = %q, esperava 2026-01-05", src)
	}
	events := s.EventsOn("2026-01-12")
	if len(events) != 1 || events[0].Name != "Academia" || events[0].Start != "07:00" {
		t.Fatalf("eventos copiados errados: %+v", events)
	}

	// Já visitado: não copia de novo nem duplica.
	if src, err := s.EnsureDay("2026-01-12"); err != nil || src != "" {
		t.Errorf("EnsureDay repetido = %q, %v", src, err)
	}
	if n := len(s.EventsOn("2026-01-12")); n != 1 {
		t.Errorf("eventos duplicados: %d", n)
	}

	// Dia vazio sem histórico anterior: só marca como visitado.
	if src, err := s.EnsureDay("2020-01-06"); err != nil || src != "" {
		t.Errorf("EnsureDay sem histórico = %q, %v", src, err)
	}
}

func TestCopyFromPrevious(t *testing.T) {
	s := newTestStore(t)

	if _, err := s.AddEvent(Event{
		Date: "2026-02-02", Name: "Mercado", Start: "10:00", End: "11:00",
		Category: "casal",
	}); err != nil {
		t.Fatal(err)
	}

	src, added := s.CopyFromPrevious("2026-02-09", 8)
	if src != "2026-02-02" || added != 1 {
		t.Fatalf("CopyFromPrevious = %q, %d", src, added)
	}
	if n := len(s.EventsOn("2026-02-09")); n != 1 {
		t.Errorf("eventos copiados = %d", n)
	}

	src, added = s.CopyFromPrevious("2026-02-09", 8)
	if src != "2026-02-02" || added != 0 {
		t.Errorf("segunda cópia = %q, %d (não deveria duplicar)", src, added)
	}
	if n := len(s.EventsOn("2026-02-09")); n != 1 {
		t.Errorf("eventos duplicados: %d", n)
	}
}

func TestFinMonthCRUD(t *testing.T) {
	s := newTestStore(t)

	m := FinMonth{
		YM:        "2026-11",
		UpdatedAt: "2026-11-30T10:00:00-03:00",
		Rows: []FinRow{
			{ID: "r1", Date: "2026-11-01", Label: "Salário", Value: 5000},
			{ID: "r2", Date: "2026-11-10", Label: "Mercado", Value: -800},
		},
		Totals: []FinTotal{{ID: "t1", Label: "Saldo", RowIDs: []string{"r1", "r2"}}},
	}
	if _, err := s.CreateFinMonth(m); err != nil {
		t.Fatalf("CreateFinMonth: %v", err)
	}
	if _, err := s.CreateFinMonth(m); err == nil {
		t.Error("CreateFinMonth deveria recusar mês duplicado")
	}

	got, ok := s.FinMonth("2026-11")
	if !ok || len(got.Rows) != 2 || len(got.Totals) != 1 {
		t.Fatalf("FinMonth = %+v, %v", got, ok)
	}
	if got.Rows[0].ID != "r1" || got.Rows[1].ID != "r2" {
		t.Errorf("ordem das linhas errada: %+v", got.Rows)
	}
	if len(got.Totals[0].RowIDs) != 2 || got.Totals[0].RowIDs[1] != "r2" {
		t.Errorf("rowIds da soma errados: %+v", got.Totals[0])
	}

	// Salvar substitui linhas e somas por completo.
	m2 := FinMonth{
		YM:        "2026-11",
		UpdatedAt: "2026-11-30T11:00:00-03:00",
		Rows:      []FinRow{{ID: "r9", Date: "2026-11-20", Label: "Nova", Value: 42}},
		Totals:    []FinTotal{},
	}
	if _, err := s.SaveFinMonth(m2); err != nil {
		t.Fatalf("SaveFinMonth: %v", err)
	}
	got, _ = s.FinMonth("2026-11")
	if len(got.Rows) != 1 || got.Rows[0].ID != "r9" || len(got.Totals) != 0 {
		t.Fatalf("consolidado não foi substituído: %+v", got)
	}

	// Save em mês inexistente cria.
	if _, err := s.SaveFinMonth(FinMonth{YM: "2027-01", Rows: []FinRow{}}); err != nil {
		t.Fatalf("SaveFinMonth novo: %v", err)
	}
	if months := s.FinMonths(); len(months) != 2 || months[0].YM != "2027-01" {
		t.Errorf("FinMonths = %+v", months)
	}

	if err := s.DeleteFinMonth("2026-11"); err != nil {
		t.Fatalf("DeleteFinMonth: %v", err)
	}
	if _, ok := s.FinMonth("2026-11"); ok {
		t.Error("consolidado ainda existe")
	}
	if err := s.DeleteFinMonth("2026-11"); err == nil {
		t.Error("DeleteFinMonth deveria falhar na segunda vez")
	}
}

// A marca de provisão precisa sobreviver ao CRUD, à cópia (save) e ao sync
// incremental, inclusive quando o valor é confirmado depois.
func TestFinProvisionalRoundTrip(t *testing.T) {
	s := newTestStore(t)

	if _, err := s.CreateFinMonth(FinMonth{
		YM: "2026-11",
		Rows: []FinRow{
			{ID: "r1", Date: "2026-11-01", Label: "Salário", Value: 5000},
			{ID: "r2", Date: "2026-11-20", Label: "Luz (estimativa)", Value: -180, Provisional: true},
		},
	}); err != nil {
		t.Fatalf("CreateFinMonth: %v", err)
	}

	got, ok := s.FinMonth("2026-11")
	if !ok || len(got.Rows) != 2 {
		t.Fatalf("FinMonth = %+v, %v", got, ok)
	}
	if got.Rows[0].Provisional {
		t.Errorf("r1 não deveria ser provisão: %+v", got.Rows[0])
	}
	if !got.Rows[1].Provisional {
		t.Errorf("r2 deveria ser provisão: %+v", got.Rows[1])
	}

	// Sync atualiza valor e confirma a provisão.
	if _, err := s.ApplyFinChanges("2026-11", FinChanges{Rows: []FinRow{
		{ID: "r2", Date: "2026-11-20", Label: "Luz", Value: -190, Provisional: false},
	}}); err != nil {
		t.Fatalf("ApplyFinChanges: %v", err)
	}
	got, _ = s.FinMonth("2026-11")
	for _, r := range got.Rows {
		if r.ID == "r2" && (r.Provisional || r.Value != -190) {
			t.Errorf("provisão não foi confirmada: %+v", r)
		}
	}

	// Save (usado pela cópia de mês) preserva a marca.
	if _, err := s.SaveFinMonth(FinMonth{
		YM:   "2026-11",
		Rows: []FinRow{{ID: "r2", Date: "2026-11-20", Label: "Luz", Value: -190, Provisional: true}},
	}); err != nil {
		t.Fatalf("SaveFinMonth: %v", err)
	}
	got, _ = s.FinMonth("2026-11")
	if len(got.Rows) != 1 || !got.Rows[0].Provisional {
		t.Errorf("SaveFinMonth perdeu a provisão: %+v", got.Rows)
	}
}

// Duas pessoas editando o mesmo mês ao mesmo tempo não podem apagar o que a
// outra lançou: cada sync grava só os itens que mudaram.
func TestApplyFinChangesKeepsParallelWork(t *testing.T) {
	s := newTestStore(t)

	if _, err := s.CreateFinMonth(FinMonth{
		YM:   "2026-11",
		Rows: []FinRow{{ID: "r1", Date: "2026-11-01", Label: "Aluguel", Kind: "conta", Value: -1000}},
	}); err != nil {
		t.Fatalf("CreateFinMonth: %v", err)
	}

	// Pessoa A lança uma despesa.
	if _, err := s.ApplyFinChanges("2026-11", FinChanges{Rows: []FinRow{
		{ID: "r2", Date: "2026-11-05", Label: "Mercado", Kind: "conta", Value: -200},
	}}); err != nil {
		t.Fatalf("sync A (linha): %v", err)
	}

	// Pessoa B, com a tela desatualizada, lança outra despesa e uma soma.
	if _, err := s.ApplyFinChanges("2026-11", FinChanges{
		Rows:   []FinRow{{ID: "r3", Date: "2026-11-07", Label: "Luz", Kind: "conta", Value: -150}},
		Totals: []FinTotal{{ID: "t3", Label: "Contas da B", RowIDs: []string{"r3"}}},
	}); err != nil {
		t.Fatalf("sync B: %v", err)
	}

	// A soma da pessoa A não pode apagar a soma da B.
	if _, err := s.ApplyFinChanges("2026-11", FinChanges{
		Totals: []FinTotal{{ID: "t2", Label: "Mercado", RowIDs: []string{"r2"}}},
	}); err != nil {
		t.Fatalf("sync A (soma): %v", err)
	}

	got, ok := s.FinMonth("2026-11")
	if !ok {
		t.Fatal("consolidado sumiu")
	}
	rowIDs := map[string]bool{}
	for _, r := range got.Rows {
		rowIDs[r.ID] = true
	}
	if len(got.Rows) != 3 || !rowIDs["r1"] || !rowIDs["r2"] || !rowIDs["r3"] {
		t.Fatalf("linhas perdidas no trabalho paralelo: %+v", got.Rows)
	}
	totalIDs := map[string]bool{}
	for _, tt := range got.Totals {
		totalIDs[tt.ID] = true
	}
	if len(got.Totals) != 2 || !totalIDs["t2"] || !totalIDs["t3"] {
		t.Fatalf("somas perdidas no trabalho paralelo: %+v", got.Totals)
	}

	// Atualizar uma linha existente não duplica nem mexe nas demais.
	updated, err := s.ApplyFinChanges("2026-11", FinChanges{Rows: []FinRow{
		{ID: "r2", Date: "2026-11-05", Label: "Mercado", Kind: "conta", Value: -250},
	}})
	if err != nil {
		t.Fatalf("sync atualização: %v", err)
	}
	if len(updated.Rows) != 3 {
		t.Fatalf("atualização alterou a quantidade de linhas: %+v", updated.Rows)
	}
	for _, r := range updated.Rows {
		if r.ID == "r2" && r.Value != -250 {
			t.Errorf("valor de r2 não atualizou: %+v", r)
		}
	}

	// Excluir uma linha remove a referência das somas, sem apagar as somas.
	got, err = s.ApplyFinChanges("2026-11", FinChanges{DeleteRows: []string{"r3"}})
	if err != nil {
		t.Fatalf("sync exclusão: %v", err)
	}
	if len(got.Rows) != 2 {
		t.Fatalf("linhas após exclusão = %d, esperava 2", len(got.Rows))
	}
	for _, tt := range got.Totals {
		if tt.ID == "t3" && len(tt.RowIDs) != 0 {
			t.Errorf("soma t3 ainda aponta para a linha excluída: %+v", tt)
		}
		if tt.ID == "t2" && len(tt.RowIDs) != 1 {
			t.Errorf("soma t2 foi afetada pela exclusão de outra linha: %+v", tt)
		}
	}

	// Sync em mês inexistente cria o consolidado.
	if _, err := s.ApplyFinChanges("2027-02", FinChanges{Rows: []FinRow{
		{ID: "rx", Date: "2027-02-01", Label: "Novo", Value: 1},
	}}); err != nil {
		t.Fatalf("sync em mês novo: %v", err)
	}
	if _, ok := s.FinMonth("2027-02"); !ok {
		t.Error("sync não criou o mês novo")
	}
}

// Bancos criados antes da coluna existir precisam receber o ALTER TABLE sem
// perder os lançamentos já gravados.
func TestMigrateAddsProvisionalColumn(t *testing.T) {
	dir := t.TempDir()
	db, err := sql.Open("sqlite", "file:"+filepath.ToSlash(filepath.Join(dir, "agenda.db")))
	if err != nil {
		t.Fatalf("sql.Open: %v", err)
	}
	stmts := []string{
		`CREATE TABLE fin_months (ym TEXT PRIMARY KEY, updated_at TEXT NOT NULL DEFAULT '')`,
		`CREATE TABLE fin_rows (
			id    TEXT PRIMARY KEY,
			ym    TEXT NOT NULL,
			date  TEXT NOT NULL DEFAULT '',
			label TEXT NOT NULL DEFAULT '',
			kind  TEXT NOT NULL DEFAULT '',
			value REAL NOT NULL DEFAULT 0
		)`,
		`INSERT INTO fin_months(ym, updated_at) VALUES('2026-11', '')`,
		`INSERT INTO fin_rows(id, ym, date, label, kind, value)
			VALUES('r1', '2026-11', '2026-11-01', 'Antigo', 'conta', -10)`,
	}
	for _, stmt := range stmts {
		if _, err := db.Exec(stmt); err != nil {
			db.Close()
			t.Fatalf("preparando banco antigo: %v", err)
		}
	}
	if err := db.Close(); err != nil {
		t.Fatalf("fechando banco antigo: %v", err)
	}

	s, err := NewStore(dir)
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	m, ok := s.FinMonth("2026-11")
	if !ok || len(m.Rows) != 1 {
		t.Fatalf("FinMonth = %+v, %v", m, ok)
	}
	if m.Rows[0].Provisional {
		t.Errorf("linha antiga virou provisão: %+v", m.Rows[0])
	}
	if m.Rows[0].Value != -10 {
		t.Errorf("valor da linha antiga mudou: %+v", m.Rows[0])
	}
}

func TestDataDirWithSpaces(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "com espaço", "dados")
	s, err := NewStore(dir)
	if err != nil {
		t.Fatalf("NewStore: %v", err)
	}
	if _, err := s.AddEvent(Event{Date: "2026-11-30", Name: "Teste", Start: "08:00", End: "09:00"}); err != nil {
		t.Fatalf("AddEvent: %v", err)
	}
	s2, err := NewStore(dir)
	if err != nil {
		t.Fatalf("NewStore (reopen): %v", err)
	}
	if n := len(s2.EventsOn("2026-11-30")); n != 1 {
		t.Errorf("eventos após reabrir = %d", n)
	}
}
