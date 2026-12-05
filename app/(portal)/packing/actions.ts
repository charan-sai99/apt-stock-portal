"use server";

import { revalidatePath } from "next/cache";
import { assertRole } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { checkQuantity } from "@/lib/validation";
import type { Dispatch, Packet } from "@/lib/labels";

type Result<T> = { ok: true; data: T } | { ok: false; error: string };
const fail = (e: unknown, fallback: string) => ({ ok: false as const, error: e instanceof Error ? e.message : fallback });
const touch = () => { revalidatePath("/packets"); revalidatePath("/dispatch"); revalidatePath("/packing"); };

export async function createPacketsAction(input: {
  zohoItemId: string; quantities: string[]; batchNo: string; cavity: string;
  packer: string | null; checker: string | null; inspector: string | null;
}): Promise<Result<Packet[]>> {
  try {
    await assertRole(["admin", "operator"]);
    const qs: string[] = [];
    for (const q of input.quantities) {
      const c = checkQuantity(q);
      if (!c.ok) return { ok: false, error: c.error };
      if (Number(c.value) <= 0) return { ok: false, error: "Each packet must hold more than 0." };
      qs.push(c.value);
    }
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("create_packets", {
      p_zoho_item_id: input.zohoItemId, p_quantities: qs, p_batch_no: input.batchNo || null, p_cavity: input.cavity || null,
      p_packer: input.packer, p_qc_checker: input.checker, p_qc_inspector: input.inspector,
    });
    if (error) return { ok: false, error: error.message };
    touch();
    return { ok: true, data: (data ?? []) as Packet[] };
  } catch (e) { return fail(e, "Could not save the packets."); }
}

export async function voidPacketAction(code: string, reason: string): Promise<Result<null>> {
  try {
    await assertRole(["admin", "operator"]);
    const supabase = await createClient();
    const { error } = await supabase.rpc("void_packet", { p_code: code, p_reason: reason });
    if (error) return { ok: false, error: error.message };
    touch();
    return { ok: true, data: null };
  } catch (e) { return fail(e, "Could not void the packet."); }
}

export async function saveDispatchAction(input: { id: number | null; customer: string; po: string; invoice: string; invoiceDate: string; notes: string }): Promise<Result<Dispatch>> {
  try {
    await assertRole(["admin", "operator"]);
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("save_dispatch", {
      p_id: input.id, p_customer: input.customer, p_po: input.po || null, p_invoice: input.invoice || null,
      p_invoice_date: input.invoiceDate || null, p_notes: input.notes || null,
    });
    if (error) return { ok: false, error: error.message };
    touch();
    return { ok: true, data: data as Dispatch };
  } catch (e) { return fail(e, "Could not save the dispatch."); }
}

export async function addToDispatchAction(dispatchId: number, scan: string): Promise<Result<Packet>> {
  try {
    await assertRole(["admin", "operator"]);
    const supabase = await createClient();
    const { error } = await supabase.rpc("dispatch_add_packet", { p_dispatch_id: dispatchId, p_scan: scan });
    if (error) return { ok: false, error: error.message };
    const code = (scan.match(/PKT-\d{6}/i)?.[0] ?? "").toUpperCase();
    const { data } = await supabase.from("packets").select("*").eq("code", code).single();
    return { ok: true, data: data as Packet };
  } catch (e) { return fail(e, "Could not add the packet."); }
}

export async function removeFromDispatchAction(dispatchId: number, code: string): Promise<Result<null>> {
  try {
    await assertRole(["admin", "operator"]);
    const supabase = await createClient();
    const { error } = await supabase.rpc("dispatch_remove_packet", { p_dispatch_id: dispatchId, p_code: code });
    if (error) return { ok: false, error: error.message };
    return { ok: true, data: null };
  } catch (e) { return fail(e, "Could not remove the packet."); }
}

export async function finishDispatchAction(dispatchId: number): Promise<Result<Dispatch>> {
  try {
    await assertRole(["admin", "operator"]);
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("finish_dispatch", { p_dispatch_id: dispatchId });
    if (error) return { ok: false, error: error.message };
    touch();
    return { ok: true, data: data as Dispatch };
  } catch (e) { return fail(e, "Could not finish the dispatch."); }
}

export async function deleteDispatchAction(dispatchId: number, reason: string): Promise<Result<number>> {
  try {
    await assertRole(["admin"]);
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("admin_delete_dispatch", { p_dispatch_id: dispatchId, p_reason: reason });
    if (error) return { ok: false, error: error.message };
    touch();
    return { ok: true, data: (data as { packets_returned: number }).packets_returned };
  } catch (e) { return fail(e, "Could not delete the dispatch."); }
}

export async function saveLabelSettingsAction(settings: Record<string, string>): Promise<Result<null>> {
  try {
    await assertRole(["admin"]);
    const supabase = await createClient();
    const { error } = await supabase.rpc("admin_set_label_settings", { p_settings: settings });
    if (error) return { ok: false, error: error.message };
    revalidatePath("/admin/labels");
    return { ok: true, data: null };
  } catch (e) { return fail(e, "Could not save the settings."); }
}
