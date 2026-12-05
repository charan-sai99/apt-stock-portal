"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";

/** Start position (skip used labels on a part-used sheet) and printer offset calibration. */
export function PrintToolbar({ count, sheets, title }: { count: number; sheets: number; title: string }) {
  const router = useRouter(); const path = usePathname(); const sp = useSearchParams();
  const set = (k: string, v: string) => { const n = new URLSearchParams(sp.toString()); if (v && v !== "0" && !(k === "start" && v === "1")) n.set(k, v); else n.delete(k); router.replace(`${path}?${n}`); };
  return (
    <div className="toolbar">
      <b>{title}</b><span>{count} label{count === 1 ? "" : "s"} · {sheets} sheet{sheets === 1 ? "" : "s"}</span>
      <label>Start at label&nbsp;
        <select value={sp.get("start") ?? "1"} onChange={(e) => set("start", e.target.value)}>
          {Array.from({ length: 21 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
        </select></label>
      <label>Shift right&nbsp;<input type="number" step="0.5" value={sp.get("dx") ?? "0"} onChange={(e) => set("dx", e.target.value)} /> mm</label>
      <label>Shift down&nbsp;<input type="number" step="0.5" value={sp.get("dy") ?? "0"} onChange={(e) => set("dy", e.target.value)} /> mm</label>
      <button onClick={() => window.print()}>Print</button>
      <span className="hint">In the print dialog: paper A4, margins None, scale 100% (actual size).</span>
    </div>
  );
}
