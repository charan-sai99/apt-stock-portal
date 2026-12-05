import type { Metadata } from "next";
import { requireProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import type { Packet } from "@/lib/labels";
import { PacketList } from "./PacketList";

export const metadata: Metadata = { title: "Packed stock" };

export type PackedSummary = { zoho_item_id: string; item_name: string; part_code: string | null; unit: string; packets: number; quantity: number | string; oldest_packed_at: string };

export default async function PacketsPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  await requireProfile(["admin", "operator"]);
  const { status = "in_stock" } = await searchParams;
  const st = ["in_stock", "dispatched", "void", "all"].includes(status) ? status : "in_stock";
  const supabase = await createClient();
  let q = supabase.from("packets").select("*").order("id", { ascending: false }).limit(500);
  if (st !== "all") q = q.eq("status", st);
  const [{ data: packets, error: e1 }, { data: summary, error: e2 }] = await Promise.all([q, supabase.rpc("packed_stock_summary")]);
  if (e1 || e2) throw new Error((e1 ?? e2)!.message);
  return <PacketList packets={(packets ?? []) as Packet[]} summary={(summary ?? []) as PackedSummary[]} status={st} />;
}
