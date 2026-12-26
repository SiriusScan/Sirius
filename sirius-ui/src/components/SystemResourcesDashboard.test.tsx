import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { api } from "~/utils/api";
import { SystemResourcesDashboard } from "./SystemResourcesDashboard";

void test("the resources table offers no restart action and says where to restart", () => {
  const container = {
    name: "sirius-api",
    telemetry_status: "missing",
    measurements: {},
  };
  const Page = api.withTRPC(() => {
    api.useContext().system.resources.setData(undefined, {
      containers: [container],
      summary: { total_containers: 1 },
    } as never);
    return <SystemResourcesDashboard />;
  }) as React.ComponentType;
  const html = renderToStaticMarkup(<Page />);

  assert.match(html, /sirius-api/);
  assert.match(html, /To restart a container, use Docker/);
  assert.doesNotMatch(html, /Actions/);
});
