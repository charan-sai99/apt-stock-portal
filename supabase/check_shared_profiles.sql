-- READ-ONLY check: how the Stock Portal and the Production Log share the profiles table.
-- Changes nothing. Run in the Supabase SQL editor and send the results.

-- 1. Who is in profiles, per role, and how many have a stock-operator slot.
select role, count(*) as people,
       count(*) filter (where operator_slot is not null) as with_stock_slot,
       count(*) filter (where is_active) as active
from public.profiles group by role order by role;

-- 2. Check constraints and unique indexes on profiles (which app's rules are in force).
select conname, pg_get_constraintdef(oid) as definition, convalidated
from pg_constraint where conrelid = 'public.profiles'::regclass and contype in ('c', 'u') order by conname;
select indexname, indexdef from pg_indexes where schemaname = 'public' and tablename = 'profiles' order by indexname;

-- 3. Whether the Production Log photo/roster functions exist (used for staff photos).
select p.proname, pg_get_function_identity_arguments(p.oid) as args
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.proname in ('get_profile_photo', 'login_roster', 'current_app_role') order by 1;
