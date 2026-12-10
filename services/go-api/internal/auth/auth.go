package auth

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const SessionCookieName = "ccwa_session"

type AuthenticatedUser struct {
	ID                   string
	Name                 string
	Email                string
	WhatsAppNumber       string
	Role                 string
	Status               string
	Department           string
	AssignmentsEnabled   bool
	ChatFilterEnabled    bool
	OnboardingStepsCount int
}

type SessionStore interface {
	GetSessionUserByToken(ctx context.Context, token string) (*AuthenticatedUser, error)
}

type PGSessionStore struct {
	pool *pgxpool.Pool
}

func NewPGSessionStore(pool *pgxpool.Pool) *PGSessionStore {
	return &PGSessionStore{pool: pool}
}

func ExtractSessionToken(r *http.Request, allowQueryParam bool) string {
	if cookie, err := r.Cookie(SessionCookieName); err == nil {
		if tok := strings.TrimSpace(cookie.Value); tok != "" {
			return tok
		}
	}
	authHdr := strings.TrimSpace(r.Header.Get("Authorization"))
	if len(authHdr) > 7 && strings.EqualFold(authHdr[:7], "bearer ") {
		if tok := strings.TrimSpace(authHdr[7:]); tok != "" {
			return tok
		}
	}
	if allowQueryParam {
		if tok := strings.TrimSpace(r.URL.Query().Get("token")); tok != "" {
			return tok
		}
	}
	return ""
}

func (s *PGSessionStore) GetSessionUserByToken(ctx context.Context, token string) (*AuthenticatedUser, error) {
	if s == nil || s.pool == nil || strings.TrimSpace(token) == "" {
		return nil, nil
	}
	nowISO := time.Now().UTC().Format(time.RFC3339Nano)
	row := s.pool.QueryRow(ctx, `
		SELECT u.id, u.name, u.email, u.whatsapp_number, u.role, u.status,
		       COALESCE(u.department, 'Sales & Support'),
		       COALESCE(u.assignments_enabled, 1),
		       u.chat_filter_enabled,
		       COALESCE(u.onboarding_progress_json, '[]')
		FROM core_auth.sessions s
		JOIN core_auth.users u ON u.id = s.user_id
		WHERE s.token = $1 AND s.expires_at > $2
		LIMIT 1
	`, token, nowISO)

	var (
		id, name, email, waNum, role, status, dept, onboardingJSON string
		assignmentsEnabled                                         int64
		chatFilterRaw                                              *int64
	)
	err := row.Scan(&id, &name, &email, &waNum, &role, &status, &dept, &assignmentsEnabled, &chatFilterRaw, &onboardingJSON)
	if err != nil {
		if err == pgx.ErrNoRows {
			return nil, nil
		}
		return nil, err
	}

	if status == "REJECTED" || status == "SUSPENDED" || status == "UNVERIFIED_EMAIL" {
		_, _ = s.pool.Exec(ctx, `DELETE FROM core_auth.sessions WHERE user_id = $1`, id)
		return nil, nil
	}

	var steps []string
	_ = json.Unmarshal([]byte(onboardingJSON), &steps)

	chatFilter := role == "DEV" || role == "SUPERADMIN"
	if !chatFilter {
		if chatFilterRaw != nil {
			chatFilter = *chatFilterRaw != 0
		} else {
			chatFilter = role == "ADMIN"
		}
	}

	return &AuthenticatedUser{
		ID:                   id,
		Name:                 name,
		Email:                email,
		WhatsAppNumber:       waNum,
		Role:                 role,
		Status:               status,
		Department:           dept,
		AssignmentsEnabled:   assignmentsEnabled != 0,
		ChatFilterEnabled:    chatFilter,
		OnboardingStepsCount: len(steps),
	}, nil
}

// HasPermission mirrors @cc/rbac hasPermission for Tier 1 routes.
func HasPermission(role string, perm string, status string) bool {
	if status != "ACTIVE" {
		return false
	}
	upperRole := strings.ToUpper(strings.TrimSpace(role))
	switch perm {
	case "inbox:view":
		return upperRole == "STAFF" || upperRole == "ADMIN" || upperRole == "MANAGER" || upperRole == "SUPERADMIN" || upperRole == "DEV"
	case "inbox:reply":
		return upperRole == "STAFF" || upperRole == "ADMIN" || upperRole == "MANAGER" || upperRole == "SUPERADMIN" || upperRole == "DEV"
	default:
		return false
	}
}
