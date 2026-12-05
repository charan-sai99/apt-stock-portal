"use client";

import { useEffect, useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { Check, FileText, Loader2, Search, X } from "lucide-react";
import { PageHeader } from "@/components/PageHeader";
import { checkQuantity, matchesSearch } from "@/lib/validation";
import { formatDate, formatQty, formatTime, tzLabel } from "@/lib/format";
import type { BoardItem, CountRow } from "@/lib/types";
import { paperDayAction, savePaperAction } from "./actions";

export function PaperEntry({ parts, today, timezone }: { parts: BoardItem[]; today: string; timezone: string }) {
  const [date, setDate] = useState("");
  const [time, setTime] = useState("18:00");
  const [note, setNote] = useState("");
  const [qty, setQty] = useState<Record<string, string>>({});
  const [query, setQuery] = useState("");
  const [onlyFilled, setOnlyFilled] = useState(false);
  const [dayRows, setDayRows] = useState<CountRow[]>([]);
  const [review, setReview] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ saved: number; newer: string[]; date: string } | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    if (!date) { setDayRows([]); return; }
    let live = true;
    paperDayAction(date).then((r) => { if (live && r.ok) setDayRows(r.data); });
    return () => { live = false; };
  }, [date, done]);

  const already = useMemo(() => {
    const m = new Map<string, CountRow>();
    for (const r of dayRows) if (!m.has(r.zoho_item_id)) m.set(r.zoho_item_id, r);
    return m;
  }, [dayRows]);

  const filled = parts.filter((p) => (qty[p.zoho_item_id] ?? "").trim() !== "");
  const bad = filled.map((p) => ({ p, c: checkQuantity(qty[p.zoho_item_id]) })).filter((x) => !x.c.ok);
  const list = useMemo(() => parts.filter((p) => (onlyFilled ? (qty[p.zoho_item_id] ?? "").trim() !== "" : matchesSearch(p, query))), [parts, query, onlyFilled, qty]);
  const futureTime = date === today && time > new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());

  const openReview = () => {
    if (!date) { setError("Choose the date written on the paper record."); return; }
    if (futureTime) { setError("That time today has not happened yet."); return; }
    if (!filled.length) { setError("Enter at least one quantity."); return; }
    if (bad.length) { setError(`${bad[0].p.item_name}: ${(bad[0].c as { error: string }).error}`); return; }
    setError(""); setReview(true);
  };
  const save = () => start(async () => {
    const r = await savePaperAction({ date, time, timezone, note, entries: filled.map((p) => ({ zoho_item_id: p.zoho_item_id, quantity: qty[p.zoho_item_id] })) });
    setReview(false);
    if (!r.ok) { setError(r.error); return; }
    setDone({ saved: r.data.saved, newer: r.data.newer_count_exists, date }); setQty({}); setOnlyFilled(false);
  });

  return (
    <div>
      <PageHeader eyebrow="Stock counts" title="Paper records"
        description="Type in stock counts from the paper register with their original date. They appear in the count log for that day, marked “Paper”. An old record never replaces a newer count in the customer view." />

      {done && (
        <div className="mb-5 rounded-xl border border-ok/30 bg-ok-50 px-4 py-3 text-sm text-ok">
          <b>{done.saved} count{done.saved === 1 ? "" : "s"} saved for {formatDate(done.date, { weekday: "short" })}.</b>{" "}
          <Link href={`/register?date=${done.date}`} className="underline">Open that day&apos;s count log</Link>
          {done.newer.length > 0 && <div className="mt-1 text-graphite-600">Newer counts already exist for {done.newer.length} of these, so today&apos;s stock for them is unchanged; the paper values show in history and in “Stock as of” for that date.</div>}
        </div>
      )}

      <div className="card mb-4 grid gap-3 p-4 sm:grid-cols-[180px_130px_1fr]">
        <label><span className="label">Date on paper *</span><input type="date" className="input" max={today} min="2020-01-01" value={date} onChange={(e) => { setDate(e.target.value); setDone(null); }} /></label>
        <label><span className="label">Time ({tzLabel(timezone)})</span><input type="time" className="input" value={time} onChange={(e) => setTime(e.target.value || "18:00")} /></label>
        <label><span className="label">Note (optional)</span><input className="input" maxLength={120} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Stock register book 2, page 14" /></label>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-graphite-400" />
          <input className="input pl-9" placeholder="Search part name or part ID…" value={query} disabled={onlyFilled} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={onlyFilled} onChange={(e) => setOnlyFilled(e.target.checked)} /> Only filled ({filled.length})</label>
      </div>

      <div className="card overflow-x-auto">
        <table className="table">
          <thead><tr><th>Part</th><th className="hidden md:table-cell">Already on this day</th><th className="w-44 text-right">Paper quantity</th></tr></thead>
          <tbody>
            {list.slice(0, 300).map((p) => {
              const a = already.get(p.zoho_item_id);
              const v = qty[p.zoho_item_id] ?? "";
              const invalid = v.trim() !== "" && !checkQuantity(v).ok;
              return (
                <tr key={p.zoho_item_id}>
                  <td><div className="font-semibold [overflow-wrap:anywhere]">{p.item_name}</div>{p.part_code && <div className="font-mono text-[11px] text-muted">{p.part_code}</div>}</td>
                  <td className="hidden text-xs text-muted md:table-cell">{a ? <>{formatQty(a.quantity)} {a.unit} at {formatTime(a.counted_at, timezone)}{a.source === "paper" ? " (paper)" : ""}</> : "—"}</td>
                  <td className="text-right">
                    <div className="inline-flex items-center gap-1.5">
                      <input inputMode="decimal" className={`input h-9 w-28 text-right font-semibold ${invalid ? "border-danger" : ""}`} value={v}
                        onChange={(e) => setQty({ ...qty, [p.zoho_item_id]: e.target.value })} aria-label={`Quantity for ${p.item_name}`} />
                      <span className="w-8 text-left text-xs font-semibold text-accent">{p.unit}</span>
                    </div>
                  </td>
                </tr>
              );
            })}
            {!list.length && <tr><td colSpan={3} className="py-8 text-center text-sm text-muted">No parts match.</td></tr>}
          </tbody>
        </table>
      </div>

      {error && <p className="mt-3 rounded-lg bg-danger-50 px-3 py-2 text-sm font-medium text-danger">{error}</p>}
      <div className="sticky bottom-3 z-10 mt-4 flex justify-end">
        <button className="btn btn-primary h-12 px-6 text-base shadow-lg" onClick={openReview} disabled={pending}><FileText size={18} /> Review {filled.length || ""} entr{filled.length === 1 ? "y" : "ies"}</button>
      </div>

      {review && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" onClick={() => setReview(false)}>
          <div className="card flex max-h-[85vh] w-full max-w-lg flex-col p-5" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between gap-3">
              <div><h3 className="text-lg font-bold">Save paper records?</h3>
                <p className="text-sm text-muted">{formatDate(date, { weekday: "long" })}, {time} {tzLabel(timezone)}{note ? ` · ${note}` : ""}</p></div>
              <button className="btn btn-ghost btn-sm" onClick={() => setReview(false)} aria-label="Close"><X size={16} /></button>
            </div>
            <div className="mt-3 overflow-y-auto">
              <table className="table">
                <thead><tr><th>Part ID</th><th>Part</th><th className="text-right">Qty</th></tr></thead>
                <tbody>{filled.map((p) => (
                  <tr key={p.zoho_item_id}><td className="font-mono text-xs">{p.part_code ?? "—"}</td><td className="text-sm">{p.item_name}</td>
                    <td className="text-right font-semibold">{formatQty(checkQuantity(qty[p.zoho_item_id]).ok ? (checkQuantity(qty[p.zoho_item_id]) as { value: string }).value : 0)} {p.unit}</td></tr>
                ))}</tbody>
              </table>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button className="btn btn-secondary" onClick={() => setReview(false)}>Back</button>
              <button className="btn btn-primary" disabled={pending} onClick={save}>{pending ? <Loader2 size={16} className="animate-spin" /> : <Check size={16} />} Save {filled.length}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
