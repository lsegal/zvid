// A timeline element's class names: its base class, then each modifier
// class that applies.

export function modifierClassNames(
  base: string,
  modifiers: Record<string, unknown>,
) {
  return [
    base,
    ...Object.entries(modifiers)
      .filter(([, applies]) => applies)
      .map(([name]) => name),
  ].join(" ");
}
