import assert from "node:assert/strict";
import test from "node:test";

import { getSourceColor, getSourceColorFamily, getSourceLabel } from "./SourceBadge";

void test("scribe has its own label and colour; other sources are unchanged", () => {
  assert.equal(getSourceLabel("scribe"), "Scribe");
  assert.equal(getSourceColorFamily("scribe"), "indigo");
  assert.equal(getSourceColor("scribe"), "bg-indigo-500/15 text-indigo-300");
  assert.equal(getSourceLabel("nmap"), "nmap");
  assert.equal(getSourceColorFamily("nmap"), "blue");
  assert.equal(getSourceColorFamily("unknown-source"), "gray");
});
