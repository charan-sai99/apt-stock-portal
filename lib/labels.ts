import QRCode from "qrcode";

export type LabelSettings = {
  label_company_name?: string;
  label_address_1?: string;
  label_address_2?: string;
  label_site_url?: string;
  label_default_customer?: string;
};

export type Packet = {
  id: number;
  code: string;
  zoho_item_id: string;
  item_name_snapshot: string;
  part_code_snapshot: string | null;
  unit: string;
  quantity: number | string;
  batch_no: string | null;
  cavity: string | null;
  packed_at: string;
  packer_name: string | null;
  qc_checker_name: string | null;
  qc_inspector_name: string | null;
  recorded_by_name: string | null;
  status: "in_stock" | "dispatched" | "void";
  dispatch_id: number | null;
  void_reason: string | null;
};

export type Dispatch = {
  id: number;
  code: string;
  customer_name: string;
  po_number: string | null;
  invoice_number: string | null;
  invoice_date: string | null;
  status: "open" | "dispatched";
  notes: string | null;
  created_by_name: string | null;
  created_at: string;
  dispatched_at: string | null;
  dispatched_by_name: string | null;
};

/** "No's" for piece units (as on the existing labels), otherwise the unit itself. */
export function unitLabel(unit: string) {
  return /^(pcs?|nos?|no's|numbers?|pieces?)$/i.test(unit.trim()) ? "No's" : unit;
}

export function initials(name: string | null | undefined) {
  if (!name) return "—";
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return (parts.length === 1 ? parts[0].slice(0, 2) : parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

/** dd.mm.yyyy in the factory timezone. */
export function labelDate(iso: string | Date, tz = "Asia/Kolkata") {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: tz, day: "2-digit", month: "2-digit", year: "numeric" }).formatToParts(new Date(iso));
  const v = Object.fromEntries(p.map((x) => [x.type, x.value]));
  return `${v.day}.${v.month}.${v.year}`;
}

/** dd.mm.yyyy for a calendar date (YYYY-MM-DD). */
export function calendarLabelDate(date: string) {
  const [y, m, d] = date.split("-");
  return `${d}.${m}.${y}`;
}

export function qty(n: number | string) {
  return new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 }).format(Number(n));
}

export function siteBase(settings: LabelSettings, requestOrigin: string) {
  return (settings.label_site_url?.trim() || requestOrigin).replace(/\/+$/, "");
}

/** Agreed QR format for the packet tag: link first, then readable details. */
export function packetQrText(p: Packet, base: string, tz = "Asia/Kolkata") {
  return [
    `${base}/p/${p.code}`,
    `APT | ${p.part_code_snapshot ?? "-"} | ${p.item_name_snapshot}`.slice(0, 90),
    `QTY ${Number(p.quantity)} | PKD ${labelDate(p.packed_at, tz)}`,
    `QC ${initials(p.qc_checker_name)}/${initials(p.qc_inspector_name)}`,
  ].join("\n");
}

export async function qrSvg(text: string) {
  return QRCode.toString(text, { type: "svg", errorCorrectionLevel: "M", margin: 0 });
}

/** Font-size step for long part names so they stay inside the label. */
export function nameSize(name: string, a = 22, b = 34) {
  const n = name.trim().length;
  return n <= a ? "" : n <= b ? "n2" : "n3";
}
