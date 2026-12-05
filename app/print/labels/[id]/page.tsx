import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { requireProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { calendarLabelDate, labelDate, nameSize, qrSvg, qty, siteBase, unitLabel, type Dispatch, type LabelSettings, type Packet } from "@/lib/labels";
import { PrintToolbar } from "../../PrintToolbar";
import { Sheets, printParams } from "../../Sheets";

export const metadata: Metadata = { title: "Customer labels" };

export default async function CustomerLabelsPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ start?: string; dx?: string; dy?: string }> }) {
  await requireProfile(["admin", "operator"]);
  const { id } = await params;
  if (!/^\d+$/.test(id)) notFound();
  const sp = await searchParams;
  const supabase = await createClient();
  const [{ data: d }, { data: rows, error }, { data: st }] = await Promise.all([
    supabase.from("dispatches").select("*").eq("id", Number(id)).maybeSingle(),
    supabase.from("packets").select("*").eq("dispatch_id", Number(id)).order("id"),
    supabase.rpc("label_settings"),
  ]);
  if (error) throw new Error(error.message);
  if (!d) notFound();
  const dispatch = d as Dispatch;
  const s = (st ?? {}) as LabelSettings;
  const h = await headers();
  const base = siteBase(s, `${h.get("x-forwarded-proto") ?? "http"}://${h.get("x-forwarded-host") ?? h.get("host")}`);
  const packets = (rows ?? []) as Packet[];
  const date = dispatch.invoice_date ? calendarLabelDate(dispatch.invoice_date) : labelDate(new Date());

  // Packets are numbered per part: 1/9 … 9/9, with the part total.
  const byPart = new Map<string, Packet[]>();
  for (const p of packets) byPart.set(p.zoho_item_id, [...(byPart.get(p.zoho_item_id) ?? []), p]);
  const ordered = [...byPart.values()].flat();
  const svgs = await Promise.all(ordered.map((p) => qrSvg(`${base}/p/${p.code}`)));
  const { start, dx, dy } = printParams(sp);

  const cells = ordered.map((p, i) => {
    const group = byPart.get(p.zoho_item_id)!;
    const n = group.indexOf(p) + 1;
    const total = group.reduce((t, x) => t + Number(x.quantity), 0);
    const u = unitLabel(p.unit);
    return (
      <div className="cust" key={p.code}>
        <div className="top">
          <div>
            <div><b>To: {dispatch.customer_name}</b></div>
            <div className="row"><div>PO No : {dispatch.po_number ?? ""}</div></div>
            <div className="row"><div>INVNO : {dispatch.invoice_number ?? ""}</div></div>
            <div className="row"><div className={`pname ${nameSize(p.item_name_snapshot, 24, 34)}`}>Part : <b>{p.item_name_snapshot}</b></div></div>
            <div className="row"><div>PART No : <b>{p.part_code_snapshot ?? ""}</b></div></div>
          </div>
          <div style={{ width: "15mm", height: "15mm" }} dangerouslySetInnerHTML={{ __html: svgs[i] }} />
        </div>
        <div className="row"><div>Date : {date}</div><div>No of Pkts : <b>{n} / {group.length}</b></div></div>
        <div className="row"><div>QTY : <b>{qty(p.quantity)} {u}</b></div><div>TOTAL QTY : <b>{qty(total)} {u}</b></div></div>
        {(p.batch_no || p.cavity) && <div className="row"><div>{[p.batch_no && `BATCH No : ${p.batch_no}`, p.cavity && `Cavity : ${p.cavity}`].filter(Boolean).join("   ")}</div></div>}
        <div className="from">
          <b>From: {s.label_company_name}</b>
          <div>{s.label_address_1}</div>
          <div>{s.label_address_2} <span style={{ float: "right", fontFamily: "monospace" }}>{p.code}</span></div>
        </div>
      </div>
    );
  });
  const sheets = Math.ceil((start - 1 + cells.length) / 21);
  return (
    <>
      <PrintToolbar count={cells.length} sheets={sheets} title={`Customer labels · ${dispatch.code}`} />
      {!dispatch.invoice_number && <p style={{ textAlign: "center", color: "#b45309", font: "13px sans-serif", margin: "0 0 10px" }}>The invoice number is still empty on this dispatch.</p>}
      {cells.length ? <Sheets cells={cells} start={start} dx={dx} dy={dy} /> : <p style={{ textAlign: "center" }}>No packets in this dispatch.</p>}
    </>
  );
}
