// Moves the item with id `id` so it ends up at `targetIndex` (clamped to the
// list). Returns undefined when it is missing or already there, so callers
// can hand back their project unchanged.
export function moveByIdTo<Item extends { id: string }>(
  items: readonly Item[],
  id: string,
  targetIndex: number,
): Item[] | undefined {
  const index = items.findIndex((item) => item.id === id);
  const target = Math.max(
    0,
    Math.min(items.length - 1, Math.trunc(targetIndex)),
  );
  if (index < 0 || Number.isNaN(target) || target === index) {
    return undefined;
  }

  const moved = [...items];
  const [item] = moved.splice(index, 1);
  moved.splice(target, 0, item);
  return moved;
}
