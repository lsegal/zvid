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
import {
  CONSTANT_MODULES,
  importedNames,
  literalConsts,
  safeReason,
  VALIDATOR_MODULE,
  VALIDATORS,
} from "./guardrails/endpoint-safety.mjs";
import { lineOf, parseSource, unwrap } from "./guardrails/ts-ast.mjs";

export { CONSTANT_MODULES, VALIDATORS };

const appDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const allowlistPath = join(appDir, "scripts", "endpoint-sinks-allowlist.json");

const SOURCE_EXTENSIONS = /\.(ts|tsx)$/;
// Tests and their helpers don't ship.
const EXCLUDED_FILES =
  /(\.test\.[^.]+|\.d\.ts|-test-utils\.tsx?|-test-harness\.tsx?)$/;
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

// The `signaling` properties of a `WebrtcProvider` options literal.
function signalingProperties(options) {
  return options.properties.filter(
    (property) =>
      property.name &&
      ts.isIdentifier(property.name) &&
      property.name.text === "signaling",
  );
}

function recordProviderSignaling(node, record) {
  const options = node.arguments?.[2];
  if (!options) return;
  const literal = unwrap(options);
  if (!ts.isObjectLiteralExpression(literal)) {
    // Options built elsewhere can't be checked here.
    record("signaling", options, node);
    return;
  }
  for (const property of signalingProperties(literal)) {
    const value = ts.isPropertyAssignment(property)
      ? property.initializer
      : property.name;
    record("signaling", value, property);
  }
}

function recordConstructorSink(node, record) {
  const name = constructorName(node);
  if (name === "WebSocket" || name === "EventSource") {
    record(`new ${name}`, node.arguments?.[0], node);
  } else if (name === "WebrtcProvider") {
    recordProviderSignaling(node, record);
  }
}

function recordCallSink(node, record) {
  if (node.expression.kind === ts.SyntaxKind.ImportKeyword) {
    record("import()", node.arguments[0], node);
  } else if (isGlobalFetch(node.expression)) {
    // fetch(new Request(...)) and the like are no different.
    record("fetch", node.arguments[0], node);
  }
}

/** Every network sink in `text`, as `{ sink, argument, line, safe }`. */
export function findSinks(path, text) {
  const sourceFile = parseSource(path, text);
  const context = {
    imports: importedNames(sourceFile),
    literalConsts: literalConsts(sourceFile),
    isValidatorModule: VALIDATOR_MODULE.test(path.replace(/\.ts$/, "")),
  };
  const sinks = [];
  const record = (sink, argument, at) => {
    const line = lineOf(sourceFile, at);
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
      recordConstructorSink(node, record);
    } else if (ts.isCallExpression(node)) {
      recordCallSink(node, record);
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
  const { failures, stale, unexplained } = checkEndpointSinks(sinks, allowlist);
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
