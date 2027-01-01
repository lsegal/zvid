// TypeScript AST helpers shared by the check-collab-secrets.mjs and
// check-endpoint-sinks.mjs guardrails.
import ts from "typescript";

/** Parses `text` as TS, or TSX when `fileName` ends in .tsx. */
export function parseSource(fileName, text) {
  const kind = fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
    kind,
  );
}

/** Calls `visit` on `node` and every descendant, parents first. */
export function walk(node, visit) {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

/** `expression` without parentheses, `as`, `satisfies` or `!`. */
export function unwrap(expression) {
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

/** The called name: `f` for `f(...)` and `a.b.f(...)`, else null. */
export function calleeName(expression) {
  if (ts.isIdentifier(expression)) {
    return expression.text;
  }
  if (ts.isPropertyAccessExpression(expression)) {
    return expression.name.text;
  }
  return null;
}

/** `node`'s 1-based "line:column" in `sourceFile`. */
export function location(sourceFile, node) {
  const { line, character } = sourceFile.getLineAndCharacterOfPosition(
    node.getStart(sourceFile),
  );
  return `${line + 1}:${character + 1}`;
}

/** `node`'s 1-based line in `sourceFile`. */
export function lineOf(sourceFile, node) {
  return (
    sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1
  );
}
