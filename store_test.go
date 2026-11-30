package main

import (
	"encoding/json"
	"os"
	"path/filepath"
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
					{ID: "r3", Date: "2026-12-05", Label: "Luz", Kind: "conta", Value: -120.5},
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
