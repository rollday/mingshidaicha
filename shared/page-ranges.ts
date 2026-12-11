/** 页码展示：连续页折成“13–15”，单页写“13”，多段用“、”连接。前后端共用同一写法。 */
export function formatPageRanges(pages: number[]): string {
  const sorted = [...new Set(pages)].filter(page => Number.isInteger(page)).sort((left, right) => left - right);
  const parts: string[] = [];
  let start: number | null = null;
  let previous: number | null = null;
  const flush = () => { if (start !== null) parts.push(start === previous ? `${start}` : `${start}–${previous}`); };
  for (const page of sorted) {
    if (start === null) { start = page; previous = page; continue; }
    if (page === (previous as number) + 1) { previous = page; continue; }
    flush();
    start = page; previous = page;
  }
  flush();
  return parts.join('、');
}
