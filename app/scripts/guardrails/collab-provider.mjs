// The provider-password rule of check-collab-secrets.mjs: every
// collaboration provider takes its password straight from the share-secret
// helper.
import ts from "typescript";
import { calleeName, location, unwrap } from "./ts-ast.mjs";

// Constructors that open a shared collaboration channel.
export const PROVIDER_CONSTRUCTORS = new Set(["WebrtcProvider"]);
export const SECRET_HELPER = "requireShareSecret";

function isPasswordKey(name) {
  return (
    (ts.isIdentifier(name) || ts.isStringLiteral(name)) &&
    name.text === "password"
  );
}

// The value of a `password` property in an options object literal, or null
// when the object has none.
function passwordInitializer(objectLiteral) {
  const property = objectLiteral.properties.find(
    (candidate) => candidate.name && isPasswordKey(candidate.name),
  );
  if (!property) {
    return null;
  }
  // `{ password }` shorthand or a method is returned whole: not a helper call.
  return ts.isPropertyAssignment(property) ? property.initializer : property;
}

// True when `call` is a plain (non-optional) call to the secret helper.
function isSecretHelperCall(call) {
  return (
    ts.isCallExpression(call) &&
    ts.isIdentifier(call.expression) &&
    call.expression.text === SECRET_HELPER &&
    !call.questionDotToken
  );
}

/** Pushes a problem when the `new` expression `node` opens a provider
 * whose password is not `requireShareSecret(...)`. */
export function checkProviderPassword(sourceFile, node, problems) {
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
  if (!isSecretHelperCall(call)) {
    problems.push(
      `${where} new ${name}(...) password must be ${SECRET_HELPER}(...), not \`${value.getText(sourceFile)}\``,
    );
  }
}
