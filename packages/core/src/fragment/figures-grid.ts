/**
 * How many figures stand in a row: as many as fit at `least` pixels each, at most four, and never so that a
 * single one is left for the last row where fewer columns would avoid it.
 */
export function figureColumns(count: number, width: number, least: number, gap: number): number {
  const most = count <= 4 ? count : count <= 6 ? 3 : 4;
  for (let columns = most; columns > 2; columns--)
    if (count % columns !== 1 && columns * least + (columns - 1) * gap <= width) return columns;
  return count > 1 && 2 * least + gap <= width ? 2 : 1;
}
