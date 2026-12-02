package back

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// ---------- rate limiter simples (in-memory) ----------

type rateLimiter struct {
	mu          sync.Mutex
	buckets     map[string]*tokenBucket
	rate        int           // requisições permitidas por janela
	window      time.Duration // janela de tempo
	lastCleanup time.Time
}

type tokenBucket struct {
	tokens     int
	lastRefill time.Time
}

func newRateLimiter(rate int, window time.Duration) *rateLimiter {
	return &rateLimiter{
		buckets: make(map[string]*tokenBucket),
		rate:    rate,
		window:  window,
	}
}

func (rl *rateLimiter) allow(key string) bool {
	rl.mu.Lock()
	defer rl.mu.Unlock()

	now := time.Now()
	// Limpeza preguiçosa: sem isso, cada IP que tentou login fica no mapa
	// para sempre em processos de longa duração.
	if rl.lastCleanup.IsZero() || now.Sub(rl.lastCleanup) >= rl.window {
		rl.cleanupLocked(now)
	}

	b, ok := rl.buckets[key]
	if !ok {
		b = &tokenBucket{tokens: rl.rate, lastRefill: now}
		rl.buckets[key] = b
	}

	// refill
	elapsed := now.Sub(b.lastRefill)
	if elapsed >= rl.window {
		b.tokens = rl.rate
		b.lastRefill = now
	} else {
		// refill proporcional
		refill := int(float64(rl.rate) * elapsed.Seconds() / rl.window.Seconds())
		if refill > 0 {
			b.tokens = min(b.tokens+refill, rl.rate)
			b.lastRefill = now
		}
	}

	if b.tokens > 0 {
		b.tokens--
		return true
	}
	return false
}

// cleanupLocked remove buckets ociosos. Deve ser chamado com rl.mu travado.
func (rl *rateLimiter) cleanupLocked(now time.Time) {
	for k, b := range rl.buckets {
		if now.Sub(b.lastRefill) > rl.window*2 {
			delete(rl.buckets, k)
		}
	}
	rl.lastCleanup = now
}

type App struct {
	store        *Store
	auth         *Auth
	loginLimiter *rateLimiter
	// trustProxy só deve ser ligado quando o app está atrás de um proxy
	// confiável (Cloudflare, nginx, Caddy). Caso contrário, qualquer cliente
	// poderia forjar CF-Connecting-IP/X-Forwarded-For e burlar o rate limit.
	trustProxy bool
}

type userDTO struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Username string `json:"username,omitempty"`
	Color    int    `json:"color"`
}

type meResponse struct {
	User  userDTO   `json:"user"`
	Users []userDTO `json:"users"`
}

func (a *App) routes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/status", a.handleStatus)
	mux.HandleFunc("POST /api/setup", a.handleSetup)
	mux.HandleFunc("POST /api/login", a.handleLogin)
	mux.HandleFunc("POST /api/logout", a.handleLogout)
	mux.HandleFunc("GET /api/me", a.handleMe)
	mux.HandleFunc("POST /api/account", a.handleAccount)
	mux.HandleFunc("GET /api/day", a.handleDay)
	mux.HandleFunc("GET /api/month", a.handleMonth)
	mux.HandleFunc("POST /api/day/copy", a.handleCopyDay)
	mux.HandleFunc("POST /api/events", a.handleCreateEvent)
	mux.HandleFunc("PUT /api/events/{id}", a.handleUpdateEvent)
	mux.HandleFunc("DELETE /api/events/{id}", a.handleDeleteEvent)
	mux.HandleFunc("GET /api/fin", a.handleFinList)
	mux.HandleFunc("GET /api/fin/{ym}", a.handleFinGet)
	mux.HandleFunc("POST /api/fin", a.handleFinCreate)
	mux.HandleFunc("PUT /api/fin/{ym}", a.handleFinSave)
	mux.HandleFunc("POST /api/fin/{ym}/sync", a.handleFinSync)
	mux.HandleFunc("POST /api/fin/{ym}/copy", a.handleFinCopy)
	mux.HandleFunc("DELETE /api/fin/{ym}", a.handleFinDelete)
}

// ---------- helpers ----------

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]string{"error": msg})
}

func (a *App) me(w http.ResponseWriter, r *http.Request) (User, bool) {
	id, ok := a.auth.userID(r)
	if !ok {
		writeErr(w, http.StatusUnauthorized, "Faça login para continuar.")
		return User{}, false
	}
	u, ok := a.store.UserByID(id)
	if !ok {
		writeErr(w, http.StatusUnauthorized, "Sessão inválida.")
		return User{}, false
	}
	return u, true
}

func (a *App) writeMe(w http.ResponseWriter, code int, u User) {
	writeJSON(w, code, meResponse{
		User:  userDTO{ID: u.ID, Name: u.Name, Username: u.Username, Color: u.Color},
		Users: dtoUsers(a.store.Users()),
	})
}

// dtoUsers converte usuários do banco para o formato exposto pela API.
func dtoUsers(users []User) []userDTO {
	dtos := make([]userDTO, 0, len(users))
	for _, x := range users {
		dtos = append(dtos, userDTO{ID: x.ID, Name: x.Name, Username: x.Username, Color: x.Color})
	}
	return dtos
}

var (
	dateRe     = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	timeRe     = regexp.MustCompile(`^([01]\d|2[0-3]):[0-5]\d$`)
	usernameRe = regexp.MustCompile(`^[a-z0-9._-]{3,24}$`)
)

func validDate(s string) bool {
	if !dateRe.MatchString(s) {
		return false
	}
	_, err := time.Parse("2006-01-02", s)
	return err == nil
}

func weekdayPT(date string) string {
	d, err := time.Parse("2006-01-02", date)
	if err != nil {
		return ""
	}
	return []string{"domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"}[int(d.Weekday())]
}

func canEdit(me User, ev Event) bool {
	return ev.Category == "casal" || ev.UserID == me.ID
}

// maxBodyBytes limita o corpo das requisições. Um mês inteiro de lançamentos
// (usado por "copiar mês") pode passar de 64 KiB, então o limite é maior que o
// necessário para eventos, mas ainda evita payloads abusivos.
const maxBodyBytes = 1 << 20 // 1 MiB

func decodeBody(r *http.Request, v any) error {
	body, err := io.ReadAll(io.LimitReader(r.Body, maxBodyBytes+1))
	if err != nil {
		return errors.New("não foi possível ler os dados")
	}
	if len(body) > maxBodyBytes {
		return errors.New("dados muito grandes")
	}
	if err := json.Unmarshal(body, v); err != nil {
		return errors.New("dados inválidos")
	}
	return nil
}

func decodeEvent(r *http.Request) (Event, error) {
	var in Event
	if err := decodeBody(r, &in); err != nil {
		return in, err
	}
	in.Name = strings.TrimSpace(in.Name)
	if in.Name == "" {
		return in, errors.New("informe o nome do evento")
	}
	if utf8.RuneCountInString(in.Name) > 80 {
		return in, errors.New("o nome pode ter no máximo 80 caracteres")
	}
	if !validDate(in.Date) {
		return in, errors.New("data inválida")
	}
	if !timeRe.MatchString(in.Start) || !timeRe.MatchString(in.End) {
		return in, errors.New("horário inválido")
	}
	if in.End <= in.Start {
		return in, errors.New("o fim deve ser depois do início")
	}
	if in.Category != "individual" && in.Category != "casal" {
		return in, errors.New("categoria inválida")
	}
	return in, nil
}

// ---------- autenticação ----------

func (a *App) handleStatus(w http.ResponseWriter, r *http.Request) {
	users := a.store.Users()
	names := make([]string, 0, len(users))
	for _, u := range users {
		names = append(names, u.Name)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"setupRequired": a.store.SetupRequired(),
		"names":         names,
	})
}

func (a *App) handleSetup(w http.ResponseWriter, r *http.Request) {
	if !a.store.SetupRequired() {
		writeErr(w, http.StatusConflict, "A agenda já foi configurada.")
		return
	}
	var in struct {
		Users []struct {
			Name     string `json:"name"`
			Username string `json:"username"`
			Password string `json:"password"`
		} `json:"users"`
	}
	if err := decodeBody(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if len(in.Users) != 2 {
		writeErr(w, http.StatusBadRequest, "informe as duas pessoas da casa")
		return
	}

	seen := map[string]bool{}
	users := make([]User, 0, 2)
	for i, u := range in.Users {
		name := strings.TrimSpace(u.Name)
		username := strings.ToLower(strings.TrimSpace(u.Username))
		switch {
		case name == "":
			writeErr(w, http.StatusBadRequest, "informe o nome das duas pessoas")
			return
		case utf8.RuneCountInString(name) > 40:
			writeErr(w, http.StatusBadRequest, "o nome pode ter no máximo 40 caracteres")
			return
		case !usernameRe.MatchString(username):
			writeErr(w, http.StatusBadRequest, "usuário deve ter de 3 a 24 caracteres (letras, números, . _ -)")
			return
		case seen[username]:
			writeErr(w, http.StatusBadRequest, "os usuários precisam ser diferentes")
			return
		case len(u.Password) < 6:
			writeErr(w, http.StatusBadRequest, "a senha precisa ter pelo menos 6 caracteres")
			return
		}
		seen[username] = true
		salt, hash := hashPassword(u.Password)
		users = append(users, User{
			ID:       newID(),
			Name:     name,
			Username: username,
			Salt:     salt,
			Hash:     hash,
			Color:    i,
		})
	}
	if err := a.store.CreateUsers(users); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	a.auth.issue(w, r, users[0].ID)
	a.writeMe(w, http.StatusCreated, users[0])
}

func (a *App) handleLogin(w http.ResponseWriter, r *http.Request) {
	// Rate limit: 5 tentativas por minuto por IP
	ip := getClientIP(r, a.trustProxy)
	if a.loginLimiter != nil && !a.loginLimiter.allow("login:"+ip) {
		writeErr(w, http.StatusTooManyRequests, "muitas tentativas de login, aguarde um minuto")
		return
	}

	var in struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := decodeBody(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	username := strings.ToLower(strings.TrimSpace(in.Username))
	u, ok := a.store.UserByUsername(username)
	if !ok || !verifyPassword(in.Password, u.Salt, u.Hash) {
		time.Sleep(300 * time.Millisecond)
		writeErr(w, http.StatusUnauthorized, "usuário ou senha incorretos")
		return
	}
	a.auth.issue(w, r, u.ID)
	a.writeMe(w, http.StatusOK, u)
}

// getClientIP extrai o IP do cliente. Headers de proxy só são considerados
// quando trustProxy está ligado; sem isso, um cliente qualquer poderia escolher
// o próprio IP e escapar do limite de tentativas de login.
func getClientIP(r *http.Request, trustProxy bool) string {
	if trustProxy {
		// Cloudflare envia o IP real neste header.
		if ip := parseHeaderIP(r.Header.Get("CF-Connecting-IP")); ip != "" {
			return ip
		}
		// X-Forwarded-For: procuramos da direita para a esquerda. O último item
		// foi adicionado pelo proxy mais próximo e não pode ser forjado pelo
		// cliente; o primeiro item pode ter vindo de um header falso.
		if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
			parts := strings.Split(xff, ",")
			for i := len(parts) - 1; i >= 0; i-- {
				if ip := parseHeaderIP(parts[i]); ip != "" {
					return ip
				}
			}
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

// parseHeaderIP normaliza um IP recebido por header. Valores inválidos viram
// string vazia para não poluir o mapa do rate limiter.
func parseHeaderIP(s string) string {
	ip := net.ParseIP(strings.TrimSpace(s))
	if ip == nil {
		return ""
	}
	return ip.String()
}

func (a *App) handleLogout(w http.ResponseWriter, r *http.Request) {
	a.auth.clear(w)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (a *App) handleMe(w http.ResponseWriter, r *http.Request) {
	me, ok := a.me(w, r)
	if !ok {
		return
	}
	a.writeMe(w, http.StatusOK, me)
}

func (a *App) handleAccount(w http.ResponseWriter, r *http.Request) {
	me, ok := a.me(w, r)
	if !ok {
		return
	}
	var in struct {
		Name     string `json:"name"`
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := decodeBody(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	name := strings.TrimSpace(in.Name)
	username := strings.ToLower(strings.TrimSpace(in.Username))
	switch {
	case name == "":
		writeErr(w, http.StatusBadRequest, "informe seu nome")
		return
	case utf8.RuneCountInString(name) > 40:
		writeErr(w, http.StatusBadRequest, "o nome pode ter no máximo 40 caracteres")
		return
	case !usernameRe.MatchString(username):
		writeErr(w, http.StatusBadRequest, "usuário deve ter de 3 a 24 caracteres (letras, números, . _ -)")
		return
	}
	for _, u := range a.store.Users() {
		if u.ID != me.ID && u.Username == username {
			writeErr(w, http.StatusConflict, "esse usuário já está em uso")
			return
		}
	}
	var salt, hash string
	if in.Password != "" {
		if len(in.Password) < 6 {
			writeErr(w, http.StatusBadRequest, "a senha precisa ter pelo menos 6 caracteres")
			return
		}
		salt, hash = hashPassword(in.Password)
	}
	updated, err := a.store.UpdateUser(me.ID, name, username, salt, hash)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	a.writeMe(w, http.StatusOK, updated)
}

// ---------- dias ----------

type dayResponse struct {
	Date       string    `json:"date"`
	Weekday    string    `json:"weekday"`
	Events     []Event   `json:"events"`
	Users      []userDTO `json:"users"`
	CopiedFrom string    `json:"copiedFrom,omitempty"`
}

func (a *App) handleDay(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.me(w, r); !ok {
		return
	}
	date := r.URL.Query().Get("date")
	if !validDate(date) {
		date = time.Now().Format("2006-01-02")
	}
	copiedFrom, err := a.store.EnsureDay(date)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "não foi possível carregar o dia")
		return
	}
	events := a.store.EventsOn(date)
	if events == nil {
		events = []Event{}
	}
	writeJSON(w, http.StatusOK, dayResponse{
		Date:       date,
		Weekday:    weekdayPT(date),
		Events:     events,
		Users:      dtoUsers(a.store.Users()),
		CopiedFrom: copiedFrom,
	})
}

func (a *App) handleMonth(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.me(w, r); !ok {
		return
	}
	ym := r.URL.Query().Get("ym")
	if !ymRe.MatchString(ym) {
		writeErr(w, http.StatusBadRequest, "mês inválido")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"counts": a.store.MonthCounts(ym)})
}

func (a *App) handleCopyDay(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.me(w, r); !ok {
		return
	}
	var in struct {
		Date string `json:"date"`
	}
	if err := decodeBody(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if !validDate(in.Date) {
		writeErr(w, http.StatusBadRequest, "data inválida")
		return
	}
	src, n := a.store.CopyFromPrevious(in.Date, 8)
	if n == 0 {
		writeErr(w, http.StatusNotFound, "nenhuma rotina encontrada nas últimas semanas")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"copiedFrom": src, "count": n})
}

// ---------- eventos ----------

func (a *App) handleCreateEvent(w http.ResponseWriter, r *http.Request) {
	me, ok := a.me(w, r)
	if !ok {
		return
	}
	in, err := decodeEvent(r)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	ev, err := a.store.AddEvent(Event{
		Date:     in.Date,
		Name:     in.Name,
		Start:    in.Start,
		End:      in.End,
		Category: in.Category,
		UserID:   me.ID,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "não foi possível salvar o evento")
		return
	}
	writeJSON(w, http.StatusCreated, ev)
}

func (a *App) handleUpdateEvent(w http.ResponseWriter, r *http.Request) {
	me, ok := a.me(w, r)
	if !ok {
		return
	}
	id := r.PathValue("id")
	existing, found := a.store.EventByID(id)
	if !found {
		writeErr(w, http.StatusNotFound, "evento não encontrado")
		return
	}
	if !canEdit(me, existing) {
		writeErr(w, http.StatusForbidden, "você só pode alterar seus eventos e os do casal")
		return
	}
	in, err := decodeEvent(r)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	owner := existing.UserID
	if in.Category == "individual" {
		owner = me.ID
	}
	ev, err := a.store.UpdateEvent(id, Event{
		Date:     in.Date,
		Name:     in.Name,
		Start:    in.Start,
		End:      in.End,
		Category: in.Category,
		UserID:   owner,
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "não foi possível salvar o evento")
		return
	}
	writeJSON(w, http.StatusOK, ev)
}

func (a *App) handleDeleteEvent(w http.ResponseWriter, r *http.Request) {
	me, ok := a.me(w, r)
	if !ok {
		return
	}
	id := r.PathValue("id")
	ev, found := a.store.EventByID(id)
	if !found {
		writeErr(w, http.StatusNotFound, "evento não encontrado")
		return
	}
	if !canEdit(me, ev) {
		writeErr(w, http.StatusForbidden, "você só pode excluir seus eventos e os do casal")
		return
	}
	if err := a.store.DeleteEvent(id); err != nil {
		writeErr(w, http.StatusInternalServerError, "não foi possível excluir o evento")
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

// ---------- consolidados financeiros ----------

var ymRe = regexp.MustCompile(`^\d{4}-\d{2}$`)

// finMonthRange devolve o primeiro e o último dia do mês YYYY-MM.
func finMonthRange(ym string) (string, string) {
	first := ym + "-01"
	t, err := time.Parse("2006-01", ym)
	if err != nil {
		return first, first
	}
	last := time.Date(t.Year(), t.Month()+1, 0, 0, 0, 0, 0, time.UTC).Format("2006-01-02")
	return first, last
}

// finDateForMonth garante que a data pertence ao consolidado do mês.
// Datas vazias ou inválidas viram o primeiro dia; datas de outros meses são
// limitadas ao primeiro/último dia (ou, em cópias, mantêm o dia quando possível).
func finDateForMonth(date, ym string, keepDay bool) string {
	first, last := finMonthRange(ym)
	d, err := time.Parse("2006-01-02", date)
	if err != nil {
		return first
	}
	iso := d.Format("2006-01-02")
	if iso[:7] == ym {
		return iso
	}
	if keepDay {
		day := d.Day()
		if lastT, err := time.Parse("2006-01-02", last); err == nil && day > lastT.Day() {
			day = lastT.Day()
		}
		return fmt.Sprintf("%s-%02d", ym, day)
	}
	if iso < first {
		return first
	}
	return last
}

func (a *App) handleFinList(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.me(w, r); !ok {
		return
	}
	months := a.store.FinMonths()
	if months == nil {
		months = []FinMonth{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"months": months})
}

func (a *App) handleFinGet(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.me(w, r); !ok {
		return
	}
	ym := r.PathValue("ym")
	if !ymRe.MatchString(ym) {
		writeErr(w, http.StatusBadRequest, "mês inválido")
		return
	}
	m, ok := a.store.FinMonth(ym)
	if !ok {
		writeErr(w, http.StatusNotFound, "consolidado não encontrado")
		return
	}
	writeJSON(w, http.StatusOK, m)
}

func (a *App) handleFinCreate(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.me(w, r); !ok {
		return
	}
	var in struct {
		YM       string `json:"ym"`
		CopyFrom string `json:"copyFrom"`
	}
	if err := decodeBody(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	in.YM = strings.TrimSpace(in.YM)
	if !ymRe.MatchString(in.YM) {
		writeErr(w, http.StatusBadRequest, "informe um mês no formato YYYY-MM")
		return
	}

	m := FinMonth{
		YM:        in.YM,
		Rows:      []FinRow{},
		Totals:    []FinTotal{},
		UpdatedAt: time.Now().Format(time.RFC3339Nano),
	}

	if in.CopyFrom != "" {
		if !ymRe.MatchString(in.CopyFrom) {
			writeErr(w, http.StatusBadRequest, "mês de origem inválido")
			return
		}
		src, ok := a.store.FinMonth(in.CopyFrom)
		if !ok {
			writeErr(w, http.StatusNotFound, "mês de origem não encontrado")
			return
		}
		m = copiedFinMonth(src, in.YM)
	}

	created, err := a.store.CreateFinMonth(m)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, created)
}

// copiedFinMonth monta um consolidado com os lançamentos de src, com ids novos
// e datas deslocadas para ym. Não toca no banco: quem chama decide entre criar
// ou substituir.
func copiedFinMonth(src FinMonth, ym string) FinMonth {
	idMap := make(map[string]string, len(src.Rows))
	rows := make([]FinRow, 0, len(src.Rows))
	for _, r := range src.Rows {
		nid := newID()
		idMap[r.ID] = nid
		rows = append(rows, FinRow{
			ID:          nid,
			Date:        finDateForMonth(r.Date, ym, true),
			Label:       r.Label,
			Kind:        r.Kind,
			Value:       r.Value,
			Provisional: r.Provisional,
		})
	}
	totals := make([]FinTotal, 0, len(src.Totals))
	for _, t := range src.Totals {
		rowIDs := make([]string, 0, len(t.RowIDs))
		for _, oldID := range t.RowIDs {
			if nid, ok := idMap[oldID]; ok {
				rowIDs = append(rowIDs, nid)
			}
		}
		totals = append(totals, FinTotal{ID: newID(), Label: t.Label, RowIDs: rowIDs})
	}
	return FinMonth{
		YM:        ym,
		Rows:      rows,
		Totals:    totals,
		UpdatedAt: time.Now().Format(time.RFC3339Nano),
	}
}

// handleFinCopy substitui o mês de destino pelos lançamentos do mês de origem
// em uma única transação. Diferente do PUT do mês inteiro, o cliente não
// precisa baixar, remapear ids e reenviar tudo — o que abria espaço para uma
// gravação concorrente se perder no meio.
func (a *App) handleFinCopy(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.me(w, r); !ok {
		return
	}
	ym := r.PathValue("ym")
	if !ymRe.MatchString(ym) {
		writeErr(w, http.StatusBadRequest, "mês inválido")
		return
	}

	var in struct {
		From string `json:"from"`
	}
	if err := decodeBody(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	from := strings.TrimSpace(in.From)
	if !ymRe.MatchString(from) {
		writeErr(w, http.StatusBadRequest, "mês de origem inválido")
		return
	}
	if from == ym {
		writeErr(w, http.StatusBadRequest, "escolha um mês de origem diferente")
		return
	}

	src, ok := a.store.FinMonth(from)
	if !ok {
		writeErr(w, http.StatusNotFound, "mês de origem não encontrado")
		return
	}

	saved, err := a.store.SaveFinMonth(copiedFinMonth(src, ym))
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, saved)
}

// normalizeFinRow valida e normaliza um lançamento vindo do cliente.
func normalizeFinRow(ym string, fr FinRow) FinRow {
	id := strings.TrimSpace(fr.ID)
	if id == "" {
		id = newID()
	}
	val := fr.Value
	if math.IsNaN(val) || math.IsInf(val, 0) {
		val = 0
	}
	return FinRow{
		ID:          id,
		Date:        finDateForMonth(strings.TrimSpace(fr.Date), ym, false),
		Label:       strings.TrimSpace(fr.Label),
		Kind:        strings.TrimSpace(fr.Kind),
		Value:       val,
		Provisional: fr.Provisional,
	}
}

// normalizeFinTotal valida e normaliza uma soma personalizada.
func normalizeFinTotal(ft FinTotal) FinTotal {
	id := strings.TrimSpace(ft.ID)
	if id == "" {
		id = newID()
	}
	return FinTotal{
		ID:     id,
		Label:  strings.TrimSpace(ft.Label),
		RowIDs: cleanIDs(ft.RowIDs),
	}
}

func (a *App) handleFinSave(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.me(w, r); !ok {
		return
	}
	ym := r.PathValue("ym")
	if !ymRe.MatchString(ym) {
		writeErr(w, http.StatusBadRequest, "mês inválido")
		return
	}

	var in struct {
		Rows   []FinRow   `json:"rows"`
		Totals []FinTotal `json:"totals"`
	}
	if err := decodeBody(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}

	rows := make([]FinRow, 0, len(in.Rows))
	validIDs := map[string]bool{}
	for _, fr := range in.Rows {
		row := normalizeFinRow(ym, fr)
		validIDs[row.ID] = true
		rows = append(rows, row)
	}

	totals := make([]FinTotal, 0, len(in.Totals))
	for _, ft := range in.Totals {
		total := normalizeFinTotal(ft)
		rowIDs := make([]string, 0, len(total.RowIDs))
		for _, rid := range total.RowIDs {
			if validIDs[rid] {
				rowIDs = append(rowIDs, rid)
			}
		}
		total.RowIDs = rowIDs
		totals = append(totals, total)
	}

	m := FinMonth{
		YM:        ym,
		Rows:      rows,
		Totals:    totals,
		UpdatedAt: time.Now().Format(time.RFC3339Nano),
	}

	saved, err := a.store.SaveFinMonth(m)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, saved)
}

// cleanIDs normaliza, remove vazios e repete ids.
func cleanIDs(ids []string) []string {
	out := make([]string, 0, len(ids))
	seen := map[string]bool{}
	for _, id := range ids {
		id = strings.TrimSpace(id)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, id)
	}
	return out
}

// handleFinSync aplica apenas o que mudou no mês. Diferente de handleFinSave,
// não substitui o consolidado inteiro: assim duas pessoas podem editar em
// paralelo sem apagar os lançamentos uma da outra.
func (a *App) handleFinSync(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.me(w, r); !ok {
		return
	}
	ym := r.PathValue("ym")
	if !ymRe.MatchString(ym) {
		writeErr(w, http.StatusBadRequest, "mês inválido")
		return
	}

	var in FinChanges
	if err := decodeBody(r, &in); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}

	rows := make([]FinRow, 0, len(in.Rows))
	for _, fr := range in.Rows {
		rows = append(rows, normalizeFinRow(ym, fr))
	}

	totals := make([]FinTotal, 0, len(in.Totals))
	for _, ft := range in.Totals {
		totals = append(totals, normalizeFinTotal(ft))
	}

	saved, err := a.store.ApplyFinChanges(ym, FinChanges{
		Rows:         rows,
		DeleteRows:   cleanIDs(in.DeleteRows),
		Totals:       totals,
		DeleteTotals: cleanIDs(in.DeleteTotals),
	})
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, saved)
}

func (a *App) handleFinDelete(w http.ResponseWriter, r *http.Request) {
	if _, ok := a.me(w, r); !ok {
		return
	}
	ym := r.PathValue("ym")
	if !ymRe.MatchString(ym) {
		writeErr(w, http.StatusBadRequest, "mês inválido")
		return
	}
	if err := a.store.DeleteFinMonth(ym); err != nil {
		writeErr(w, http.StatusNotFound, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}
