import assert from "node:assert/strict";
import test from "node:test";

import { isReadableKey, isWritableKey } from "./storeKeyAccess";

void test("scribe keys are not reachable through the generic store procedures", () => {
  for (const key of [
    "scribe:manifest",
    "scribe:module:example-check",
    "scribe:anything-else",
  ]) {
    assert.equal(isReadableKey(key), false, key);
    assert.equal(isWritableKey(key), false, key);
  }
});

void test("the browser can read scan state but never write it", () => {
  for (const key of ["currentScan", "agent_scan:1"]) {
    assert.equal(isReadableKey(key), true, key);
    assert.equal(isWritableKey(key), false, key);
  }
});

void test("other key rules are unchanged", () => {
  for (const key of ["nse:manifest", "nse:script:x"]) {
    assert.equal(isReadableKey(key), true, key);
    assert.equal(isWritableKey(key), true, key);
  }
  for (const key of ["user:1", "SCRIBE:manifest", "xscribe:manifest", ""]) {
    assert.equal(isReadableKey(key), false, key);
    assert.equal(isWritableKey(key), false, key);
  }
});
