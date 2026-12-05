import type { Metadata } from "next";
import { requireProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import type { BoardItem } from "@/lib/types";
import type { Staff } from "@/components/StaffPicker";
import { PackingForm } from "./PackingForm";

export const metadata: Metadata = { title: "Pack & tag" };

export default async function PackingPage() {
  await requireProfile(["admin", "operator"]);
  const supabase = await createClient();
  const [{ data: board, error: e1 }, { data: staff, error: e2 }] = await Promise.all([
    supabase.rpc("stock_board"),
    supabase.rpc("packing_staff"),
  ]);
  if (e1 || e2) throw new Error((e1 ?? e2)!.message);
  return <PackingForm parts={((board ?? []) as BoardItem[]).filter((b) => b.unit)} staff={(staff ?? []) as Staff[]} />;
}
