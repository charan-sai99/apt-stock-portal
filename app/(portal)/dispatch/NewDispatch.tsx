"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Plus } from "lucide-react";
import { saveDispatchAction } from "../packing/actions";

export function NewDispatch({ defaultCustomer }: { defaultCustomer: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [customer, setCustomer] = useState(defaultCustomer);
  const [po, setPo] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const create = () => start(async () => {
    const r = await saveDispatchAction({ id: null, customer, po, invoice: "", invoiceDate: "", notes: "" });
    if (!r.ok) { setError(r.error); return; }
    router.push(`/dispatch/${r.data.id}`);
  });
  return (
    <>
      <button className="btn btn-primary" onClick={() => setOpen(true)}><Plus size={16} /> New dispatch</button>
      {open && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" onClick={() => setOpen(false)}>
          <div className="card w-full max-w-md p-5" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-bold">New dispatch</h3>
            <p className="mt-1 text-sm text-muted">The invoice number can be added later.</p>
            <label className="mt-4 block"><span className="label">Customer *</span><input autoFocus className="input" value={customer} onChange={(e) => setCustomer(e.target.value)} /></label>
            <label className="mt-3 block"><span className="label">PO number</span><input className="input" value={po} onChange={(e) => setPo(e.target.value)} /></label>
            {error && <p className="mt-2 text-sm text-danger">{error}</p>}
            <div className="mt-4 flex justify-end gap-2">
              <button className="btn btn-secondary" onClick={() => setOpen(false)}>Cancel</button>
              <button className="btn btn-primary" disabled={pending} onClick={create}>Create & start scanning</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
