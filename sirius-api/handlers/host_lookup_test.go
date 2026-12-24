package handlers

import (
	"errors"
	"fmt"
	"io"
	"net/http/httptest"
	"testing"

	"github.com/gofiber/fiber/v2"
	"gorm.io/gorm"
)

func TestHostIPParam(t *testing.T) {
	for path, want := range map[string]string{
		"/host/192.0.2.1":           "192.0.2.1",
		"/host/2001:db8::1":         "2001:db8::1",
		"/host/2001%3Adb8%3A%3A1":   "2001:db8::1",
		"/host/2001%3adb8%3a%3a1/x": "2001:db8::1",
	} {
		app := fiber.New()
		reply := func(c *fiber.Ctx) error { return c.SendString(hostIPParam(c)) }
		app.Get("/host/:id", reply)
		app.Get("/host/:id/x", reply)
		res, err := app.Test(httptest.NewRequest("GET", path, nil))
		if err != nil {
			t.Fatal(err)
		}
		body, _ := io.ReadAll(res.Body)
		res.Body.Close()
		if string(body) != want {
			t.Errorf("GET %s read %q, want %q", path, body, want)
		}
	}
}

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
