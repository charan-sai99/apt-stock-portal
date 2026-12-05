-- =============================================================================
-- APT Stock Portal — 0013 historical counts from the paper register
-- Decision (owner, 29 Nov 2026): stock counts that were written on paper before the
-- portal can be typed in with their original date and time.
--   * Stored as normal counts with counted_at = the paper date/time and source = 'paper'.
--     created_at keeps the real moment of typing, so the audit trail shows both.
--   * Live stock / "stock as of" always use the count with the latest counted_at, so an
--     old paper count never replaces a newer count.
--   * Admin and stock operators may enter them; corrections follow the usual rules
--     (own entry within 10 minutes of typing, otherwise the administrator with a reason).
-- NON-DESTRUCTIVE: two new nullable/defaulted columns, one new function; counts_on_day
-- is recreated with an extra output column (source).
-- =============================================================================

alter table public.stock_counts add column if not exists source text not null default 'live';
alter table public.stock_counts add column if not exists paper_note text;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'stock_counts_source_chk') then
    alter table public.stock_counts add constraint stock_counts_source_chk check (source in ('live', 'paper'));
  end if;
end $$;

-- p_entries: [{"zoho_item_id": "...", "quantity": "1200"}, ...]
create or replace function public.record_paper_counts(p_counted_at timestamptz, p_entries jsonb, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare
  v_uid uuid := public.require_role('admin', 'operator');
  v_name text;
  v_tz text := public.factory_timezone();
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  e jsonb; v_item public.zoho_items; v_parsed record; v_prev public.stock_counts; c public.stock_counts;
  v_seen text[] := '{}'; v_ids bigint[] := '{}'; v_newer jsonb := '[]'::jsonb; v_lines jsonb := '[]'::jsonb;
begin
  if p_counted_at is null then raise exception 'Enter the date of the paper record' using errcode = 'P0001'; end if;
  if p_counted_at > now() then raise exception 'The paper date and time cannot be in the future' using errcode = 'P0001'; end if;
  if p_counted_at < timestamptz '2020-01-01' then raise exception 'The paper date is too far in the past' using errcode = 'P0001'; end if;
  if char_length(coalesce(v_note, '')) > 120 then raise exception 'Note is too long (max 120 characters)' using errcode = 'P0001'; end if;
  if p_entries is null or jsonb_typeof(p_entries) <> 'array' or jsonb_array_length(p_entries) = 0 then
    raise exception 'Enter at least one quantity' using errcode = 'P0001';
  end if;
  if jsonb_array_length(p_entries) > 500 then raise exception 'Enter at most 500 parts at once' using errcode = 'P0001'; end if;

  -- validate everything first, so a mistake saves nothing
  for e in select * from jsonb_array_elements(p_entries) loop
    select * into v_item from public.zoho_items where zoho_item_id = e->>'zoho_item_id';
    if not found or not public.is_reportable(v_item) then
      raise exception 'Part % is not in the stock catalogue', coalesce(e->>'zoho_item_id', '?') using errcode = 'P0001';
    end if;
    if v_item.unit is null or v_item.unit_needs_review then
      raise exception '% has no unit yet; the administrator must set it first', v_item.item_name using errcode = 'P0001';
    end if;
    if v_item.zoho_item_id = any(v_seen) then raise exception '% is entered twice', v_item.item_name using errcode = 'P0001'; end if;
    v_seen := v_seen || v_item.zoho_item_id;
    select * into v_parsed from public.parse_quantity(e->'quantity');
    if v_parsed.error is not null then raise exception '%: %', v_item.item_name, v_parsed.error using errcode = 'P0001'; end if;
  end loop;

  select display_name into v_name from public.profiles where id = v_uid;
  for e in select * from jsonb_array_elements(p_entries) loop
    select * into v_item from public.zoho_items where zoho_item_id = e->>'zoho_item_id';
    select * into v_parsed from public.parse_quantity(e->'quantity');
    perform pg_advisory_xact_lock(hashtext('stock_count:' || v_item.zoho_item_id));
    select * into v_prev from public.stock_counts where zoho_item_id = v_item.zoho_item_id and counted_at <= p_counted_at
     order by counted_at desc, id desc limit 1;
    insert into public.stock_counts(zoho_item_id, quantity, unit, item_name_snapshot, part_code_snapshot, counted_at,
                                    counted_by, counted_by_name, source, paper_note)
    values (v_item.zoho_item_id, v_parsed.quantity, v_item.unit, v_item.item_name, v_item.part_code, p_counted_at,
            v_uid, v_name, 'paper', v_note)
    returning * into c;
    v_ids := v_ids || c.id;
    v_lines := v_lines || jsonb_build_object('item_name', v_item.item_name, 'quantity', c.quantity, 'unit', c.unit);
    if exists (select 1 from public.stock_counts where zoho_item_id = c.zoho_item_id and counted_at > p_counted_at) then
      v_newer := v_newer || to_jsonb(v_item.item_name);
    end if;
    perform public.write_audit('paper_count_recorded', 'stock_count', 'stock_count', c.id::text,
      jsonb_build_object('item_name', v_item.item_name, 'unit', v_item.unit, 'paper_date', c.counted_at, 'note', v_note),
      null, (c.counted_at at time zone v_tz)::date, v_item.zoho_item_id, v_prev.quantity, c.quantity);
  end loop;

  return jsonb_build_object('saved', cardinality(v_ids), 'counted_at', p_counted_at, 'newer_count_exists', v_newer);
end $$;

drop function if exists public.counts_on_day(date);
create function public.counts_on_day(p_date date default null)
returns table (id bigint, zoho_item_id text, item_name text, part_code text, quantity numeric, unit text,
               counted_at timestamptz, counted_by uuid, counted_by_name text, created_at timestamptz,
               corrected_at timestamptz, corrected_by_name text, correction_count integer,
               source text, paper_note text)
language plpgsql stable security definer set search_path = public
as $$
declare v_tz text := public.factory_timezone(); v_day date := coalesce(p_date, public.factory_today());
begin
  perform public.require_role('admin', 'operator');
  return query
    select c.id, c.zoho_item_id, c.item_name_snapshot, c.part_code_snapshot, c.quantity, c.unit, c.counted_at,
           c.counted_by, c.counted_by_name, c.created_at, c.corrected_at, c.corrected_by_name, c.correction_count,
           c.source, c.paper_note
    from public.stock_counts c
    where (c.counted_at at time zone v_tz)::date = v_day
    order by c.counted_at desc, c.id desc;
end $$;

revoke all on function public.record_paper_counts(timestamptz, jsonb, text) from public, anon;
grant execute on function public.record_paper_counts(timestamptz, jsonb, text) to authenticated, service_role;
revoke all on function public.counts_on_day(date) from public, anon;
grant execute on function public.counts_on_day(date) to authenticated, service_role;
