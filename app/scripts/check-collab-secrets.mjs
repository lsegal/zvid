#!/usr/bin/env node
// Fails when a collaboration share could start without a high-entropy
// secret (#2364):
//
// - Every collaboration provider constructor (`new WebrtcProvider(...)`, and
//   any other on PROVIDER_CONSTRUCTORS) must take its `password` straight
//   from `requireShareSecret(...)`, never from an optional, trimmed-or-
//   `undefined` or literal expression.
// - In the collaboration and share modules, every room or secret generator
//   must reach `crypto.getRandomValues` on a buffer of at least 16 bytes, and
//   nothing may use `Math.random` or truncate a `randomUUID()`.
//
// Run from anywhere: `node app/scripts/check-collab-secrets.mjs`.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const APP_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const SOURCE_DIR = path.join(APP_DIR, "src");

// Constructors that open a shared collaboration channel.
export const PROVIDER_CONSTRUCTORS = new Set(["WebrtcProvider"]);
export const SECRET_HELPER = "requireShareSecret";
export const MIN_RANDOM_BYTES = 16;

// Functions that mint a room name, ID, secret, password or token.
const GENERATOR_NAME =
  /^(generate|build|create|make|new|random)\w*(room|roomname|roomid|secret|password|token)$/i;
const TRUNCATING_METHODS = new Set(["slice", "substring", "substr"]);
const BYTE_ARRAYS = new Set(["Uint8Array", "Int8Array", "Uint8ClampedArray"]);

// The collaboration and share modules: collaboration*.ts, share-*.ts,
// app/collaboration-config.ts and the useCollaboration hooks.
export function isScopedFile(relativePath) {
  const normalized = relativePath.split(path.sep).join("/");
  if (/\.test\.[cm]?[jt]sx?$/.test(normalized)) {
    return false;
  }
  const base = path.posix.basename(normalized);
  return (
    /^collaboration/i.test(base) ||
    /^useCollaboration/.test(base) ||
    /^share-/.test(base)
  );
}

function scriptKind(fileName) {
  return fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
}

function walk(node, visit) {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

function calleeName(expression) {
  if (ts.isIdentifier(expression)) {
    return expression.text;
  }
  if (ts.isPropertyAccessExpression(expression)) {
    return expression.name.text;
  }
  return null;
}

function unwrap(expression) {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function isMathRandom(node) {
  return (
    ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === "Math" &&
    node.name.text === "random"
  );
}

function containsRandomUuid(node) {
  let found = false;
  walk(node, (child) => {
    if (
      ts.isCallExpression(child) &&
      calleeName(child.expression) === "randomUUID"
    ) {
      found = true;
    }
  });
  return found;
}

function location(sourceFile, node) {
  const { line, character } = sourceFile.getLineAndCharacterOfPosition(
    node.getStart(sourceFile),
  );
  return `${line + 1}:${character + 1}`;
}

// The value of a `password` property in an options object literal, or null
// when the object has none.
function passwordInitializer(objectLiteral) {
  for (const property of objectLiteral.properties) {
    const name = property.name;
    const isPassword =
      name &&
      ((ts.isIdentifier(name) && name.text === "password") ||
        (ts.isStringLiteral(name) && name.text === "password"));
    if (!isPassword) {
      continue;
    }
    if (ts.isPropertyAssignment(property)) {
      return property.initializer;
    }
    // `{ password }` shorthand or a method: not a helper call.
    return property;
  }
  return null;
}

function checkProviderPassword(sourceFile, node, problems) {
  const name = calleeName(node.expression);
  if (!name || !PROVIDER_CONSTRUCTORS.has(name)) {
    return;
  }
  const where = location(sourceFile, node);
  const options = node.arguments?.[2] && unwrap(node.arguments[2]);
  if (!options || !ts.isObjectLiteralExpression(options)) {
    problems.push(
      `${where} new ${name}(...) needs an options object literal whose password is ${SECRET_HELPER}(...)`,
    );
    return;
  }
  const password = passwordInitializer(options);
  if (!password) {
    problems.push(`${where} new ${name}(...) has no password`);
    return;
  }
  const value = ts.isPropertyAssignment(password)
    ? password.initializer
    : password;
  const call = ts.isExpression(value) ? unwrap(value) : value;
  if (
    !ts.isCallExpression(call) ||
    !ts.isIdentifier(call.expression) ||
    call.expression.text !== SECRET_HELPER ||
    call.questionDotToken
  ) {
    problems.push(
      `${where} new ${name}(...) password must be ${SECRET_HELPER}(...), not \`${value.getText(sourceFile)}\``,
    );
  }
}

// Top-level and nested function declarations, and functions assigned to a
// `const`, by name.
function collectFunctions(sourceFile) {
  const functions = new Map();
  walk(sourceFile, (node) => {
    if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      functions.set(node.name.text, node);
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      (ts.isArrowFunction(unwrap(node.initializer)) ||
        ts.isFunctionExpression(unwrap(node.initializer)))
    ) {
      functions.set(node.name.text, unwrap(node.initializer));
    }
  });
  return functions;
}

// `const NAME = <number>` declarations anywhere in the file.
function collectConstants(sourceFile) {
  const constants = new Map();
  walk(sourceFile, (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isVariableDeclarationList(node.parent) &&
      node.parent.flags & ts.NodeFlags.Const
    ) {
      constants.set(node.name.text, node.initializer);
    }
  });
  return constants;
}

function enclosingFunction(node) {
  let current = node.parent;
  while (current) {
    if (ts.isFunctionLike(current)) {
      return current;
    }
    current = current.parent;
  }
  return null;
}

function functionName(fn) {
  if (fn.name && ts.isIdentifier(fn.name)) {
    return fn.name.text;
  }
  if (
    fn.parent &&
    ts.isVariableDeclaration(fn.parent) &&
    ts.isIdentifier(fn.parent.name)
  ) {
    return fn.parent.name.text;
  }
  return null;
}

// Every call to `name` in the file.
function callsTo(sourceFile, name) {
  const calls = [];
  walk(sourceFile, (node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === name
    ) {
      calls.push(node);
    }
  });
  return calls;
}

// The smallest value `expression` can have when it is a number the file
// fixes statically, or null when it is not. A function parameter resolves
// to the smallest argument passed for it anywhere in the file.
function minimumNumber(context, expression, scope, seen = new Set()) {
  const node = unwrap(expression);
  if (ts.isNumericLiteral(node)) {
    return Number(node.text);
  }
  if (!ts.isIdentifier(node) || seen.has(node.text)) {
    return null;
  }
  const nextSeen = new Set(seen).add(node.text);

  const fn = scope && enclosingFunction(scope);
  if (fn) {
    const index = fn.parameters.findIndex(
      (parameter) =>
        ts.isIdentifier(parameter.name) && parameter.name.text === node.text,
    );
    if (index !== -1) {
      const name = functionName(fn);
      const calls = name ? callsTo(context.sourceFile, name) : [];
      if (calls.length === 0) {
        return null;
      }
      let smallest = Number.POSITIVE_INFINITY;
      for (const call of calls) {
        const argument = call.arguments[index];
        const value = argument
          ? minimumNumber(context, argument, call, nextSeen)
          : null;
        if (value === null) {
          return null;
        }
        smallest = Math.min(smallest, value);
      }
      return smallest;
    }
  }

  const constant = context.constants.get(node.text);
  return constant ? minimumNumber(context, constant, constant, nextSeen) : null;
}

// Bytes in the buffer passed to `crypto.getRandomValues`, when the file
// fixes them statically.
function randomBufferBytes(context, argument) {
  let node = unwrap(argument);
  if (ts.isIdentifier(node)) {
    const declaration = context.constants.get(node.text);
    if (!declaration) {
      return null;
    }
    node = unwrap(declaration);
  }
  if (
    ts.isNewExpression(node) &&
    ts.isIdentifier(node.expression) &&
    BYTE_ARRAYS.has(node.expression.text) &&
    node.arguments?.length === 1
  ) {
    return minimumNumber(context, node.arguments[0], node.arguments[0]);
  }
  return null;
}

function isGetRandomValues(node) {
  return (
    ts.isCallExpression(node) &&
    calleeName(node.expression) === "getRandomValues"
  );
}

// True when `fn` calls `crypto.getRandomValues` on at least 16 bytes,
// directly or through another function in the same file.
function reachesStrongRandom(context, fn, seen = new Set()) {
  if (seen.has(fn)) {
    return false;
  }
  seen.add(fn);
  let strong = false;
  walk(fn.body ?? fn, (node) => {
    if (strong || !ts.isCallExpression(node)) {
      return;
    }
    if (isGetRandomValues(node)) {
      const bytes = node.arguments[0]
        ? randomBufferBytes(context, node.arguments[0])
        : null;
      if (bytes !== null && bytes >= MIN_RANDOM_BYTES) {
        strong = true;
      }
      return;
    }
    const name = ts.isIdentifier(node.expression) ? node.expression.text : null;
    const callee = name ? context.functions.get(name) : null;
    if (callee && reachesStrongRandom(context, callee, seen)) {
      strong = true;
    }
  });
  return strong;
}

function checkScopedRandomness(sourceFile, problems) {
  const context = {
    sourceFile,
    functions: collectFunctions(sourceFile),
    constants: collectConstants(sourceFile),
  };

  walk(sourceFile, (node) => {
    if (isMathRandom(node)) {
      problems.push(
        `${location(sourceFile, node)} Math.random is not allowed in collaboration or share code; use crypto.getRandomValues`,
      );
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      TRUNCATING_METHODS.has(node.expression.name.text) &&
      containsRandomUuid(node.expression.expression)
    ) {
      problems.push(
        `${location(sourceFile, node)} truncating randomUUID() leaves too few random bits; use crypto.getRandomValues with at least ${MIN_RANDOM_BYTES} bytes`,
      );
    }
    if (isGetRandomValues(node)) {
      const bytes = node.arguments[0]
        ? randomBufferBytes(context, node.arguments[0])
        : null;
      if (bytes === null || bytes < MIN_RANDOM_BYTES) {
        problems.push(
          `${location(sourceFile, node)} crypto.getRandomValues must fill a byte array of at least ${MIN_RANDOM_BYTES} bytes${bytes === null ? " that this file fixes statically" : ` (got ${bytes})`}`,
        );
      }
    }
  });

  for (const [name, fn] of context.functions) {
    if (GENERATOR_NAME.test(name) && !reachesStrongRandom(context, fn)) {
      problems.push(
        `${location(sourceFile, fn)} ${name} must draw at least ${MIN_RANDOM_BYTES} bytes from crypto.getRandomValues`,
      );
    }
  }
}

// Problems in one source file, as "line:column message" strings.
export function checkSource(fileName, text, { scoped } = {}) {
  const sourceFile = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKind(fileName),
  );
  const problems = [];
  walk(sourceFile, (node) => {
    if (ts.isNewExpression(node)) {
      checkProviderPassword(sourceFile, node, problems);
    }
  });
  if (scoped ?? isScopedFile(fileName)) {
    checkScopedRandomness(sourceFile, problems);
  }
  return problems;
}

function listSources(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...listSources(fullPath));
    } else if (
      /\.tsx?$/.test(entry.name) &&
      !/\.d\.ts$/.test(entry.name) &&
      !/\.test\.tsx?$/.test(entry.name)
    ) {
      files.push(fullPath);
    }
  }
  return files;
}

// Problems across app/src, each prefixed with its path relative to app/.
export function checkTree(root = SOURCE_DIR) {
  const problems = [];
  for (const file of listSources(root)) {
    const relative = path.relative(APP_DIR, file);
    const text = readFileSync(file, "utf8");
    // Only parse files that can break a rule.
    const namesProvider = [...PROVIDER_CONSTRUCTORS].some((name) =>
      text.includes(name),
    );
    if (!namesProvider && !isScopedFile(relative)) {
      continue;
    }
    for (const problem of checkSource(relative, text)) {
      problems.push(`${relative}:${problem}`);
    }
  }
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = checkTree();
  if (problems.length > 0) {
    console.error("Collaboration secret policy failed (#2364):");
    for (const problem of problems) {
      console.error(`  ${problem}`);
    }
    process.exit(1);
  }
  console.log("Collaboration secret policy passed.");
}
