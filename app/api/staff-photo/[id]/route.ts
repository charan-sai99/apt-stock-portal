import { NextResponse, type NextRequest } from "next/server";
import { getProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

/** Photo of a person on the packing & QC list. Staff only; 404 when there is none (UI shows initials). */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const me = await getProfile();
  if (!me || me.role === "customer") return new NextResponse(null, { status: 403 });
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return new NextResponse(null, { status: 404 });
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("packing_person_photo", { p_id: id }).maybeSingle<{ content_type: string; data_base64: string }>();
  if (error || !data?.data_base64) return new NextResponse(null, { status: 404 });
  return new NextResponse(new Uint8Array(Buffer.from(data.data_base64, "base64")), {
    headers: { "Content-Type": data.content_type || "image/jpeg", "Cache-Control": "private, max-age=86400" },
  });
}
