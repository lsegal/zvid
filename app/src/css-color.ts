// CSS colors as the color picker writes them, such as `rgba(255,0,0,1)` or
// `#ff0000`, parsed into channels and formatted back (see fill-paint.ts).

export type Rgba = { r: number; g: number; b: number; a: number };

export function clamp(value: number, minimum: number, maximum: number) {
  return Math.max(minimum, Math.min(maximum, value));
}

function parseChannel(raw: string, scale: number) {
  const value = raw.trim();
  if (value.endsWith("%")) {
    return (Number.parseFloat(value) / 100) * scale;
  }
  return Number.parseFloat(value);
}

/** Parses `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()` and `rgba()`. */
export function parseCssColor(value: string | undefined): Rgba | undefined {
  const text = value?.trim().toLowerCase();
  if (!text) {
    return undefined;
  }

  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(text)?.[1];
  if (hex) {
    const digits =
      hex.length <= 4
        ? Array.from(hex, (digit) => digit + digit)
        : (hex.match(/../g) ?? []);
    const [r, g, b, a = "ff"] = digits;
    return {
      r: Number.parseInt(r, 16),
      g: Number.parseInt(g, 16),
      b: Number.parseInt(b, 16),
      a: Number.parseInt(a, 16) / 255,
    };
  }

  const fn = /^rgba?\(([^)]*)\)$/.exec(text)?.[1];
  if (!fn) {
    return undefined;
  }

  const parts = fn.split(/[\s,/]+/).filter(Boolean);
  if (parts.length < 3 || parts.length > 4) {
    return undefined;
  }

  const [r, g, b] = parts.slice(0, 3).map((part) => parseChannel(part, 255));
  const a = parts[3] === undefined ? 1 : parseChannel(parts[3], 1);
  if (![r, g, b, a].every(Number.isFinite)) {
    return undefined;
  }

  return {
    r: clamp(r, 0, 255),
    g: clamp(g, 0, 255),
    b: clamp(b, 0, 255),
    a: clamp(a, 0, 1),
  };
}

export function formatCssColor({ r, g, b, a }: Rgba) {
  return `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${Number(a.toFixed(3))})`;
}
