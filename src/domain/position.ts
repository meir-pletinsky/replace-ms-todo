/**
 * `position` values are digit strings (up to 20 digits, beyond the safe-integer range) and must be
 * compared lexicographically as strings, never parsed as numbers (spec §3, §6).
 */
export function comparePositions(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareByPosition(
  a: { position: string; id: string },
  b: { position: string; id: string },
): number {
  return comparePositions(a.position, b.position) || comparePositions(a.id, b.id);
}
