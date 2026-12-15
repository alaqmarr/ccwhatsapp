package sse

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/redis/go-redis/v9"
)

const SocketPubSubChannel = "ccwa:realtime:events"

type Event struct {
	ID        string `json:"id"`
	Type      string `json:"type"`
	Timestamp string `json:"timestamp"`
	Payload   any    `json:"payload"`
}

type rawPubSubEnvelope struct {
	Origin string          `json:"origin"`
	Event  json.RawMessage `json:"event"`
}

type parsedEventMeta struct {
	Type    string          `json:"type"`
	Payload json.RawMessage `json:"payload"`
}

type mentionTarget struct {
	StaffID string `json:"staffId"`
}

type Client struct {
	UserID string
	Role   string
	Ch     chan []byte
}

type Hub struct {
	instanceID string
	rdb        *redis.Client

	mu      sync.RWMutex
	clients map[*Client]struct{}

	publishOnce   sync.Once
	publishActive atomic.Bool
	publishCh     chan string

	seq uint64

	OnExternalEvent func(eventType string)
}

func NewHub(rdb *redis.Client) *Hub {
	b := make([]byte, 4)
	_, _ = rand.Read(b)
	return &Hub{
		instanceID: fmt.Sprintf("go_%d_%s", time.Now().UnixNano(), hex.EncodeToString(b)),
		rdb:        rdb,
		clients:    make(map[*Client]struct{}),
		publishCh:  make(chan string, 1024),
	}
}

func (h *Hub) Start(ctx context.Context) {
	if h.rdb == nil {
		return
	}
	h.publishOnce.Do(func() {
		h.publishActive.Store(true)
		go h.publishLoop(ctx)
		go h.subscribeLoop(ctx)
	})
}

func (h *Hub) publishLoop(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case payload := <-h.publishCh:
			pubCtx, cancel := context.WithTimeout(ctx, 500*time.Millisecond)
			_ = h.rdb.Publish(pubCtx, SocketPubSubChannel, payload).Err()
			cancel()
		}
	}
}

func (h *Hub) subscribeLoop(ctx context.Context) {
	backoff := 500 * time.Millisecond
	for {
		if ctx.Err() != nil {
			return
		}
		pubsub := h.rdb.Subscribe(ctx, SocketPubSubChannel)
		_, err := pubsub.Receive(ctx)
		if err != nil {
			_ = pubsub.Close()
			select {
			case <-ctx.Done():
				return
			case <-time.After(backoff):
			}
			if backoff < 15*time.Second {
				backoff *= 2
			}
			continue
		}
		backoff = 500 * time.Millisecond
		ch := pubsub.Channel(redis.WithChannelSize(256))
	readLoop:
		for {
			select {
			case <-ctx.Done():
				_ = pubsub.Close()
				return
			case msg, ok := <-ch:
				if !ok {
					break readLoop
				}
				h.handleRedisMessage(msg.Payload)
			}
		}
		_ = pubsub.Close()
	}
}

func (h *Hub) handleRedisMessage(raw string) {
	if raw == "" {
		return
	}
	var env rawPubSubEnvelope
	if err := json.Unmarshal([]byte(raw), &env); err != nil {
		return
	}
	if len(env.Event) == 0 || env.Origin == h.instanceID {
		return
	}
	var meta parsedEventMeta
	if err := json.Unmarshal(env.Event, &meta); err != nil {
		return
	}
	targetUserID := ""
	if meta.Type == "staff:mention" {
		var mt mentionTarget
		if err := json.Unmarshal(meta.Payload, &mt); err != nil || mt.StaffID == "" {
			return
		}
		targetUserID = mt.StaffID
	}
	frame := formatSSEFrame(meta.Type, env.Event)
	if h.OnExternalEvent != nil {
		h.OnExternalEvent(meta.Type)
	}
	h.deliverBytes(meta.Type, targetUserID, frame)
}

func formatSSEFrame(eventType string, jsonPayload []byte) []byte {
	if eventType != "" {
		return []byte("event: " + eventType + "\ndata: " + string(jsonPayload) + "\n\n")
	}
	return []byte("data: " + string(jsonPayload) + "\n\n")
}

func FormatEventFrame(evt Event) ([]byte, error) {
	b, err := json.Marshal(evt)
	if err != nil {
		return nil, err
	}
	return formatSSEFrame(evt.Type, b), nil
}

func (h *Hub) Subscribe(userID string) *Client {
	return h.SubscribeWithRole(userID, "STAFF")
}

func (h *Hub) SubscribeWithRole(userID string, userRole string) *Client {
	role := userRole
	if role == "" {
		role = "STAFF"
	}
	c := &Client{
		UserID: userID,
		Role:   role,
		Ch:     make(chan []byte, 64),
	}
	h.mu.Lock()
	h.clients[c] = struct{}{}
	h.mu.Unlock()
	return c
}

func (h *Hub) Unsubscribe(c *Client) {
	h.mu.Lock()
	delete(h.clients, c)
	h.mu.Unlock()
}

func (h *Hub) ConnectedCount() int {
	h.mu.RLock()
	n := len(h.clients)
	h.mu.RUnlock()
	return n
}

func (h *Hub) Emit(eventType string, payload any) {
	n := atomic.AddUint64(&h.seq, 1)
	evt := Event{
		ID:        fmt.Sprintf("evt_%d_%x", time.Now().UnixMilli(), n),
		Type:      eventType,
		Timestamp: time.Now().UTC().Format(time.RFC3339Nano),
		Payload:   payload,
	}
	evtBytes, err := json.Marshal(evt)
	if err != nil {
		return
	}

	targetUserID := ""
	if eventType == "staff:mention" {
		if m, ok := payload.(map[string]any); ok {
			if sid, ok := m["staffId"].(string); ok {
				targetUserID = sid
			}
		}
	}
	h.deliverBytes(eventType, targetUserID, formatSSEFrame(eventType, evtBytes))

	if h.rdb != nil && h.publishActive.Load() {
		envBytes, err := json.Marshal(rawPubSubEnvelope{
			Origin: h.instanceID,
			Event:  evtBytes,
		})
		if err == nil {
			select {
			case h.publishCh <- string(envBytes):
			default:
				// Queue full: drop cross-instance Redis mirror rather than stalling HTTP handlers
			}
		}
	}
}

func (h *Hub) deliverBytes(eventType string, targetUserID string, frame []byte) {
	h.mu.RLock()
	defer h.mu.RUnlock()
	for c := range h.clients {
		role := strings.ToUpper(strings.TrimSpace(c.Role))
		if role == "CLIENT" {
			continue
		}
		if (eventType == "ai:log" || eventType == "backup:completed" || strings.HasPrefix(eventType, "dev:")) && role != "DEV" {
			continue
		}
		if eventType == "settings:updated" && role != "DEV" && role != "SUPERADMIN" && role != "MANAGER" && role != "ADMIN" {
			continue
		}
		if eventType == "staff:mention" && c.UserID != targetUserID {
			continue
		}
		select {
		case c.Ch <- frame:
		default:
			// Never allow a single slow tab to stall other SSE clients
		}
	}
}
