// A React key for list items that have no identity of their own (menu
// separators, curve points, MIDI notes), so their position in the list is
// what identifies them.
export function positionKey(index: number, prefix = ""): string {
  return `${prefix}${index}`;
}
