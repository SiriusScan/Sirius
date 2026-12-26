import type {
  TemplateFormState,
  DetectionStepFormData,
  HashAlgorithm,
} from "~/types/templateBuilderTypes";
import type {
  Platform,
  Severity,
  DetectionLogic,
} from "~/types/agentTemplateTypes";
// @ts-expect-error - js-yaml types may not be available
import yaml from "js-yaml";

type YamlMap = Record<string, unknown>;

/** A plain number or date from the source, kept as written so 9.0 stays 9.0. */
class PlainScalar {
  constructor(readonly text: string) {}
  toString() {
    return this.text;
  }
  // js-yaml turns plain objects used as mapping keys into "[object Object]".
  // With its own tag, a numeric key goes through toString() instead.
  get [Symbol.toStringTag]() {
    return "PlainScalar";
  }
}

const schema = yaml.DEFAULT_SCHEMA.extend({
  implicit: [yaml.types.int, yaml.types.float, yaml.types.timestamp].map(
    (type: any) =>
      new yaml.Type(type.tag, {
        kind: "scalar",
        resolve: type.resolve,
        construct: (text: string) => new PlainScalar(text),
        instanceOf: PlainScalar,
        represent: (value: PlainScalar) => value.text,
      })
  ),
});

const isMap = (value: unknown): value is YamlMap =>
  !!value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  !(value instanceof PlainScalar);
const asMap = (value: unknown): YamlMap => (isMap(value) ? value : {});
const asList = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];
const asText = (value: unknown): string =>
  value === undefined || value === null ? "" : String(value);
const number = (value: number) => new PlainScalar(String(value));
const optionalList = (value: string[]) =>
  value && value.length > 0 ? value : undefined;

/** The info keys the form edits. */
function infoFields(form: TemplateFormState): YamlMap {
  return {
    name: form.name,
    severity: form.severity,
    description: form.description,
    author: form.author || undefined,
    version: form.version || undefined,
    cve: optionalList(form.cve),
    tags: optionalList(form.tags),
    references: optionalList(form.references),
  };
}

/** The step config keys the form edits. */
function configFields(step: DetectionStepFormData): YamlMap {
  switch (step.type) {
    case "file_hash":
      return { path: step.path, hash: step.hash, algorithm: step.algorithm };
    case "file_content":
      return {
        path: step.path,
        regex: step.regex,
        multiline: step.multiline || undefined,
      };
    case "version_cmd":
      return {
        command: step.command,
        regex: step.regex,
        exit_code:
          step.exitCode === undefined ? undefined : number(step.exitCode),
      };
  }
}

/** The step keys, other than config, that the form edits. */
function stepFields(step: DetectionStepFormData): YamlMap {
  return {
    type: step.type,
    platforms: optionalList(step.platforms),
    weight: number(step.weight),
  };
}

/**
 * Returns target with the form's values applied. A key the user did not change
 * keeps its original value, and keys the form does not know are kept.
 */
function mergeFields(target: unknown, before: YamlMap, after: YamlMap) {
  const result = { ...asMap(target) };
  for (const [key, value] of Object.entries(after)) {
    const unchanged = JSON.stringify(before[key]) === JSON.stringify(value);
    if (unchanged && result[key] !== undefined && result[key] !== null) {
      continue;
    }
    if (value === undefined) {
      delete result[key];
    } else {
      result[key] = value;
    }
  }
  return result;
}

function mergeStep(
  original: unknown,
  before: DetectionStepFormData | undefined,
  after: DetectionStepFormData
): YamlMap {
  const merged = mergeFields(
    original,
    before ? stepFields(before) : {},
    stepFields(after)
  );
  merged.config = mergeFields(
    merged.config,
    before ? configFields(before) : {},
    configFields(after)
  );
  return merged;
}

/**
 * Converts a TemplateFormState to YAML string format. When the form was loaded
 * from a template, its changes are merged into that template's document.
 */
export function convertFormToYAML(form: TemplateFormState): string {
  const doc = form.sourceYaml
    ? asMap(yaml.load(form.sourceYaml, { schema }))
    : {};
  const before = form.sourceYaml ? documentToForm(doc) : undefined;
  const detection = asMap(doc.detection);

  // Original steps keep their position: steps of a type the form does not
  // support are kept as they are, and steps deleted in the form are dropped.
  const steps: unknown[] = [];
  const remaining = [...form.detectionSteps];
  asList(detection.steps).forEach((original, index) => {
    const id = sourceStepId(index);
    const beforeStep = before?.detectionSteps.find((step) => step.id === id);
    if (!beforeStep) {
      steps.push(original);
      return;
    }
    const position = remaining.findIndex((step) => step.id === id);
    if (position < 0) return;
    const [step] = remaining.splice(position, 1);
    if (step) steps.push(mergeStep(original, beforeStep, step));
  });
  steps.push(...remaining.map((step) => mergeStep({}, undefined, step)));

  const merged = {
    ...mergeFields(doc, before ? { id: before.id } : {}, { id: form.id }),
    info: mergeFields(
      doc.info,
      before ? infoFields(before) : {},
      infoFields(form)
    ),
    detection: {
      ...mergeFields(
        detection,
        before ? { logic: before.detectionLogic } : {},
        { logic: form.detectionLogic }
      ),
      ...(steps.length > 0 || detection.steps ? { steps } : {}),
    },
  };

  return yaml.dump(merged, { schema, lineWidth: -1, noRefs: true }) as string;
}

/**
 * Generates a filename for the template
 */
export function generateTemplateFilename(templateId: string): string {
  return `${templateId}.yaml`;
}

const sourceStepId = (index: number) => `source-step-${index}`;

/**
 * Converts YAML content back to TemplateFormState for editing
 */
export function convertYAMLToForm(yamlContent: string): TemplateFormState {
  try {
    const parsed = yaml.load(yamlContent, { schema }) as unknown;
    if (!isMap(parsed)) {
      throw new Error("Invalid YAML content");
    }
    return { ...documentToForm(parsed), sourceYaml: yamlContent };
  } catch (error) {
    console.error("Failed to parse YAML template:", error);
    throw new Error(
      `Failed to parse template: ${
        error instanceof Error ? error.message : "Unknown error"
      }`
    );
  }
}

function documentToForm(doc: YamlMap): TemplateFormState {
  const info = asMap(doc.info);
  const detection = asMap(doc.detection);
  const detectionSteps: DetectionStepFormData[] = [];

  asList(detection.steps).forEach((value, index) => {
    const step = asMap(value);
    const config = asMap(step.config);
    const weight = Number(asText(step.weight) || 1);
    const common = {
      id: sourceStepId(index),
      platforms: asList(step.platforms).map(asText) as Platform[],
      weight: Number.isFinite(weight) ? weight : 1,
    };

    switch (step.type) {
      case "file_hash":
        detectionSteps.push({
          ...common,
          type: "file_hash",
          path: asText(config.path),
          hash: asText(config.hash),
          algorithm: (asText(config.algorithm) || "sha256") as HashAlgorithm,
        });
        break;

      case "file_content":
        detectionSteps.push({
          ...common,
          type: "file_content",
          path: asText(config.path),
          regex: asText(config.regex),
          multiline: config.multiline === true,
        });
        break;

      case "version_cmd": {
        const exitCode = asText(config.exit_code);
        detectionSteps.push({
          ...common,
          type: "version_cmd",
          command: asList(config.command).map(asText),
          regex: asText(config.regex),
          exitCode: exitCode === "" ? undefined : Number(exitCode),
        });
        break;
      }
    }
  });

  return {
    id: asText(doc.id),
    name: asText(info.name),
    description: asText(info.description),
    severity: (asText(info.severity) || "medium") as Severity,
    author: asText(info.author),
    version: asText(info.version) || "1.0",
    cve: asList(info.cve).map(asText),
    tags: asList(info.tags).map(asText),
    references: asList(info.references).map(asText),
    detectionLogic: (asText(detection.logic) || "all") as DetectionLogic,
    detectionSteps,
  };
}
