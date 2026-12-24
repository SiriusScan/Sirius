package handlers

import (
	"context"
	"testing"
	"time"

	"github.com/SiriusScan/go-api/sirius/logging"
	"github.com/SiriusScan/go-api/sirius/store"
)

type logTTLStoreFixture struct {
	store.KVStore
	lastKey   string
	lastValue string
	lastTTL   int
	setCalls  int
	ttlCalls  int
}

func (s *logTTLStoreFixture) SetValue(_ context.Context, key, value string) error {
	s.setCalls++
	s.lastKey = key
	s.lastValue = value
	return nil
}

func (s *logTTLStoreFixture) SetValueWithTTL(_ context.Context, key, value string, ttlSeconds int) error {
	s.ttlCalls++
	s.lastKey = key
	s.lastValue = value
	s.lastTTL = ttlSeconds
	return nil
}

func (s *logTTLStoreFixture) ListKeys(_ context.Context, _ string) ([]string, error) {
	return nil, nil
}

func (s *logTTLStoreFixture) Close() error { return nil }

func TestStoreLogEntryUses24HourTTL(t *testing.T) {
	t.Parallel()

	fixture := &logTTLStoreFixture{}
	entry := LogEntry{
		ID:        "log_test_1",
		Timestamp: time.Date(2026, 12, 12, 1, 0, 0, 0, time.UTC),
		Service:   "sirius-api",
		Level:     logging.LogLevelInfo,
		Message:   "hello",
	}

	if err := storeLogEntryWithStore(context.Background(), fixture, entry); err != nil {
		t.Fatalf("storeLogEntryWithStore: %v", err)
	}
	if fixture.setCalls != 0 {
		t.Fatalf("expected SetValue not to be called, got %d calls", fixture.setCalls)
	}
	if fixture.ttlCalls != 1 {
		t.Fatalf("expected 1 SetValueWithTTL call, got %d", fixture.ttlCalls)
	}
	if fixture.lastTTL != 86400 {
		t.Fatalf("ttl = %d, want 86400", fixture.lastTTL)
	}
}

func TestParseEventLimitCapsAt500(t *testing.T) {
	t.Parallel()

	cases := []struct {
		raw  string
		want int
	}{
		{"", 50},
		{"not-a-number", 50},
		{"0", 50},
		{"-10", 50},
		{"1", 1},
		{"50", 50},
		{"500", 500},
		{"501", 500},
		{"999999", 500},
	}

	for _, tc := range cases {
		if got := parseEventLimit(tc.raw); got != tc.want {
			t.Errorf("parseEventLimit(%q) = %d, want %d", tc.raw, got, tc.want)
		}
	}
}
