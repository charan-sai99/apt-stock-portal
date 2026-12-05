"use client";

import { useState } from "react";
import { Check } from "lucide-react";
import { initials } from "@/lib/labels";

export type Staff = { id: string; display_name: string; designation: string | null; has_login: boolean; has_photo: boolean };

function Avatar({ person, size = 56 }: { person: Staff; size?: number }) {
  const [failed, setFailed] = useState(!person.has_photo);
  return failed ? (
    <span style={{ width: size, height: size }} className="grid place-items-center rounded-full bg-graphite-700 text-sm font-bold text-accent-200">{initials(person.display_name)}</span>
  ) : (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={`/api/staff-photo/${person.id}`} alt="" width={size} height={size} onError={() => setFailed(true)}
      style={{ width: size, height: size }} className="rounded-full object-cover ring-1 ring-line" />
  );
}

export function StaffPicker({ label, staff, value, onChange }: { label: string; staff: Staff[]; value: string | null; onChange: (id: string) => void }) {
  const chosen = staff.find((s) => s.id === value);
  return (
    <div>
      <div className="mb-2 flex items-baseline justify-between">
        <span className="label mb-0">{label} *</span>
        {chosen && <span className="text-xs font-semibold text-ok">{chosen.display_name}</span>}
      </div>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-6">
        {staff.map((s) => {
          const on = s.id === value;
          return (
            <button type="button" key={s.id} onClick={() => onChange(s.id)} aria-pressed={on}
              className={`relative flex flex-col items-center gap-1.5 rounded-xl border p-2 text-center transition-colors ${on ? "border-accent bg-accent-50 ring-2 ring-accent-200" : "border-line bg-white hover:bg-paper"}`}>
              <Avatar person={s} />
              <span className="line-clamp-2 text-[11.5px] font-semibold leading-tight">{s.display_name}</span>
              {s.designation && <span className="line-clamp-1 text-[10px] text-graphite-400">{s.designation}</span>}
              {on && <span className="absolute right-1.5 top-1.5 grid h-5 w-5 place-items-center rounded-full bg-accent text-white"><Check size={12} /></span>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
