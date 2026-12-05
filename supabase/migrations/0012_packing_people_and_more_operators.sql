-- =============================================================================
-- APT Stock Portal — 0012 packing & QC people list; more stock-operator logins
-- Decision (owner, 29 Nov 2026):
--   * Only a few people get a login (stock operators). Everyone else who packs or
--     does QC is kept in a separate "packing & QC people" list with NO login.
--   * The administrator adds people (one or many at once), sets photo/designation,
--     and can take someone off the list (deactivate) without deleting history.
--   * Up to 9 stock-operator logins (was 2); the slot is assigned automatically.
-- NON-DESTRUCTIVE: new tables/functions. Constraint changes only:
--   * profiles_operator_slot_chk widened from (1,2) to 1..9.
--   * packets.packer_id / qc_checker_id / qc_inspector_id now point to the people
--     list instead of login profiles (added NOT VALID, so any test packets already
--     saved keep their stored names untouched).
-- =============================================================================

-- 1. More stock-operator logins ----------------------------------------------------
alter table public.profiles drop constraint if exists profiles_operator_slot_chk;
alter table public.profiles add constraint profiles_operator_slot_chk
  check (operator_slot is null or operator_slot between 1 and 9);

create or replace function public.admin_upsert_profile(p_user_id uuid, p_display_name text, p_role text,
                                                       p_operator_slot smallint, p_is_active boolean)
returns public.profiles language plpgsql security definer set search_path = public
as $$
declare v_uid uuid := public.require_role('admin'); v_old public.profiles; v_new public.profiles; v_email text;
begin
  if p_role not in ('admin', 'operator', 'customer') then raise exception 'Invalid role' using errcode = 'P0001'; end if;
  if char_length(btrim(coalesce(p_display_name, ''))) < 2 then
    raise exception 'Display name is required' using errcode = 'P0001';
  end if;
  if p_user_id = v_uid and (p_role <> 'admin' or not p_is_active) then
    raise exception 'You cannot remove your own administrator access' using errcode = 'P0001';
  end if;
  select email into v_email from auth.users where id = p_user_id;
  if not found then raise exception 'Auth user not found' using errcode = 'P0002'; end if;
  select * into v_old from public.profiles where id = p_user_id;

  if p_role <> 'operator' then
    p_operator_slot := null;
  elsif p_operator_slot is null then
    -- keep the current slot if it is still free, otherwise take the lowest free one
    if v_old.operator_slot is not null and not exists (
        select 1 from public.profiles where role = 'operator' and is_active and operator_slot = v_old.operator_slot and id <> p_user_id) then
      p_operator_slot := v_old.operator_slot;
    else
      select s into p_operator_slot from generate_series(1, 9) s
       where not exists (select 1 from public.profiles where role = 'operator' and is_active and operator_slot = s and id <> p_user_id)
       order by s limit 1;
      if p_operator_slot is null then raise exception 'All 9 stock-operator logins are in use; deactivate one first' using errcode = 'P0001'; end if;
    end if;
  elsif p_operator_slot not between 1 and 9 then
    raise exception 'Operator slot must be between 1 and 9' using errcode = 'P0001';
  end if;
  if p_role = 'operator' and p_is_active and exists (
      select 1 from public.profiles where role = 'operator' and is_active
        and operator_slot = p_operator_slot and id <> p_user_id) then
    raise exception 'Operator slot % is already assigned to another active operator', p_operator_slot using errcode = 'P0001';
  end if;

  insert into public.profiles(id, display_name, role, operator_slot, is_active, email)
  values (p_user_id, btrim(p_display_name), p_role, p_operator_slot, p_is_active, v_email)
  on conflict (id) do update set display_name = excluded.display_name, role = excluded.role,
    operator_slot = excluded.operator_slot, is_active = excluded.is_active, email = excluded.email,
    updated_at = now()
  returning * into v_new;

  perform public.write_audit(case when v_old.id is null then 'user_created' else 'user_updated' end,
    'user_admin', 'profile', p_user_id::text,
    jsonb_build_object('email', v_email,
      'previous', case when v_old.id is null then null else jsonb_build_object(
        'display_name', v_old.display_name, 'role', public.role_label(v_old.role, v_old.operator_slot),
        'is_active', v_old.is_active) end,
      'new', jsonb_build_object('display_name', v_new.display_name,
        'role', public.role_label(v_new.role, v_new.operator_slot), 'is_active', v_new.is_active)));
  return v_new;
end $$;

-- 2. Packing & QC people (no login needed) ------------------------------------------
create table if not exists public.packing_people (
  id uuid primary key default gen_random_uuid(),
  display_name text not null check (char_length(btrim(display_name)) between 2 and 80),
  designation text check (designation is null or char_length(designation) <= 60),
  profile_id uuid unique references public.profiles(id) on delete set null,
  is_active boolean not null default true,
  display_order integer not null default 100,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists packing_people_name_uidx on public.packing_people(lower(btrim(display_name)));

create table if not exists public.packing_person_photos (
  person_id uuid primary key references public.packing_people(id) on delete cascade,
  content_type text not null check (content_type in ('image/jpeg', 'image/png', 'image/webp')),
  data_base64 text not null check (char_length(data_base64) <= 400000),
  updated_at timestamptz not null default now()
);

alter table public.packing_people enable row level security;
alter table public.packing_person_photos enable row level security;
drop policy if exists "staff read packing people" on public.packing_people;
create policy "staff read packing people" on public.packing_people
  for select to authenticated using (public.current_app_role() in ('admin', 'operator'));
-- photos: no direct read policy; served through packing_person_photo()
grant select on table public.packing_people to authenticated;
grant select, insert, update, delete on table public.packing_people, public.packing_person_photos to service_role;

-- People with a login (admin / stock operators) are put on the list automatically.
create or replace function public.sync_login_to_packing_people()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  if new.role <> 'customer' and new.is_active
     and not exists (select 1 from public.packing_people where profile_id = new.id) then
    insert into public.packing_people(display_name, profile_id)
    select btrim(new.display_name), new.id
    where not exists (select 1 from public.packing_people where lower(btrim(display_name)) = lower(btrim(new.display_name)));
    -- same name already on the list without a login: link it instead of duplicating
    update public.packing_people set profile_id = new.id, updated_at = now()
     where profile_id is null and lower(btrim(display_name)) = lower(btrim(new.display_name));
  end if;
  return new;
end $$;
drop trigger if exists profiles_to_packing_people on public.profiles;
create trigger profiles_to_packing_people after insert or update of role, is_active, display_name on public.profiles
  for each row execute function public.sync_login_to_packing_people();

insert into public.packing_people(display_name, profile_id)
select btrim(p.display_name), p.id from public.profiles p
where p.role <> 'customer' and p.is_active
  and not exists (select 1 from public.packing_people x where x.profile_id = p.id or lower(btrim(x.display_name)) = lower(btrim(p.display_name)))
on conflict do nothing;

-- Packets now name people from this list.
alter table public.packets drop constraint if exists packets_packer_id_fkey;
alter table public.packets drop constraint if exists packets_qc_checker_id_fkey;
alter table public.packets drop constraint if exists packets_qc_inspector_id_fkey;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'packets_packer_person_fkey') then
    alter table public.packets add constraint packets_packer_person_fkey foreign key (packer_id) references public.packing_people(id) on delete set null not valid;
    alter table public.packets add constraint packets_checker_person_fkey foreign key (qc_checker_id) references public.packing_people(id) on delete set null not valid;
    alter table public.packets add constraint packets_inspector_person_fkey foreign key (qc_inspector_id) references public.packing_people(id) on delete set null not valid;
  end if;
end $$;

create or replace function public.staff_name(p_id uuid)
returns text language sql stable security definer set search_path = public
as $$ select display_name from public.packing_people where id = p_id and is_active $$;

drop function if exists public.packing_staff();
create function public.packing_staff()
returns table (id uuid, display_name text, designation text, has_login boolean, has_photo boolean)
language plpgsql stable security definer set search_path = public
as $$
begin
  perform public.require_role('admin', 'operator');
  return query
    select x.id, x.display_name, x.designation, x.profile_id is not null,
           exists (select 1 from public.packing_person_photos f where f.person_id = x.id)
    from public.packing_people x where x.is_active
    order by x.display_order, lower(x.display_name);
end $$;

create or replace function public.packing_person_photo(p_id uuid)
returns table (content_type text, data_base64 text)
language plpgsql stable security definer set search_path = public
as $$
begin
  perform public.require_role('admin', 'operator');
  return query select f.content_type, f.data_base64 from public.packing_person_photos f where f.person_id = p_id;
end $$;

create or replace function public.packing_people_photo_ids()
returns table (person_id uuid, updated_at timestamptz)
language plpgsql stable security definer set search_path = public
as $$
begin
  perform public.require_role('admin');
  return query select f.person_id, f.updated_at from public.packing_person_photos f;
end $$;

-- Admin: add several people at once (one name per entry). Existing names are skipped.
create or replace function public.admin_add_packing_people(p_names jsonb)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare v_uid uuid := public.require_role('admin'); e jsonb; v_name text; v_added text[] := '{}'; v_skipped text[] := '{}';
begin
  if p_names is null or jsonb_typeof(p_names) <> 'array' or jsonb_array_length(p_names) > 200 then
    raise exception 'Send a list of up to 200 names' using errcode = 'P0001';
  end if;
  for e in select * from jsonb_array_elements(p_names) loop
    v_name := regexp_replace(btrim(e #>> '{}'), '\s+', ' ', 'g');
    continue when v_name is null or v_name = '';
    if char_length(v_name) < 2 or char_length(v_name) > 80 then raise exception 'Name "%" must be 2–80 characters', left(v_name, 40) using errcode = 'P0001'; end if;
    if exists (select 1 from public.packing_people where lower(btrim(display_name)) = lower(v_name)) then
      v_skipped := v_skipped || v_name;
    else
      insert into public.packing_people(display_name) values (v_name);
      v_added := v_added || v_name;
    end if;
  end loop;
  if cardinality(v_added) > 0 then
    perform public.write_audit('packing_people_added', 'user_admin', 'packing_people', null, jsonb_build_object('names', v_added));
  end if;
  return jsonb_build_object('added', to_jsonb(v_added), 'skipped', to_jsonb(v_skipped));
end $$;

create or replace function public.admin_update_packing_person(p_id uuid, p_display_name text, p_designation text, p_is_active boolean, p_display_order integer)
returns public.packing_people language plpgsql security definer set search_path = public
as $$
declare v_uid uuid := public.require_role('admin'); v_old public.packing_people; v_new public.packing_people; v_name text := regexp_replace(btrim(coalesce(p_display_name, '')), '\s+', ' ', 'g');
begin
  select * into v_old from public.packing_people where id = p_id for update;
  if not found then raise exception 'Person not found' using errcode = 'P0002'; end if;
  if char_length(v_name) < 2 or char_length(v_name) > 80 then raise exception 'Name must be 2–80 characters' using errcode = 'P0001'; end if;
  if exists (select 1 from public.packing_people where lower(btrim(display_name)) = lower(v_name) and id <> p_id) then
    raise exception '% is already on the list', v_name using errcode = 'P0001';
  end if;
  update public.packing_people set display_name = v_name, designation = nullif(btrim(coalesce(p_designation, '')), ''),
         is_active = coalesce(p_is_active, true), display_order = coalesce(p_display_order, display_order), updated_at = now()
   where id = p_id returning * into v_new;
  perform public.write_audit('packing_person_updated', 'user_admin', 'packing_people', p_id::text,
    jsonb_build_object('previous', jsonb_build_object('name', v_old.display_name, 'designation', v_old.designation, 'active', v_old.is_active),
                       'new', jsonb_build_object('name', v_new.display_name, 'designation', v_new.designation, 'active', v_new.is_active)));
  return v_new;
end $$;

create or replace function public.admin_set_packing_person_photo(p_id uuid, p_content_type text, p_data_base64 text)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare v_uid uuid := public.require_role('admin'); v_name text;
begin
  select display_name into v_name from public.packing_people where id = p_id;
  if not found then raise exception 'Person not found' using errcode = 'P0002'; end if;
  if p_data_base64 is null or p_data_base64 = '' then
    delete from public.packing_person_photos where person_id = p_id;
  else
    if p_content_type not in ('image/jpeg', 'image/png', 'image/webp') then raise exception 'Photo must be JPEG, PNG or WebP' using errcode = 'P0001'; end if;
    if char_length(p_data_base64) > 400000 or p_data_base64 !~ '^[A-Za-z0-9+/=]+$' then raise exception 'Photo is too large or not valid' using errcode = 'P0001'; end if;
    insert into public.packing_person_photos(person_id, content_type, data_base64) values (p_id, p_content_type, p_data_base64)
    on conflict (person_id) do update set content_type = excluded.content_type, data_base64 = excluded.data_base64, updated_at = now();
  end if;
  perform public.write_audit('packing_person_photo', 'user_admin', 'packing_people', p_id::text,
    jsonb_build_object('name', v_name, 'photo', case when coalesce(p_data_base64, '') = '' then 'removed' else 'set' end));
  return jsonb_build_object('ok', true);
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.packing_staff()', 'public.packing_person_photo(uuid)', 'public.packing_people_photo_ids()', 'public.admin_add_packing_people(jsonb)',
    'public.admin_update_packing_person(uuid, text, text, boolean, integer)',
    'public.admin_set_packing_person_photo(uuid, text, text)',
    'public.admin_upsert_profile(uuid, text, text, smallint, boolean)'
  ] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
  execute 'revoke all on function public.staff_name(uuid) from public, anon, authenticated';
  execute 'revoke all on function public.sync_login_to_packing_people() from public, anon, authenticated';
end $$;
