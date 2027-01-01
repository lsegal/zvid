// Bracket-aware splitting of masked Rust source (see rust-mask.mjs) for
// check-tauri-path-commands.mjs.

const PAIRS = { "(": ")", "{": "}", "[": "]", "<": ">" };

// The index just past the bracket that closes the one at `open`.
export function closeOf(text, open) {
  const opener = text[open];
  const closer = PAIRS[opener];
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

// Splits on `separator` outside any brackets.
export function splitTopLevel(text, separator) {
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

// True when the `}` at `i` closes a block statement (if, match, for) that
// ends the statement started at `start`.
function endsBlockStatement(body, start, i) {
  if (/^\s*[.?;]/.test(body.slice(i + 1))) return false;
  const statement = body.slice(start, i + 1).trim();
  return /^(if|match|for|while|loop|unsafe)\b|^\{/.test(statement);
}

// The body's top-level statements, in order.
export function statements(body) {
  const out = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i];
    if ("([{".includes(c)) {
      depth += 1;
    } else if (")]}".includes(c)) {
      depth -= 1;
      // A block statement (if, match, for) ends at its closing brace.
      if (c === "}" && depth === 0 && endsBlockStatement(body, start, i)) {
        out.push(body.slice(start, i + 1).trim());
        start = i + 1;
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

// `{ name, type }` for each parameter in a function's parameter list text.
export function parseParams(list) {
  return splitTopLevel(list, ",").map((param) => {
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
}
