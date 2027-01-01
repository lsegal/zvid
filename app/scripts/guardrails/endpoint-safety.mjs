// Decides whether an endpoint expression in check-endpoint-sinks.mjs is
// safe: a literal, an allowlisted module's constant, or a validator's
// return value.
import ts from "typescript";
import { unwrap } from "./ts-ast.mjs";

export const VALIDATORS = new Set([
  "assertAllowedEndpoint",
  "allowedEndpoints",
]);
export const VALIDATOR_MODULE = /(^|\/)endpoint-policy(\.ts)?$/;
// Modules whose exported constants are reviewed, built-in endpoints.
export const CONSTANT_MODULES = [
  /(^|\/)signaling-servers(\.ts)?$/,
  /(^|\/)ice-servers(\.ts)?$/,
];

// Local names bound by `import { a, b as c } from "module"`, per module.
export function importedNames(sourceFile) {
  const names = new Map();
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const module = statement.moduleSpecifier.text;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      names.set(element.name.text, {
        module,
        imported: (element.propertyName ?? element.name).text,
      });
    }
  }
  return names;
}

function isLiteral(node) {
  return ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
}

function isLiteralDeclaration(declaration) {
  return (
    ts.isIdentifier(declaration.name) &&
    Boolean(declaration.initializer) &&
    isLiteral(declaration.initializer)
  );
}

// Top-level `const NAME = "literal"` declarations.
export function literalConsts(sourceFile) {
  const names = new Set();
  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    if (!(statement.declarationList.flags & ts.NodeFlags.Const)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (isLiteralDeclaration(declaration)) names.add(declaration.name.text);
    }
  }
  return names;
}

function rootIdentifier(node) {
  let current = unwrap(node);
  while (ts.isPropertyAccessExpression(current)) current = current.expression;
  return ts.isIdentifier(current) ? current.text : null;
}

function isValidatorCall(call, context) {
  const callee = unwrap(call.expression);
  if (!ts.isIdentifier(callee) || !VALIDATORS.has(callee.text)) return false;
  if (context.isValidatorModule) return true;
  const binding = context.imports.get(callee.text);
  return Boolean(binding && VALIDATOR_MODULE.test(binding.module));
}

function isAllowlistedImport(binding) {
  return Boolean(
    binding && CONSTANT_MODULES.some((pattern) => pattern.test(binding.module)),
  );
}

/** Why `node` is a safe endpoint, or null when it isn't one. */
export function safeReason(node, context) {
  const expression = unwrap(node);
  if (isLiteral(expression)) return "literal";
  if (ts.isCallExpression(expression)) {
    return isValidatorCall(expression, context) ? "validator" : null;
  }
  const root = rootIdentifier(expression);
  if (!root) return null;
  if (context.literalConsts.has(root) && ts.isIdentifier(expression)) {
    return "literal";
  }
  return isAllowlistedImport(context.imports.get(root))
    ? "allowlisted constant"
    : null;
}
