import type { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";

/**
 * Validation of connector tool arguments against the server's JSON schema, with Swedish
 * messages and the field path kept machine-readable (zod issue path → JSON pointer).
 *
 * Uses the Ajv instance inside the SDK's AjvJsonSchemaValidator (same options as the SDK:
 * allErrors, formats) so the hub needs no Ajv dependency of its own. If a future SDK hides
 * it, validation falls back to the SDK's English summary as a single issue.
 */

export interface SchemaIssue {
  path: (string | number)[];
  message: string;
}

interface AjvError {
  instancePath: string;
  schemaPath: string;
  keyword: string;
  params: Record<string, unknown>;
  message?: string;
}
interface AjvLike {
  compile(schema: unknown): ((data: unknown) => boolean) & { errors?: AjvError[] | null };
}

const TYPE_SV: Record<string, string> = {
  string: "text",
  number: "ett tal",
  integer: "ett heltal",
  boolean: "sant eller falskt",
  object: "ett objekt",
  array: "en lista",
  null: "tomt (null)",
};
const FORMAT_SV: Record<string, string> = {
  email: "en e-postadress",
  uri: "en adress (URL)",
  url: "en adress (URL)",
  "date-time": "datum och tid (ISO 8601)",
  date: "ett datum (ÅÅÅÅ-MM-DD)",
  time: "en tid",
  uuid: "ett UUID",
  ipv4: "en IPv4-adress",
  ipv6: "en IPv6-adress",
  hostname: "ett värdnamn",
};

function typeName(t: unknown): string {
  const list = Array.isArray(t) ? t : [t];
  return list.map((x) => TYPE_SV[String(x)] ?? String(x)).join(" eller ");
}

function plural(n: unknown, one: string, many: string): string {
  return Number(n) === 1 ? one : many;
}

/** One Ajv error in Swedish. */
export function swedishMessage(e: AjvError): string {
  const p = e.params;
  switch (e.keyword) {
    case "required":
      return "Fältet är obligatoriskt.";
    case "type":
      return `Ska vara ${typeName(p.type)}.`;
    case "enum":
      return `Ska vara ett av: ${(p.allowedValues as unknown[] | undefined)?.map((v) => JSON.stringify(v)).join(", ") ?? "de tillåtna värdena"}.`;
    case "const":
      return `Ska vara ${JSON.stringify(p.allowedValue)}.`;
    case "minLength":
      return `Ska vara minst ${p.limit} ${plural(p.limit, "tecken", "tecken")}.`;
    case "maxLength":
      return `Får vara högst ${p.limit} tecken.`;
    case "minimum":
      return `Ska vara minst ${p.limit}.`;
    case "maximum":
      return `Får vara högst ${p.limit}.`;
    case "exclusiveMinimum":
      return `Ska vara större än ${p.limit}.`;
    case "exclusiveMaximum":
      return `Ska vara mindre än ${p.limit}.`;
    case "multipleOf":
      return `Ska vara en multipel av ${p.multipleOf}.`;
    case "pattern":
      return "Har fel format.";
    case "format":
      return `Ska vara ${FORMAT_SV[String(p.format)] ?? `i formatet ${p.format}`}.`;
    case "additionalProperties":
      return "Fältet är inte tillåtet.";
    case "minItems":
      return `Ska ha minst ${p.limit} ${plural(p.limit, "element", "element")}.`;
    case "maxItems":
      return `Får ha högst ${p.limit} element.`;
    case "uniqueItems":
      return "Värdena i listan får inte upprepas.";
    case "minProperties":
      return `Ska ha minst ${p.limit} fält.`;
    case "maxProperties":
      return `Får ha högst ${p.limit} fält.`;
    case "anyOf":
    case "oneOf":
      return "Matchar inget av de tillåtna formaten.";
    case "not":
      return "Värdet är inte tillåtet.";
    case "dependentRequired":
    case "dependencies":
      return `Kräver också fältet ${p.missingProperty}.`;
    default:
      return `Ogiltigt värde (${e.keyword}).`;
  }
}

function pointerToPath(pointer: string): (string | number)[] {
  if (!pointer) return [];
  return pointer
    .split("/")
    .slice(1)
    .map((seg) => seg.replace(/~1/g, "/").replace(/~0/g, "~"))
    .map((seg) => (/^(0|[1-9]\d*)$/.test(seg) ? Number(seg) : seg));
}

/** The field an error is about: for required/additionalProperties, the missing/extra field. */
export function issueFromAjv(e: AjvError): SchemaIssue {
  const path = pointerToPath(e.instancePath);
  if (e.keyword === "required" && typeof e.params.missingProperty === "string") path.push(e.params.missingProperty);
  if (e.keyword === "additionalProperties" && typeof e.params.additionalProperty === "string") {
    path.push(e.params.additionalProperty);
  }
  return { path, message: swedishMessage(e) };
}

export function compileSchema(validator: AjvJsonSchemaValidator, schema: Record<string, unknown>): (v: unknown) => SchemaIssue[] {
  const ajv = (validator as unknown as { _ajv?: AjvLike })._ajv;
  if (ajv && typeof ajv.compile === "function") {
    const check = ajv.compile(schema);
    return (v) => {
      if (check(v)) return [];
      // anyOf/oneOf also report each branch's errors; the summary entry is enough.
      const errors = check.errors ?? [];
      const unions = errors.filter((e) => e.keyword === "anyOf" || e.keyword === "oneOf").map((e) => `${e.schemaPath}/`);
      return errors.filter((e) => !unions.some((u) => e.schemaPath.startsWith(u))).map(issueFromAjv);
    };
  }
  const check = validator.getValidator(schema as never);
  return (v) => {
    const r = check(v);
    return r.valid ? [] : [{ path: [], message: r.errorMessage ?? "Ogiltiga argument." }];
  };
}
