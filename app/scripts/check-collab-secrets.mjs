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
import {
  checkProviderPassword,
  PROVIDER_CONSTRUCTORS,
  SECRET_HELPER,
} from "./guardrails/collab-provider.mjs";
import {
  checkScopedRandomness,
  MIN_RANDOM_BYTES,
} from "./guardrails/collab-randomness.mjs";
import { parseSource, walk } from "./guardrails/ts-ast.mjs";

export { MIN_RANDOM_BYTES, PROVIDER_CONSTRUCTORS, SECRET_HELPER };

const APP_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const SOURCE_DIR = path.join(APP_DIR, "src");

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

// Problems in one source file, as "line:column message" strings.
export function checkSource(fileName, text, { scoped } = {}) {
  const sourceFile = parseSource(fileName, text);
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
