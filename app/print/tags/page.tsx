import type { Metadata } from "next";
import { headers } from "next/headers";
import { requireProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { initials, labelDate, nameSize, packetQrText, qrSvg, qty, siteBase, unitLabel, type LabelSettings, type Packet } from "@/lib/labels";
import { PrintToolbar } from "../PrintToolbar";
import { Sheets, printParams } from "../Sheets";

export const metadata: Metadata = { title: "QR packet tags" };

export default async function TagsPage({ searchParams }: { searchParams: Promise<{ codes?: string; start?: string; dx?: string; dy?: string }> }) {
  await requireProfile(["admin", "operator"]);
  const sp = await searchParams;
  const codes = (sp.codes ?? "").toUpperCase().split(",").map((c) => c.trim()).filter((c) => /^PKT-\d{6}$/.test(c)).slice(0, 500);
  const supabase = await createClient();
  const [{ data, error }, { data: settings }] = await Promise.all([
    supabase.from("packets").select("*").in("code", codes.length ? codes : ["-"]).order("id"),
    supabase.rpc("label_settings"),
  ]);
  if (error) throw new Error(error.message);
  const h = await headers();
  const origin = `${h.get("x-forwarded-proto") ?? "http"}://${h.get("x-forwarded-host") ?? h.get("host")}`;
  const base = siteBase((settings ?? {}) as LabelSettings, origin);
  const packets = (data ?? []) as Packet[];
  const { start, dx, dy } = printParams(sp);
  const svgs = await Promise.all(packets.map((p) => qrSvg(packetQrText(p, base))));

  const cells = packets.map((p, i) => (
    <div className="tag" key={p.code}>
      <div>
        <div style={{ width: "25mm", height: "25mm" }} dangerouslySetInnerHTML={{ __html: svgs[i] }} />
        <div className="code">{p.code}</div>
      </div>
      <div className="meta">
        <div className="brand">APT · PACKET</div>
        <div className={`name ${nameSize(p.item_name_snapshot)}`}>{p.item_name_snapshot}</div>
        <div>{p.part_code_snapshot ?? ""}</div>
        <div className="qty">{qty(p.quantity)} {unitLabel(p.unit)}</div>
        <div>Packed {labelDate(p.packed_at)}{p.batch_no ? ` · B ${p.batch_no}` : ""}{p.cavity ? ` · Cav ${p.cavity}` : ""}</div>
        <div>Packer: {p.packer_name}</div>
        <div>QC: {initials(p.qc_checker_name)} / {initials(p.qc_inspector_name)}</div>
      </div>
    </div>
  ));
  const sheets = Math.ceil((start - 1 + cells.length) / 21);
  return (
    <>
      <PrintToolbar count={cells.length} sheets={sheets} title="QR packet tags" />
      {base.includes("localhost") && <p style={{ textAlign: "center", color: "#b45309", font: "13px sans-serif", margin: "0 0 10px" }}>The QR link points to {base}. Set the public site address under Admin → Label settings before printing real tags.</p>}
      {cells.length ? <Sheets cells={cells} start={start} dx={dx} dy={dy} /> : <p style={{ textAlign: "center" }}>No packets selected.</p>}
    </>
  );
}
