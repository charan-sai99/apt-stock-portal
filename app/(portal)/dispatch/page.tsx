import type { Metadata } from "next";
import Link from "next/link";
import { Truck } from "lucide-react";
import { requireProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { EmptyState, PageHeader } from "@/components/PageHeader";
import { formatDateTime } from "@/lib/format";
import { calendarLabelDate, type Dispatch, type LabelSettings } from "@/lib/labels";
import { NewDispatch } from "./NewDispatch";

export const metadata: Metadata = { title: "Dispatch" };

export default async function DispatchListPage() {
  await requireProfile(["admin", "operator"]);
  const supabase = await createClient();
  const [{ data, error }, { data: counts }, { data: settings }] = await Promise.all([
    supabase.from("dispatches").select("*").order("id", { ascending: false }).limit(200),
    supabase.from("packets").select("dispatch_id, quantity").not("dispatch_id", "is", null),
    supabase.rpc("label_settings"),
  ]);
  if (error) throw new Error(error.message);
  const dispatches = (data ?? []) as Dispatch[];
  const per = new Map<number, { n: number; q: number }>();
  for (const c of (counts ?? []) as { dispatch_id: number; quantity: number }[]) {
    const v = per.get(c.dispatch_id) ?? { n: 0, q: 0 }; v.n += 1; v.q += Number(c.quantity); per.set(c.dispatch_id, v);
  }
  const s = (settings ?? {}) as LabelSettings;
  return (
    <div>
      <PageHeader eyebrow="Packing" title="Dispatch"
        description="Create a dispatch, scan the packets going out, add the invoice number, then print the customer labels."
        actions={<NewDispatch defaultCustomer={s.label_default_customer ?? ""} />} />
      {dispatches.length === 0 ? (
        <EmptyState icon={Truck} title="No dispatches yet">Start one with “New dispatch”.</EmptyState>
      ) : (
        <div className="card overflow-x-auto">
          <table className="table">
            <thead><tr><th>Dispatch</th><th>Customer</th><th>PO / Invoice</th><th className="text-right">Packets</th><th className="hidden md:table-cell">Created</th><th>Status</th></tr></thead>
            <tbody>
              {dispatches.map((d) => {
                const c = per.get(d.id);
                return (
                  <tr key={d.id}>
                    <td><Link className="font-mono font-semibold text-accent hover:underline" href={`/dispatch/${d.id}`}>{d.code}</Link></td>
                    <td className="font-medium">{d.customer_name}</td>
                    <td className="text-xs">{d.po_number ? `PO ${d.po_number}` : "—"}<div className={d.invoice_number ? "" : "text-warn"}>{d.invoice_number ? `INV ${d.invoice_number}${d.invoice_date ? ` · ${calendarLabelDate(d.invoice_date)}` : ""}` : "Invoice pending"}</div></td>
                    <td className="text-right font-semibold">{c?.n ?? 0}</td>
                    <td className="hidden text-xs md:table-cell">{formatDateTime(d.created_at)}<div className="text-muted">{d.created_by_name}</div></td>
                    <td>{d.status === "open" ? <span className="tag tag-warn">Open</span> : <span className="tag tag-ok">Dispatched</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
