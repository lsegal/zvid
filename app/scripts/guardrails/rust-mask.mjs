// Blanks Rust comments and string and char literals so bracket scans in
// check-tauri-path-commands.mjs aren't confused by their contents.

const blank = (s) => s.replace(/[^\n]/g, " ");

// The index just past the `*/` that closes the (possibly nested) block
// comment opening at `start`, or the end of `text`.
export function skipBlockComment(text, start) {
  let depth = 0;
  let j = start;
  while (j < text.length) {
    if (text.startsWith("/*", j)) {
      depth += 1;
      j += 2;
      continue;
    }
    if (!text.startsWith("*/", j)) {
      j += 1;
      continue;
    }
    depth -= 1;
    j += 2;
    if (depth === 0) return j;
  }
  return j;
}

// The index just past the closing quote of the string opening at `start`.
function skipString(text, start) {
  let j = start + 1;
  while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
  return j + 1;
}

// `[masked, next index]` for the comment or literal at `i`, or null when
// `text[i]` starts neither.
function maskToken(text, i) {
  const rest = text.slice(i);
  if (rest.startsWith("//")) {
    const end = text.indexOf("\n", i);
    const stop = end === -1 ? text.length : end;
    return [blank(text.slice(i, stop)), stop];
  }
  if (rest.startsWith("/*")) {
    const stop = skipBlockComment(text, i);
    return [blank(text.slice(i, stop)), stop];
  }
  const raw = /^b?r(#*)"/.exec(rest);
  if (raw && !/[\w]/.test(text[i - 1] ?? "")) {
    const close = `"${raw[1]}`;
    const end = text.indexOf(close, i + raw[0].length);
    const stop = end === -1 ? text.length : end + close.length;
    return [`"${blank(text.slice(i + 1, stop - 1))}"`, stop];
  }
  if (text[i] === '"') {
    const stop = skipString(text, i);
    return [`"${blank(text.slice(i + 1, stop - 1))}"`, stop];
  }
  const char = /^'(?:\\(?:x[0-9a-fA-F]{2}|u\{[0-9a-fA-F]+\}|.)|[^\\'\n])'/.exec(
    rest,
  );
  if (char) {
    return [`'${blank(char[0].slice(1, -1))}'`, i + char[0].length];
  }
  return null;
}

// Blanks comments, string and char literals (keeping their length and line
// breaks), so braces and parentheses in them don't confuse the scan.
export function maskRust(text) {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const token = maskToken(text, i);
    if (token) {
      out += token[0];
      i = token[1];
    } else {
      out += text[i];
      i += 1;
    }
  }
  return out;
}
