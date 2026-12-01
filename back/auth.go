package back

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const (
	sessionCookie = "agenda_sid"
	sessionTTL    = 30 * 24 * time.Hour
	pbkdf2Iter    = 120000
)

// Auth cuida de senhas (PBKDF2-HMAC-SHA256) e de cookies de sessão assinados.
type Auth struct {
	secret []byte
}

func NewAuth(dir string) (*Auth, error) {
	p := filepath.Join(dir, "secret")
	if b, err := os.ReadFile(p); err == nil && len(b) >= 32 {
		return &Auth{secret: b}, nil
	} else if err != nil && !os.IsNotExist(err) {
		return nil, err
	}
	secret := make([]byte, 32)
	if _, err := rand.Read(secret); err != nil {
		return nil, err
	}
	if err := os.WriteFile(p, secret, 0o600); err != nil {
		return nil, err
	}
	return &Auth{secret: secret}, nil
}

func pbkdf2SHA256(password, salt []byte, iter, keyLen int) []byte {
	hLen := sha256.Size
	blocks := (keyLen + hLen - 1) / hLen
	dk := make([]byte, 0, blocks*hLen)

	for block := 1; block <= blocks; block++ {
		mac := hmac.New(sha256.New, password)
		mac.Write(salt)
		mac.Write([]byte{byte(block >> 24), byte(block >> 16), byte(block >> 8), byte(block)})
		u := mac.Sum(nil)

		t := make([]byte, len(u))
		copy(t, u)
		for i := 1; i < iter; i++ {
			mac.Reset()
			mac.Write(u)
			u = mac.Sum(nil)
			for j := range t {
				t[j] ^= u[j]
			}
		}
		dk = append(dk, t...)
	}
	return dk[:keyLen]
}

func hashPassword(password string) (saltHex, hashHex string) {
	salt := make([]byte, 16)
	if _, err := rand.Read(salt); err != nil {
		panic(err)
	}
	key := pbkdf2SHA256([]byte(password), salt, pbkdf2Iter, 32)
	return hex.EncodeToString(salt), hex.EncodeToString(key)
}

func verifyPassword(password, saltHex, hashHex string) bool {
	salt, err := hex.DecodeString(saltHex)
	if err != nil {
		return false
	}
	want, err := hex.DecodeString(hashHex)
	if err != nil || len(want) == 0 {
		return false
	}
	got := pbkdf2SHA256([]byte(password), salt, pbkdf2Iter, len(want))
	return subtle.ConstantTimeCompare(got, want) == 1
}

func (a *Auth) sign(payload string) []byte {
	mac := hmac.New(sha256.New, a.secret)
	mac.Write([]byte(payload))
	return mac.Sum(nil)
}

func (a *Auth) issue(w http.ResponseWriter, r *http.Request, userID string) {
	exp := time.Now().Add(sessionTTL).Unix()
	payload := userID + "|" + strconv.FormatInt(exp, 10)
	value := base64.RawURLEncoding.EncodeToString([]byte(payload)) + "." +
		base64.RawURLEncoding.EncodeToString(a.sign(payload))

	// Secure=true quando vier via HTTPS (Cloudflare envia X-Forwarded-Proto)
	secure := r != nil && r.Header.Get("X-Forwarded-Proto") == "https"

	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookie,
		Value:    value,
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		Secure:   secure,
		MaxAge:   int(sessionTTL.Seconds()),
	})
}

func (a *Auth) clear(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookie,
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   -1,
	})
}

func (a *Auth) userID(r *http.Request) (string, bool) {
	c, err := r.Cookie(sessionCookie)
	if err != nil {
		return "", false
	}
	parts := strings.Split(c.Value, ".")
	if len(parts) != 2 {
		return "", false
	}
	rawPayload, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return "", false
	}
	sig, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return "", false
	}
	if !hmac.Equal(sig, a.sign(string(rawPayload))) {
		return "", false
	}
	sp := strings.SplitN(string(rawPayload), "|", 2)
	if len(sp) != 2 {
		return "", false
	}
	exp, err := strconv.ParseInt(sp[1], 10, 64)
	if err != nil || time.Now().Unix() > exp {
		return "", false
	}
	return sp[0], true
}
