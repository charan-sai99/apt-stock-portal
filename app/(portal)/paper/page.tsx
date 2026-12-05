import type { Metadata } from "next";
import { requireProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import type { BoardItem, PortalSummary } from "@/lib/types";
import { PaperEntry } from "./PaperEntry";

export const metadata: Metadata = { title: "Paper records" };

export default async function PaperPage() {
  await requireProfile(["admin", "operator"]);
  const supabase = await createClient();
  const [{ data: board, error }, { data: summary }] = await Promise.all([supabase.rpc("stock_board"), supabase.rpc("portal_summary")]);
  if (error) throw new Error(error.message);
  const s = summary as PortalSummary;
  return <PaperEntry parts={((board ?? []) as BoardItem[]).filter((b) => b.unit && !b.unit_needs_review)} today={s.factory_today} timezone={s.factory_timezone} />;
}
