/**
 * Cross-repository profile settings test, driven by
 * testing/scribe-policy-settings/run. Skipped unless POLICY_E2E_CASES is set.
 *
 * The scanner has already published its catalog to ValKey. This test reads it
 * through the real store router, checks which settings the editor offers,
 * edits a profile the way the editor does, saves and reopens it through the
 * real templates router and Community API, and leaves the stored profiles for
 * the scanner's admission check.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Session } from "next-auth";

const casesPath = process.env.POLICY_E2E_CASES;
const caseName = process.env.POLICY_E2E_CASE ?? "";

type Settings = Record<string, Record<string, string | number | boolean>>;

interface PolicyE2ECase {
  template_id: string;
  include_defaults: boolean;
  selected: string[];
  modules: Record<string, { policy_args: Record<string, unknown> }>;
  expect: { reported: boolean; read_only: Record<string, string> };
  /** Settings stored by an earlier client before the editor opens the profile. */
  seed?: Settings;
  /** Settings entered in the editor on a new profile. */
  initial?: Settings;
  edits: [string, string, string][];
  refused?: { template_id: string };
  removals?: [string, string][];
  final: Settings;
}

void test("editor offers what the scanner admits and saves exact values", { skip: !casesPath }, async () => {
  process.env.SKIP_ENV_VALIDATION = "1";
  process.env.NEXTAUTH_SECRET ??= "scribe-policy-settings-e2e";
  const c = (JSON.parse(readFileSync(casesPath!, "utf8")) as Record<string, PolicyE2ECase>)[caseName];
  assert.ok(c, `unknown case ${caseName}`);

  const [
    { createInnerTRPCContext, createTRPCRouter },
    { communityPrincipalResolver, resolvePrincipal },
    { storeRouter },
    { templatesRouter },
    { valkey },
  ] = await Promise.all([
    import("../trpc"),
    import("~/server/extensions/principal"),
    import("./store"),
    import("./templates"),
    import("~/server/valkey"),
  ]);
  const policy = await import("~/utils/scribePolicyArgs");
  const { buildEnabledScriptRefs, partitionScriptRefs } = await import("~/utils/nseScriptIds");
  const { ScribePolicySettings } = await import(
    "~/components/scanner/templates/ScribePolicySettings"
  );

  try {
    // A signed-in Community operator, resolved as the request context does.
    const session = { user: { id: "e2e" }, expires: "2099-01-01T00:00:00Z" } as Session;
    const principal = await resolvePrincipal(communityPrincipalResolver, { session });
    const caller = createTRPCRouter({ store: storeRouter, templates: templatesRouter }).createCaller(
      createInnerTRPCContext({ session, principal })
    );

    // 1. The catalog the scanner published, read through the module router.
    const catalog = await caller.store.getScribeModules();
    assert.equal(catalog.available, true);
    assert.equal(catalog.policyArgsReported, c.expect.reported, "admitted_policy_args presence");
    const byId = new Map(catalog.modules.map((m) => [m.id, m]));
    const readOnly: Record<string, string> = {};
    const editable: string[] = [];
    for (const [id, module] of Object.entries(c.modules)) {
      const published = byId.get(id);
      assert.ok(published, `${id} was not published`);
      assert.equal(published.policyArgs.length, Object.keys(module.policy_args).length);
      for (const d of published.policyArgs) {
        if (d.type === "unsupported") readOnly[`${id}.${d.name}`] = d.reason;
        else editable.push(`${id}.${d.name}`);
      }
    }
    assert.deepEqual(readOnly, c.expect.read_only, "read-only settings and reasons");

    // 2. The editor.
    const refs = buildEnabledScriptRefs({
      nseRefs: [],
      scribeIds: c.selected,
      includeDefaults: c.include_defaults,
      defaultsSupported: catalog.available,
      storedIncludesDefaults: false,
    });
    const enter = (args: Settings, moduleId: string, name: string, input: string) => {
      const declaration = byId.get(moduleId)!.policyArgs.find((d) => d.name === name);
      assert.ok(declaration && declaration.type !== "unsupported", `${moduleId}.${name} is not editable`);
      return policy.setPolicyArg(args, moduleId, name, policy.policyArgInputValue(declaration, input));
    };
    const payloadFor = (args: Settings) => {
      const payload = policy.buildPolicyArgsPayload(args, refs);
      const review = policy.reviewPolicyArgs(payload, refs, byId);
      assert.deepEqual(review.errors, []);
      // Only preserved read-only values are reported, and they are kept.
      const preserved = Object.entries(payload).flatMap(([id, values]) =>
        Object.keys(values).filter((name) => `${id}.${name}` in readOnly).map((name) => `${id}.${name}`)
      );
      assert.deepEqual(review.warnings.map((w) => `${w.moduleId}.${w.name}`).sort(), preserved.sort());
      return payload;
    };
    const profile = (id: string, scribe_policy_args: Settings) => ({
      id,
      name: `Policy settings ${caseName}`,
      description: "Cross-repository settings fixture",
      type: "custom" as const,
      enabled_scripts: refs,
      scribe_policy_args,
      scan_options: { scan_types: ["vulnerability"], port_range: "", aggressive: false, max_retries: 2, parallel: true },
    });
    const reopen = async (id = c.template_id) => {
      const saved = await caller.templates.getTemplate({ id });
      assert.ok(saved);
      assert.deepEqual(partitionScriptRefs(saved.enabled_scripts).scribe, c.selected);
      return policy.readSavedPolicyArgs(saved.scribe_policy_args);
    };

    // Editable settings render as enabled controls; read-only ones never do,
    // and a saved read-only value is shown with a Remove action.
    const shown = c.seed ?? c.final;
    const html = renderToStaticMarkup(
      <ScribePolicySettings
        modules={catalog.modules}
        catalogLoaded
        policyArgsReported={catalog.policyArgsReported}
        enabledScripts={refs}
        args={shown}
        onChange={() => undefined}
      />
    );
    for (const key of editable) {
      const id = key.replace(".", "-");
      const control = new RegExp(`<(input|button)[^>]*id="scribe-policy-${id}"[^>]*>`).exec(html);
      if (!(key.split(".")[0]! in shown)) continue; // collapsed default module
      assert.ok(control, `${key} has no control`);
      assert.doesNotMatch(control[0], / disabled=""/, `${key} is disabled`);
    }
    for (const key of Object.keys(readOnly)) {
      const [moduleId, name] = key.split(".") as [string, string];
      assert.doesNotMatch(html, new RegExp(`id="scribe-policy-${moduleId}-${name}"`), `${key} has a control`);
      if (shown[moduleId]?.[name] !== undefined) {
        assert.match(html, new RegExp(`aria-label="Remove ${name}"`), `${key} cannot be removed`);
      }
    }
    assert.equal(/does not report which module settings/.test(html), !c.expect.reported);

    // 3. Create: an earlier client's stored settings, or the editor's entries.
    let args: Settings;
    if (c.seed) {
      await caller.templates.createTemplate(profile(c.template_id, c.seed));
      args = await reopen();
      assert.deepEqual(args, c.seed);
    } else {
      args = {};
      for (const [moduleId, values] of Object.entries(c.initial ?? {})) {
        for (const [name, value] of Object.entries(values)) args = enter(args, moduleId, name, String(value));
      }
      assert.deepEqual(args, c.initial);
      await caller.templates.createTemplate(profile(c.template_id, payloadFor(args)));
      args = await reopen();
      assert.deepEqual(args, c.initial);
    }

    // 4. Edit and save; read-only values are kept exactly.
    const before = structuredClone(args);
    for (const [moduleId, name, input] of c.edits) args = enter(args, moduleId, name, input);
    await caller.templates.updateTemplate(profile(c.template_id, payloadFor(args)));
    args = await reopen();
    for (const key of Object.keys(readOnly)) {
      const [moduleId, name] = key.split(".") as [string, string];
      assert.equal(args[moduleId]?.[name], before[moduleId]?.[name], `${key} changed`);
    }
    if (c.refused) {
      // Keep this state for the scanner, which must refuse it.
      await caller.templates.createTemplate(profile(c.refused.template_id, payloadFor(args)));
      assert.deepEqual(await reopen(c.refused.template_id), args);
    }

    // 5. Remove read-only values and save again.
    for (const [moduleId, name] of c.removals ?? []) {
      assert.ok(`${moduleId}.${name}` in readOnly, `${moduleId}.${name} is editable; removal targets read-only values`);
      args = policy.setPolicyArg(args, moduleId, name, undefined);
    }
    await caller.templates.updateTemplate(profile(c.template_id, payloadFor(args)));
    assert.deepEqual(await reopen(), c.final);

    // The stored profile keeps JSON booleans, integers and exact strings.
    const stored = JSON.parse((await valkey.get(`scan:template:${c.template_id}`))!) as {
      scribe_policy_args: unknown;
    };
    assert.deepEqual(stored.scribe_policy_args, c.final);
  } finally {
    valkey.disconnect();
  }
});
