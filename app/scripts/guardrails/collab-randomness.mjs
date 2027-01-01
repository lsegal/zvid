// The randomness rules of check-collab-secrets.mjs for collaboration and
// share modules: no Math.random, no truncated randomUUID(), and every room
// or secret generator draws enough bytes from crypto.getRandomValues.
import ts from "typescript";
import {
  collectConstants,
  collectFunctions,
  minimumNumber,
} from "./collab-static-values.mjs";
import { calleeName, location, unwrap, walk } from "./ts-ast.mjs";

export const MIN_RANDOM_BYTES = 16;

// Functions that mint a room name, ID, secret, password or token.
const GENERATOR_NAME =
  /^(generate|build|create|make|new|random)\w*(room|roomname|roomid|secret|password|token)$/i;
const TRUNCATING_METHODS = new Set(["slice", "substring", "substr"]);
const BYTE_ARRAYS = new Set(["Uint8Array", "Int8Array", "Uint8ClampedArray"]);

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

function isTruncatedRandomUuid(node) {
  return (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    TRUNCATING_METHODS.has(node.expression.name.text) &&
    containsRandomUuid(node.expression.expression)
  );
}

function isByteArrayOfOne(node) {
  return (
    ts.isNewExpression(node) &&
    ts.isIdentifier(node.expression) &&
    BYTE_ARRAYS.has(node.expression.text) &&
    node.arguments?.length === 1
  );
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
  if (isByteArrayOfOne(node)) {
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

function getRandomValuesBytes(context, call) {
  return call.arguments[0]
    ? randomBufferBytes(context, call.arguments[0])
    : null;
}

// True when the call `node` draws enough random bytes, directly or through
// another function in the same file.
function callIsStrongRandom(context, node, seen) {
  if (isGetRandomValues(node)) {
    const bytes = getRandomValuesBytes(context, node);
    return bytes !== null && bytes >= MIN_RANDOM_BYTES;
  }
  const name = ts.isIdentifier(node.expression) ? node.expression.text : null;
  const callee = name ? context.functions.get(name) : null;
  return Boolean(callee && reachesStrongRandom(context, callee, seen));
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
    if (!strong && ts.isCallExpression(node)) {
      strong = callIsStrongRandom(context, node, seen);
    }
  });
  return strong;
}

function checkNode(context, node, problems) {
  const { sourceFile } = context;
  if (isMathRandom(node)) {
    problems.push(
      `${location(sourceFile, node)} Math.random is not allowed in collaboration or share code; use crypto.getRandomValues`,
    );
  }
  if (isTruncatedRandomUuid(node)) {
    problems.push(
      `${location(sourceFile, node)} truncating randomUUID() leaves too few random bits; use crypto.getRandomValues with at least ${MIN_RANDOM_BYTES} bytes`,
    );
  }
  if (!isGetRandomValues(node)) {
    return;
  }
  const bytes = getRandomValuesBytes(context, node);
  if (bytes === null || bytes < MIN_RANDOM_BYTES) {
    problems.push(
      `${location(sourceFile, node)} crypto.getRandomValues must fill a byte array of at least ${MIN_RANDOM_BYTES} bytes${bytes === null ? " that this file fixes statically" : ` (got ${bytes})`}`,
    );
  }
}

/** Pushes every randomness problem in a collaboration or share module. */
export function checkScopedRandomness(sourceFile, problems) {
  const context = {
    sourceFile,
    functions: collectFunctions(sourceFile),
    constants: collectConstants(sourceFile),
  };

  walk(sourceFile, (node) => checkNode(context, node, problems));

  for (const [name, fn] of context.functions) {
    if (GENERATOR_NAME.test(name) && !reachesStrongRandom(context, fn)) {
      problems.push(
        `${location(sourceFile, fn)} ${name} must draw at least ${MIN_RANDOM_BYTES} bytes from crypto.getRandomValues`,
      );
    }
  }
}
