"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { ArrowLeft, Check, Loader2, Package, Printer, Search, X } from "lucide-react";
import { PageHeader } from "@/components/PageHeader";
import { StaffPicker, type Staff } from "@/components/StaffPicker";
import { matchesSearch } from "@/lib/validation";
import { qty as fmt, unitLabel, type Packet } from "@/lib/labels";
import type { BoardItem } from "@/lib/types";
import { createPacketsAction } from "./actions";

const LAST_STAFF = "apt.packing.staff";

function splitQuantities(perPacket: string, packets: string, last: string): string[] {
  const n = Math.floor(Number(packets));
  if (!perPacket.trim() || !Number.isFinite(n) || n < 1) return [];
  const list = Array.from({ length: n }, () => perPacket.trim());
  if (last.trim()) list.push(last.trim());
  return list;
}

export function PackingForm({ parts, staff }: { parts: BoardItem[]; staff: Staff[] }) {
  const [query, setQuery] = useState("");
  const [part, setPart] = useState<BoardItem | null>(null);
  const [perPacket, setPerPacket] = useState("");
  const [packets, setPackets] = useState("");
  const [last, setLast] = useState("");
  const [batchNo, setBatchNo] = useState("");
  const [cavity, setCavity] = useState("");
  const [packer, setPacker] = useState<string | null>(null);
  const [checker, setChecker] = useState<string | null>(null);
  const [inspector, setInspector] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState<Packet[] | null>(null);
  const [pending, start] = useTransition();
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    try {
      const s = JSON.parse(localStorage.getItem(LAST_STAFF) ?? "{}");
      const ok = (id: unknown) => (typeof id === "string" && staff.some((x) => x.id === id) ? id : null);
      setPacker(ok(s.packer)); setChecker(ok(s.checker)); setInspector(ok(s.inspector));
    } catch { /* storage unavailable */ }
  }, [staff]);

  const list = useMemo(() => parts.filter((p) => matchesSearch(p, query)).slice(0, 60), [parts, query]);
  const quantities = splitQuantities(perPacket, packets, last);
  const total = quantities.reduce((s, q) => s + (Number(q) || 0), 0);
  const unit = part?.unit ?? "";

  const reset = () => { setPart(null); setPerPacket(""); setPackets(""); setLast(""); setBatchNo(""); setCavity(""); setError(""); setDone(null); setTimeout(() => searchRef.current?.focus(), 50); };

  const save = () => start(async () => {
    if (!part) return;
    if (!quantities.length) { setError("Enter the quantity per packet and the number of packets."); return; }
    const res = await createPacketsAction({ zohoItemId: part.zoho_item_id, quantities, batchNo, cavity, packer, checker, inspector });
    if (!res.ok) { setError(res.error); return; }
    try { localStorage.setItem(LAST_STAFF, JSON.stringify({ packer, checker, inspector })); } catch { /* ignore */ }
    setError(""); setDone(res.data);
  });

  if (done) {
    const codes = done.map((p) => p.code);
    return (
      <div className="mx-auto max-w-2xl">
        <div className="card p-6 text-center">
          <span className="mx-auto grid h-12 w-12 place-items-center rounded-full bg-ok-50 text-ok"><Check size={24} /></span>
          <h2 className="mt-3 text-xl font-bold">{done.length} packet{done.length === 1 ? "" : "s"} recorded</h2>
          <p className="mt-1 text-sm text-muted">{done[0].item_name_snapshot} · {fmt(done.reduce((s, p) => s + Number(p.quantity), 0))} {unitLabel(done[0].unit)} in total</p>
          <p className="mt-3 font-mono text-xs text-graphite-600">{codes[0]}{codes.length > 1 ? ` … ${codes[codes.length - 1]}` : ""}</p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            <Link className="btn btn-primary" href={`/print/tags?codes=${codes.join(",")}`} target="_blank"><Printer size={16} /> Print QR tags</Link>
            <button className="btn btn-secondary" onClick={reset}><Package size={16} /> Pack another part</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      <PageHeader eyebrow="Packing" title="Pack & tag"
        description="Record packed packets with who packed and checked them. Each packet gets its own QR tag; the invoice is added later at dispatch."
        actions={<Link href="/packets" className="btn btn-secondary">Packed stock</Link>} />

      {!part ? (
        <div className="card p-4">
          <div className="relative">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-graphite-400" />
            <input ref={searchRef} autoFocus className="input pl-9" placeholder="Search part name or part ID…" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          <ul className="mt-3 divide-y divide-line">
            {list.map((p) => (
              <li key={p.zoho_item_id}>
                <button className="flex w-full items-center justify-between gap-3 px-1 py-3 text-left hover:bg-paper" onClick={() => setPart(p)}>
                  <span className="min-w-0">
                    <span className="block font-semibold">{p.item_name}</span>
                    {p.part_code && <span className="tag tag-code mt-1">{p.part_code}</span>}
                  </span>
                  <span className="tag tag-unit">{p.unit}</span>
                </button>
              </li>
            ))}
            {!list.length && <li className="py-8 text-center text-sm text-muted">No part matches “{query}”.</li>}
          </ul>
        </div>
      ) : (
        <div className="space-y-5">
          <div className="card flex items-center justify-between gap-3 p-4">
            <div className="min-w-0">
              <div className="eyebrow">Part</div>
              <div className="text-lg font-bold">{part.item_name}</div>
              {part.part_code && <span className="tag tag-code">{part.part_code}</span>}
            </div>
            <button className="btn btn-ghost btn-sm" onClick={() => setPart(null)}><ArrowLeft size={14} /> Change</button>
          </div>

          <div className="card p-4">
            <div className="grid gap-3 sm:grid-cols-[1fr_auto_1fr_1fr]">
              <label><span className="label">Qty per packet ({unit}) *</span>
                <input className="input text-lg font-semibold" inputMode="decimal" value={perPacket} onChange={(e) => setPerPacket(e.target.value)} placeholder="1000" /></label>
              <span className="hidden self-end pb-2 text-xl text-graphite-300 sm:block"><X size={18} /></span>
              <label><span className="label">Full packets *</span>
                <input className="input text-lg font-semibold" inputMode="numeric" value={packets} onChange={(e) => setPackets(e.target.value.replace(/\D/g, "").slice(0, 3))} placeholder="8" /></label>
              <label><span className="label">+ Last packet (if different)</span>
                <input className="input text-lg" inputMode="decimal" value={last} onChange={(e) => setLast(e.target.value)} placeholder="770" /></label>
            </div>
            <div className="mt-3 rounded-lg bg-paper px-3 py-2 text-sm">
              {quantities.length ? (
                <><b>{quantities.length}</b> packet{quantities.length === 1 ? "" : "s"} · total <b>{fmt(total)} {unit}</b>
                  <span className="text-muted"> ({packets} × {perPacket}{last ? ` + ${last}` : ""})</span></>
              ) : <span className="text-muted">Example: 1000 × 8 + 770 = 9 packets, 8,770 in total.</span>}
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <label><span className="label">Batch no (optional)</span><input className="input" maxLength={40} value={batchNo} onChange={(e) => setBatchNo(e.target.value)} placeholder="B4" /></label>
              <label><span className="label">Cavity (optional)</span><input className="input" maxLength={40} value={cavity} onChange={(e) => setCavity(e.target.value)} /></label>
            </div>
          </div>

          <div className="card space-y-5 p-4">
            {staff.length === 0 && <p className="text-sm text-warn">No employees found. The administrator adds them under Users & access → Packing & QC people.</p>}
            <StaffPicker label="Packed by" staff={staff} value={packer} onChange={setPacker} />
            <StaffPicker label="QC checked by" staff={staff} value={checker} onChange={setChecker} />
            <StaffPicker label="QC inspected by" staff={staff} value={inspector} onChange={setInspector} />
          </div>

          {error && <p className="rounded-lg bg-danger-50 px-3 py-2 text-sm font-medium text-danger">{error}</p>}
          <div className="sticky bottom-3 z-10 flex justify-end">
            <button className="btn btn-primary h-12 px-6 text-base shadow-lg" disabled={pending} onClick={save}>
              {pending ? <Loader2 size={18} className="animate-spin" /> : <Check size={18} />}
              Save {quantities.length || ""} packet{quantities.length === 1 ? "" : "s"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
