import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import {
  buildSchema,
  type GraphQLObjectType,
  type GraphQLSchema,
  isEnumType,
  parse,
  validate,
} from "graphql";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..", "..", "..", "..");
const tool = join(root, "scripts", "devflow");
const gqlDir = join(tool, "linear", "gql");
const read = (path: string) => readFileSync(path, "utf8");
const subset = buildSchema(read(join(root, "tests/repo/devflow/fake/linear-subset.graphql")));
const published = process.env.DEVFLOW_SCHEMA_FILE;

/** Every export of every file in gql/, found by reading the folder. */
const operations = (
  await Promise.all(
    readdirSync(gqlDir).map(async (file) => {
      const module = (await import(pathToFileURL(join(gqlDir, file)).href)) as object;
      return Object.entries(module).map(([name, text]) => ({ name: `${file} ${name}`, text }));
    }),
  )
).flat();

const problems = (schema: GraphQLSchema, text: string) =>
  validate(schema, parse(text)).map((e) => e.message);

/** The types, fields, arguments and values of `small` that `full` does not have as they are. */
function differences(small: GraphQLSchema, full: GraphQLSchema): string[] {
  const out: string[] = [];
  for (const [name, type] of Object.entries(small.getTypeMap())) {
    if (name.startsWith("__")) continue;
    const other = full.getType(name);
    if (!other || other.constructor !== type.constructor) {
      out.push(`${name}: no such type`);
      continue;
    }
    if (isEnumType(type)) {
      const known = new Set((other as typeof type).getValues().map((v) => v.name));
      for (const v of type.getValues()) if (!known.has(v.name)) out.push(`${name}.${v.name}`);
      continue;
    }
    if (!("getFields" in type)) continue;
    const theirs = (other as GraphQLObjectType).getFields();
    for (const field of Object.values((type as GraphQLObjectType).getFields())) {
      const match = theirs[field.name];
      if (!match || String(match.type) !== String(field.type)) {
        out.push(`${name}.${field.name}: ${field.type} (published: ${match?.type})`);
        continue;
      }
      if (!("args" in field) || !("args" in match)) continue;
      for (const arg of field.args) {
        const their = match.args.find((a) => a.name === arg.name);
        if (String(their?.type) !== String(arg.type))
          out.push(`${name}.${field.name}(${arg.name})`);
      }
      for (const arg of match.args) {
        const required = String(arg.type).endsWith("!") && arg.defaultValue === undefined;
        if (required && !field.args.some((a) => a.name === arg.name)) {
          out.push(`${name}.${field.name}: the required argument ${arg.name} is missing`);
        }
      }
    }
  }
  return out;
}

describe("the GraphQL texts", () => {
  it("are exported strings, and there are some", () => {
    expect(operations.length).toBeGreaterThan(5);
    for (const { name, text } of operations) expect(typeof text, name).toBe("string");
  });

  it.each(operations)("$name is valid against the subset and names its operation", ({ text }) => {
    expect(problems(subset, text as string)).toEqual([]);
    expect(text).toMatch(/^\s*(query|mutation) [A-Za-z]\w*/);
  });

  it("a wrong field fails", () => {
    expect(problems(subset, "query Bad { viewer { nope } }")).toEqual([
      expect.stringContaining('Cannot query field "nope" on type "User"'),
    ]);
  });

  it("the subset covers the queries and mutations of the whole request", () => {
    const fields = (type: "Query" | "Mutation") =>
      Object.keys(
        (type === "Query" ? subset.getQueryType() : subset.getMutationType())?.getFields() ?? {},
      );
    expect(fields("Query")).toEqual(
      expect.arrayContaining(
        "viewer organization teams users workflowStates issues issue comments documents projects projectMilestones projectUpdates projectStatuses issueLabels issueRelations".split(
          " ",
        ),
      ),
    );
    expect(fields("Mutation")).toEqual(
      expect.arrayContaining(
        "issueCreate issueUpdate commentCreate issueRelationCreate documentCreate documentUpdate issueLabelCreate projectCreate projectUpdate projectUpdateCreate projectMilestoneCreate".split(
          " ",
        ),
      ),
    );
  });
});

describe("the comparison with a published schema", () => {
  const full = buildSchema(
    "type Query { a(id: String!, n: Int): String! b: Int } enum E { x y } type T { e: E }",
  );
  const of = (sdl: string) => differences(buildSchema(sdl), full);

  it("accepts a true subset", () => {
    expect(of("type Query { a(id: String!): String! } enum E { x } type T { e: E }")).toEqual([]);
  });

  it("flags a wrong type, a made-up field, argument, value and a missing required argument", () => {
    expect(of("type Query { a(id: String!): String }")).toEqual([
      "Query.a: String (published: String!)",
    ]);
    expect(of("type Query { c: Int }")).toEqual(["Query.c: Int (published: undefined)"]);
    expect(of("type Query { b(z: Int): Int }")).toEqual(["Query.b(z)"]);
    expect(of("type Query { a: String! }")).toEqual([
      "Query.a: the required argument id is missing",
    ]);
    expect(of("type Query { b: Int } enum E { z }")).toEqual(["E.z"]);
    expect(of("type Query { b: Int } type U { b: Int }")).toEqual(["U: no such type"]);
  });
});

describe.runIf(published)("Linear's published schema (DEVFLOW_SCHEMA_FILE)", () => {
  const full = () => buildSchema(read(published as string));

  it("has every type and field of the subset, with the same type", () => {
    expect(differences(subset, full())).toEqual([]);
  });

  it("accepts every GraphQL text", () => {
    const schema = full();
    for (const { name, text } of operations) {
      expect(problems(schema, text as string), name).toEqual([]);
    }
  });
});

// ---------- where the code may look and write ----------

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory()
      ? sources(join(dir, d.name))
      : d.name.endsWith(".ts")
        ? [join(dir, d.name)]
        : [],
  );

const GRAPHQL_TEXT =
  /\b(query|mutation|subscription)\s+[A-Za-z_]\w*\s*[({]|[`"']\s*(query|mutation)\s*[({]/;

/** The imports of a file that are neither `node:` nor a file of the tool with its extension. */
function strayImports(file: string, text: string): string[] {
  // Not after a quote: there "from" is a text of the program, not the word of an import.
  const specifiers = [
    ...text.matchAll(/(?:(?<!["'])\bfrom\s*|\bimport\s*\(?\s*)["']([^"']+)["']/g),
  ];
  return specifiers
    .map((m) => m[1] as string)
    .filter((s) => {
      if (s.startsWith("node:")) return false;
      if (!s.startsWith(".") || !s.endsWith(".ts")) return true;
      const target = resolve(dirname(file), s);
      return relative(tool, target).startsWith(`..${sep}`) || !existsSync(target);
    });
}

describe("the tool's source", () => {
  const files = sources(tool);
  const outside = files.filter((f) => !f.startsWith(gqlDir + sep));

  it("has no GraphQL text outside linear/gql/", () => {
    expect(outside.length).toBeGreaterThan(0);
    expect(outside.filter((f) => GRAPHQL_TEXT.test(read(f)))).toEqual([]);
    expect(GRAPHQL_TEXT.test("const q = `query Ping { viewer }`;")).toBe(true);
    expect(GRAPHQL_TEXT.test('const q = "mutation($id: ID!) { x }";')).toBe(true);
  });

  it("imports only node: built-ins and its own files", () => {
    for (const file of files) expect(strayImports(file, read(file)), file).toEqual([]);
    const probe = join(tool, "linear", "probe.ts");
    const bad = [
      'import a from "graphql";',
      'import b from "../../team/x.ts";',
      'await import("fs");',
      'const fields = ["from", "state"];',
    ];
    expect(strayImports(probe, bad.join("\n"))).toEqual(["graphql", "../../team/x.ts", "fs"]);
  });
});
