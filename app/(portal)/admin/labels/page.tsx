import type { Metadata } from "next";
import { requireProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import type { LabelSettings } from "@/lib/labels";
import { LabelSettingsForm } from "./LabelSettingsForm";

export const metadata: Metadata = { title: "Label settings" };

export default async function LabelSettingsPage() {
  await requireProfile(["admin"]);
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("label_settings");
  if (error) throw new Error(error.message);
  return <LabelSettingsForm initial={(data ?? {}) as LabelSettings} />;
}
