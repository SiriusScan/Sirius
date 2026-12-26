import assert from "node:assert/strict";
import test from "node:test";
import { sanitizeReturnUrl } from "./auth";

void test("sanitizeReturnUrl allows only safe same-origin relative paths", () => {
  assert.equal(sanitizeReturnUrl("/scanner"), "/scanner");
  assert.equal(
    sanitizeReturnUrl("/scanner?target=192.168.1.10"),
    "/scanner?target=192.168.1.10",
  );
  assert.equal(
    sanitizeReturnUrl(encodeURIComponent("/environment?tab=hosts")),
    "/environment?tab=hosts",
  );

  // Blocked open-redirect payloads
  assert.equal(sanitizeReturnUrl("https://evil.example/phish"), "/dashboard");
  assert.equal(sanitizeReturnUrl("http://evil.example"), "/dashboard");
  assert.equal(sanitizeReturnUrl("//evil.example/phish"), "/dashboard");
  assert.equal(
    sanitizeReturnUrl(encodeURIComponent("//evil.example/phish")),
    "/dashboard",
  );
  assert.equal(sanitizeReturnUrl("/\\evil.example"), "/dashboard");
  for (const value of [
    "/\t/evil.example/x",
    "%2F%09%2Fevil.example",
    "\t/scanner",
    "/scanner\n",
    "/scanner\u007f",
    "/scanner\\hosts",
    "/.//evil.example",
    "/scanner/..//evil.example",
    "/.",
  ]) {
    assert.equal(sanitizeReturnUrl(value), "/dashboard", JSON.stringify(value));
  }
  assert.equal(
    sanitizeReturnUrl("/host/10.0.0.1?tab=ports#top"),
    "/host/10.0.0.1?tab=ports#top",
  );
  assert.equal(sanitizeReturnUrl("javascript:alert(1)"), "/dashboard");
  assert.equal(sanitizeReturnUrl("/"), "/dashboard");
  assert.equal(sanitizeReturnUrl("%E0%A4%A"), "/dashboard");
  assert.equal(sanitizeReturnUrl(undefined), "/dashboard");
});

void test("authOptions uses 7-day default maxAge, no PrismaAdapter, and safe redirect callback", async () => {
  delete process.env.SIRIUS_API_KEY_FILE;
  delete process.env.NEXTAUTH_SESSION_MAX_AGE;
  process.env.SKIP_ENV_VALIDATION = "1";
  process.env.NEXTAUTH_SECRET = "offline-auth-test";

  const { authOptions } = await import("../server/auth");

  assert.equal(authOptions.adapter, undefined);
  assert.equal(authOptions.session?.maxAge, 7 * 24 * 60 * 60);
  assert.equal(authOptions.jwt?.maxAge, 7 * 24 * 60 * 60);

  const redirect = authOptions.callbacks?.redirect;
  assert.ok(redirect);

  const baseUrl = "https://sirius.local";
  assert.equal(
    await redirect({ url: "/scanner", baseUrl }),
    "https://sirius.local/scanner",
  );
  assert.equal(
    await redirect({ url: "https://sirius.local/environment", baseUrl }),
    "https://sirius.local/environment",
  );
  assert.equal(
    await redirect({ url: "//evil.example", baseUrl }),
    "https://sirius.local/dashboard",
  );
  assert.equal(
    await redirect({ url: "https://evil.example", baseUrl }),
    "https://sirius.local/dashboard",
  );
  assert.equal(
    await redirect({ url: "not a valid url :::", baseUrl }),
    "https://sirius.local/dashboard",
  );
});
