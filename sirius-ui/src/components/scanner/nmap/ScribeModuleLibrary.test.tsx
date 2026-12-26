import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ScribeModule } from "~/utils/scribeModules";
import { ScribeModuleLibrary } from "./ScribeModuleLibrary";

const fixture: ScribeModule = {
  id: "fixture", title: "Fixture", description: "", path: "", sha256: "",
  dialect: "", minApiVersion: "", severity: "info", capabilities: [],
  references: [], cve: [], enabledByDefault: false, policyArgs: [],
};

test("default badges and catalog guidance reflect the loaded catalog", () => {
  const empty = renderToStaticMarkup(<ScribeModuleLibrary modules={[fixture]} />);
  assert.match(empty, /no default modules/);
  assert.doesNotMatch(empty, /Runs by default/);
  const flagged = renderToStaticMarkup(
    <ScribeModuleLibrary modules={[{ ...fixture, enabledByDefault: true }]} />
  );
  assert.match(flagged, /Runs by default/);
  assert.doesNotMatch(flagged, /no default modules/);
  const failed = renderToStaticMarkup(<ScribeModuleLibrary modules={[]} isError />);
  assert.doesNotMatch(failed, /no default modules/);
});
