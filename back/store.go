package back

import (
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/url"
	"os"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite"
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
	ID          string  `json:"id"`
	Date        string  `json:"date"` // YYYY-MM-DD
	Label       string  `json:"label"`
	Kind        string  `json:"kind"`        // categoria livre (ex.: conta, cartão, entrada)
	Value       float64 `json:"value"`       // pode ser negativo
	Provisional bool    `json:"provisional"` // true = valor previsto, ainda não confirmado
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

// Data é o formato antigo, usado apenas para importar o agenda.json.
type Data struct {
	Users       []User          `json:"users"`
	Events      []Event         `json:"events"`
	Initialized map[string]bool `json:"initialized"`
	FinMonths   []FinMonth      `json:"finMonths,omitempty"`
}

// Store guarda os dados em um banco SQLite (arquivo único, modo WAL).
type Store struct {
	db *sql.DB
}

const maxChainWeeks = 52

// queryer cobre *sql.DB e *sql.Tx para as consultas internas.
type queryer interface {
	Exec(query string, args ...any) (sql.Result, error)
	Query(query string, args ...any) (*sql.Rows, error)
	QueryRow(query string, args ...any) *sql.Row
}

var schemaStatements = []string{
	`CREATE TABLE IF NOT EXISTS meta (
		key   TEXT PRIMARY KEY,
		value TEXT NOT NULL DEFAULT ''
	)`,
	`CREATE TABLE IF NOT EXISTS users (
		id       TEXT PRIMARY KEY,
		name     TEXT NOT NULL DEFAULT '',
		username TEXT NOT NULL UNIQUE,
		salt     TEXT NOT NULL DEFAULT '',
		hash     TEXT NOT NULL DEFAULT '',
		color    INTEGER NOT NULL DEFAULT 0
	)`,
	`CREATE TABLE IF NOT EXISTS events (
		id         TEXT PRIMARY KEY,
		date       TEXT NOT NULL,
		name       TEXT NOT NULL DEFAULT '',
		start_time TEXT NOT NULL DEFAULT '',
		end_time   TEXT NOT NULL DEFAULT '',
		category   TEXT NOT NULL DEFAULT '',
		user_id    TEXT NOT NULL DEFAULT ''
	)`,
	`CREATE INDEX IF NOT EXISTS idx_events_date ON events(date, start_time)`,
	`CREATE TABLE IF NOT EXISTS initialized (
		date TEXT PRIMARY KEY
	)`,
	`CREATE TABLE IF NOT EXISTS fin_months (
		ym         TEXT PRIMARY KEY,
		updated_at TEXT NOT NULL DEFAULT ''
	)`,
	`CREATE TABLE IF NOT EXISTS fin_rows (
		id          TEXT PRIMARY KEY,
		ym          TEXT NOT NULL REFERENCES fin_months(ym) ON DELETE CASCADE,
		date        TEXT NOT NULL DEFAULT '',
		label       TEXT NOT NULL DEFAULT '',
		kind        TEXT NOT NULL DEFAULT '',
		value       REAL NOT NULL DEFAULT 0,
		provisional INTEGER NOT NULL DEFAULT 0
	)`,
	`CREATE INDEX IF NOT EXISTS idx_fin_rows_ym ON fin_rows(ym)`,
	`CREATE TABLE IF NOT EXISTS fin_totals (
		id    TEXT PRIMARY KEY,
		ym    TEXT NOT NULL REFERENCES fin_months(ym) ON DELETE CASCADE,
		label TEXT NOT NULL DEFAULT ''
	)`,
	`CREATE INDEX IF NOT EXISTS idx_fin_totals_ym ON fin_totals(ym)`,
	`CREATE TABLE IF NOT EXISTS fin_total_rows (
		total_id TEXT NOT NULL REFERENCES fin_totals(id) ON DELETE CASCADE,
		row_id   TEXT NOT NULL,
		pos      INTEGER NOT NULL DEFAULT 0,
		PRIMARY KEY (total_id, row_id)
	)`,
}

func NewStore(dir string) (*Store, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	abs, err := filepath.Abs(filepath.Join(dir, "agenda.db"))
	if err != nil {
		return nil, err
	}
	u := url.URL{Scheme: "file", Path: filepath.ToSlash(abs)}
	dsn := u.String() +
		"?_pragma=busy_timeout(5000)" +
		"&_pragma=journal_mode(WAL)" +
		"&_pragma=foreign_keys(1)" +
		"&_pragma=synchronous(NORMAL)"

	db, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	// Uma conexão só evita corrida entre leitores e escritores; o WAL deixa
	// ferramentas externas (ex.: sqlite3) lerem o arquivo sem travar o app.
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	if err := db.Ping(); err != nil {
		db.Close()
		return nil, err
	}
	// O SQLite cria o arquivo com o umask do processo (normalmente 0644).
	// Como aqui ficam dados financeiros, restringe a leitura ao dono.
	if err := os.Chmod(abs, 0o600); err != nil {
		log.Printf("aviso: não foi possível restringir a permissão de %s: %v", abs, err)
	}

	s := &Store{db: db}
	if err := s.setup(dir); err != nil {
		db.Close()
		return nil, err
	}
	return s, nil
}

// Close fecha o banco, permitindo um encerramento limpo do processo.
func (s *Store) Close() error {
	return s.db.Close()
}

func (s *Store) setup(dir string) error {
	for _, stmt := range schemaStatements {
		if _, err := s.db.Exec(stmt); err != nil {
			return fmt.Errorf("criando o schema: %w", err)
		}
	}
	if err := s.migrate(); err != nil {
		return err
	}

	var n int
	if err := s.db.QueryRow(`SELECT
		(SELECT COUNT(*) FROM users) + (SELECT COUNT(*) FROM events) +
		(SELECT COUNT(*) FROM fin_months) + (SELECT COUNT(*) FROM initialized)`).Scan(&n); err != nil {
		return err
	}
	legacy := filepath.Join(dir, "agenda.json")
	if n > 0 {
		// O JSON não é mais lido. Se ele for mais novo que o banco, alguma
		// instância antiga ainda pode estar gravando nele: avisa em vez de
		// ignorar o problema silenciosamente.
		if fi, err := os.Stat(legacy); err == nil {
			dbInfo, dbErr := os.Stat(filepath.Join(dir, "agenda.db"))
			if dbErr == nil && fi.ModTime().After(dbInfo.ModTime().Add(time.Second)) {
				log.Printf("aviso: %s é mais novo que o banco e não será importado; "+
					"pare qualquer instância antiga do app antes de continuar", legacy)
			}
		}
		return nil
	}

	// Banco vazio: importa o agenda.json antigo, se existir. O JSON fica
	// intacto como backup, então nada de histórico se perde.
	if _, err := os.Stat(legacy); errors.Is(err, os.ErrNotExist) {
		return nil
	} else if err != nil {
		return err
	}
	if err := s.importLegacy(legacy); err != nil {
		return fmt.Errorf("importando %s: %w", legacy, err)
	}
	return nil
}

// migrate adiciona colunas criadas depois do schema inicial.
// CREATE TABLE IF NOT EXISTS não altera tabelas que já existem.
func (s *Store) migrate() error {
	var n int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM pragma_table_info('fin_rows')
		WHERE name = 'provisional'`).Scan(&n); err != nil {
		return fmt.Errorf("verificando fin_rows.provisional: %w", err)
	}
	if n > 0 {
		return nil
	}
	if _, err := s.db.Exec(`ALTER TABLE fin_rows ADD COLUMN provisional INTEGER NOT NULL DEFAULT 0`); err != nil {
		return fmt.Errorf("adicionando fin_rows.provisional: %w", err)
	}
	return nil
}

func boolInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

func (s *Store) importLegacy(path string) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	var d Data
	if err := json.Unmarshal(b, &d); err != nil {
		return err
	}

	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	for _, u := range d.Users {
		if _, err := tx.Exec(`INSERT OR REPLACE INTO users(id, name, username, salt, hash, color)
			VALUES(?, ?, ?, ?, ?, ?)`, u.ID, u.Name, u.Username, u.Salt, u.Hash, u.Color); err != nil {
			return err
		}
	}
	for _, e := range d.Events {
		if _, err := tx.Exec(`INSERT OR REPLACE INTO events(id, date, name, start_time, end_time, category, user_id)
			VALUES(?, ?, ?, ?, ?, ?, ?)`, e.ID, e.Date, e.Name, e.Start, e.End, e.Category, e.UserID); err != nil {
			return err
		}
	}
	for date := range d.Initialized {
		if _, err := tx.Exec(`INSERT OR IGNORE INTO initialized(date) VALUES(?)`, date); err != nil {
			return err
		}
	}
	for _, m := range d.FinMonths {
		if _, err := tx.Exec(`INSERT OR REPLACE INTO fin_months(ym, updated_at) VALUES(?, ?)`, m.YM, m.UpdatedAt); err != nil {
			return err
		}
		for _, r := range m.Rows {
			if _, err := tx.Exec(`INSERT OR REPLACE INTO fin_rows(id, ym, date, label, kind, value, provisional)
				VALUES(?, ?, ?, ?, ?, ?, ?)`, r.ID, m.YM, r.Date, r.Label, r.Kind, r.Value, boolInt(r.Provisional)); err != nil {
				return err
			}
		}
		for _, t := range m.Totals {
			if _, err := tx.Exec(`INSERT OR REPLACE INTO fin_totals(id, ym, label) VALUES(?, ?, ?)`, t.ID, m.YM, t.Label); err != nil {
				return err
			}
			for i, rid := range t.RowIDs {
				if _, err := tx.Exec(`INSERT OR IGNORE INTO fin_total_rows(total_id, row_id, pos) VALUES(?, ?, ?)`, t.ID, rid, i); err != nil {
					return err
				}
			}
		}
	}
	if _, err := tx.Exec(`INSERT INTO meta(key, value) VALUES('legacy_imported_from', ?)
		ON CONFLICT(key) DO UPDATE SET value = excluded.value`, path); err != nil {
		return err
	}
	if _, err := tx.Exec(`INSERT INTO meta(key, value) VALUES('legacy_imported_at', ?)
		ON CONFLICT(key) DO UPDATE SET value = excluded.value`, time.Now().Format(time.RFC3339)); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	log.Printf("dados importados de %s; o JSON original foi mantido como backup", path)
	return nil
}

func newID() string {
	b := make([]byte, 8)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}

// ---------- usuários ----------

const userColumns = `id, name, username, salt, hash, color`

func scanUser(row interface{ Scan(...any) error }) (User, error) {
	var u User
	err := row.Scan(&u.ID, &u.Name, &u.Username, &u.Salt, &u.Hash, &u.Color)
	return u, err
}

func (s *Store) SetupRequired() bool {
	var n int
	if err := s.db.QueryRow(`SELECT COUNT(*) FROM users`).Scan(&n); err != nil {
		log.Printf("erro ao contar usuários: %v", err)
		return true
	}
	return n < 2
}

func (s *Store) Users() []User {
	rows, err := s.db.Query(`SELECT ` + userColumns + ` FROM users ORDER BY rowid`)
	if err != nil {
		log.Printf("erro ao listar usuários: %v", err)
		return nil
	}
	defer rows.Close()
	out := []User{}
	for rows.Next() {
		u, err := scanUser(rows)
		if err != nil {
			log.Printf("erro ao ler usuário: %v", err)
			return out
		}
		out = append(out, u)
	}
	return out
}

func (s *Store) UserByUsername(username string) (User, bool) {
	u, err := scanUser(s.db.QueryRow(`SELECT `+userColumns+` FROM users WHERE username = ?`, username))
	if errors.Is(err, sql.ErrNoRows) {
		return User{}, false
	}
	if err != nil {
		log.Printf("erro ao buscar usuário %q: %v", username, err)
		return User{}, false
	}
	return u, true
}

func (s *Store) UserByID(id string) (User, bool) {
	u, err := scanUser(s.db.QueryRow(`SELECT `+userColumns+` FROM users WHERE id = ?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return User{}, false
	}
	if err != nil {
		log.Printf("erro ao buscar usuário %q: %v", id, err)
		return User{}, false
	}
	return u, true
}

func (s *Store) CreateUsers(users []User) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	var n int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM users`).Scan(&n); err != nil {
		return err
	}
	if n >= 2 {
		return errors.New("a agenda já foi configurada")
	}
	for _, u := range users {
		if _, err := tx.Exec(`INSERT INTO users(id, name, username, salt, hash, color)
			VALUES(?, ?, ?, ?, ?, ?)`, u.ID, u.Name, u.Username, u.Salt, u.Hash, u.Color); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// UpdateUser altera nome/usuário e, se salt e hash vierem preenchidos, a senha.
func (s *Store) UpdateUser(id, name, username, salt, hash string) (User, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return User{}, err
	}
	defer tx.Rollback()

	var res sql.Result
	if salt != "" && hash != "" {
		res, err = tx.Exec(`UPDATE users SET name = ?, username = ?, salt = ?, hash = ? WHERE id = ?`,
			name, username, salt, hash, id)
	} else {
		res, err = tx.Exec(`UPDATE users SET name = ?, username = ? WHERE id = ?`, name, username, id)
	}
	if err != nil {
		return User{}, err
	}
	if n, err := res.RowsAffected(); err == nil && n == 0 {
		return User{}, errors.New("usuário não encontrado")
	}

	u, err := scanUser(tx.QueryRow(`SELECT `+userColumns+` FROM users WHERE id = ?`, id))
	if err != nil {
		return User{}, err
	}
	if err := tx.Commit(); err != nil {
		return User{}, err
	}
	return u, nil
}

// ---------- eventos ----------

const eventColumns = `id, date, name, start_time, end_time, category, user_id`

func scanEvent(row interface{ Scan(...any) error }) (Event, error) {
	var e Event
	err := row.Scan(&e.ID, &e.Date, &e.Name, &e.Start, &e.End, &e.Category, &e.UserID)
	return e, err
}

func eventsOn(q queryer, date string) ([]Event, error) {
	rows, err := q.Query(`SELECT `+eventColumns+` FROM events WHERE date = ? ORDER BY start_time, name`, date)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]Event, 0, 4)
	for rows.Next() {
		e, err := scanEvent(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, e)
	}
	return out, rows.Err()
}

func (s *Store) EventsOn(date string) []Event {
	out, err := eventsOn(s.db, date)
	if err != nil {
		log.Printf("erro ao listar eventos de %s: %v", date, err)
		return nil
	}
	return out
}

func (s *Store) EventByID(id string) (Event, bool) {
	e, err := scanEvent(s.db.QueryRow(`SELECT `+eventColumns+` FROM events WHERE id = ?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return Event{}, false
	}
	if err != nil {
		log.Printf("erro ao buscar evento %q: %v", id, err)
		return Event{}, false
	}
	return e, true
}

func (s *Store) AddEvent(e Event) (Event, error) {
	if e.ID == "" {
		e.ID = newID()
	}
	tx, err := s.db.Begin()
	if err != nil {
		return Event{}, err
	}
	defer tx.Rollback()

	if _, err := tx.Exec(`INSERT OR REPLACE INTO events(id, date, name, start_time, end_time, category, user_id)
		VALUES(?, ?, ?, ?, ?, ?, ?)`, e.ID, e.Date, e.Name, e.Start, e.End, e.Category, e.UserID); err != nil {
		return Event{}, err
	}
	if _, err := tx.Exec(`INSERT OR IGNORE INTO initialized(date) VALUES(?)`, e.Date); err != nil {
		return Event{}, err
	}
	if err := tx.Commit(); err != nil {
		return Event{}, err
	}
	return e, nil
}

func (s *Store) UpdateEvent(id string, in Event) (Event, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return Event{}, err
	}
	defer tx.Rollback()

	cur, err := scanEvent(tx.QueryRow(`SELECT `+eventColumns+` FROM events WHERE id = ?`, id))
	if errors.Is(err, sql.ErrNoRows) {
		return Event{}, errors.New("evento não encontrado")
	}
	if err != nil {
		return Event{}, err
	}
	cur.Name = in.Name
	cur.Start = in.Start
	cur.End = in.End
	cur.Category = in.Category
	cur.UserID = in.UserID
	if in.Date != "" {
		cur.Date = in.Date
	}
	if _, err := tx.Exec(`UPDATE events SET name = ?, start_time = ?, end_time = ?, category = ?, user_id = ?, date = ?
		WHERE id = ?`, cur.Name, cur.Start, cur.End, cur.Category, cur.UserID, cur.Date, id); err != nil {
		return Event{}, err
	}
	if _, err := tx.Exec(`INSERT OR IGNORE INTO initialized(date) VALUES(?)`, cur.Date); err != nil {
		return Event{}, err
	}
	if err := tx.Commit(); err != nil {
		return Event{}, err
	}
	return cur, nil
}

func (s *Store) DeleteEvent(id string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	res, err := tx.Exec(`DELETE FROM events WHERE id = ?`, id)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err == nil && n == 0 {
		return errors.New("evento não encontrado")
	}
	return tx.Commit()
}

// MonthCounts devolve quantos eventos existem em cada dia de um mês (YYYY-MM).
func (s *Store) MonthCounts(ym string) map[string]int {
	out := map[string]int{}
	rows, err := s.db.Query(`SELECT date, COUNT(*) FROM events WHERE substr(date, 1, 7) = ? GROUP BY date`, ym)
	if err != nil {
		log.Printf("erro ao contar eventos de %s: %v", ym, err)
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var date string
		var n int
		if err := rows.Scan(&date, &n); err != nil {
			log.Printf("erro ao ler contagem de eventos: %v", err)
			return out
		}
		out[date] = n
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

func isInitialized(q queryer, date string) (bool, error) {
	var n int
	err := q.QueryRow(`SELECT COUNT(*) FROM initialized WHERE date = ?`, date).Scan(&n)
	return n > 0, err
}

// EnsureDay marca o dia como visitado e, se estiver vazio, copia a rotina
// do mesmo dia da semana anterior (cadeia de até maxChainWeeks semanas).
// Devolve a data de origem da cópia, se houve.
func (s *Store) EnsureDay(date string) (string, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return "", err
	}
	defer tx.Rollback()

	copiedFrom, _, err := materialize(tx, date, 0)
	if err != nil {
		return "", err
	}
	if err := tx.Commit(); err != nil {
		return "", err
	}
	return copiedFrom, nil
}

func materialize(tx *sql.Tx, date string, depth int) (string, bool, error) {
	seen, err := isInitialized(tx, date)
	if err != nil {
		return "", false, err
	}
	if seen {
		return "", false, nil
	}
	if _, err := tx.Exec(`INSERT OR IGNORE INTO initialized(date) VALUES(?)`, date); err != nil {
		return "", false, err
	}

	evs, err := eventsOn(tx, date)
	if err != nil {
		return "", false, err
	}
	if len(evs) > 0 {
		return "", true, nil
	}
	if depth >= maxChainWeeks {
		return "", true, nil
	}
	src := shiftDate(date, -7)
	if src == "" {
		return "", true, nil
	}
	if _, _, err := materialize(tx, src, depth+1); err != nil {
		return "", false, err
	}
	srcEvents, err := eventsOn(tx, src)
	if err != nil {
		return "", false, err
	}
	if len(srcEvents) == 0 {
		return "", true, nil
	}
	for _, e := range srcEvents {
		ne := e
		ne.ID = newID()
		ne.Date = date
		if _, err := tx.Exec(`INSERT OR REPLACE INTO events(id, date, name, start_time, end_time, category, user_id)
			VALUES(?, ?, ?, ?, ?, ?, ?)`, ne.ID, ne.Date, ne.Name, ne.Start, ne.End, ne.Category, ne.UserID); err != nil {
			return "", false, err
		}
	}
	return src, true, nil
}

// CopyFromPrevious copia a rotina mais recente do mesmo dia da semana,
// olhando até maxWeeks semanas para trás. Ignora eventos já existentes.
func (s *Store) CopyFromPrevious(date string, maxWeeks int) (string, int) {
	tx, err := s.db.Begin()
	if err != nil {
		log.Printf("erro ao copiar rotina para %s: %v", date, err)
		return "", 0
	}
	defer tx.Rollback()

	existing, err := eventsOn(tx, date)
	if err != nil {
		log.Printf("erro ao ler eventos de %s: %v", date, err)
		return "", 0
	}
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
		srcEvents, err := eventsOn(tx, src)
		if err != nil {
			log.Printf("erro ao ler eventos de %s: %v", src, err)
			return "", 0
		}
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
			if _, err := tx.Exec(`INSERT OR REPLACE INTO events(id, date, name, start_time, end_time, category, user_id)
				VALUES(?, ?, ?, ?, ?, ?, ?)`, ne.ID, ne.Date, ne.Name, ne.Start, ne.End, ne.Category, ne.UserID); err != nil {
				log.Printf("erro ao copiar evento para %s: %v", date, err)
				return "", 0
			}
			existing = append(existing, ne)
			added++
		}
		if added > 0 {
			if _, err := tx.Exec(`INSERT OR IGNORE INTO initialized(date) VALUES(?)`, date); err != nil {
				log.Printf("erro ao marcar %s como inicializado: %v", date, err)
				return "", 0
			}
		}
		if err := tx.Commit(); err != nil {
			log.Printf("erro ao salvar cópia de rotina: %v", err)
			return "", 0
		}
		return src, added
	}
	return "", 0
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

func finMonthRows(q queryer, ym string) ([]FinRow, error) {
	rows, err := q.Query(`SELECT id, date, label, kind, value, provisional FROM fin_rows WHERE ym = ? ORDER BY rowid`, ym)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]FinRow, 0, 8)
	for rows.Next() {
		var r FinRow
		var provisional int
		if err := rows.Scan(&r.ID, &r.Date, &r.Label, &r.Kind, &r.Value, &provisional); err != nil {
			return nil, err
		}
		r.Provisional = provisional != 0
		out = append(out, r)
	}
	return out, rows.Err()
}

func finMonthTotals(q queryer, ym string) ([]FinTotal, error) {
	rows, err := q.Query(`SELECT t.id, t.label, tr.row_id
		FROM fin_totals t
		LEFT JOIN fin_total_rows tr ON tr.total_id = t.id
		WHERE t.ym = ?
		ORDER BY t.rowid, tr.pos`, ym)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	order := make([]string, 0, 4)
	byID := map[string]*FinTotal{}
	for rows.Next() {
		var id, label string
		var rowID sql.NullString
		if err := rows.Scan(&id, &label, &rowID); err != nil {
			return nil, err
		}
		t, ok := byID[id]
		if !ok {
			t = &FinTotal{ID: id, Label: label}
			byID[id] = t
			order = append(order, id)
		}
		if rowID.Valid {
			t.RowIDs = append(t.RowIDs, rowID.String)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	out := make([]FinTotal, 0, len(order))
	for _, id := range order {
		t := *byID[id]
		if t.RowIDs == nil {
			t.RowIDs = []string{}
		}
		out = append(out, t)
	}
	return out, nil
}

func loadFinMonth(q queryer, ym string) (FinMonth, bool, error) {
	m := FinMonth{YM: ym}
	err := q.QueryRow(`SELECT updated_at FROM fin_months WHERE ym = ?`, ym).Scan(&m.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return FinMonth{}, false, nil
	}
	if err != nil {
		return FinMonth{}, false, err
	}
	if m.Rows, err = finMonthRows(q, ym); err != nil {
		return FinMonth{}, false, err
	}
	if m.Totals, err = finMonthTotals(q, ym); err != nil {
		return FinMonth{}, false, err
	}
	return m, true, nil
}

// FinMonths devolve todos os consolidados, do mês mais recente para o mais antigo.
func (s *Store) FinMonths() []FinMonth {
	rows, err := s.db.Query(`SELECT ym FROM fin_months ORDER BY ym DESC`)
	if err != nil {
		log.Printf("erro ao listar consolidados: %v", err)
		return nil
	}
	yms := []string{}
	for rows.Next() {
		var ym string
		if err := rows.Scan(&ym); err != nil {
			rows.Close()
			log.Printf("erro ao ler consolidado: %v", err)
			return nil
		}
		yms = append(yms, ym)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		log.Printf("erro ao listar consolidados: %v", err)
		return nil
	}

	out := make([]FinMonth, 0, len(yms))
	for _, ym := range yms {
		m, ok, err := loadFinMonth(s.db, ym)
		if err != nil {
			log.Printf("erro ao carregar consolidado %s: %v", ym, err)
			return out
		}
		if ok {
			out = append(out, m)
		}
	}
	return out
}

func (s *Store) FinMonth(ym string) (FinMonth, bool) {
	m, ok, err := loadFinMonth(s.db, ym)
	if err != nil {
		log.Printf("erro ao carregar consolidado %s: %v", ym, err)
		return FinMonth{}, false
	}
	return m, ok
}

func insertFinMonth(tx *sql.Tx, m FinMonth) error {
	if _, err := tx.Exec(`INSERT OR REPLACE INTO fin_months(ym, updated_at) VALUES(?, ?)`, m.YM, m.UpdatedAt); err != nil {
		return err
	}
	for _, r := range m.Rows {
		if _, err := tx.Exec(`INSERT OR REPLACE INTO fin_rows(id, ym, date, label, kind, value, provisional)
			VALUES(?, ?, ?, ?, ?, ?, ?)`, r.ID, m.YM, r.Date, r.Label, r.Kind, r.Value, boolInt(r.Provisional)); err != nil {
			return err
		}
	}
	for _, t := range m.Totals {
		if _, err := tx.Exec(`INSERT OR REPLACE INTO fin_totals(id, ym, label) VALUES(?, ?, ?)`, t.ID, m.YM, t.Label); err != nil {
			return err
		}
		for i, rid := range t.RowIDs {
			if _, err := tx.Exec(`INSERT OR REPLACE INTO fin_total_rows(total_id, row_id, pos) VALUES(?, ?, ?)`, t.ID, rid, i); err != nil {
				return err
			}
		}
	}
	return nil
}

func clearFinMonth(tx *sql.Tx, ym string) error {
	if _, err := tx.Exec(`DELETE FROM fin_total_rows WHERE total_id IN (SELECT id FROM fin_totals WHERE ym = ?)`, ym); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM fin_totals WHERE ym = ?`, ym); err != nil {
		return err
	}
	_, err := tx.Exec(`DELETE FROM fin_rows WHERE ym = ?`, ym)
	return err
}

func (s *Store) CreateFinMonth(m FinMonth) (FinMonth, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return FinMonth{}, err
	}
	defer tx.Rollback()

	var n int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM fin_months WHERE ym = ?`, m.YM).Scan(&n); err != nil {
		return FinMonth{}, err
	}
	if n > 0 {
		return FinMonth{}, errors.New("já existe um consolidado para esse mês")
	}
	m = cloneFinMonth(m)
	if err := insertFinMonth(tx, m); err != nil {
		return FinMonth{}, err
	}
	if err := tx.Commit(); err != nil {
		return FinMonth{}, err
	}
	return cloneFinMonth(m), nil
}

func (s *Store) SaveFinMonth(m FinMonth) (FinMonth, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return FinMonth{}, err
	}
	defer tx.Rollback()

	var n int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM fin_months WHERE ym = ?`, m.YM).Scan(&n); err != nil {
		return FinMonth{}, err
	}
	if n > 0 {
		if err := clearFinMonth(tx, m.YM); err != nil {
			return FinMonth{}, err
		}
	}
	m = cloneFinMonth(m)
	if err := insertFinMonth(tx, m); err != nil {
		return FinMonth{}, err
	}
	if err := tx.Commit(); err != nil {
		return FinMonth{}, err
	}
	return cloneFinMonth(m), nil
}

// FinChanges é um conjunto de alterações incrementais em um consolidado.
// Cada operação afeta apenas os itens citados; nada mais do mês é apagado.
type FinChanges struct {
	Rows         []FinRow   `json:"rows"`
	DeleteRows   []string   `json:"deleteRows"`
	Totals       []FinTotal `json:"totals"`
	DeleteTotals []string   `json:"deleteTotals"`
}

func finMonthRowIDs(q queryer, ym string) (map[string]bool, error) {
	rows, err := q.Query(`SELECT id FROM fin_rows WHERE ym = ?`, ym)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]bool{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out[id] = true
	}
	return out, rows.Err()
}

// ApplyFinChanges aplica somente as alterações enviadas pelo cliente. Duas
// pessoas podem editar o mesmo mês ao mesmo tempo sem que uma apague o que a
// outra criou: cada linha/soma é gravada pelo seu próprio id.
func (s *Store) ApplyFinChanges(ym string, ch FinChanges) (FinMonth, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return FinMonth{}, err
	}
	defer tx.Rollback()

	now := time.Now().Format(time.RFC3339Nano)
	if _, err := tx.Exec(`INSERT INTO fin_months(ym, updated_at) VALUES(?, ?)
		ON CONFLICT(ym) DO UPDATE SET updated_at = excluded.updated_at`, ym, now); err != nil {
		return FinMonth{}, err
	}

	for _, id := range ch.DeleteRows {
		if _, err := tx.Exec(`DELETE FROM fin_rows WHERE id = ? AND ym = ?`, id, ym); err != nil {
			return FinMonth{}, err
		}
		if _, err := tx.Exec(`DELETE FROM fin_total_rows WHERE row_id = ? AND total_id IN
			(SELECT id FROM fin_totals WHERE ym = ?)`, id, ym); err != nil {
			return FinMonth{}, err
		}
	}

	for _, r := range ch.Rows {
		// O WHERE impede que um id colidido em outro mês seja movido para cá.
		if _, err := tx.Exec(`INSERT INTO fin_rows(id, ym, date, label, kind, value, provisional)
			VALUES(?, ?, ?, ?, ?, ?, ?)
			ON CONFLICT(id) DO UPDATE SET date = excluded.date, label = excluded.label,
				kind = excluded.kind, value = excluded.value, provisional = excluded.provisional
			WHERE fin_rows.ym = excluded.ym`,
			r.ID, ym, r.Date, r.Label, r.Kind, r.Value, boolInt(r.Provisional)); err != nil {
			return FinMonth{}, err
		}
	}

	for _, id := range ch.DeleteTotals {
		if _, err := tx.Exec(`DELETE FROM fin_totals WHERE id = ? AND ym = ?`, id, ym); err != nil {
			return FinMonth{}, err
		}
	}

	validRows, err := finMonthRowIDs(tx, ym)
	if err != nil {
		return FinMonth{}, err
	}
	for _, t := range ch.Totals {
		var owner string
		err := tx.QueryRow(`SELECT ym FROM fin_totals WHERE id = ?`, t.ID).Scan(&owner)
		switch {
		case errors.Is(err, sql.ErrNoRows):
			if _, err := tx.Exec(`INSERT INTO fin_totals(id, ym, label) VALUES(?, ?, ?)`, t.ID, ym, t.Label); err != nil {
				return FinMonth{}, err
			}
		case err != nil:
			return FinMonth{}, err
		case owner != ym:
			// id de outro mês: ignora em vez de mexer nos dados dele.
			continue
		default:
			if _, err := tx.Exec(`UPDATE fin_totals SET label = ? WHERE id = ?`, t.Label, t.ID); err != nil {
				return FinMonth{}, err
			}
		}
		if _, err := tx.Exec(`DELETE FROM fin_total_rows WHERE total_id = ?`, t.ID); err != nil {
			return FinMonth{}, err
		}
		for i, rid := range t.RowIDs {
			if !validRows[rid] {
				continue
			}
			if _, err := tx.Exec(`INSERT OR REPLACE INTO fin_total_rows(total_id, row_id, pos)
				VALUES(?, ?, ?)`, t.ID, rid, i); err != nil {
				return FinMonth{}, err
			}
		}
	}

	m, ok, err := loadFinMonth(tx, ym)
	if err != nil {
		return FinMonth{}, err
	}
	if !ok {
		return FinMonth{}, errors.New("consolidado não encontrado")
	}
	if err := tx.Commit(); err != nil {
		return FinMonth{}, err
	}
	return m, nil
}

func (s *Store) DeleteFinMonth(ym string) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	if err := clearFinMonth(tx, ym); err != nil {
		return err
	}
	res, err := tx.Exec(`DELETE FROM fin_months WHERE ym = ?`, ym)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err == nil && n == 0 {
		return errors.New("consolidado não encontrado")
	}
	return tx.Commit()
}
