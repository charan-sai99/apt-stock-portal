"use server";

import { revalidatePath } from "next/cache";
import { assertRole } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { factoryLocalIso } from "@/lib/format";
import { checkQuantity } from "@/lib/validation";
import type { CountRow } from "@/lib/types";

type Result<T> = { ok: true; data: T } | { ok: false; error: string };

export async function paperDayAction(date: string): Promise<Result<CountRow[]>> {
  try {
    await assertRole(["admin", "operator"]);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, error: "Choose a date." };
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("counts_on_day", { p_date: date });
    if (error) return { ok: false, error: error.message };
    return { ok: true, data: (data ?? []) as CountRow[] };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : "Could not load that day." }; }
}

export async function savePaperAction(input: { date: string; time: string; timezone: string; note: string; entries: { zoho_item_id: string; quantity: string }[] }):
  Promise<Result<{ saved: number; newer_count_exists: string[] }>> {
  try {
    await assertRole(["admin", "operator"]);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date) || !/^\d{2}:\d{2}$/.test(input.time)) return { ok: false, error: "Choose the date and time of the paper record." };
    const entries = [];
    for (const e of input.entries) {
      const q = checkQuantity(e.quantity);
      if (!q.ok) return { ok: false, error: q.error };
      entries.push({ zoho_item_id: String(e.zoho_item_id), quantity: q.value });
    }
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("record_paper_counts", {
      p_counted_at: factoryLocalIso(input.date, input.time, input.timezone), p_entries: entries, p_note: input.note || null,
    });
    if (error) return { ok: false, error: error.message };
    revalidatePath("/register"); revalidatePath("/stock"); revalidatePath("/entry");
    return { ok: true, data: data as { saved: number; newer_count_exists: string[] } };
  } catch (e) { return { ok: false, error: e instanceof Error ? e.message : "Could not save." }; }
}
