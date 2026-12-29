#!/usr/bin/env node
// Fails when a network sink in app/src can be handed an endpoint that wasn't
// checked. Sinks are `new WebSocket(url)`, `new EventSource(url)`,
// `fetch(url)`, dynamic `import(url)` and the `signaling` list passed to
// `new WebrtcProvider`. Each one's URL must be:
//   - a string literal (or a template literal without substitutions),
//   - a constant imported from an allowlisted module (signaling-servers.ts,
//     ice-servers.ts) or a literal const in the same file, or
//   - the return value of a validator in src/endpoint-policy.ts.
// Anything else fails unless endpoint-sinks-allowlist.json records it, by
// file, sink and argument text, with the reason it can't carry a URL from
// the page URL, browser storage or an invite. Allowlist entries that no
// longer match a sink fail too, so the list only shrinks.
//
// Usage: node app/scripts/check-endpoint-sinks.mjs
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const appDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const allowlistPath = join(appDir, "scripts", "endpoint-sinks-allowlist.json");

export const VALIDATORS = new Set(["assertAllowedEndpoint", "allowedEndpoints"]);
const VALIDATOR_MODULE = /(^|\/)endpoint-policy(\.ts)?$/;
// Modules whose exported constants are reviewed, built-in endpoints.
export const CONSTANT_MODULES = [
  /(^|\/)signaling-servers(\.ts)?$/,
  /(^|\/)ice-servers(\.ts)?$/,
];

const SOURCE_EXTENSIONS = /\.(ts|tsx)$/;
// Tests and their helpers don't ship.
const EXCLUDED_FILES = /(\.test\.[^.]+|\.d\.ts|-test-utils\.tsx?|-test-harness\.tsx?)$/;
const EXCLUDED_DIRS = new Set([
  "component-test",
  "fixtures",
  "__fixtures__",
  "node_modules",
  "test",
  "__tests__",
]);

/** Paths of the checked source files under `root`, relative to `base`. */
export function collectSourceFiles(root, base = root) {
  const files = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      if (!EXCLUDED_DIRS.has(entry.name)) {
        files.push(...collectSourceFiles(path, base));
      }
    } else if (
      SOURCE_EXTENSIONS.test(entry.name) &&
      !EXCLUDED_FILES.test(entry.name)
    ) {
      files.push(relative(base, path).split(sep).join("/"));
    }
  }
  return files;
}

// Local names bound by `import { a, b as c } from "module"`, per module.
function importedNames(sourceFile) {
  const names = new Map();
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const module = statement.moduleSpecifier.text;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        names.set(element.name.text, {
          module,
          imported: (element.propertyName ?? element.name).text,
        });
      }
    }
  }
  return names;
}

// Top-level `const NAME = "literal"` declarations.
function literalConsts(sourceFile) {
  const names = new Set();
  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    if (!(statement.declarationList.flags & ts.NodeFlags.Const)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (
        ts.isIdentifier(declaration.name) &&
        declaration.initializer &&
        isLiteral(declaration.initializer)
      ) {
        names.add(declaration.name.text);
      }
    }
  }
  return names;
}

function isLiteral(node) {
  return (
    ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)
  );
}

function unwrap(node) {
  let current = node;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isSatisfiesExpression?.(current)
  ) {
    current = current.expression;
  }
  return current;
}

function rootIdentifier(node) {
  let current = unwrap(node);
  while (ts.isPropertyAccessExpression(current)) current = current.expression;
  return ts.isIdentifier(current) ? current.text : null;
}

/** Why `node` is a safe endpoint, or null when it isn't one. */
function safeReason(node, context) {
  const expression = unwrap(node);
  if (isLiteral(expression)) return "literal";
  if (ts.isCallExpression(expression)) {
    const callee = unwrap(expression.expression);
    if (ts.isIdentifier(callee) && VALIDATORS.has(callee.text)) {
      const binding = context.imports.get(callee.text);
      if (
        context.isValidatorModule ||
        (binding && VALIDATOR_MODULE.test(binding.module))
      ) {
        return "validator";
      }
    }
    return null;
  }
  const root = rootIdentifier(expression);
  if (!root) return null;
  if (context.literalConsts.has(root) && ts.isIdentifier(expression)) {
    return "literal";
  }
  const binding = context.imports.get(root);
  if (
    binding &&
    CONSTANT_MODULES.some((pattern) => pattern.test(binding.module))
  ) {
    return "allowlisted constant";
  }
  return null;
}

function isGlobalFetch(callee) {
  const target = unwrap(callee);
  if (ts.isIdentifier(target)) return target.text === "fetch";
  return (
    ts.isPropertyAccessExpression(target) &&
    target.name.text === "fetch" &&
    ts.isIdentifier(target.expression) &&
    ["window", "globalThis", "self"].includes(target.expression.text)
  );
}

function constructorName(node) {
  const target = unwrap(node.expression);
  if (ts.isIdentifier(target)) return target.text;
  if (ts.isPropertyAccessExpression(target)) return target.name.text;
  return null;
}

/** Every network sink in `text`, as `{ sink, argument, line, safe }`. */
export function findSinks(path, text) {
  const kind = path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    kind,
  );
  const context = {
    imports: importedNames(sourceFile),
    literalConsts: literalConsts(sourceFile),
    isValidatorModule: VALIDATOR_MODULE.test(path.replace(/\.ts$/, "")),
  };
  const sinks = [];
  const record = (sink, argument, at) => {
    const line =
      sourceFile.getLineAndCharacterOfPosition(at.getStart(sourceFile)).line +
      1;
    const argumentText = argument
      ? argument.getText(sourceFile).replace(/\s+/g, " ")
      : "";
    sinks.push({
      file: path,
      sink,
      argument: argumentText,
      line,
      safe: argument ? safeReason(argument, context) : null,
    });
  };

  const visit = (node) => {
    if (ts.isNewExpression(node)) {
      const name = constructorName(node);
      if (name === "WebSocket" || name === "EventSource") {
        record(`new ${name}`, node.arguments?.[0], node);
      } else if (name === "WebrtcProvider") {
        const options = node.arguments?.[2];
        if (options && ts.isObjectLiteralExpression(unwrap(options))) {
          for (const property of unwrap(options).properties) {
            if (
              property.name &&
              ts.isIdentifier(property.name) &&
              property.name.text === "signaling"
            ) {
              const value = ts.isPropertyAssignment(property)
                ? property.initializer
                : property.name;
              record("signaling", value, property);
            }
          }
        } else if (options) {
          // Options built elsewhere can't be checked here.
          record("signaling", options, node);
        }
      }
    } else if (ts.isCallExpression(node)) {
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        record("import()", node.arguments[0], node);
      } else if (isGlobalFetch(node.expression)) {
        const argument = node.arguments[0];
        // fetch(new Request(...)) and the like are no different.
        record("fetch", argument, node);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return sinks;
}

function entryKey({ file, sink, argument }) {
  return `${file}\u0000${sink}\u0000${argument}`;
}

/**
 * Compares the sinks found against the allowlist. Returns the sinks that
 * fail and the allowlist entries that no longer match a sink.
 */
export function checkEndpointSinks(sinks, allowlist) {
  const allowed = new Map(allowlist.map((entry) => [entryKey(entry), entry]));
  const used = new Set();
  const failures = [];
  for (const sink of sinks) {
    if (sink.safe) continue;
    const key = entryKey(sink);
    if (allowed.has(key)) {
      used.add(key);
      continue;
    }
    failures.push(sink);
  }
  const stale = allowlist.filter((entry) => !used.has(entryKey(entry)));
  const unexplained = allowlist.filter(
    (entry) => typeof entry.reason !== "string" || !entry.reason.trim(),
  );
  return { failures, stale, unexplained };
}

function main() {
  const srcDir = join(appDir, "src");
  const sinks = collectSourceFiles(srcDir, appDir).flatMap((path) =>
    findSinks(path, readFileSync(join(appDir, path), "utf8")),
  );
  const allowlist = JSON.parse(readFileSync(allowlistPath, "utf8"));
  const { failures, stale, unexplained } = checkEndpointSinks(
    sinks,
    allowlist,
  );
  for (const sink of failures) {
    console.error(
      `app/${sink.file}:${sink.line}: ${sink.sink}(${sink.argument}) takes an unchecked endpoint. Pass a literal, a constant from signaling-servers.ts or ice-servers.ts, or the result of assertAllowedEndpoint/allowedEndpoints (src/endpoint-policy.ts).`,
    );
  }
  for (const entry of stale) {
    console.error(
      `app/scripts/endpoint-sinks-allowlist.json: no ${entry.sink}(${entry.argument}) left in app/${entry.file}; remove the entry.`,
    );
  }
  for (const entry of unexplained) {
    console.error(
      `app/scripts/endpoint-sinks-allowlist.json: ${entry.sink}(${entry.argument}) in app/${entry.file} needs a reason.`,
    );
  }
  if (failures.length || stale.length || unexplained.length) {
    process.exitCode = 1;
    return;
  }
  console.log(
    `check-endpoint-sinks: ${sinks.length} network sinks checked, ${allowlist.length} allowlisted.`,
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
