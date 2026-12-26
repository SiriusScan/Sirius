import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { parseScribeManifest } from "~/utils/scribeModules";
import { ScribePolicySettings } from "./ScribePolicySettings";

const { modules } = parseScribeManifest(
  JSON.stringify({
    modules: {
      "tls-negotiation": {
        id: "tls-negotiation",
        title: "TLS negotiation",
        policy_args: {
          min_tls_version: { type: "enum", values: ["tls1.2", "tls1.3"] },
          endpoint_port: { type: "integer", min: 1, max: 65535 },
          sni: { type: "host" },
        },
      },
      "mail-capabilities": {
        id: "mail-capabilities",
        title: "Mail capabilities",
        enabled_by_default: true,
        policy_args: { require_starttls: { type: "boolean" } },
      },
      "http-cookie-policy": {
        id: "http-cookie-policy",
        title: "Cookie policy",
        policy_args: {
          session_cookie_name: { type: "cookie-name" },
          cookie_pattern: { type: "regex" },
        },
      },
      "http-title": { id: "http-title", title: "HTTP title" },
    },
    admitted_policy_args: {
      "tls-negotiation": ["endpoint_port", "min_tls_version", "sni"],
      "mail-capabilities": ["require_starttls"],
      "http-cookie-policy": ["session_cookie_name"],
    },
  })
);

const render = (props: Partial<React.ComponentProps<typeof ScribePolicySettings>>) =>
  renderToStaticMarkup(
    <ScribePolicySettings
      modules={modules}
      catalogLoaded
      enabledScripts={[]}
      args={{}}
      onChange={() => undefined}
      {...props}
    />
  );

void test("renders nothing when no selected module declares settings", () => {
  assert.equal(render({ enabledScripts: ["scribe:http-title"] }), "");
});

void test("shows declared fields for a selected TLS module with saved values", () => {
  const html = render({
    enabledScripts: ["scribe:tls-negotiation"],
    args: { "tls-negotiation": { endpoint_port: 8443, sni: "mail.example.test" } },
  });
  assert.match(html, /TLS negotiation/);
  assert.match(html, /Selected/);
  assert.match(html, /2 set/);
  assert.match(html, /id="scribe-policy-tls-negotiation-endpoint_port"[^>]*value="8443"/);
  assert.match(html, /placeholder="1–65535"/);
  assert.match(html, /value="mail.example.test"/);
  assert.match(html, /min_tls_version/);
  assert.doesNotMatch(html, /Mail capabilities/);
});

void test("flags an out-of-range saved value without discarding it", () => {
  const html = render({
    enabledScripts: ["scribe:tls-negotiation"],
    args: { "tls-negotiation": { endpoint_port: 0 } },
  });
  assert.match(html, /value="0"/);
  assert.match(html, /Must be between 1 and 65535 \(saved: 0\)/);
});

void test("default mail module stays collapsed until it has settings", () => {
  const closed = render({ enabledScripts: ["sirius:defaults"] });
  assert.match(closed, /Mail capabilities/);
  assert.match(closed, />Default</);
  assert.doesNotMatch(closed, /require_starttls/);
  const open = render({
    enabledScripts: ["sirius:defaults"],
    args: { "mail-capabilities": { require_starttls: false } },
  });
  assert.match(open, /require_starttls/);
  assert.match(open, /1 set/);
});

void test("keeps unsupported, undeclared and deselected settings visible", () => {
  const html = render({
    enabledScripts: ["scribe:http-cookie-policy", "scribe:retired-module"],
    args: {
      "http-cookie-policy": { session_cookie_name: "__Host-SID", cookie_pattern: "^SID", legacy: true },
      "tls-negotiation": { endpoint_port: 443 },
      "retired-module": { threshold: 3 },
    },
  });
  assert.match(html, /id="scribe-policy-http-cookie-policy-session_cookie_name"[^>]*placeholder="Cookie name"[^>]*value="__Host-SID"/);
  assert.match(html, /cookie_pattern<\/code><span[^>]*>&quot;\^SID&quot;/);
  assert.match(html, /This editor cannot check &quot;regex&quot; settings\. Kept unchanged\./);
  assert.match(html, /legacy<\/code><span[^>]*>true/);
  assert.match(html, /Not declared by the installed module/);
  assert.match(html, /no longer selected, so these settings will not be\s+saved/);
  assert.match(html, /retired-module/);
  assert.match(html, /not in the current catalog/);
});

void test("shows saved settings read-only when the catalog is unavailable", () => {
  const html = render({
    modules: [],
    catalogLoaded: false,
    enabledScripts: ["scribe:tls-negotiation"],
    args: { "tls-negotiation": { endpoint_port: 443 } },
  });
  assert.match(html, /catalog is unavailable/);
  assert.match(html, /endpoint_port<\/code><span[^>]*>443/);
  assert.doesNotMatch(html, /<input/);
});

void test("reports how many settings need fixing, on the section and on the module", () => {
  const html = render({
    enabledScripts: ["scribe:tls-negotiation"],
    args: { "tls-negotiation": { endpoint_port: 0, sni: "not a host" } },
  });
  assert.equal(html.match(/2 to fix/g)?.length, 2);
  assert.match(html, /aria-invalid="true" aria-describedby="scribe-policy-tls-negotiation-endpoint_port-error"/);
  assert.match(html, /id="scribe-policy-tls-negotiation-endpoint_port-error"/);
  // Settings of a module that is not selected are not saved, so nothing to fix.
  assert.doesNotMatch(
    render({ args: { "tls-negotiation": { endpoint_port: 0 } } }),
    /to fix/
  );
});

void test("a deselected module is not checked or saved although defaults are on", () => {
  const html = render({
    enabledScripts: ["sirius:defaults"],
    args: { "tls-negotiation": { endpoint_port: 0 } },
    deselectedModules: ["tls-negotiation"],
  });
  assert.match(html, /no longer selected/);
  assert.doesNotMatch(html, /to fix|will refuse/);
});

void test("a long module list starts closed except for modules with settings", () => {
  const { modules: many } = parseScribeManifest(
    JSON.stringify({
      modules: Object.fromEntries(
        Array.from({ length: 8 }, (_, i) => [
          `mod-${i}`,
          { id: `mod-${i}`, title: `Module ${i}`, policy_args: { [`flag_${i}`]: { type: "boolean" } } },
        ])
      ),
      admitted_policy_args: Object.fromEntries(
        Array.from({ length: 8 }, (_, i) => [`mod-${i}`, [`flag_${i}`]])
      ),
    })
  );
  const html = render({
    modules: many,
    enabledScripts: many.map((module) => `scribe:${module.id}`),
    args: { "mod-3": { flag_3: false } },
  });
  assert.equal(html.match(/id="scribe-settings-mod-\d"[^>]*aria-expanded="false"/g)?.length, 7);
  assert.match(html, /scribe-policy-mod-3-flag_3/);
  assert.doesNotMatch(html, /scribe-policy-mod-4-flag_4/);
});

const tlsManifest = (extra: Record<string, unknown>) =>
  parseScribeManifest(
    JSON.stringify({
      modules: {
        "tls-negotiation": {
          id: "tls-negotiation",
          title: "TLS negotiation",
          policy_args: {
            endpoint_port: { type: "integer", min: 1, max: 65535 },
            sni: { type: "host" },
          },
        },
      },
      ...extra,
    })
  );

void test("a setting the installed scanner does not admit is read-only and removable", () => {
  const catalog = tlsManifest({ admitted_policy_args: { "tls-negotiation": ["endpoint_port"] } });
  const html = render({
    modules: catalog.modules,
    policyArgsReported: catalog.policyArgsReported,
    enabledScripts: ["scribe:tls-negotiation"],
    args: { "tls-negotiation": { endpoint_port: 443, sni: "mail.example.test" } },
  });
  assert.match(html, /id="scribe-policy-tls-negotiation-endpoint_port"[^>]*value="443"/);
  assert.doesNotMatch(html, /id="scribe-policy-tls-negotiation-sni"/);
  assert.match(html, /sni<\/code><span[^>]*>&quot;mail.example.test&quot;/);
  assert.match(html, /The installed scanner does not accept &quot;host&quot; settings\. Kept unchanged\./);
  assert.match(html, /aria-label="Remove sni"/);
  assert.doesNotMatch(html, /does not report which module settings/);
});

void test("an earlier scanner without admitted_policy_args gets read-only settings", () => {
  const catalog = tlsManifest({});
  assert.equal(catalog.policyArgsReported, false);
  const html = render({
    modules: catalog.modules,
    policyArgsReported: catalog.policyArgsReported,
    enabledScripts: ["scribe:tls-negotiation"],
    args: { "tls-negotiation": { endpoint_port: 0 } },
  });
  assert.match(html, /does not report which module settings it accepts/);
  assert.doesNotMatch(html, /<input/);
  assert.match(html, /endpoint_port<\/code><span[^>]*>0<\/span>/);
  assert.match(html, /aria-label="Remove endpoint_port"/);
  assert.match(html, /sni<\/code> \(host\):.*does not report which settings it accepts/);
});
