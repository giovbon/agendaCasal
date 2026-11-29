package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

// User é uma pessoa da casa.
type User struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Username string `json:"username"`
	Salt     string `json:"salt"`
	Hash     string `json:"hash"`
	Color    int    `json:"color"`
}

// Event é um evento da rotina, sempre dentro de um dia.
type Event struct {
	ID       string `json:"id"`
	Date     string `json:"date"`     // YYYY-MM-DD
	Name     string `json:"name"`     // nome do evento
	Start    string `json:"start"`    // HH:MM
	End      string `json:"end"`      // HH:MM
	Category string `json:"category"` // "individual" | "casal"
	UserID   string `json:"userId"`   // dono do evento
}

// FinRow é um lançamento de um consolidado mensal.
type FinRow struct {
	ID    string  `json:"id"`
	Date  string  `json:"date"`  // YYYY-MM-DD
	Label string  `json:"label"`
	Kind  string  `json:"kind"`  // categoria livre (ex.: conta, cartão, entrada)
	Value float64 `json:"value"` // pode ser negativo
}

// FinTotal é uma soma personalizada sobre linhas escolhidas do mês.
type FinTotal struct {
	ID     string   `json:"id"`
	Label  string   `json:"label"`
	RowIDs []string `json:"rowIds"`
}

// FinMonth é o consolidado financeiro de um mês (YYYY-MM).
type FinMonth struct {
	YM        string     `json:"ym"`
	Rows      []FinRow   `json:"rows"`
	Totals    []FinTotal `json:"totals"`
	UpdatedAt string     `json:"updatedAt"`
}

// Data é o conteúdo persistido em disco.
type Data struct {
	Users       []User          `json:"users"`
	Events      []Event         `json:"events"`
	Initialized map[string]bool `json:"initialized"`
	FinMonths   []FinMonth      `json:"finMonths,omitempty"`
}

// Store guarda os dados em um arquivo JSON com acesso concorrente seguro.
type Store struct {
	mu   sync.Mutex
	path string
	data Data
}

const maxChainWeeks = 52

func NewStore(dir string) (*Store, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	s := &Store{path: filepath.Join(dir, "agenda.json")}

	b, err := os.ReadFile(s.path)
	switch {
	case err == nil:
		if err := json.Unmarshal(b, &s.data); err != nil {
			return nil, err
		}
	case os.IsNotExist(err):
		s.data = Data{}
	default:
		return nil, err
	}
	if s.data.Initialized == nil {
		s.data.Initialized = map[string]bool{}
	}
	return s, nil
}

func (s *Store) saveLocked() error {
	b, err := json.MarshalIndent(s.data, "", "  ")
	if err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, s.path)
}

func newID() string {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}

// ---------- usuários ----------

func (s *Store) SetupRequired() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.data.Users) < 2
}

func (s *Store) Users() []User {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]User, len(s.data.Users))
	copy(out, s.data.Users)
	return out
}

func (s *Store) UserByUsername(username string) (User, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, u := range s.data.Users {
		if u.Username == username {
			return u, true
		}
	}
	return User{}, false
}

func (s *Store) UserByID(id string) (User, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, u := range s.data.Users {
		if u.ID == id {
			return u, true
		}
	}
	return User{}, false
}

func (s *Store) CreateUsers(users []User) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.data.Users) >= 2 {
		return errors.New("a agenda já foi configurada")
	}
	s.data.Users = append(s.data.Users, users...)
	return s.saveLocked()
}

// UpdateUser altera nome/usuário e, se salt e hash vierem preenchidos, a senha.
func (s *Store) UpdateUser(id, name, username, salt, hash string) (User, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.data.Users {
		u := &s.data.Users[i]
		if u.ID != id {
			continue
		}
		u.Name = name
		u.Username = username
		if salt != "" && hash != "" {
			u.Salt = salt
			u.Hash = hash
		}
		if err := s.saveLocked(); err != nil {
			return User{}, err
		}
		return *u, nil
	}
	return User{}, errors.New("usuário não encontrado")
}

// ---------- eventos ----------

func (s *Store) eventsOnLocked(date string) []Event {
	out := make([]Event, 0, 4)
	for _, e := range s.data.Events {
		if e.Date == date {
			out = append(out, e)
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Start != out[j].Start {
			return out[i].Start < out[j].Start
		}
		return out[i].Name < out[j].Name
	})
	return out
}

func (s *Store) EventsOn(date string) []Event {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.eventsOnLocked(date)
}

func (s *Store) EventByID(id string) (Event, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, e := range s.data.Events {
		if e.ID == id {
			return e, true
		}
	}
	return Event{}, false
}

func (s *Store) AddEvent(e Event) (Event, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if e.ID == "" {
		e.ID = newID()
	}
	s.data.Events = append(s.data.Events, e)
	s.data.Initialized[e.Date] = true
	if err := s.saveLocked(); err != nil {
		return Event{}, err
	}
	return e, nil
}

func (s *Store) UpdateEvent(id string, in Event) (Event, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.data.Events {
		if s.data.Events[i].ID != id {
			continue
		}
		e := &s.data.Events[i]
		e.Name = in.Name
		e.Start = in.Start
		e.End = in.End
		e.Category = in.Category
		e.UserID = in.UserID
		if in.Date != "" {
			e.Date = in.Date
		}
		s.data.Initialized[e.Date] = true
		if err := s.saveLocked(); err != nil {
			return Event{}, err
		}
		return *e, nil
	}
	return Event{}, errors.New("evento não encontrado")
}

func (s *Store) DeleteEvent(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.data.Events {
		if s.data.Events[i].ID == id {
			s.data.Events = append(s.data.Events[:i], s.data.Events[i+1:]...)
			return s.saveLocked()
		}
	}
	return errors.New("evento não encontrado")
}

// MonthCounts devolve quantos eventos existem em cada dia de um mês (YYYY-MM).
func (s *Store) MonthCounts(ym string) map[string]int {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := map[string]int{}
	prefix := ym + "-"
	for _, e := range s.data.Events {
		if strings.HasPrefix(e.Date, prefix) {
			out[e.Date]++
		}
	}
	return out
}

// ---------- rotina automática ----------

func shiftDate(date string, days int) string {
	d, err := time.Parse("2006-01-02", date)
	if err != nil {
		return ""
	}
	return d.AddDate(0, 0, days).Format("2006-01-02")
}

// EnsureDay marca o dia como visitado e, se estiver vazio, copia a rotina
// do mesmo dia da semana anterior (cadeia de até maxChainWeeks semanas).
// Devolve a data de origem da cópia, se houve.
func (s *Store) EnsureDay(date string) (string, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.data.Initialized[date] {
		return "", nil
	}
	copiedFrom, changed := s.materializeLocked(date, 0)
	if !changed {
		return copiedFrom, nil
	}
	if err := s.saveLocked(); err != nil {
		return copiedFrom, err
	}
	return copiedFrom, nil
}

func (s *Store) materializeLocked(date string, depth int) (string, bool) {
	if s.data.Initialized[date] {
		return "", false
	}
	s.data.Initialized[date] = true

	if len(s.eventsOnLocked(date)) > 0 {
		return "", true
	}
	if depth >= maxChainWeeks {
		return "", true
	}
	src := shiftDate(date, -7)
	if src == "" {
		return "", true
	}
	s.materializeLocked(src, depth+1)

	srcEvents := s.eventsOnLocked(src)
	if len(srcEvents) == 0 {
		return "", true
	}
	for _, e := range srcEvents {
		ne := e
		ne.ID = newID()
		ne.Date = date
		s.data.Events = append(s.data.Events, ne)
	}
	return src, true
}

// ---------- consolidados financeiros ----------

func cloneFinMonth(m FinMonth) FinMonth {
	rows := make([]FinRow, len(m.Rows))
	copy(rows, m.Rows)
	totals := make([]FinTotal, len(m.Totals))
	for i, t := range m.Totals {
		totals[i] = FinTotal{ID: t.ID, Label: t.Label, RowIDs: append([]string(nil), t.RowIDs...)}
	}
	return FinMonth{YM: m.YM, Rows: rows, Totals: totals, UpdatedAt: m.UpdatedAt}
}

// FinMonths devolve todos os consolidados, do mês mais recente para o mais antigo.
func (s *Store) FinMonths() []FinMonth {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]FinMonth, len(s.data.FinMonths))
	for i, m := range s.data.FinMonths {
		out[i] = cloneFinMonth(m)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].YM > out[j].YM })
	return out
}

func (s *Store) FinMonth(ym string) (FinMonth, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, m := range s.data.FinMonths {
		if m.YM == ym {
			return cloneFinMonth(m), true
		}
	}
	return FinMonth{}, false
}

func (s *Store) CreateFinMonth(m FinMonth) (FinMonth, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, x := range s.data.FinMonths {
		if x.YM == m.YM {
			return FinMonth{}, errors.New("já existe um consolidado para esse mês")
		}
	}
	m = cloneFinMonth(m)
	s.data.FinMonths = append(s.data.FinMonths, m)
	sort.SliceStable(s.data.FinMonths, func(i, j int) bool { return s.data.FinMonths[i].YM > s.data.FinMonths[j].YM })
	if err := s.saveLocked(); err != nil {
		return FinMonth{}, err
	}
	return cloneFinMonth(m), nil
}

func (s *Store) SaveFinMonth(m FinMonth) (FinMonth, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	m = cloneFinMonth(m)
	for i := range s.data.FinMonths {
		if s.data.FinMonths[i].YM != m.YM {
			continue
		}
		s.data.FinMonths[i] = m
		if err := s.saveLocked(); err != nil {
			return FinMonth{}, err
		}
		return cloneFinMonth(m), nil
	}
	// ainda não existe: cria para que salvar um mês novo funcione
	s.data.FinMonths = append(s.data.FinMonths, m)
	sort.SliceStable(s.data.FinMonths, func(i, j int) bool { return s.data.FinMonths[i].YM > s.data.FinMonths[j].YM })
	if err := s.saveLocked(); err != nil {
		return FinMonth{}, err
	}
	return cloneFinMonth(m), nil
}

func (s *Store) DeleteFinMonth(ym string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i := range s.data.FinMonths {
		if s.data.FinMonths[i].YM == ym {
			s.data.FinMonths = append(s.data.FinMonths[:i], s.data.FinMonths[i+1:]...)
			return s.saveLocked()
		}
	}
	return errors.New("consolidado não encontrado")
}

// CopyFromPrevious copia a rotina mais recente do mesmo dia da semana,
// olhando até maxWeeks semanas para trás. Ignora eventos já existentes.
func (s *Store) CopyFromPrevious(date string, maxWeeks int) (string, int) {
	s.mu.Lock()
	defer s.mu.Unlock()

	existing := s.eventsOnLocked(date)
	has := func(ev Event) bool {
		for _, e := range existing {
			if e.Name == ev.Name && e.Start == ev.Start && e.End == ev.End &&
				e.Category == ev.Category && e.UserID == ev.UserID {
				return true
			}
		}
		return false
	}

	for w := 1; w <= maxWeeks; w++ {
		src := shiftDate(date, -7*w)
		if src == "" {
			continue
		}
		srcEvents := s.eventsOnLocked(src)
		if len(srcEvents) == 0 {
			continue
		}
		added := 0
		for _, e := range srcEvents {
			if has(e) {
				continue
			}
			ne := e
			ne.ID = newID()
			ne.Date = date
			s.data.Events = append(s.data.Events, ne)
			existing = append(existing, ne)
			added++
		}
		if added > 0 {
			s.data.Initialized[date] = true
			_ = s.saveLocked()
		}
		return src, added
	}
	return "", 0
}
