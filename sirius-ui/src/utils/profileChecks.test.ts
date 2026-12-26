import assert from "node:assert/strict";
import test from "node:test";

import {
  checkMatchesQuery,
  filterCheckItems,
  groupCheckState,
  nseCheckItems,
  scribeCheckItems,
} from "./profileChecks";

void test("nseCheckItems collapses canonical duplicates and sorts by name", () => {
  const items = nseCheckItems([
    { id: "scripts/vnc-info.nse", name: "vnc-info", protocol: "vnc", tags: ["vnc"] },
    { id: "http-title", name: "http-title", protocol: "http", tags: ["http", "safe"] },
    { id: "vnc-info", name: "vnc-info", protocol: "vnc" },
  ]);
  assert.deepEqual(
    items.map((item) => item.key),
    ["nse:http-title", "nse:vnc-info"]
  );
  assert.deepEqual(items[0]?.tags, ["safe"]);
});

void test("nseCheckItems drops the any-service protocol and placeholder text", () => {
  const [item] = nseCheckItems([
    {
      id: "acarsd-info",
      name: "acarsd-info",
      protocol: "*",
      tags: ["*"],
      description: "No description available",
    },
  ]);
  assert.equal(item?.protocol, "");
  assert.equal(item?.description, "");
  assert.deepEqual(item?.tags, []);
});

void test("nseCheckItems ignores the wildcard and empty ids", () => {
  assert.deepEqual(
    nseCheckItems([
      { id: "*", name: "*" },
      { id: " ", name: "" },
    ]),
    []
  );
});

void test("scribeCheckItems keeps module metadata and default flag", () => {
  const items = scribeCheckItems([
    {
      id: "http-cors",
      title: "HTTP CORS Policy",
      description: "Reads CORS headers",
      cve: [],
      severity: "info",
      enabledByDefault: false,
    },
    {
      id: "cve-2026-142748",
      title: "Appliance Auth Bypass",
      cve: ["CVE-2026-142748"],
      severity: "critical",
      enabledByDefault: true,
    },
  ]);
  assert.deepEqual(
    items.map((item) => item.id),
    ["cve-2026-142748", "http-cors"]
  );
  assert.equal(items[0]?.isDefault, true);
  assert.equal(items[0]?.engine, "scribe");
  assert.deepEqual(items[0]?.cves, ["CVE-2026-142748"]);
});

void test("checkMatchesQuery requires every term, case-insensitively", () => {
  const [module] = scribeCheckItems([
    {
      id: "cve-2026-142748",
      title: "Appliance Auth Bypass",
      cve: ["CVE-2026-142748"],
      severity: "critical",
    },
  ]);
  assert.ok(module);
  assert.equal(checkMatchesQuery(module, ""), true);
  assert.equal(checkMatchesQuery(module, "cve-2026-142748"), true);
  assert.equal(checkMatchesQuery(module, "  AUTH   critical "), true);
  assert.equal(checkMatchesQuery(module, "auth http"), false);
});

void test("filterCheckItems applies engine, selection and query together", () => {
  const items = [
    ...nseCheckItems([
      { id: "http-title", name: "http-title", protocol: "http" },
      { id: "ssh-hostkey", name: "ssh-hostkey", protocol: "ssh" },
    ]),
    ...scribeCheckItems([{ id: "http-cors", title: "HTTP CORS Policy" }]),
  ];
  const checked = new Set(["nse:http-title"]);
  const isChecked = (item: { key: string }) => checked.has(item.key);
  const keys = (engine: "all" | "nse" | "scribe", selection: "all" | "selected" | "unselected", query = "") =>
    filterCheckItems(items, { engine, selection, query }, isChecked).map((item) => item.key);

  assert.deepEqual(keys("all", "all", "http"), ["nse:http-title", "scribe:http-cors"]);
  assert.deepEqual(keys("scribe", "all", "http"), ["scribe:http-cors"]);
  assert.deepEqual(keys("all", "selected"), ["nse:http-title"]);
  assert.deepEqual(keys("nse", "unselected"), ["nse:ssh-hostkey"]);
});

void test("groupCheckState reports none, some and all", () => {
  const items = nseCheckItems([
    { id: "a", name: "a" },
    { id: "b", name: "b" },
  ]);
  assert.equal(groupCheckState(items, () => false), false);
  assert.equal(groupCheckState(items, (item) => item.id === "a"), "indeterminate");
  assert.equal(groupCheckState(items, () => true), true);
  assert.equal(groupCheckState([], () => true), false);
});
