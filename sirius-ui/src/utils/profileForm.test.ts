import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { PrismaClient } from "@prisma/client";
import { communityPrincipal } from "~/contracts/capabilities";
import {
  formToPayload,
  newProfileForm,
  profileToForm,
  setDefaultNseCatalog,
  setNseSelected,
  setScribeSelected,
} from "./profileForm";
import { setPolicyArg } from "./scribePolicyArgs";

const STORED = {
  id: "custom-1",
  name: "Branch offices",
  description: "Weekly sweep",
  type: "custom" as const,
  enabled_scripts: [
    "http-title",
    "not-synced-yet",
    "sirius:defaults",
    "scribe:tls-negotiation",
    "scribe:retired-module",
  ],
  scribe_policy_args: {
    "tls-negotiation": { endpoint_port: 0, require_tls12_min: false, sni: " mail.example.test" },
    "retired-module": { threshold: 3 },
  },
  scan_options: {
    scan_types: ["fingerprint", "vulnerability", "custom-phase"],
    port_range: "1-1024",
    aggressive: true,
    max_retries: 4,
    parallel: false,
    exclude_ports: ["22", "3389"],
    agent_scan: {
      enabled: true,
      mode: "templates-only" as const,
      agent_ids: ["agent-7"],
      timeout: 900,
      concurrency: 12,
      template_filter: ["tpl-a"],
    },
  },
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-02T00:00:00Z",
};

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

/** The templates router over an in-memory copy of the Go API's profile store. */
async function profileApi(
  t: { after: (cleanup: () => void) => void },
  initial: object & { id: string }
) {
  const dir = mkdtempSync(join(tmpdir(), "sirius-profile-form-"));
  const keyFile = join(dir, "api-key");
  writeFileSync(keyFile, "offline-test-api-key", "utf8");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  process.env.SIRIUS_API_KEY_FILE = keyFile;
  process.env.SKIP_ENV_VALIDATION = "1";
  process.env.NEXTAUTH_SECRET = "offline-profile-form-test";

  const [{ createTRPCRouter }, { templatesRouter }] = await Promise.all([
    import("~/server/api/trpc"),
    import("~/server/api/routers/templates"),
  ]);
  const stored = new Map<string, Record<string, unknown>>([[initial.id, { ...initial }]]);
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    const id = url.split("/templates/")[1] ?? "";
    if (init?.method === "PUT" || init?.method === "POST") {
      const body = JSON.parse(init.body as string) as Record<string, unknown>;
      const key = id || (body.id as string);
      const previous = stored.get(key);
      stored.set(key, {
        ...body,
        created_at: previous?.created_at ?? "new",
        updated_at: previous?.updated_at ?? "new",
      });
      return Promise.resolve(jsonResponse(stored.get(key)));
    }
    const profile = stored.get(id);
    return Promise.resolve(
      profile ? jsonResponse(profile) : jsonResponse({}, 404)
    );
  }) as typeof fetch;

  const caller = createTRPCRouter({ templates: templatesRouter }).createCaller({
    session: { expires: "2099-01-01T00:00:00Z", user: { id: "1" } },
    principal: communityPrincipal,
    prisma: {} as unknown as PrismaClient,
  });
  return { templates: caller.templates, stored };
}

void test("load, edit one field and save keeps every other field", async (t) => {
  const { templates, stored } = await profileApi(t, STORED);
  const loaded = await templates.getTemplate({ id: STORED.id });
  assert.ok(loaded);

  // Unedited: what is saved equals what was stored.
  await templates.updateTemplate({
    id: STORED.id,
    ...formToPayload(profileToForm(loaded), true),
  });
  assert.deepEqual(stored.get(STORED.id), STORED);

  // One unrelated edit changes only that field, also after a second load.
  const again = await templates.getTemplate({ id: STORED.id });
  assert.ok(again);
  const edited = { ...profileToForm(again), description: "Nightly sweep" };
  await templates.updateTemplate({ id: STORED.id, ...formToPayload(edited, true) });
  assert.deepEqual(stored.get(STORED.id), { ...STORED, description: "Nightly sweep" });
});

void test("an edited module setting is saved and loaded again", async (t) => {
  const { templates } = await profileApi(t, STORED);
  const load = async () => {
    const profile = await templates.getTemplate({ id: STORED.id });
    assert.ok(profile);
    return profileToForm(profile);
  };
  const form = await load();
  await templates.updateTemplate({
    id: STORED.id,
    ...formToPayload(
      {
        ...form,
        policyArgs: setPolicyArg(form.policyArgs, "tls-negotiation", "endpoint_port", 8443),
      },
      true
    ),
  });
  assert.deepEqual((await load()).policyArgs, {
    ...STORED.scribe_policy_args,
    "tls-negotiation": { ...STORED.scribe_policy_args["tls-negotiation"], endpoint_port: 8443 },
  });
});

void test("copying a built-in profile creates a custom one and keeps its settings", async (t) => {
  const builtIn = { ...STORED, id: "full-scan", name: "Full Scan", type: "system" as const };
  const { templates, stored } = await profileApi(t, builtIn);
  const loaded = await templates.getTemplate({ id: builtIn.id });
  assert.ok(loaded);
  await templates.createTemplate({
    id: "custom-copy",
    ...formToPayload(profileToForm(loaded), true),
  });
  assert.deepEqual(stored.get("full-scan"), builtIn);
  assert.deepEqual(stored.get("custom-copy"), {
    ...STORED,
    id: "custom-copy",
    name: "Full Scan (Copy)",
    created_at: "new",
    updated_at: "new",
  });
});

void test("deselecting a module drops its settings from the save, selecting it restores them", () => {
  const form = profileToForm({
    ...STORED,
    enabled_scripts: ["http-title", "scribe:tls-negotiation"],
    scribe_policy_args: { "tls-negotiation": { endpoint_port: 0 } },
  });
  const off = setScribeSelected(form, ["tls-negotiation"], false);
  assert.deepEqual(formToPayload(off, true).scribe_policy_args, {});
  const on = setScribeSelected(off, ["tls-negotiation"], true);
  assert.deepEqual(formToPayload(on, true).scribe_policy_args, {
    "tls-negotiation": { endpoint_port: 0 },
  });
});

void test("a deselected module loses its settings although Sirius defaults are on", () => {
  // The scanner refuses to start a scan with settings for a module it does not run.
  const form = profileToForm(STORED);
  const off = setScribeSelected(form, ["tls-negotiation"], false);
  assert.deepEqual(formToPayload(off, true).scribe_policy_args, {
    "retired-module": { threshold: 3 },
  });
  assert.deepEqual(
    formToPayload(setScribeSelected(off, ["tls-negotiation"], true), true).scribe_policy_args,
    STORED.scribe_policy_args
  );
  // A default module still runs, so its settings still apply.
  assert.deepEqual(
    formToPayload(off, true, new Set(["tls-negotiation"])).scribe_policy_args,
    STORED.scribe_policy_args
  );
});

void test("a new profile saves the default phases and the Sirius defaults", () => {
  const payload = formToPayload({ ...newProfileForm(), name: " Sweep " }, true);
  assert.equal(payload.name, "Sweep");
  assert.deepEqual(payload.enabled_scripts, ["sirius:defaults"]);
  assert.deepEqual(payload.scribe_policy_args, {});
  assert.deepEqual(payload.scan_options.scan_types, [
    "fingerprint",
    "enumeration",
    "vulnerability",
  ]);
  assert.equal(payload.scan_options.agent_scan, undefined);
});

void test("turning the agent scan off keeps its saved settings", () => {
  const form = profileToForm(STORED);
  const off = { ...form, agentScan: { ...form.agentScan, enabled: false } };
  assert.deepEqual(formToPayload(off, true).scan_options.agent_scan, {
    ...STORED.scan_options.agent_scan,
    enabled: false,
  });
});

void test("the default NSE catalog round-trips as * and gives way to an explicit list", () => {
  const form = profileToForm({ ...STORED, enabled_scripts: ["*", "scribe:tls-negotiation"] });
  assert.deepEqual(formToPayload(form, true).enabled_scripts, ["*", "scribe:tls-negotiation"]);

  // Selecting a script keeps the defaults the catalog implied, and adds only that script.
  const listed = setNseSelected(form, ["http-title"], true);
  assert.deepEqual(formToPayload(listed, true).enabled_scripts, [
    "http-title",
    "sirius:defaults",
    "scribe:tls-negotiation",
  ]);
  assert.equal(setNseSelected(form, ["http-title"], false), form);

  // Switching the catalog on and off again returns to the earlier list.
  const back = setDefaultNseCatalog(setDefaultNseCatalog(listed, true), false, listed);
  assert.deepEqual(back.nseRefs, ["http-title"]);

  // It does not add the Sirius defaults to a profile that left them out.
  const own = profileToForm({ ...STORED, enabled_scripts: ["http-title"] });
  const ownBack = setDefaultNseCatalog(setDefaultNseCatalog(own, true), false, own);
  assert.deepEqual(formToPayload(ownBack, true).enabled_scripts, ["http-title"]);
});

void test("nulls from the API become usable form values", () => {
  const form = profileToForm({
    name: "Sparse",
    type: "custom",
    enabled_scripts: null,
    scan_options: {
      scan_types: ["enumeration"],
      max_retries: 0,
      agent_scan: { enabled: true, agent_ids: undefined },
    },
  });
  assert.deepEqual(form.nseRefs, []);
  assert.equal(form.includeDefaults, false);
  assert.equal(form.maxRetries, 2);
  assert.deepEqual(form.agentScan, {
    enabled: true,
    mode: "comprehensive",
    agent_ids: [],
    timeout: 300,
    concurrency: 5,
  });
});
