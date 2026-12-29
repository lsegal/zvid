#!/usr/bin/env node
// Fails when a Tauri command that takes a filesystem path does not check it
// against the shared path scope before anything else. Webview data can come
// from collaboration peers and opened files, so a command that trusts any
// path it is given lets them read or write any file the user can (#2359).
//
// A path parameter is one whose name looks like a path (path, dir, file,
// dest, root) and whose type can carry one (String, &str, PathBuf, &Path,
// a Vec or Option of those). The command's leading statements must call one
// of the guards in tauri-path-commands.json, together naming every path
// parameter. A command that can't be guarded is listed under `allowlist`
// with the reason it is safe.
//
// Usage: node app/scripts/check-tauri-path-commands.mjs
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const appDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const configPath = join(appDir, "scripts", "tauri-path-commands.json");
const sourceRoot = join(appDir, "src-tauri", "src");

const PATH_NAME = /path|dir|file|dest|root/i;
const PATH_TYPE =
  /^(?:(?:Vec|Option)<\s*)*(?:&\s*(?:'\w+\s+)?(?:mut\s+)?)?(?:std::path::|::std::path::)?(?:String|str|PathBuf|Path)(?:\s*>)*$/;

// Blanks comments, string and char literals (keeping their length and line
// breaks), so braces and parentheses in them don't confuse the scan.
export function maskRust(text) {
  let out = "";
  let i = 0;
  const blank = (s) => s.replace(/[^\n]/g, " ");
  while (i < text.length) {
    const rest = text.slice(i);
    if (rest.startsWith("//")) {
      const end = text.indexOf("\n", i);
      const stop = end === -1 ? text.length : end;
      out += blank(text.slice(i, stop));
      i = stop;
      continue;
    }
    if (rest.startsWith("/*")) {
      let depth = 0;
      let j = i;
      while (j < text.length) {
        if (text.startsWith("/*", j)) {
          depth += 1;
          j += 2;
        } else if (text.startsWith("*/", j)) {
          depth -= 1;
          j += 2;
          if (depth === 0) break;
        } else {
          j += 1;
        }
      }
      out += blank(text.slice(i, j));
      i = j;
      continue;
    }
    const raw = /^b?r(#*)"/.exec(rest);
    if (raw && !/[\w]/.test(text[i - 1] ?? "")) {
      const close = `"${raw[1]}`;
      const end = text.indexOf(close, i + raw[0].length);
      const stop = end === -1 ? text.length : end + close.length;
      out += `"${blank(text.slice(i + 1, stop - 1))}"`;
      i = stop;
      continue;
    }
    if (text[i] === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
      out += `"${blank(text.slice(i + 1, j))}"`;
      i = j + 1;
      continue;
    }
    const char =
      /^'(?:\\(?:x[0-9a-fA-F]{2}|u\{[0-9a-fA-F]+\}|.)|[^\\'\n])'/.exec(rest);
    if (char) {
      out += `'${blank(char[0].slice(1, -1))}'`;
      i += char[0].length;
      continue;
    }
    out += text[i];
    i += 1;
  }
  return out;
}

// The index just past the bracket that closes the one at `open`.
function closeOf(text, open) {
  const pairs = { "(": ")", "{": "}", "[": "]", "<": ">" };
  const opener = text[open];
  const closer = pairs[opener];
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === opener) depth += 1;
    else if (text[i] === closer && !(closer === ">" && text[i - 1] === "-")) {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return text.length;
}

// Splits on commas outside any brackets.
function splitTopLevel(text, separator) {
  const parts = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if ("([{<".includes(c)) depth += 1;
    else if (")]}".includes(c) || (c === ">" && text[i - 1] !== "-"))
      depth -= 1;
    else if (c === separator && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map((part) => part.trim()).filter(Boolean);
}

// The body's top-level statements, in order.
function statements(body) {
  const out = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i];
    if ("([{".includes(c)) depth += 1;
    else if (")]}".includes(c)) {
      depth -= 1;
      // A block statement (if, match, for) ends at its closing brace.
      if (c === "}" && depth === 0 && !/^\s*[.?;]/.test(body.slice(i + 1))) {
        const statement = body.slice(start, i + 1).trim();
        if (/^(if|match|for|while|loop|unsafe)\b|^\{/.test(statement)) {
          out.push(statement);
          start = i + 1;
        }
      }
    } else if (c === ";" && depth === 0) {
      out.push(body.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = body.slice(start).trim();
  if (tail) out.push(tail);
  return out.filter(Boolean);
}

/** Every `#[tauri::command]` function in `text`, with its path parameters
 * and its body's leading statements. */
export function findCommands(text) {
  const masked = maskRust(text);
  const commands = [];
  const attribute = /#\[\s*tauri::command\b[^\]]*\]/g;
  for (let match = attribute.exec(masked); match; ) {
    const after = masked.slice(match.index + match[0].length);
    const signature =
      /^(?:\s*#\[[^\]]*\])*\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+(\w+)\s*(<)?/.exec(
        after,
      );
    if (!signature) {
      match = attribute.exec(masked);
      continue;
    }
    let cursor = match.index + match[0].length + signature[0].length;
    if (signature[2]) cursor = closeOf(masked, cursor - 1);
    const paramsOpen = masked.indexOf("(", cursor);
    const paramsClose = closeOf(masked, paramsOpen);
    const bodyOpen = masked.indexOf("{", paramsClose);
    const bodyClose = closeOf(masked, bodyOpen);
    const params = splitTopLevel(
      masked.slice(paramsOpen + 1, paramsClose - 1),
      ",",
    ).map((param) => {
      const colon = param.indexOf(":");
      const name = param
        .slice(0, colon)
        .replace(/^mut\s+/, "")
        .trim();
      const type = param
        .slice(colon + 1)
        .replace(/\s+/g, " ")
        .trim();
      return { name, type };
    });
    const pathParams = params
      .filter(({ name, type }) => PATH_NAME.test(name) && PATH_TYPE.test(type))
      .map(({ name }) => name);
    commands.push({
      name: signature[1],
      line: masked.slice(0, match.index).split("\n").length,
      pathParams,
      statements: statements(masked.slice(bodyOpen + 1, bodyClose - 1)),
    });
    attribute.lastIndex = bodyClose;
    match = attribute.exec(masked);
  }
  return commands;
}

function callsGuard(statement, guards) {
  return guards.some((guard) =>
    new RegExp(
      `(?:^|[^\\w])${guard.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\(`,
    ).test(statement),
  );
}

/** The path parameters `command` leaves unchecked: those not named by a
 * guard call among its leading statements. */
export function unguardedParams(command, guards) {
  const remaining = new Set(command.pathParams);
  for (const statement of command.statements) {
    if (remaining.size === 0 || !callsGuard(statement, guards)) break;
    for (const name of remaining) {
      if (new RegExp(`(?:^|[^\\w])${name}(?:[^\\w]|$)`).test(statement)) {
        remaining.delete(name);
      }
    }
  }
  return [...remaining];
}

/** Errors for every unguarded, unallowlisted path command in `files`
 * (`{ path, text }`), and stale allowlist entries. */
export function checkTauriPathCommands(files, config) {
  const errors = [];
  const allowlist = config.allowlist ?? {};
  const seen = new Set();
  for (const file of files) {
    for (const command of findCommands(file.text)) {
      seen.add(command.name);
      const missing = unguardedParams(command, config.guards);
      const reason = allowlist[command.name];
      if (missing.length === 0) {
        // The allowlist only shrinks: a command that now checks its paths
        // comes off it.
        if (reason !== undefined) {
          errors.push(
            `${file.path}:${command.line}: \`${command.name}\` checks its paths now; remove it from the allowlist`,
          );
        }
        continue;
      }
      if (typeof reason === "string" && reason.trim()) continue;
      errors.push(
        `${file.path}:${command.line}: \`${command.name}\` takes ${missing
          .map((name) => `\`${name}\``)
          .join(", ")} without first checking ${
          missing.length === 1 ? "it" : "them"
        } with ${config.guards.map((guard) => `\`${guard}(…)\``).join(" or ")}`,
      );
    }
  }
  for (const [name, reason] of Object.entries(allowlist)) {
    if (!seen.has(name)) {
      errors.push(`allowlisted command \`${name}\` no longer exists`);
    } else if (typeof reason !== "string" || !reason.trim()) {
      errors.push(`allowlisted command \`${name}\` has no justification`);
    }
  }
  return errors;
}

/** The `.rs` files under `root`, as `{ path, text }`. */
export function collectRustFiles(root, base = root) {
  const files = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectRustFiles(path, base));
    } else if (entry.name.endsWith(".rs")) {
      files.push({
        path: relative(base, path).split(sep).join("/"),
        text: readFileSync(path, "utf8"),
      });
    }
  }
  return files;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  const errors = checkTauriPathCommands(
    collectRustFiles(sourceRoot).map((file) => ({
      ...file,
      path: `app/src-tauri/src/${file.path}`,
    })),
    config,
  );
  if (errors.length > 0) {
    for (const error of errors) console.error(error);
    console.error(
      "\nCheck the path against the shared scope first, or list the command in app/scripts/tauri-path-commands.json with why it is safe.",
    );
    process.exit(1);
  }
  console.log(
    "Every path-taking Tauri command checks its path scope or is allowlisted.",
  );
}
