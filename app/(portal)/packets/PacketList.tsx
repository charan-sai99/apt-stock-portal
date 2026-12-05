"use client";

import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Ban, Boxes, Package, Printer, Search } from "lucide-react";
import { EmptyState, PageHeader } from "@/components/PageHeader";
import { formatDateTime } from "@/lib/format";
import { qty, unitLabel, type Packet } from "@/lib/labels";
import { voidPacketAction } from "../packing/actions";
import type { PackedSummary } from "./page";

const STATUS: Record<string, [string, string]> = {
  in_stock: ["In stock", "tag-ok"], dispatched: ["Dispatched", "tag-muted"], void: ["Void", "tag-danger"],
};

export function PacketList({ packets, summary, status }: { packets: Packet[]; summary: PackedSummary[]; status: string }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [voiding, setVoiding] = useState<{ code: string; reason: string; error: string } | null>(null);
  const [pending, start] = useTransition();

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? packets.filter((p) => [p.code, p.item_name_snapshot, p.part_code_snapshot, p.batch_no, p.packer_name].some((v) => v?.toLowerCase().includes(q))) : packets;
  }, [packets, query]);

  const toggle = (c: string) => setPicked((s) => { const n = new Set(s); if (n.has(c)) n.delete(c); else n.add(c); return n; });
  const allOn = list.length > 0 && list.every((p) => picked.has(p.code));
  const doVoid = () => start(async () => {
    if (!voiding) return;
    const r = await voidPacketAction(voiding.code, voiding.reason);
    if (!r.ok) { setVoiding({ ...voiding, error: r.error }); return; }
    setVoiding(null); router.refresh();
  });

  return (
    <div>
      <PageHeader eyebrow="Packing" title="Packed stock"
        description="Packets waiting for dispatch. Select packets to reprint their QR tags."
        actions={<>
          <Link href="/packing" className="btn btn-primary"><Package size={16} /> Pack & tag</Link>
          <Link href="/dispatch" className="btn btn-secondary">Dispatch</Link>
        </>} />

      {summary.length > 0 && (
        <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {summary.map((s) => (
            <button key={s.zoho_item_id} onClick={() => setQuery(s.part_code ?? s.item_name)} className="card p-4 text-left hover:border-accent">
              <div className="font-semibold">{s.item_name}</div>
              {s.part_code && <div className="font-mono text-xs text-muted">{s.part_code}</div>}
              <div className="mt-2 text-2xl font-bold">{qty(s.quantity)} <span className="text-sm font-semibold text-muted">{unitLabel(s.unit)}</span></div>
              <div className="text-xs text-muted">{s.packets} packet{Number(s.packets) === 1 ? "" : "s"} in stock</div>
            </button>
          ))}
        </div>
      )}

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="flex rounded-lg border border-line bg-white p-0.5 text-sm">
          {(["in_stock", "dispatched", "void", "all"] as const).map((s) => (
            <Link key={s} href={`/packets?status=${s}`} className={`rounded-md px-3 py-1.5 font-semibold ${status === s ? "bg-graphite-900 text-white" : "text-graphite-600"}`}>
              {s === "all" ? "All" : STATUS[s][0]}
            </Link>
          ))}
        </div>
        <div className="relative min-w-[200px] flex-1">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-graphite-400" />
          <input className="input pl-9" placeholder="Search code, part, batch, packer…" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <Link aria-disabled={!picked.size} href={picked.size ? `/print/tags?codes=${[...picked].join(",")}` : "#"} target="_blank"
          className={`btn btn-dark ${picked.size ? "" : "pointer-events-none opacity-50"}`}><Printer size={16} /> Print {picked.size || ""} tag{picked.size === 1 ? "" : "s"}</Link>
      </div>

      {list.length === 0 ? (
        <EmptyState icon={Boxes} title="No packets here">Record packed packets under Pack & tag.</EmptyState>
      ) : (
        <div className="card overflow-x-auto">
          <table className="table">
            <thead><tr>
              <th className="w-8"><input type="checkbox" checked={allOn} onChange={() => setPicked(allOn ? new Set() : new Set(list.map((p) => p.code)))} aria-label="Select all" /></th>
              <th>Packet</th><th>Part</th><th className="text-right">Qty</th><th className="hidden md:table-cell">Packed</th><th className="hidden lg:table-cell">Packer · QC</th><th>Status</th><th />
            </tr></thead>
            <tbody>
              {list.map((p) => (
                <tr key={p.id}>
                  <td><input type="checkbox" checked={picked.has(p.code)} onChange={() => toggle(p.code)} aria-label={`Select ${p.code}`} /></td>
                  <td><Link href={`/p/${p.code}`} className="font-mono text-[13px] font-semibold text-accent hover:underline">{p.code}</Link>
                    {p.batch_no && <div className="text-[11px] text-muted">Batch {p.batch_no}</div>}</td>
                  <td><div className="font-medium">{p.item_name_snapshot}</div>{p.part_code_snapshot && <div className="font-mono text-[11px] text-muted">{p.part_code_snapshot}</div>}</td>
                  <td className="text-right font-semibold">{qty(p.quantity)} <span className="text-xs text-muted">{p.unit}</span></td>
                  <td className="hidden text-xs md:table-cell">{formatDateTime(p.packed_at)}</td>
                  <td className="hidden text-xs lg:table-cell">{p.packer_name}<div className="text-muted">{p.qc_checker_name} / {p.qc_inspector_name}</div></td>
                  <td><span className={`tag ${STATUS[p.status][1]}`}>{STATUS[p.status][0]}</span></td>
                  <td className="text-right">{p.status === "in_stock" && !p.dispatch_id && (
                    <button className="btn btn-ghost btn-sm" title="Void packet" onClick={() => setVoiding({ code: p.code, reason: "", error: "" })}><Ban size={14} /></button>
                  )}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {voiding && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" onClick={() => setVoiding(null)}>
          <div className="card w-full max-w-md p-5" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-bold">Void {voiding.code}?</h3>
            <p className="mt-1 text-sm text-muted">Use this for a packet that was opened, repacked or damaged. It leaves packed stock and can no longer be dispatched. The record stays in the audit log.</p>
            <label className="mt-4 block"><span className="label">Reason *</span>
              <input autoFocus className="input" value={voiding.reason} onChange={(e) => setVoiding({ ...voiding, reason: e.target.value })} placeholder="Repacked into new packets" /></label>
            {voiding.error && <p className="mt-2 text-sm text-danger">{voiding.error}</p>}
            <div className="mt-4 flex justify-end gap-2">
              <button className="btn btn-secondary" onClick={() => setVoiding(null)}>Cancel</button>
              <button className="btn btn-danger" disabled={pending} onClick={doVoid}>Void packet</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
