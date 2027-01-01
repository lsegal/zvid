// Static value resolution for check-collab-secrets.mjs: the functions and
// `const` declarations in a file, and the smallest number an expression can
// take.
import ts from "typescript";
import { unwrap, walk } from "./ts-ast.mjs";

function isFunctionValue(initializer) {
  const value = unwrap(initializer);
  return ts.isArrowFunction(value) || ts.isFunctionExpression(value);
}

// Top-level and nested function declarations, and functions assigned to a
// `const`, by name.
export function collectFunctions(sourceFile) {
  const functions = new Map();
  walk(sourceFile, (node) => {
    if (ts.isFunctionDeclaration(node) && node.name && node.body) {
      functions.set(node.name.text, node);
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      isFunctionValue(node.initializer)
    ) {
      functions.set(node.name.text, unwrap(node.initializer));
    }
  });
  return functions;
}

function isConstDeclarationList(node) {
  return (
    ts.isVariableDeclarationList(node) &&
    (node.flags & ts.NodeFlags.Const) !== 0
  );
}

// True for `const NAME = <initializer>`.
export function isConstIdentifierDeclaration(node) {
  return (
    ts.isVariableDeclaration(node) &&
    ts.isIdentifier(node.name) &&
    Boolean(node.initializer) &&
    isConstDeclarationList(node.parent)
  );
}

// `const NAME = <value>` declarations anywhere in the file.
export function collectConstants(sourceFile) {
  const constants = new Map();
  walk(sourceFile, (node) => {
    if (isConstIdentifierDeclaration(node)) {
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

// The smallest argument passed for parameter `index` of `fn` anywhere in
// the file, or null when any call leaves it unknown.
function smallestArgument(context, fn, index, seen) {
  const name = functionName(fn);
  const calls = name ? callsTo(context.sourceFile, name) : [];
  if (calls.length === 0) {
    return null;
  }
  let smallest = Number.POSITIVE_INFINITY;
  for (const call of calls) {
    const argument = call.arguments[index];
    const value = argument
      ? minimumNumber(context, argument, call, seen)
      : null;
    if (value === null) {
      return null;
    }
    smallest = Math.min(smallest, value);
  }
  return smallest;
}

function parameterIndex(fn, name) {
  return fn.parameters.findIndex(
    (parameter) =>
      ts.isIdentifier(parameter.name) && parameter.name.text === name,
  );
}

// The smallest value `expression` can have when it is a number the file
// fixes statically, or null when it is not. A function parameter resolves
// to the smallest argument passed for it anywhere in the file.
export function minimumNumber(context, expression, scope, seen = new Set()) {
  const node = unwrap(expression);
  if (ts.isNumericLiteral(node)) {
    return Number(node.text);
  }
  if (!ts.isIdentifier(node) || seen.has(node.text)) {
    return null;
  }
  const nextSeen = new Set(seen).add(node.text);

  const fn = scope && enclosingFunction(scope);
  const index = fn ? parameterIndex(fn, node.text) : -1;
  if (index !== -1) {
    return smallestArgument(context, fn, index, nextSeen);
  }

  const constant = context.constants.get(node.text);
  return constant ? minimumNumber(context, constant, constant, nextSeen) : null;
}
