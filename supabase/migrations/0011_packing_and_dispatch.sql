-- =============================================================================
-- APT Stock Portal — 0011 packing & dispatch (packet traceability)
-- Decision (owner, 29 Nov 2026):
--   * When a packet is packed, it is recorded with part, quantity, packer, QC checker
--     and QC inspector, and gets a unique packet code (PKT-000231) printed as a QR tag.
--   * Packed packets build up as stock until dispatch.
--   * At invoicing, packets are scanned into a dispatch (customer, PO, invoice no/date);
--     customer labels are printed from it, and the packets leave stock.
--   * Staff (packer / QC) are chosen from the employee list shared with the
--     Production Log app (same profiles table); they need no login of their own.
-- NON-DESTRUCTIVE: new tables, settings and functions only.
-- =============================================================================

-- 1. Label settings ------------------------------------------------------------
insert into public.app_settings(key, value) values
  ('label_company_name', 'M/s. AXIS PLASTICS TRANSITION'),
  ('label_address_1', '645/729, 4th Cross, Bilekahall,'),
  ('label_address_2', 'Bannerghatta road, Bangalore-560 076'),
  ('label_site_url', ''),
  ('label_default_customer', 'M/s. SUPRAJIT ENGINEERING LTD')
on conflict (key) do nothing;

create or replace function public.admin_set_label_settings(p_settings jsonb)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare v_uid uuid := public.require_role('admin'); k text; v text;
begin
  for k, v in select key, value from jsonb_each_text(p_settings) loop
    if k not in ('label_company_name', 'label_address_1', 'label_address_2', 'label_site_url', 'label_default_customer') then
      raise exception 'Unknown setting %', k using errcode = 'P0001';
    end if;
    if char_length(coalesce(v, '')) > 200 then raise exception 'Value too long for %', k using errcode = 'P0001'; end if;
    insert into public.app_settings(key, value, updated_at, updated_by) values (k, btrim(coalesce(v, '')), now(), v_uid)
    on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = v_uid;
  end loop;
  perform public.write_audit('settings_changed', 'settings', 'app_settings', 'labels', p_settings);
  return p_settings;
end $$;

-- 2. Dispatches -----------------------------------------------------------------
create table if not exists public.dispatches (
  id bigint generated always as identity primary key,
  code text unique,
  customer_name text not null,
  po_number text,
  invoice_number text,
  invoice_date date,
  status text not null default 'open' check (status in ('open', 'dispatched')),
  notes text,
  created_by uuid references public.profiles(id) on delete set null,
  created_by_name text,
  created_at timestamptz not null default now(),
  dispatched_at timestamptz,
  dispatched_by_name text,
  updated_at timestamptz not null default now()
);
create index if not exists dispatches_status_idx on public.dispatches(status, created_at desc);

-- 3. Packets --------------------------------------------------------------------
create table if not exists public.packets (
  id bigint generated always as identity primary key,
  code text unique,
  zoho_item_id text not null references public.zoho_items(zoho_item_id),
  item_name_snapshot text not null,
  part_code_snapshot text,
  unit text not null,
  quantity numeric(14,3) not null check (quantity > 0),
  batch_no text,
  cavity text,
  packed_at timestamptz not null default now(),
  packer_id uuid references public.profiles(id) on delete set null,
  packer_name text,
  qc_checker_id uuid references public.profiles(id) on delete set null,
  qc_checker_name text,
  qc_inspector_id uuid references public.profiles(id) on delete set null,
  qc_inspector_name text,
  recorded_by uuid references public.profiles(id) on delete set null,
  recorded_by_name text,
  status text not null default 'in_stock' check (status in ('in_stock', 'dispatched', 'void')),
  dispatch_id bigint references public.dispatches(id),
  void_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists packets_item_status_idx on public.packets(zoho_item_id, status);
create index if not exists packets_dispatch_idx on public.packets(dispatch_id);
create index if not exists packets_packed_at_idx on public.packets(packed_at desc);

create or replace function public.assign_packet_code()
returns trigger language plpgsql
as $$
begin
  if tg_table_name = 'packets' then new.code := 'PKT-' || lpad(new.id::text, 6, '0');
  else new.code := 'DSP-' || lpad(new.id::text, 5, '0'); end if;
  return new;
end $$;
drop trigger if exists packets_code on public.packets;
create trigger packets_code before insert on public.packets for each row execute function public.assign_packet_code();
drop trigger if exists dispatches_code on public.dispatches;
create trigger dispatches_code before insert on public.dispatches for each row execute function public.assign_packet_code();

-- Writes only through the functions below.
create or replace function public.protect_packing_rows()
returns trigger language plpgsql
as $$
begin
  if coalesce(current_setting('app.operation', true), '') in ('packing_fn', 'admin_delete', 'maintenance') then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  raise exception 'Packets and dispatches can only be changed through the portal';
end $$;
drop trigger if exists packets_protect on public.packets;
create trigger packets_protect before update or delete on public.packets
  for each row execute function public.protect_packing_rows();
drop trigger if exists dispatches_protect on public.dispatches;
create trigger dispatches_protect before update or delete on public.dispatches
  for each row execute function public.protect_packing_rows();

alter table public.packets enable row level security;
alter table public.dispatches enable row level security;
drop policy if exists "staff read packets" on public.packets;
create policy "staff read packets" on public.packets
  for select to authenticated using (public.current_app_role() in ('admin', 'operator'));
drop policy if exists "staff read dispatches" on public.dispatches;
create policy "staff read dispatches" on public.dispatches
  for select to authenticated using (public.current_app_role() in ('admin', 'operator'));
grant select on table public.packets, public.dispatches to authenticated;
grant select, insert, update, delete on table public.packets, public.dispatches to service_role;
grant usage, select on all sequences in schema public to service_role;

-- 4. Staff list ------------------------------------------------------------------
-- Migration 0012 replaces these two functions with the "Packing & QC people" list.
-- They are only created here when 0012 has not been applied yet, so running this
-- file again later never puts the old versions back.
do $mig$
begin
  if to_regclass('public.packing_people') is null then
    execute $f$
      create or replace function public.packing_staff()
      returns table (id uuid, display_name text, designation text, role text)
      language plpgsql stable security definer set search_path = public
      as $$
      begin
        perform public.require_role('admin', 'operator');
        return query
          select p.id, p.display_name, nullif(to_jsonb(p)->>'designation', ''), p.role
          from public.profiles p
          where p.is_active and p.role <> 'customer'
          order by coalesce((to_jsonb(p)->>'display_order')::int, 9999), lower(p.display_name);
      end $$
    $f$;
    execute $f$
      create or replace function public.staff_name(p_id uuid)
      returns text language sql stable security definer set search_path = public
      as $$ select display_name from public.profiles where id = p_id and is_active and role <> 'customer' $$
    $f$;
  end if;
end $mig$;

-- 5. Packing ----------------------------------------------------------------------
-- p_quantities: one entry per packet, e.g. [1000,1000,...,770]
create or replace function public.create_packets(
  p_zoho_item_id text, p_quantities jsonb, p_batch_no text, p_cavity text,
  p_packer uuid, p_qc_checker uuid, p_qc_inspector uuid)
returns setof public.packets language plpgsql security definer set search_path = public
as $$
declare
  v_uid uuid := public.require_role('admin', 'operator');
  v_me text;
  v_item public.zoho_items;
  v_packer text := public.staff_name(p_packer);
  v_checker text := public.staff_name(p_qc_checker);
  v_inspector text := public.staff_name(p_qc_inspector);
  e jsonb; v_parsed record; v_n int; v_total numeric := 0;
  v_ids bigint[] := '{}'; r public.packets;
begin
  select * into v_item from public.zoho_items where zoho_item_id = p_zoho_item_id;
  if not found or not public.is_reportable(v_item) then raise exception 'This part is not in the stock catalogue' using errcode = 'P0001'; end if;
  if v_item.unit is null or v_item.unit_needs_review then raise exception 'This part has no unit yet; the administrator must set it first' using errcode = 'P0001'; end if;
  if p_quantities is null or jsonb_typeof(p_quantities) <> 'array' then raise exception 'Quantities must be a list' using errcode = 'P0001'; end if;
  v_n := jsonb_array_length(p_quantities);
  if v_n < 1 or v_n > 500 then raise exception 'Enter between 1 and 500 packets' using errcode = 'P0001'; end if;
  if v_packer is null then raise exception 'Choose who packed the packets' using errcode = 'P0001'; end if;
  if v_checker is null then raise exception 'Choose the QC checker' using errcode = 'P0001'; end if;
  if v_inspector is null then raise exception 'Choose the QC inspector' using errcode = 'P0001'; end if;
  if char_length(coalesce(p_batch_no, '')) > 40 or char_length(coalesce(p_cavity, '')) > 40 then
    raise exception 'Batch / cavity is too long (max 40 characters)' using errcode = 'P0001';
  end if;
  for e in select * from jsonb_array_elements(p_quantities) loop
    select * into v_parsed from public.parse_quantity(e);
    if v_parsed.error is not null then raise exception 'Packet quantity: %', v_parsed.error using errcode = 'P0001'; end if;
    if v_parsed.quantity <= 0 then raise exception 'Packet quantity must be more than 0' using errcode = 'P0001'; end if;
  end loop;

  select display_name into v_me from public.profiles where id = v_uid;
  for e in select * from jsonb_array_elements(p_quantities) loop
    select * into v_parsed from public.parse_quantity(e);
    insert into public.packets(zoho_item_id, item_name_snapshot, part_code_snapshot, unit, quantity, batch_no, cavity,
                               packer_id, packer_name, qc_checker_id, qc_checker_name, qc_inspector_id, qc_inspector_name,
                               recorded_by, recorded_by_name)
    values (v_item.zoho_item_id, v_item.item_name, v_item.part_code, v_item.unit, v_parsed.quantity,
            nullif(btrim(coalesce(p_batch_no, '')), ''), nullif(btrim(coalesce(p_cavity, '')), ''),
            p_packer, v_packer, p_qc_checker, v_checker, p_qc_inspector, v_inspector, v_uid, v_me)
    returning * into r;
    v_ids := v_ids || r.id; v_total := v_total + r.quantity;
  end loop;

  perform public.write_audit('packets_packed', 'packing', 'packet', array_to_string(v_ids, ','),
    jsonb_build_object('item_name', v_item.item_name, 'packets', v_n, 'unit', v_item.unit,
                       'packer', v_packer, 'qc_checker', v_checker, 'qc_inspector', v_inspector,
                       'codes', (select jsonb_agg(code order by id) from public.packets where id = any(v_ids))),
    null, (now() at time zone public.factory_timezone())::date, v_item.zoho_item_id, null, v_total);
  return query select * from public.packets where id = any(v_ids) order by id;
end $$;

create or replace function public.void_packet(p_code text, p_reason text)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare v_uid uuid := public.require_role('admin', 'operator'); v_reason text := public.check_delete_reason(p_reason); p public.packets;
begin
  select * into p from public.packets where code = upper(btrim(p_code)) for update;
  if not found then raise exception 'Packet not found' using errcode = 'P0002'; end if;
  if p.status <> 'in_stock' then raise exception 'Only packets in stock can be voided (this one is %)', p.status using errcode = 'P0001'; end if;
  perform set_config('app.operation', 'packing_fn', true);
  update public.packets set status = 'void', void_reason = v_reason, updated_at = now() where id = p.id;
  perform set_config('app.operation', '', true);
  perform public.write_audit('packet_voided', 'packing', 'packet', p.code,
    jsonb_build_object('item_name', p.item_name_snapshot, 'reason', v_reason), null, null, p.zoho_item_id, p.quantity, null);
  return jsonb_build_object('voided', p.code);
end $$;

-- 6. Dispatch ---------------------------------------------------------------------
create or replace function public.save_dispatch(p_id bigint, p_customer text, p_po text, p_invoice text, p_invoice_date date, p_notes text)
returns public.dispatches language plpgsql security definer set search_path = public
as $$
declare v_uid uuid := public.require_role('admin', 'operator'); v_role text := public.current_app_role();
        v_me text; d public.dispatches; v_old public.dispatches;
begin
  if char_length(btrim(coalesce(p_customer, ''))) < 2 then raise exception 'Enter the customer name' using errcode = 'P0001'; end if;
  if char_length(coalesce(p_po, '')) > 60 or char_length(coalesce(p_invoice, '')) > 60 then
    raise exception 'PO / invoice number is too long' using errcode = 'P0001';
  end if;
  select display_name into v_me from public.profiles where id = v_uid;
  if p_id is null then
    insert into public.dispatches(customer_name, po_number, invoice_number, invoice_date, notes, created_by, created_by_name)
    values (btrim(p_customer), nullif(btrim(coalesce(p_po, '')), ''), nullif(btrim(coalesce(p_invoice, '')), ''), p_invoice_date,
            nullif(btrim(coalesce(p_notes, '')), ''), v_uid, v_me)
    returning * into d;
    perform public.write_audit('dispatch_created', 'dispatch', 'dispatch', d.code,
      jsonb_build_object('customer', d.customer_name, 'po', d.po_number, 'invoice', d.invoice_number));
  else
    select * into v_old from public.dispatches where id = p_id for update;
    if not found then raise exception 'Dispatch not found' using errcode = 'P0002'; end if;
    if v_old.status = 'dispatched' and v_role <> 'admin' then
      raise exception 'This dispatch is finished; only the administrator can change it' using errcode = 'P0001';
    end if;
    perform set_config('app.operation', 'packing_fn', true);
    update public.dispatches set customer_name = btrim(p_customer), po_number = nullif(btrim(coalesce(p_po, '')), ''),
           invoice_number = nullif(btrim(coalesce(p_invoice, '')), ''), invoice_date = p_invoice_date,
           notes = nullif(btrim(coalesce(p_notes, '')), ''), updated_at = now()
     where id = p_id returning * into d;
    perform set_config('app.operation', '', true);
    perform public.write_audit('dispatch_updated', 'dispatch', 'dispatch', d.code,
      jsonb_build_object('previous', jsonb_build_object('customer', v_old.customer_name, 'po', v_old.po_number,
                           'invoice', v_old.invoice_number, 'invoice_date', v_old.invoice_date),
                         'new', jsonb_build_object('customer', d.customer_name, 'po', d.po_number,
                           'invoice', d.invoice_number, 'invoice_date', d.invoice_date)));
  end if;
  return d;
end $$;

-- Accepts a packet code or the full text of a scanned QR (first line is a URL ending in the code).
create or replace function public.extract_packet_code(p_scan text)
returns text language sql immutable
as $$ select upper(substring(coalesce(p_scan, '') from '(?i)(PKT-[0-9]{6})')) $$;

create or replace function public.dispatch_add_packet(p_dispatch_id bigint, p_scan text)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare v_uid uuid := public.require_role('admin', 'operator'); v_code text := public.extract_packet_code(p_scan);
        d public.dispatches; p public.packets; v_other text;
begin
  if v_code is null then raise exception 'Not a packet code: %', left(coalesce(p_scan, ''), 40) using errcode = 'P0001'; end if;
  select * into d from public.dispatches where id = p_dispatch_id for update;
  if not found then raise exception 'Dispatch not found' using errcode = 'P0002'; end if;
  if d.status <> 'open' then raise exception 'This dispatch is already finished' using errcode = 'P0001'; end if;
  select * into p from public.packets where code = v_code for update;
  if not found then raise exception 'Packet % does not exist', v_code using errcode = 'P0002'; end if;
  if p.dispatch_id = d.id then raise exception 'Packet % is already in this dispatch', v_code using errcode = 'P0001'; end if;
  if p.status = 'void' then raise exception 'Packet % was voided and cannot be dispatched', v_code using errcode = 'P0001'; end if;
  if p.status = 'dispatched' then
    select code into v_other from public.dispatches where id = p.dispatch_id;
    raise exception 'Packet % was already dispatched (%)', v_code, v_other using errcode = 'P0001';
  end if;
  if p.dispatch_id is not null then
    select code into v_other from public.dispatches where id = p.dispatch_id;
    raise exception 'Packet % is already in another open dispatch (%)', v_code, v_other using errcode = 'P0001';
  end if;
  perform set_config('app.operation', 'packing_fn', true);
  update public.packets set dispatch_id = d.id, updated_at = now() where id = p.id;
  update public.dispatches set updated_at = now() where id = d.id;
  perform set_config('app.operation', '', true);
  return jsonb_build_object('code', p.code, 'item_name', p.item_name_snapshot, 'part_code', p.part_code_snapshot,
                            'quantity', p.quantity, 'unit', p.unit);
end $$;

create or replace function public.dispatch_remove_packet(p_dispatch_id bigint, p_code text)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare v_uid uuid := public.require_role('admin', 'operator'); d public.dispatches; p public.packets;
begin
  select * into d from public.dispatches where id = p_dispatch_id for update;
  if not found then raise exception 'Dispatch not found' using errcode = 'P0002'; end if;
  if d.status <> 'open' then raise exception 'This dispatch is already finished' using errcode = 'P0001'; end if;
  select * into p from public.packets where code = upper(btrim(p_code)) and dispatch_id = d.id for update;
  if not found then raise exception 'Packet is not in this dispatch' using errcode = 'P0002'; end if;
  perform set_config('app.operation', 'packing_fn', true);
  update public.packets set dispatch_id = null, updated_at = now() where id = p.id;
  perform set_config('app.operation', '', true);
  return jsonb_build_object('removed', p.code);
end $$;

create or replace function public.finish_dispatch(p_dispatch_id bigint)
returns public.dispatches language plpgsql security definer set search_path = public
as $$
declare v_uid uuid := public.require_role('admin', 'operator'); v_me text; d public.dispatches; v_n int; v_total numeric;
begin
  select * into d from public.dispatches where id = p_dispatch_id for update;
  if not found then raise exception 'Dispatch not found' using errcode = 'P0002'; end if;
  if d.status <> 'open' then raise exception 'This dispatch is already finished' using errcode = 'P0001'; end if;
  select count(*), coalesce(sum(quantity), 0) into v_n, v_total from public.packets where dispatch_id = d.id;
  if v_n = 0 then raise exception 'Scan at least one packet first' using errcode = 'P0001'; end if;
  select display_name into v_me from public.profiles where id = v_uid;
  perform set_config('app.operation', 'packing_fn', true);
  update public.packets set status = 'dispatched', updated_at = now() where dispatch_id = d.id;
  update public.dispatches set status = 'dispatched', dispatched_at = now(), dispatched_by_name = v_me, updated_at = now()
   where id = d.id returning * into d;
  perform set_config('app.operation', '', true);
  perform public.write_audit('dispatch_finished', 'dispatch', 'dispatch', d.code,
    jsonb_build_object('customer', d.customer_name, 'po', d.po_number, 'invoice', d.invoice_number,
                       'packets', v_n, 'total_quantity', v_total));
  return d;
end $$;

-- Admin: delete an open dispatch (its packets return to stock).
create or replace function public.admin_delete_dispatch(p_dispatch_id bigint, p_reason text)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare v_uid uuid := public.require_role('admin'); v_reason text := public.check_delete_reason(p_reason); d public.dispatches; v_n int;
begin
  select * into d from public.dispatches where id = p_dispatch_id for update;
  if not found then raise exception 'Dispatch not found' using errcode = 'P0002'; end if;
  perform set_config('app.operation', 'packing_fn', true);
  update public.packets set dispatch_id = null, status = 'in_stock', updated_at = now() where dispatch_id = d.id;
  get diagnostics v_n = row_count;
  perform set_config('app.operation', 'admin_delete', true);
  delete from public.dispatches where id = d.id;
  perform set_config('app.operation', '', true);
  perform public.write_audit('dispatch_deleted', 'admin_delete', 'dispatch', d.code,
    jsonb_build_object('customer', d.customer_name, 'invoice', d.invoice_number, 'status', d.status,
                       'packets_returned_to_stock', v_n, 'reason', v_reason));
  return jsonb_build_object('packets_returned', v_n);
end $$;

-- 7. Reads ------------------------------------------------------------------------
create or replace function public.packed_stock_summary()
returns table (zoho_item_id text, item_name text, part_code text, unit text, packets bigint, quantity numeric, oldest_packed_at timestamptz)
language plpgsql stable security definer set search_path = public
as $$
begin
  perform public.require_role('admin', 'operator');
  return query
    select p.zoho_item_id, max(p.item_name_snapshot), max(p.part_code_snapshot), max(p.unit),
           count(*), sum(p.quantity), min(p.packed_at)
    from public.packets p where p.status = 'in_stock'
    group by p.zoho_item_id order by 2;
end $$;

create or replace function public.label_settings()
returns jsonb language sql stable security definer set search_path = public
as $$ select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) from public.app_settings where key like 'label\_%' $$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.admin_set_label_settings(jsonb)', 'public.packing_staff()',
    'public.create_packets(text, jsonb, text, text, uuid, uuid, uuid)', 'public.void_packet(text, text)',
    'public.save_dispatch(bigint, text, text, text, date, text)', 'public.dispatch_add_packet(bigint, text)',
    'public.dispatch_remove_packet(bigint, text)', 'public.finish_dispatch(bigint)',
    'public.admin_delete_dispatch(bigint, text)', 'public.packed_stock_summary()', 'public.label_settings()'
  ] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
  execute 'revoke all on function public.staff_name(uuid) from public, anon, authenticated';
  execute 'grant execute on function public.extract_packet_code(text) to authenticated, service_role';
end $$;
