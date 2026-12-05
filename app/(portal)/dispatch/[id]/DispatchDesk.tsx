"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Camera, Check, Loader2, Printer, ScanLine, Trash2, Truck, X } from "lucide-react";
import { PageHeader } from "@/components/PageHeader";
import { qty, unitLabel, type Dispatch, type Packet } from "@/lib/labels";
import { formatDateTime } from "@/lib/format";
import {
  addToDispatchAction, deleteDispatchAction, finishDispatchAction, removeFromDispatchAction, saveDispatchAction,
} from "../../packing/actions";

type Flash = { tone: "ok" | "err"; text: string } | null;
// Later lines of our own QR (when a scanner types every line) — ignore quietly.
const QR_TAIL = /^(APT \||QTY |QC )/i;

function beep(ok: boolean) {
  try {
    const ctx = new AudioContext(); const o = ctx.createOscillator(); const g = ctx.createGain();
    o.frequency.value = ok ? 880 : 220; g.gain.value = 0.08; o.connect(g); g.connect(ctx.destination);
    o.start(); o.stop(ctx.currentTime + (ok ? 0.08 : 0.3));
  } catch { /* no audio */ }
}

export function DispatchDesk({ dispatch, initialPackets, isAdmin }: { dispatch: Dispatch; initialPackets: Packet[]; isAdmin: boolean }) {
  const router = useRouter();
  const [d, setD] = useState(dispatch);
  const [packets, setPackets] = useState(initialPackets);
  const [scan, setScan] = useState("");
  const [flash, setFlash] = useState<Flash>(null);
  const [form, setForm] = useState({ customer: d.customer_name, po: d.po_number ?? "", invoice: d.invoice_number ?? "", invoiceDate: d.invoice_date ?? "", notes: d.notes ?? "" });
  const [formMsg, setFormMsg] = useState<Flash>(null);
  const [camera, setCamera] = useState(false);
  const [confirmFinish, setConfirmFinish] = useState(false);
  const [deleting, setDeleting] = useState<{ reason: string; error: string } | null>(null);
  const [pending, start] = useTransition();
  const scanRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const busy = useRef(false);
  const open = d.status === "open";
  const canEdit = open || isAdmin;

  const groups = useMemo(() => {
    const m = new Map<string, { name: string; code: string | null; unit: string; n: number; q: number }>();
    for (const p of packets) {
      const g = m.get(p.zoho_item_id) ?? { name: p.item_name_snapshot, code: p.part_code_snapshot, unit: p.unit, n: 0, q: 0 };
      g.n += 1; g.q += Number(p.quantity); m.set(p.zoho_item_id, g);
    }
    return [...m.values()];
  }, [packets]);

  const submitScan = async (raw: string) => {
    const text = raw.trim();
    if (!text || busy.current) return;
    if (!/PKT-\d{6}/i.test(text) && QR_TAIL.test(text)) return;
    busy.current = true;
    const r = await addToDispatchAction(d.id, text);
    busy.current = false;
    if (!r.ok) { setFlash({ tone: "err", text: r.error }); beep(false); return; }
    setPackets((ps) => [...ps, r.data]);
    setFlash({ tone: "ok", text: `${r.data.code} · ${r.data.item_name_snapshot} · ${qty(r.data.quantity)} ${r.data.unit}` });
    beep(true);
  };

  // Camera scanning (Chrome on Android / desktop supports BarcodeDetector).
  useEffect(() => {
    if (!camera) return;
    let stream: MediaStream | null = null; let timer: ReturnType<typeof setInterval> | null = null; let lastText = ""; let lastAt = 0;
    (async () => {
      const BD = (window as unknown as { BarcodeDetector?: new (o: object) => { detect: (v: HTMLVideoElement) => Promise<{ rawValue: string }[]> } }).BarcodeDetector;
      if (!BD) { setFlash({ tone: "err", text: "This browser cannot scan with the camera. Use Chrome on Android, or a USB/Bluetooth scanner." }); setCamera(false); return; }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        if (!videoRef.current) return;
        videoRef.current.srcObject = stream; await videoRef.current.play();
        const det = new BD({ formats: ["qr_code", "code_128"] });
        timer = setInterval(async () => {
          if (!videoRef.current || busy.current) return;
          const found = await det.detect(videoRef.current).catch(() => []);
          const t = found[0]?.rawValue; if (!t) return;
          if (t === lastText && Date.now() - lastAt < 3000) return;
          lastText = t; lastAt = Date.now(); await submitScan(t);
        }, 350);
      } catch { setFlash({ tone: "err", text: "Camera permission was refused." }); setCamera(false); }
    })();
    return () => { if (timer) clearInterval(timer); stream?.getTracks().forEach((t) => t.stop()); };
  }, [camera]); // eslint-disable-line react-hooks/exhaustive-deps

  const remove = (code: string) => start(async () => {
    const r = await removeFromDispatchAction(d.id, code);
    if (!r.ok) { setFlash({ tone: "err", text: r.error }); return; }
    setPackets((ps) => ps.filter((p) => p.code !== code));
  });
  const saveDetails = () => start(async () => {
    const r = await saveDispatchAction({ id: d.id, ...form });
    if (!r.ok) { setFormMsg({ tone: "err", text: r.error }); return; }
    setD(r.data); setFormMsg({ tone: "ok", text: "Saved" });
  });
  const finish = () => start(async () => {
    const r = await finishDispatchAction(d.id);
    setConfirmFinish(false);
    if (!r.ok) { setFlash({ tone: "err", text: r.error }); return; }
    setD(r.data); router.refresh();
  });
  const del = () => start(async () => {
    if (!deleting) return;
    const r = await deleteDispatchAction(d.id, deleting.reason);
    if (!r.ok) { setDeleting({ ...deleting, error: r.error }); return; }
    router.push("/dispatch");
  });
  const dirty = form.customer !== d.customer_name || form.po !== (d.po_number ?? "") || form.invoice !== (d.invoice_number ?? "") || form.invoiceDate !== (d.invoice_date ?? "") || form.notes !== (d.notes ?? "");

  return (
    <div>
      <Link href="/dispatch" className="mb-3 inline-flex items-center gap-1 text-sm text-muted hover:text-ink"><ArrowLeft size={14} /> All dispatches</Link>
      <PageHeader eyebrow={d.code} title={d.customer_name}
        description={open ? "Scan each packet going out. Wrong, voided or already-dispatched packets are refused." : `Dispatched ${formatDateTime(d.dispatched_at)} by ${d.dispatched_by_name ?? "—"}.`}
        actions={<>
          <Link href={`/print/labels/${d.id}`} target="_blank" className={`btn btn-dark ${packets.length ? "" : "pointer-events-none opacity-50"}`}><Printer size={16} /> Customer labels</Link>
          {isAdmin && <button className="btn btn-ghost" title="Delete dispatch" onClick={() => setDeleting({ reason: "", error: "" })}><Trash2 size={16} /></button>}
        </>} />

      <div className="grid gap-5 lg:grid-cols-[1fr_340px]">
        <div className="space-y-4">
          {open && (
            <div className="card p-4">
              <form onSubmit={(e) => { e.preventDefault(); const v = scan; setScan(""); submitScan(v); }} className="flex gap-2">
                <div className="relative flex-1">
                  <ScanLine size={18} className="absolute left-3 top-1/2 -translate-y-1/2 text-accent" />
                  <input ref={scanRef} autoFocus className="input h-12 pl-10 font-mono text-base" placeholder="Scan QR or type PKT-000123 and press Enter"
                    value={scan} onChange={(e) => setScan(e.target.value)} />
                </div>
                <button type="button" className={`btn h-12 ${camera ? "btn-dark" : "btn-secondary"}`} onClick={() => setCamera((c) => !c)}><Camera size={18} /><span className="hidden sm:inline">{camera ? "Stop" : "Camera"}</span></button>
              </form>
              {camera && <video ref={videoRef} muted playsInline className="mt-3 aspect-video w-full rounded-lg bg-black object-cover" />}
              {flash && (
                <div className={`mt-3 flex items-start gap-2 rounded-lg px-3 py-2 text-sm font-medium ${flash.tone === "ok" ? "bg-ok-50 text-ok" : "bg-danger-50 text-danger"}`}>
                  {flash.tone === "ok" ? <Check size={16} className="mt-0.5 shrink-0" /> : <X size={16} className="mt-0.5 shrink-0" />}{flash.text}
                </div>
              )}
            </div>
          )}

          <div className="card overflow-x-auto">
            <table className="table">
              <thead><tr><th>#</th><th>Packet</th><th>Part</th><th className="text-right">Qty</th><th className="hidden md:table-cell">Packer · QC</th>{open && <th />}</tr></thead>
              <tbody>
                {packets.map((p, i) => (
                  <tr key={p.code}>
                    <td className="text-muted">{i + 1}</td>
                    <td className="font-mono text-[13px] font-semibold">{p.code}</td>
                    <td>{p.item_name_snapshot}{p.part_code_snapshot && <div className="font-mono text-[11px] text-muted">{p.part_code_snapshot}</div>}</td>
                    <td className="text-right font-semibold">{qty(p.quantity)}</td>
                    <td className="hidden text-xs md:table-cell">{p.packer_name}<div className="text-muted">{p.qc_checker_name} / {p.qc_inspector_name}</div></td>
                    {open && <td className="text-right"><button className="btn btn-ghost btn-sm" disabled={pending} onClick={() => remove(p.code)} title="Remove from dispatch"><X size={14} /></button></td>}
                  </tr>
                ))}
                {!packets.length && <tr><td colSpan={6} className="py-10 text-center text-sm text-muted">No packets scanned yet.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>

        <div className="space-y-4">
          <div className="card p-4">
            <div className="eyebrow mb-2">Summary</div>
            {groups.map((g) => (
              <div key={g.name} className="flex items-baseline justify-between gap-3 border-b border-line py-2 last:border-0">
                <div className="min-w-0"><div className="font-semibold">{g.name}</div>{g.code && <div className="font-mono text-[11px] text-muted">{g.code}</div>}</div>
                <div className="text-right"><div className="font-bold">{qty(g.q)} {unitLabel(g.unit)}</div><div className="text-xs text-muted">{g.n} pkts</div></div>
              </div>
            ))}
            {!groups.length && <p className="text-sm text-muted">Nothing scanned yet.</p>}
          </div>

          <div className="card space-y-3 p-4">
            <div className="eyebrow">Customer & invoice</div>
            <label className="block"><span className="label">Customer *</span><input className="input" disabled={!canEdit} value={form.customer} onChange={(e) => setForm({ ...form, customer: e.target.value })} /></label>
            <label className="block"><span className="label">PO number</span><input className="input" disabled={!canEdit} value={form.po} onChange={(e) => setForm({ ...form, po: e.target.value })} /></label>
            <div className="grid grid-cols-2 gap-2">
              <label className="block"><span className="label">Invoice no</span><input className="input" disabled={!canEdit} value={form.invoice} onChange={(e) => setForm({ ...form, invoice: e.target.value })} placeholder="2425 / 0187" /></label>
              <label className="block"><span className="label">Invoice date</span><input type="date" className="input" disabled={!canEdit} value={form.invoiceDate} onChange={(e) => setForm({ ...form, invoiceDate: e.target.value })} /></label>
            </div>
            <label className="block"><span className="label">Notes</span><input className="input" disabled={!canEdit} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} /></label>
            {canEdit && <button className="btn btn-secondary w-full" disabled={!dirty || pending} onClick={saveDetails}>Save details</button>}
            {formMsg && <p className={`text-sm ${formMsg.tone === "ok" ? "text-ok" : "text-danger"}`}>{formMsg.text}</p>}
          </div>

          {open && (
            <button className="btn btn-primary h-12 w-full text-base" disabled={!packets.length || pending} onClick={() => setConfirmFinish(true)}>
              <Truck size={18} /> Finish dispatch
            </button>
          )}
        </div>
      </div>

      {confirmFinish && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" onClick={() => setConfirmFinish(false)}>
          <div className="card w-full max-w-md p-5" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-bold">Finish {d.code}?</h3>
            <p className="mt-1 text-sm text-muted">{packets.length} packets leave packed stock and are marked dispatched to {d.customer_name}.
              {!d.invoice_number && " The invoice number is still empty; only the administrator can add it after finishing."}</p>
            <div className="mt-4 flex justify-end gap-2">
              <button className="btn btn-secondary" onClick={() => setConfirmFinish(false)}>Cancel</button>
              <button className="btn btn-primary" disabled={pending} onClick={finish}>{pending && <Loader2 size={16} className="animate-spin" />} Finish dispatch</button>
            </div>
          </div>
        </div>
      )}
      {deleting && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" onClick={() => setDeleting(null)}>
          <div className="card w-full max-w-md p-5" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-bold">Delete {d.code}?</h3>
            <p className="mt-1 text-sm text-muted">The dispatch is removed and its {packets.length} packets go back into packed stock. The deletion is written to the audit log.</p>
            <label className="mt-4 block"><span className="label">Reason *</span><input autoFocus className="input" value={deleting.reason} onChange={(e) => setDeleting({ ...deleting, reason: e.target.value })} /></label>
            {deleting.error && <p className="mt-2 text-sm text-danger">{deleting.error}</p>}
            <div className="mt-4 flex justify-end gap-2">
              <button className="btn btn-secondary" onClick={() => setDeleting(null)}>Cancel</button>
              <button className="btn btn-danger" disabled={pending} onClick={del}>Delete dispatch</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
