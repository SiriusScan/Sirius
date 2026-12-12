package handlers

import (
	"errors"
	"fmt"
	"net/http/httptest"
	"testing"

	"github.com/gofiber/fiber/v2"
	"gorm.io/gorm"
)

func TestHostLookupError(t *testing.T) {
	for _, tc := range []struct {
		err  error
		want int
	}{
		{fmt.Errorf("host not found: %w", gorm.ErrRecordNotFound), 404},
		{fmt.Errorf("host not found: %w", errors.New("database unavailable")), 500},
	} {
		app := fiber.New()
		app.Get("/host/:id", func(c *fiber.Ctx) error { return hostLookupError(c, tc.err) })
		res, err := app.Test(httptest.NewRequest("GET", "/host/192.0.2.1", nil))
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
		if res.StatusCode != tc.want {
			t.Errorf("%v: got %d, want %d", tc.err, res.StatusCode, tc.want)
		}
	}
}
