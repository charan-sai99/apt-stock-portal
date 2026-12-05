import "./print.css";

/** Lays cells onto A4 sheets of 21, leaving the first (start-1) positions empty. */
export function Sheets({ cells, start, dx, dy }: { cells: React.ReactNode[]; start: number; dx: number; dy: number }) {
  const slots: React.ReactNode[] = [...Array.from({ length: start - 1 }, () => null), ...cells];
  const pages: React.ReactNode[][] = [];
  for (let i = 0; i < slots.length; i += 21) pages.push(slots.slice(i, i + 21));
  return (
    <>
      {pages.map((page, pi) => (
        <div className="sheet" key={pi}>
          <div className="grid21" style={{ left: `${dx}mm`, top: `${dy}mm` }}>
            {Array.from({ length: 21 }, (_, i) => <div className="cell" key={i}>{page[i] ?? null}</div>)}
          </div>
        </div>
      ))}
    </>
  );
}

export function printParams(sp: { start?: string; dx?: string; dy?: string }) {
  const n = (v: string | undefined, lo: number, hi: number, d: number) => { const x = Number(v); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d; };
  return { start: Math.round(n(sp.start, 1, 21, 1)), dx: n(sp.dx, -10, 10, 0), dy: n(sp.dy, -10, 10, 0) };
}
