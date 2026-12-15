package auth

import (
	"context"
	"encoding/json"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	SessionCookieName     = "ccwa_session"
	SessionTTL            = 30 * 24 * time.Hour
	SessionRenewThreshold = 25 * 24 * time.Hour
	isoMillisLayout       = "2006-01-02T15:04:05.000Z"
)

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

type FullUser struct {
	ID                    string   `json:"id"`
	Name                  string   `json:"name"`
	Email                 string   `json:"email"`
	WhatsAppNumber        string   `json:"whatsappNumber"`
	Role                  string   `json:"role"`
	Status                string   `json:"status"`
	Department            string   `json:"department"`
	EmailVerifiedAt       *string  `json:"emailVerifiedAt"`
	OnboardingCompletedAt *string  `json:"onboardingCompletedAt"`
	OnboardingSteps       []string `json:"onboardingSteps"`
	ApprovedByName        *string  `json:"approvedByName"`
	ApprovedAt            *string  `json:"approvedAt"`
	RejectionReason       *string  `json:"rejectionReason"`
	AssignmentsEnabled    bool     `json:"assignmentsEnabled"`
	ChatFilterEnabled     bool     `json:"chatFilterEnabled"`
	CreatedAt             string   `json:"createdAt"`
}

type SessionStore interface {
	GetSessionUserByToken(ctx context.Context, token string) (*AuthenticatedUser, error)
	GetFullUserByID(ctx context.Context, userID string) (*FullUser, error)
	ListAllStaffAccounts(ctx context.Context) ([]FullUser, error)
}

// SessionExpiryStore is an optional extension implemented by PGSessionStore
// to support sliding session extension while staff are actively working.
type SessionExpiryStore interface {
	GetSessionUserWithExpiryByToken(ctx context.Context, token string) (*AuthenticatedUser, string, error)
	ExtendSessionExpiry(ctx context.Context, token string, newExpiresISO string) error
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

func resolveChatFilterFlag(role string, raw *int64) bool {
	if role == "DEV" || role == "SUPERADMIN" {
		return true
	}
	if raw != nil {
		return *raw != 0
	}
	return role == "ADMIN"
}

func (s *PGSessionStore) GetSessionUserWithExpiryByToken(ctx context.Context, token string) (*AuthenticatedUser, string, error) {
	if s == nil || s.pool == nil || strings.TrimSpace(token) == "" {
		return nil, "", nil
	}
	nowISO := time.Now().UTC().Format(isoMillisLayout)
	row := s.pool.QueryRow(ctx, `
		SELECT u.id, COALESCE(u.name, ''), COALESCE(u.email, ''),
		       COALESCE(u.whatsapp_number, ''),
		       COALESCE(u.role, 'STAFF'), COALESCE(u.status, 'PENDING_APPROVAL'),
		       COALESCE(u.department, 'Sales & Support'),
		       COALESCE(u.assignments_enabled, 1),
		       u.chat_filter_enabled,
		       COALESCE(u.onboarding_progress_json, '[]'),
		       COALESCE(s.expires_at, '')
		FROM core_auth.sessions s
		JOIN core_auth.users u ON u.id = s.user_id
		WHERE s.token = $1 AND s.expires_at > $2
		LIMIT 1
	`, token, nowISO)

	var (
		id, name, email, waNum, role, status, dept, onboardingJSON, sessionExpiresAt string
		assignmentsEnabled                                                           int64
		chatFilterRaw                                                                *int64
	)
	err := row.Scan(&id, &name, &email, &waNum, &role, &status, &dept, &assignmentsEnabled, &chatFilterRaw, &onboardingJSON, &sessionExpiresAt)
	if err != nil {
		if err == pgx.ErrNoRows {
			return nil, "", nil
		}
		return nil, "", err
	}

	if status == "REJECTED" || status == "SUSPENDED" || status == "UNVERIFIED_EMAIL" {
		_, _ = s.pool.Exec(ctx, `DELETE FROM core_auth.sessions WHERE user_id = $1`, id)
		return nil, "", nil
	}

	var steps []string
	_ = json.Unmarshal([]byte(onboardingJSON), &steps)

	return &AuthenticatedUser{
		ID:                   id,
		Name:                 name,
		Email:                email,
		WhatsAppNumber:       waNum,
		Role:                 role,
		Status:               status,
		Department:           dept,
		AssignmentsEnabled:   assignmentsEnabled != 0,
		ChatFilterEnabled:    resolveChatFilterFlag(role, chatFilterRaw),
		OnboardingStepsCount: len(steps),
	}, sessionExpiresAt, nil
}

func (s *PGSessionStore) GetSessionUserByToken(ctx context.Context, token string) (*AuthenticatedUser, error) {
	u, _, err := s.GetSessionUserWithExpiryByToken(ctx, token)
	return u, err
}

func (s *PGSessionStore) ExtendSessionExpiry(ctx context.Context, token string, newExpiresISO string) error {
	if s == nil || s.pool == nil || strings.TrimSpace(token) == "" || strings.TrimSpace(newExpiresISO) == "" {
		return nil
	}
	nowISO := time.Now().UTC().Format(isoMillisLayout)
	var userID string
	err := s.pool.QueryRow(ctx, `
		UPDATE core_auth.sessions
		SET expires_at = $1
		WHERE token = $2 AND expires_at > $3
		RETURNING user_id
	`, newExpiresISO, token, nowISO).Scan(&userID)
	if err != nil {
		if err == pgx.ErrNoRows {
			return nil
		}
		return err
	}
	if userID != "" {
		_, _ = s.pool.Exec(ctx, `UPDATE core_auth.users SET last_active_at = $1 WHERE id = $2`, nowISO, userID)
	}
	return nil
}

func scanFullUser(scan func(dest ...any) error) (*FullUser, error) {
	var (
		u                     FullUser
		onboardingJSON        string
		emailVerifiedAt       *string
		onboardingCompletedAt *string
		approvedByName        *string
		approvedAt            *string
		rejectionReason       *string
		assignmentsEnabled    int64
		chatFilterRaw         *int64
	)
	err := scan(
		&u.ID, &u.Name, &u.Email, &u.WhatsAppNumber, &u.Role, &u.Status,
		&u.Department, &emailVerifiedAt, &onboardingCompletedAt, &onboardingJSON,
		&approvedByName, &approvedAt, &rejectionReason, &assignmentsEnabled, &chatFilterRaw, &u.CreatedAt,
	)
	if err != nil {
		return nil, err
	}
	var steps []string
	if err := json.Unmarshal([]byte(onboardingJSON), &steps); err != nil || steps == nil {
		steps = []string{}
	}
	u.OnboardingSteps = steps
	u.EmailVerifiedAt = emailVerifiedAt
	u.OnboardingCompletedAt = onboardingCompletedAt
	u.ApprovedByName = approvedByName
	u.ApprovedAt = approvedAt
	u.RejectionReason = rejectionReason
	u.AssignmentsEnabled = assignmentsEnabled != 0
	u.ChatFilterEnabled = resolveChatFilterFlag(u.Role, chatFilterRaw)
	return &u, nil
}

func (s *PGSessionStore) GetFullUserByID(ctx context.Context, userID string) (*FullUser, error) {
	if s == nil || s.pool == nil || strings.TrimSpace(userID) == "" {
		return nil, nil
	}
	row := s.pool.QueryRow(ctx, `
		SELECT id, COALESCE(name, ''), COALESCE(email, ''), COALESCE(whatsapp_number, ''),
		       COALESCE(role, 'STAFF'), COALESCE(status, 'PENDING_APPROVAL'),
		       COALESCE(department, 'Sales & Support'),
		       email_verified_at, onboarding_completed_at, COALESCE(onboarding_progress_json, '[]'),
		       approved_by_name, approved_at, rejection_reason,
		       COALESCE(assignments_enabled, 1), chat_filter_enabled, COALESCE(created_at, '')
		FROM core_auth.users
		WHERE id = $1
		LIMIT 1
	`, userID)
	u, err := scanFullUser(row.Scan)
	if err != nil {
		if err == pgx.ErrNoRows {
			return nil, nil
		}
		return nil, err
	}
	return u, nil
}

func (s *PGSessionStore) ListAllStaffAccounts(ctx context.Context) ([]FullUser, error) {
	if s == nil || s.pool == nil {
		return []FullUser{}, nil
	}
	rows, err := s.pool.Query(ctx, `
		SELECT id, COALESCE(name, ''), COALESCE(email, ''), COALESCE(whatsapp_number, ''),
		       COALESCE(role, 'STAFF'), COALESCE(status, 'PENDING_APPROVAL'),
		       COALESCE(department, 'Sales & Support'),
		       email_verified_at, onboarding_completed_at, COALESCE(onboarding_progress_json, '[]'),
		       approved_by_name, approved_at, rejection_reason,
		       COALESCE(assignments_enabled, 1), chat_filter_enabled, COALESCE(created_at, '')
		FROM core_auth.users
		ORDER BY CASE status WHEN 'PENDING_APPROVAL' THEN 0 WHEN 'ACTIVE' THEN 1 ELSE 2 END, created_at DESC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]FullUser, 0)
	for rows.Next() {
		u, err := scanFullUser(rows.Scan)
		if err != nil {
			continue
		}
		out = append(out, *u)
	}
	return out, rows.Err()
}

// HasPermission mirrors @cc/rbac hasPermission for Tier 1, Tier 2, and Tier 3 routes.
func HasPermission(role string, perm string, status string) bool {
	upperRole := strings.ToUpper(strings.TrimSpace(role))
	if upperRole == "" {
		return false
	}
	if status != "ACTIVE" {
		return perm == "onboarding:view"
	}
	switch upperRole {
	case "STAFF":
		switch perm {
		case "onboarding:view", "inbox:view", "inbox:reply", "inbox:smart_resolve",
			"enquiries:view", "enquiries:reply", "call_queue:view", "call_queue:manage",
			"analytics:view", "acrio:use_chat_copilot", "crm:view_customer_360",
			"crm:manage_orders_notes", "contacts:view", "contacts:manage", "links:use_custom_links":
			return true
		}
	case "ADMIN":
		if HasPermission("STAFF", perm, status) {
			return true
		}
		switch perm {
		case "contacts:delete", "inbox:assign_chats", "links:manage_custom_links",
			"marketing:manage_lists", "marketing:send_broadcasts", "automations:manage",
			"acrio:manage_training", "templates:manage":
			return true
		}
	case "MANAGER":
		return HasPermission("ADMIN", perm, status) || perm == "settings:organization"
	case "SUPERADMIN":
		if HasPermission("ADMIN", perm, status) {
			return true
		}
		switch perm {
		case "billing:view_client_pricing", "staff:approve_accounts", "staff:manage_roles",
			"templates:manage", "settings:organization":
			return true
		}
	case "DEV":
		if HasPermission("SUPERADMIN", perm, status) {
			return true
		}
		switch perm {
		case "billing:view_actual_meta_cost", "billing:configure_set_pricing",
			"dev:setup_facebook_api", "dev:configure_gdrive_backup", "dev:inspect_databases_queues":
			return true
		}
	case "CLIENT":
		return perm == "onboarding:view" || perm == "analytics:view"
	}
	return false
}

func IsDevRole(role string) bool {
	return strings.ToUpper(strings.TrimSpace(role)) == "DEV"
}

func IsSuperAdminCapable(role string) bool {
	r := strings.ToUpper(strings.TrimSpace(role))
	return r == "SUPERADMIN" || r == "DEV"
}

func CanAssignToDev(role string) bool {
	r := strings.ToUpper(strings.TrimSpace(role))
	return r == "DEV" || r == "SUPERADMIN" || r == "MANAGER"
}

var nonDigitsRe = regexp.MustCompile(`\D`)
var tenDigitIndiaRe = regexp.MustCompile(`^[6-9]\d{9}$`)

func NormalizeWhatsAppNumber(raw string) (valid bool, e164 string, digits string, errMsg string) {
	digitsOnly := nonDigitsRe.ReplaceAllString(raw, "")
	if len(digitsOnly) == 10 && tenDigitIndiaRe.MatchString(digitsOnly) {
		return true, "+91" + digitsOnly, "91" + digitsOnly, ""
	}
	if len(digitsOnly) >= 11 && len(digitsOnly) <= 15 {
		return true, "+" + digitsOnly, digitsOnly, ""
	}
	return false, "", "", "Enter a valid WhatsApp number with country code (for example +91 98765 43210)."
}
