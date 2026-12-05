import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Printer } from "lucide-react";
import { requireProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { PageHeader } from "@/components/PageHeader";
import { formatDateTime } from "@/lib/format";
import { qty, unitLabel, type Dispatch, type Packet } from "@/lib/labels";

export const metadata: Metadata = { title: "Packet" };

const STATUS = { in_stock: ["In packed stock", "tag-ok"], dispatched: ["Dispatched", "tag-muted"], void: ["Void", "tag-danger"] } as const;

/** Opened when a packet QR is scanned with a phone camera (staff sign-in required). */
export default async function PacketPage({ params }: { params: Promise<{ code: string }> }) {
  await requireProfile(["admin", "operator"]);
  const { code } = await params;
  const c = code.toUpperCase();
  if (!/^PKT-\d{6}$/.test(c)) notFound();
  const supabase = await createClient();
  const { data } = await supabase.from("packets").select("*").eq("code", c).maybeSingle();
  if (!data) notFound();
  const p = data as Packet;
  const { data: d } = p.dispatch_id ? await supabase.from("dispatches").select("*").eq("id", p.dispatch_id).maybeSingle() : { data: null };
  const dispatch = d as Dispatch | null;
  const rows: [string, React.ReactNode][] = [
    ["Part", <><b>{p.item_name_snapshot}</b>{p.part_code_snapshot && <span className="ml-2 font-mono text-xs text-muted">{p.part_code_snapshot}</span>}</>],
    ["Quantity", <b key="q">{qty(p.quantity)} {unitLabel(p.unit)}</b>],
    ["Packed", formatDateTime(p.packed_at)],
    ["Packed by", p.packer_name],
    ["QC checked by", p.qc_checker_name],
    ["QC inspected by", p.qc_inspector_name],
    ["Batch / cavity", [p.batch_no, p.cavity].filter(Boolean).join(" · ") || "—"],
    ["Recorded by", p.recorded_by_name],
  ];
  if (dispatch) rows.push(["Dispatch", <Link key="d" href={`/dispatch/${dispatch.id}`} className="text-accent hover:underline">{dispatch.code} · {dispatch.customer_name}{dispatch.invoice_number ? ` · INV ${dispatch.invoice_number}` : ""}</Link>]);
  if (p.void_reason) rows.push(["Void reason", p.void_reason]);
  return (
    <div className="mx-auto max-w-xl">
      <PageHeader eyebrow="Packet" title={p.code}
        actions={<><span className={`tag ${STATUS[p.status][1]}`}>{STATUS[p.status][0]}</span>
          <Link href={`/print/tags?codes=${p.code}`} target="_blank" className="btn btn-secondary btn-sm"><Printer size={14} /> Reprint tag</Link></>} />
      <div className="card divide-y divide-line">
        {rows.map(([k, v]) => <div key={k} className="flex justify-between gap-4 px-4 py-3 text-sm"><span className="text-muted">{k}</span><span className="text-right">{v}</span></div>)}
      </div>
    </div>
  );
}
