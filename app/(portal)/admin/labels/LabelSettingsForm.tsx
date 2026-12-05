"use client";

import { useState, useTransition } from "react";
import { PageHeader } from "@/components/PageHeader";
import type { LabelSettings } from "@/lib/labels";
import { saveLabelSettingsAction } from "../../packing/actions";

const FIELDS: [keyof LabelSettings, string, string][] = [
  ["label_site_url", "Public site address (used in the QR link)", "https://apt-stock.netlify.app"],
  ["label_company_name", "From: company name", "M/s. AXIS PLASTICS TRANSITION"],
  ["label_address_1", "Address line 1", ""],
  ["label_address_2", "Address line 2", ""],
  ["label_default_customer", "Default customer for new dispatches", ""],
];

export function LabelSettingsForm({ initial }: { initial: LabelSettings }) {
  const [v, setV] = useState<Record<string, string>>(Object.fromEntries(FIELDS.map(([k]) => [k, initial[k] ?? ""])));
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const save = () => start(async () => {
    if (v.label_site_url && !/^https:\/\/[^\s/]+/.test(v.label_site_url)) { setMsg({ ok: false, text: "The site address must start with https://" }); return; }
    const r = await saveLabelSettingsAction(v);
    setMsg(r.ok ? { ok: true, text: "Saved." } : { ok: false, text: r.error });
  });
  return (
    <div className="max-w-2xl">
      <PageHeader eyebrow="Administration" title="Label settings" description="Text printed on packet tags and customer labels." />
      <div className="card space-y-4 p-5">
        {FIELDS.map(([k, label, ph]) => (
          <label key={k} className="block"><span className="label">{label}</span>
            <input className="input" value={v[k]} placeholder={ph} onChange={(e) => setV({ ...v, [k]: e.target.value })} /></label>
        ))}
        <p className="text-xs text-muted">If the site address is empty, QR codes point to the address the page was opened from (for example localhost while testing), so set it before printing real tags.</p>
        <div className="flex items-center gap-3">
          <button className="btn btn-primary" disabled={pending} onClick={save}>Save settings</button>
          {msg && <span className={`text-sm ${msg.ok ? "text-ok" : "text-danger"}`}>{msg.text}</span>}
        </div>
      </div>
    </div>
  );
}
