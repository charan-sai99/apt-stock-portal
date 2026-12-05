"use client";

import { useRef, useState, useTransition } from "react";
import { Camera, KeyRound, Loader2, UserPlus, Users } from "lucide-react";
import { initials } from "@/lib/labels";
import { addPackingPeopleAction, setPackingPhotoAction, updatePackingPersonAction } from "./actions";

export type Person = { id: string; display_name: string; designation: string | null; is_active: boolean; display_order: number; has_login: boolean; has_photo: boolean; photo_v: string };

/** Shrinks a photo to 256 px (JPEG) in the browser before upload. */
async function toSmallJpeg(file: File): Promise<string> {
  const img = await createImageBitmap(file);
  const s = Math.min(1, 256 / Math.max(img.width, img.height));
  const c = document.createElement("canvas");
  c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
  c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.82).split(",")[1];
}

function PersonRow({ p }: { p: Person }) {
  const [edit, setEdit] = useState(false);
  const [name, setName] = useState(p.display_name);
  const [desig, setDesig] = useState(p.designation ?? "");
  const [order, setOrder] = useState(String(p.display_order));
  const [msg, setMsg] = useState("");
  const [pending, start] = useTransition();
  const fileRef = useRef<HTMLInputElement>(null);

  const save = (active = p.is_active) => start(async () => {
    const r = await updatePackingPersonAction(p.id, name, desig, active, Number(order) || 100);
    setMsg(r.ok ? "" : r.error); if (r.ok) setEdit(false);
  });
  const photo = (f: File | undefined) => f && start(async () => {
    try {
      const b64 = await toSmallJpeg(f);
      const r = await setPackingPhotoAction(p.id, "image/jpeg", b64);
      setMsg(r.ok ? "" : r.error);
    } catch { setMsg("Could not read that image."); }
  });

  return (
    <tr className={p.is_active ? "" : "opacity-55"}>
      <td className="w-14">
        <button type="button" onClick={() => fileRef.current?.click()} title="Change photo" className="group relative block">
          {p.has_photo
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={`/api/staff-photo/${p.id}?v=${p.photo_v}`} alt="" className="h-10 w-10 rounded-full object-cover ring-1 ring-line" />
            : <span className="grid h-10 w-10 place-items-center rounded-full bg-graphite-700 text-xs font-bold text-accent-200">{initials(p.display_name)}</span>}
          <span className="absolute -bottom-1 -right-1 grid h-5 w-5 place-items-center rounded-full bg-white text-graphite-600 shadow ring-1 ring-line"><Camera size={11} /></span>
        </button>
        <input ref={fileRef} type="file" accept="image/*" capture="user" className="hidden" onChange={(e) => photo(e.target.files?.[0])} />
      </td>
      <td>
        {edit ? (
          <div className="grid gap-1.5 sm:grid-cols-[1fr_1fr_70px]">
            <input className="input h-9" value={name} onChange={(e) => setName(e.target.value)} aria-label="Name" />
            <input className="input h-9" value={desig} onChange={(e) => setDesig(e.target.value)} placeholder="Designation" aria-label="Designation" />
            <input className="input h-9" value={order} inputMode="numeric" onChange={(e) => setOrder(e.target.value.replace(/\D/g, ""))} title="Order in the list (lower first)" aria-label="Order" />
          </div>
        ) : (
          <><div className="font-semibold">{p.display_name} {p.has_login && <span className="tag tag-unit ml-1"><KeyRound size={10} /> login</span>}</div>
            {p.designation && <div className="text-[12px] text-muted">{p.designation}</div>}</>
        )}
        {msg && <div className="mt-1 text-[12px] text-danger">{msg}</div>}
      </td>
      <td>
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm">
          <input type="checkbox" checked={p.is_active} disabled={pending} onChange={(e) => save(e.target.checked)} />
          {p.is_active ? "In list" : "Hidden"}
        </label>
      </td>
      <td className="whitespace-nowrap text-right">
        {pending && <Loader2 size={14} className="mr-2 inline animate-spin" />}
        {edit
          ? <><button className="btn btn-ghost btn-sm" onClick={() => setEdit(false)}>Cancel</button><button className="btn btn-dark btn-sm" disabled={pending} onClick={() => save()}>Save</button></>
          : <button className="btn btn-ghost btn-sm" onClick={() => setEdit(true)}>Edit</button>}
      </td>
    </tr>
  );
}

export function PackingPeople({ people }: { people: Person[] }) {
  const [text, setText] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  const add = () => start(async () => {
    const r = await addPackingPeopleAction(text);
    if (!r.ok) { setMsg({ ok: false, text: r.error }); return; }
    setText("");
    setMsg({ ok: true, text: `Added ${r.data.added.length}.${r.data.skipped.length ? ` Already on the list: ${r.data.skipped.join(", ")}.` : ""}` });
  });
  const active = people.filter((p) => p.is_active).length;
  return (
    <section className="mt-10">
      <div className="mb-4 flex items-end justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold"><Users size={18} className="text-accent" /> Packing & QC people</h2>
          <p className="max-w-2xl text-sm text-muted">Everyone who can be chosen as packer, QC checker or QC inspector. They need no login. Untick “In list” for someone who no longer packs or checks; their past packets keep their name.</p>
        </div>
        <span className="tag tag-muted">{active} in list</span>
      </div>
      <div className="grid gap-5 xl:grid-cols-[1fr_360px]">
        <div className="card overflow-x-auto">
          <table className="table">
            <thead><tr><th>Photo</th><th>Name</th><th>Packing / QC</th><th /></tr></thead>
            <tbody>
              {people.map((p) => <PersonRow key={`${p.id}-${p.photo_v}-${p.is_active}`} p={p} />)}
              {!people.length && <tr><td colSpan={4} className="py-8 text-center text-sm text-muted">Nobody yet. Add names on the right.</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="card h-fit space-y-3 p-5">
          <div className="flex items-center gap-2"><UserPlus size={18} className="text-accent" /><h3 className="font-semibold">Add people</h3></div>
          <label className="block"><span className="label">Names, one per line</span>
            <textarea className="input h-40 py-2" value={text} onChange={(e) => setText(e.target.value)} placeholder={"Ravi Kiran\nLakshmi\nManju"} /></label>
          <p className="text-[11px] text-muted">Add a photo afterwards by tapping the circle next to a name (on a phone, this opens the camera).</p>
          {msg && <p className={`rounded-lg px-3 py-2 text-sm ${msg.ok ? "bg-ok-50 text-ok" : "bg-danger-50 text-danger"}`}>{msg.text}</p>}
          <button className="btn btn-primary w-full" disabled={pending || !text.trim()} onClick={add}>{pending && <Loader2 size={16} className="animate-spin" />} Add to list</button>
        </div>
      </div>
    </section>
  );
}
