// Copies the factory team (names, designations, order, photos) from the APT Production Log
// into this portal's "Packing & QC people" list. Nobody gets a login from this.
//
// Usage (PowerShell, in this project folder):
//   node scripts/import-prodn-log-people.mjs --from E:\APT_2026\apt\apt-prodn-log
//       dry run: lists who would be added; changes nothing
//   node scripts/import-prodn-log-people.mjs --from E:\APT_2026\apt\apt-prodn-log --apply
//
// Reads keys from both projects' .env.local files on this computer and never prints them.
// Safe to run again: people already on the list (same name) are not duplicated; an existing
// designation or photo is only filled in when it is empty here. Needs migration 0012.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";

function args() {
  const a = {}; const v = process.argv.slice(2);
  for (let i = 0; i < v.length; i++) {
    if (!v[i].startsWith("--")) continue;
    const n = v[i + 1];
    if (n && !n.startsWith("--")) { a[v[i].slice(2)] = n; i++; } else a[v[i].slice(2)] = true;
  }
  return a;
}
function readEnv(file) {
  if (!existsSync(file)) throw new Error(`Not found: ${file}`);
  const env = {};
  for (const line of readFileSync(file, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "").trim();
  }
  return env;
}
const origin = (u) => { try { return new URL(u).origin; } catch { throw new Error("NEXT_PUBLIC_SUPABASE_URL is not a valid URL"); } };
const norm = (s) => String(s ?? "").trim().replace(/\s+/g, " ");

async function main() {
  const a = args();
  if (!a.from) throw new Error("Pass --from <Production Log project folder>");
  const apply = a.apply === true;

  const srcEnv = readEnv(path.join(String(a.from), ".env.local"));
  const dstEnv = readEnv(path.join(process.cwd(), ".env.local"));
  const srcKey = srcEnv.SUPABASE_SECRET_KEY || srcEnv.SUPABASE_SERVICE_ROLE_KEY;
  const dstKey = dstEnv.SUPABASE_SERVICE_ROLE_KEY || dstEnv.SUPABASE_SECRET_KEY;
  if (!srcKey) throw new Error("The Production Log .env.local has no SUPABASE_SECRET_KEY.");
  if (!dstKey) throw new Error("This portal's .env.local has no SUPABASE_SERVICE_ROLE_KEY.");
  const opts = { auth: { persistSession: false, autoRefreshToken: false } };
  const src = createClient(origin(srcEnv.NEXT_PUBLIC_SUPABASE_URL), srcKey, opts);
  const dst = createClient(origin(dstEnv.NEXT_PUBLIC_SUPABASE_URL), dstKey, opts);
  const same = origin(srcEnv.NEXT_PUBLIC_SUPABASE_URL) === origin(dstEnv.NEXT_PUBLIC_SUPABASE_URL);

  const { data: team, error: e1 } = await src.from("profiles")
    .select("id, display_name, designation, display_order, role, is_active")
    .in("role", ["operator", "supervisor"]).eq("is_active", true)
    .order("display_order").order("display_name");
  if (e1) throw new Error(`Could not read the Production Log team: ${e1.message}`);

  const { data: existing, error: e2 } = await dst.from("packing_people").select("id, display_name, designation, display_order");
  if (e2) throw new Error(/packing_people/.test(e2.message) ? "Run migration 0012 in this portal's Supabase first." : `Could not read the people list: ${e2.message}`);
  const { data: photoRows } = await dst.from("packing_person_photos").select("person_id");
  const hasPhoto = new Set((photoRows ?? []).map((r) => r.person_id));
  const byName = new Map((existing ?? []).map((p) => [norm(p.display_name).toLowerCase(), p]));

  console.log(`\n${apply ? "APPLY" : "DRY RUN — nothing will be changed"} · ${team.length} active people in the Production Log${same ? " (same Supabase project)" : ""}\n`);
  let added = 0, updated = 0, photos = 0, skipped = 0;
  for (const t of team) {
    const name = norm(t.display_name);
    if (name.length < 2) continue;
    const { data: ph } = await src.rpc("get_profile_photo", { p_profile_id: t.id }).maybeSingle();
    const photoOk = ph?.data_base64 && ph.data_base64.length <= 400000 && ["image/jpeg", "image/png", "image/webp"].includes(ph.content_type);
    const hit = byName.get(name.toLowerCase());
    let id = hit?.id;
    if (!hit) {
      console.log(`  add     ${name.padEnd(28)} ${String(t.designation ?? "").padEnd(18)} ${photoOk ? "photo" : "no photo"}`);
      if (apply) {
        const { data: row, error } = await dst.from("packing_people")
          .insert({ display_name: name, designation: t.designation || null, display_order: t.display_order ?? 100 }).select("id").single();
        if (error) throw new Error(`Adding ${name} failed: ${error.message}`);
        id = row.id;
      }
      added++;
    } else {
      const fill = {};
      if (!hit.designation && t.designation) fill.designation = t.designation;
      if (hit.display_order === 100 && t.display_order != null && t.display_order !== 100) fill.display_order = t.display_order;
      const newPhoto = photoOk && !hasPhoto.has(hit.id);
      if (Object.keys(fill).length || newPhoto) {
        console.log(`  update  ${name.padEnd(28)} ${Object.keys(fill).join(", ")}${newPhoto ? " photo" : ""}`);
        if (apply && Object.keys(fill).length) {
          const { error } = await dst.from("packing_people").update({ ...fill, updated_at: new Date().toISOString() }).eq("id", hit.id);
          if (error) throw new Error(`Updating ${name} failed: ${error.message}`);
        }
        updated++;
      } else { skipped++; }
      if (!newPhoto) continue;
    }
    if (photoOk && (!hit || !hasPhoto.has(hit.id))) {
      if (apply && id) {
        const { error } = await dst.from("packing_person_photos")
          .upsert({ person_id: id, content_type: ph.content_type, data_base64: ph.data_base64, updated_at: new Date().toISOString() });
        if (error) throw new Error(`Photo for ${name} failed: ${error.message}`);
      }
      photos++;
    } else if (ph?.data_base64 && !photoOk) {
      console.log(`          (photo for ${name} is too large or an unsupported type — add it in the portal instead)`);
    }
  }
  console.log(`\n${apply ? "Done" : "Would do"}: ${added} added, ${updated} updated, ${photos} photos, ${skipped} already up to date.`);
  if (!apply) console.log("Run again with --apply to write these changes.");
  console.log("");
}

main().catch((e) => { console.error(`\n✖ ${e.message}\n`); process.exit(1); });
