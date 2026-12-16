// Whether an effect's media list, as the app has it now, matches the one it
// kept last time, so a store can skip notifying when nothing changed.

// Whether `next` and `previous` hold the same items in order, comparing each
// item's `keys`.
export function sameMediaList<Item>(
  next: readonly Item[],
  previous: readonly Item[],
  keys: readonly (keyof Item)[],
) {
  return (
    next.length === previous.length &&
    next.every((item, index) =>
      keys.every((key) => item[key] === previous[index][key]),
    )
  );
}
