import assert from "node:assert/strict";
import test from "node:test";
// @ts-expect-error - js-yaml types may not be available
import yaml from "js-yaml";
import type { TemplateFormState } from "~/types/templateBuilderTypes";
import { initialFormState } from "~/types/templateBuilderTypes";
import { convertFormToYAML, convertYAMLToForm } from "./templateYaml";

const source = `id: CVE-2026-32746
info:
  name: "Example: check"
  severity: critical
  description: |
    First line.
    Second line.
  author: sirius
  version: 1.0
  created: 2026-03-01
  vulnerability_id: CVE-2026-32746
  risk_score: 9.0
  cvss_score: 9.8
  cvss_vector: "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H"
  cve: CVE-2026-32746
  cwe:
    - CWE-120
  tags: [network, 2026]
  remediation: Upgrade the package.
x_custom:
  keep: true
detection:
  logic: any
  timeout: 30
  steps:
    - type: package_version
      platforms: [linux]
      config:
        package: example
    - type: version_cmd
      platforms: [linux]
      weight: 0.9
      label: banner
      config:
        command: [example, --version]
        regex: 'v(\\d+)"x"'
        exit_code: 0
        timeout: 5
    - type: file_content
      config:
        path: /etc/example.conf
        regex: ^enabled
        multiline: false
        max_size: 1024
`;

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access */
const parse = (text: string): any => yaml.load(text);

void test("saving an unchanged template keeps every field and step", () => {
  const saved = convertFormToYAML(convertYAMLToForm(source));
  const expected = parse(source);
  // The form shows this default, so it is written out.
  expected.detection.steps[2].weight = 1;
  assert.deepEqual(parse(saved), expected);
  // Numbers and dates stay as written.
  assert.match(saved, /^ {2}version: 1\.0$/m);
  assert.match(saved, /^ {2}risk_score: 9\.0$/m);
  assert.match(saved, /^ {2}created: 2026-03-01$/m);
});

void test("form edits change only the edited fields", () => {
  const form = convertYAMLToForm(source);
  const [command, content] = form.detectionSteps;
  assert.ok(command?.type === "version_cmd" && content);
  // The builder keeps drafts as JSON.
  const edited = JSON.parse(
    JSON.stringify({
      ...form,
      name: "Renamed",
      tags: [],
      cve: ["CVE-2026-1", "CVE-2026-2"],
      detectionSteps: [
        { ...command, regex: 'new "\\d"', exitCode: undefined },
        {
          id: "step-1",
          type: "file_hash",
          path: "/bin/x",
          hash: "00",
          algorithm: "sha256",
          platforms: ["linux"],
          weight: 0.5,
        },
      ],
    }),
  ) as TemplateFormState;

  const saved = parse(convertFormToYAML(edited));
  const expected = parse(source);
  expected.info.name = "Renamed";
  expected.info.cve = ["CVE-2026-1", "CVE-2026-2"];
  delete expected.info.tags;
  expected.detection.steps[1].config.regex = 'new "\\d"';
  delete expected.detection.steps[1].config.exit_code;
  expected.detection.steps[2] = {
    type: "file_hash",
    platforms: ["linux"],
    weight: 0.5,
    config: { path: "/bin/x", hash: "00", algorithm: "sha256" },
  };
  assert.deepEqual(saved, expected);
});

void test("new templates round-trip through the form", () => {
  const form: TemplateFormState = {
    ...initialFormState,
    id: "new-check",
    name: 'A "quoted" name',
    description: "Line one\nC:\\path # not a comment",
    detectionSteps: [
      {
        id: "step-1",
        type: "version_cmd",
        command: ["x", "--version"],
        regex: "\\d+",
        exitCode: 0,
        platforms: ["linux"],
        weight: 1,
      },
    ],
  };
  const text = convertFormToYAML(form);
  assert.deepEqual(parse(text), {
    id: "new-check",
    info: {
      name: form.name,
      severity: "medium",
      description: form.description,
      version: "1.0",
    },
    detection: {
      logic: "all",
      steps: [
        {
          type: "version_cmd",
          platforms: ["linux"],
          weight: 1,
          config: { command: ["x", "--version"], regex: "\\d+", exit_code: 0 },
        },
      ],
    },
  });
  const reloaded = convertYAMLToForm(text);
  assert.equal(reloaded.version, "1.0");
  assert.equal(reloaded.description, form.description);
});

void test("non-mapping content is rejected", () => {
  assert.throws(() => convertYAMLToForm("- a"), /Invalid YAML content/);
});

void test("numeric mapping keys survive a save", () => {
  const source = [
    "id: keyed",
    "info:",
    "  name: Keyed",
    "x-codes:",
    "  0: ok",
    "  1: bad",
    "",
  ].join("\n");
  const form = convertYAMLToForm(source);
  const saved = parse(convertFormToYAML({ ...form, name: "Renamed" })) as Record<
    string,
    unknown
  >;
  assert.deepEqual(saved["x-codes"], { "0": "ok", "1": "bad" });
});
