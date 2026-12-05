import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requireProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import type { Dispatch, Packet } from "@/lib/labels";
import { DispatchDesk } from "./DispatchDesk";

export const metadata: Metadata = { title: "Dispatch" };

export default async function DispatchPage({ params }: { params: Promise<{ id: string }> }) {
  const profile = await requireProfile(["admin", "operator"]);
  const { id } = await params;
  if (!/^\d+$/.test(id)) notFound();
  const supabase = await createClient();
  const [{ data: d }, { data: packets, error }] = await Promise.all([
    supabase.from("dispatches").select("*").eq("id", Number(id)).maybeSingle(),
    supabase.from("packets").select("*").eq("dispatch_id", Number(id)).order("id"),
  ]);
  if (error) throw new Error(error.message);
  if (!d) notFound();
  return <DispatchDesk dispatch={d as Dispatch} initialPackets={(packets ?? []) as Packet[]} isAdmin={profile.role === "admin"} />;
}
