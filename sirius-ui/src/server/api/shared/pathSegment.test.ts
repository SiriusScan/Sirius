import assert from "node:assert/strict";
import test from "node:test";
import { TRPCError } from "@trpc/server";

import { encodePathSegment, isValidPathSegment } from "./pathSegment";
import { requireApiOkWithDetail } from "./apiErrors";

void test("isValidPathSegment accepts normal identifiers and preserves pchar : and +", () => {
  for (const id of [
    "192.168.1.10",
    "2001:db8::1",
    "custom-1733000000-abc123",
    "http-title.nse",
    "RHSA-2024:1234",
    "_CUSTOM+1",
    "a".repeat(256),
  ]) {
    assert.equal(isValidPathSegment(id), true, id);
    assert.equal(encodePathSegment(id), id, id);
  }
});

void test("isValidPathSegment and encodePathSegment reject traversal and URL syntax", () => {
  for (const bad of [
    "",
    ".",
    "..",
    "../admin",
    "a..b",
    "a/b",
    "a\\b",
    "id?admin=1",
    "id#frag",
    "id%2fnext",
    "id%2e%2e",
    "has space",
    " leading",
    "trailing ",
    "line\nbreak",
    "tab\there",
    "null\x00byte",
    "del\x7fchar",
    "a".repeat(257),
  ]) {
    assert.equal(isValidPathSegment(bad), false, JSON.stringify(bad));
    assert.throws(
      () => encodePathSegment(bad, "template id"),
      (err: unknown) =>
        err instanceof TRPCError &&
        err.code === "BAD_REQUEST" &&
        err.message === "Invalid template id",
      JSON.stringify(bad)
    );
  }
});

void test("requireApiOkWithDetail surfaces JSON error details on 4xx and hides 5xx bodies", async () => {
  const badRequest = new Response(
    JSON.stringify({ error: "invalid scribe module id" }),
    { status: 400, headers: { "Content-Type": "application/json" } }
  );
  await assert.rejects(
    () => requireApiOkWithDetail(badRequest, "Failed to create template"),
    (err: Error) =>
      err.message.includes("Failed to create template: invalid scribe module id") &&
      err.message.includes("HTTP 400")
  );

  const serverError = new Response(
    JSON.stringify({ error: "internal stack trace" }),
    { status: 500, headers: { "Content-Type": "application/json" } }
  );
  await assert.rejects(
    () => requireApiOkWithDetail(serverError, "Failed to create template"),
    (err: Error) =>
      err.message === "Failed to create template (HTTP 500)" &&
      !err.message.includes("internal stack trace")
  );

  const ok = new Response(JSON.stringify({ id: "t1" }), { status: 200 });
  await assert.doesNotReject(() => requireApiOkWithDetail(ok, "Failed"));
});
