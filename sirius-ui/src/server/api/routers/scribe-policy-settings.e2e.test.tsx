/**
 * Cross-repository profile settings test, driven by
 * testing/scribe-policy-settings/run. Skipped unless POLICY_E2E_CASES is set.
 *
 * The scanner has already published its catalog to ValKey. This test reads it
 * through the real store router, edits a profile the way the editor does,
 * saves and reopens it through the real templates router and Community API,
 * and leaves the stored profile for the scanner's admission check.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Session } from "next-auth";

const casesPath = process.env.POLICY_E2E_CASES;
const caseName = process.env.POLICY_E2E_CASE ?? "";

interface PolicyE2ECase {
  template_id: string;
  include_defaults: boolean;
  selected: string[];
  modules: Record<string, { policy_args: Record<string, unknown> }>;
  initial: Record<string, Record<string, string | number | boolean>>;
  edits: [string, string, string][];
  final: Record<string, Record<string, string | number | boolean>>;
}

void test("editor settings reach the API and reopen with exact types", { skip: !casesPath }, async () => {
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
  ] =
    await Promise.all([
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
    const session = { user: { id: "e2e" }, expires: "2099-01-01T00:00:00Z" } as Session;
    // A signed-in Community operator, resolved as the request context does.
    const principal = await resolvePrincipal(communityPrincipalResolver, { session });
    const caller = createTRPCRouter({ store: storeRouter, templates: templatesRouter }).createCaller(
      createInnerTRPCContext({ session, principal })
    );

    // 1. Catalog published by the scanner, read through the module router.
    const catalog = await caller.store.getScribeModules();
    assert.equal(catalog.available, true);
    const byId = new Map(catalog.modules.map((m) => [m.id, m]));
    for (const [id, module] of Object.entries(c.modules)) {
      const published = byId.get(id);
      assert.ok(published, `${id} was not published`);
      assert.equal(published.policyArgs.length, Object.keys(module.policy_args).length);
      for (const declaration of published.policyArgs) {
        assert.notEqual(declaration.type, "unsupported", `${id}.${declaration.name} is not editable`);
      }
    }

    // 2. The editor: selection, then each setting entered through its control.
    const refs = buildEnabledScriptRefs({
      nseRefs: [],
      scribeIds: c.selected,
      includeDefaults: c.include_defaults,
      defaultsSupported: catalog.available,
      storedIncludesDefaults: false,
    });
    const enter = (
      args: Record<string, Record<string, string | number | boolean>>,
      moduleId: string,
      name: string,
      input: string
    ) => {
      const declaration = byId.get(moduleId)!.policyArgs.find((d) => d.name === name);
      assert.ok(declaration, `${moduleId}.${name} is not declared`);
      return policy.setPolicyArg(args, moduleId, name, policy.policyArgInputValue(declaration, input));
    };
    const save = (args: Record<string, Record<string, string | number | boolean>>) => {
      const payload = policy.buildPolicyArgsPayload(args, refs);
      assert.deepEqual(policy.reviewPolicyArgs(payload, refs, byId), { errors: [], warnings: [] });
      return {
        id: c.template_id,
        name: `Policy settings ${caseName}`,
        description: "Cross-repository settings fixture",
        type: "custom" as const,
        enabled_scripts: refs,
        scribe_policy_args: payload,
        scan_options: {
          scan_types: ["vulnerability"],
          port_range: "",
          aggressive: false,
          max_retries: 2,
          parallel: true,
        },
      };
    };
    const reopen = async () => {
      const saved = await caller.templates.getTemplate({ id: c.template_id });
      assert.ok(saved);
      assert.deepEqual(partitionScriptRefs(saved.enabled_scripts).scribe, c.selected);
      return policy.readSavedPolicyArgs(saved.scribe_policy_args);
    };

    // Every setting being entered is an enabled control, not a read-only row.
    const html = renderToStaticMarkup(
      <ScribePolicySettings
        modules={catalog.modules}
        catalogLoaded
        enabledScripts={refs}
        args={c.final}
        onChange={() => undefined}
      />
    );
    for (const [moduleId, values] of Object.entries(c.final)) {
      for (const name of Object.keys(values)) {
        const control = new RegExp(`<(input|button)[^>]*id="scribe-policy-${moduleId}-${name}"[^>]*>`).exec(html);
        assert.ok(control, `${moduleId}.${name} has no control`);
        assert.doesNotMatch(control[0], / disabled=""/, `${moduleId}.${name} is disabled`);
      }
    }
    assert.doesNotMatch(html, /text-red-400/, "a final value is flagged as invalid");
    assert.doesNotMatch(html, /cannot be set from this editor/);

    let args: Record<string, Record<string, string | number | boolean>> = {};
    for (const [moduleId, values] of Object.entries(c.initial)) {
      for (const [name, value] of Object.entries(values)) {
        args = enter(args, moduleId, name, String(value));
      }
    }
    assert.deepEqual(args, c.initial);
    await caller.templates.createTemplate(save(args));
    args = await reopen();
    assert.deepEqual(args, c.initial);

    // 3. Edit the reopened profile and save it again.
    for (const [moduleId, name, input] of c.edits) {
      args = enter(args, moduleId, name, input);
    }
    await caller.templates.updateTemplate(save(args));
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
