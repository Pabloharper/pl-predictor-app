-- Premier League Predictor: database setup
-- Paste this whole file into Supabase > SQL Editor > New query, then press Run.
-- It is safe to run again: it only creates things that are missing.

-- 1. One table holds everything the app shows: fixtures, results, the league
--    table, the app's locked predictions and everyone's picks.
create table if not exists public.docs (
  collection text not null,
  id         text not null,
  data       jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (collection, id)
);

-- 2. Display names for the leaderboard (each person sets their own in the app).
create table if not exists public.profiles (
  user_id    uuid primary key references auth.users on delete cascade,
  name       text not null default '' check (char_length(name) <= 40),
  updated_at timestamptz not null default now()
);

-- 3. Who owns the app (you). Only owners save the app's own predictions.
create table if not exists public.owners (
  user_id uuid primary key references auth.users on delete cascade
);

create or replace function public.is_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.owners where user_id = auth.uid());
$$;
grant execute on function public.is_owner() to authenticated;

-- 4. Picks lock at kick-off, enforced by the database itself:
--    a pick for a game that has started can't be added or changed, and every
--    pick is stamped with the server's clock (not the phone's).
create or replace function public.lock_picks() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  k text; ko timestamptz; res jsonb := '{}'::jsonb;
  newp jsonb := coalesce(new.data -> 'p', '{}'::jsonb);
  oldp jsonb := '{}'::jsonb;
  nowz text := to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
begin
  if new.collection <> 'picks' then return new; end if;
  if tg_op = 'UPDATE' then oldp := coalesce(old.data -> 'p', '{}'::jsonb); end if;
  if jsonb_typeof(newp) <> 'object' then newp := '{}'::jsonb; end if;
  for k in select jsonb_object_keys(newp) union select jsonb_object_keys(oldp) loop
    select (d.data ->> 'ko')::timestamptz into ko from public.docs d where d.collection = 'fixtures' and d.id = k;
    if ko is not null and ko <= now() then
      -- game has started: keep whatever was there before, ignore the change
      if oldp ? k then res := res || jsonb_build_object(k, oldp -> k); end if;
    elsif newp ? k then
      if oldp ? k and (oldp -> k -> 'hg') = (newp -> k -> 'hg') and (oldp -> k -> 'ag') = (newp -> k -> 'ag') then
        res := res || jsonb_build_object(k, oldp -> k);
      else
        res := res || jsonb_build_object(k, jsonb_build_object(
          'hg', least(greatest((newp -> k ->> 'hg')::int, 0), 15),
          'ag', least(greatest((newp -> k ->> 'ag')::int, 0), 15),
          'at', nowz));
      end if;
    end if;
  end loop;
  new.data := jsonb_build_object('p', res);
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists lock_picks on public.docs;
create trigger lock_picks before insert or update on public.docs
  for each row execute function public.lock_picks();

-- 5. Security rules. Only signed-in family members can see anything.
--    The score updater uses the service key, which bypasses these rules.
alter table public.docs     enable row level security;
alter table public.profiles enable row level security;
alter table public.owners   enable row level security;

drop policy if exists "family can read"            on public.docs;
drop policy if exists "owner writes app data"      on public.docs;
drop policy if exists "add own picks"              on public.docs;
drop policy if exists "change own picks"           on public.docs;
create policy "family can read" on public.docs
  for select to authenticated using (true);
create policy "owner writes app data" on public.docs
  for all to authenticated
  using (public.is_owner() and collection in ('preds'))
  with check (public.is_owner() and collection in ('preds'));
create policy "add own picks" on public.docs
  for insert to authenticated
  with check (collection = 'picks' and id = auth.uid()::text);
create policy "change own picks" on public.docs
  for update to authenticated
  using (collection = 'picks' and id = auth.uid()::text)
  with check (collection = 'picks' and id = auth.uid()::text);

drop policy if exists "family can read names" on public.profiles;
drop policy if exists "set own name"          on public.profiles;
drop policy if exists "change own name"       on public.profiles;
create policy "family can read names" on public.profiles
  for select to authenticated using (true);
create policy "set own name" on public.profiles
  for insert to authenticated with check (user_id = auth.uid());
create policy "change own name" on public.profiles
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "see owners" on public.owners;
create policy "see owners" on public.owners
  for select to authenticated using (true);

grant select, insert, update, delete on public.docs to authenticated;
grant select, insert, update on public.profiles to authenticated;
grant select on public.owners to authenticated;

-- 6. Live updates: the app refreshes itself when scores or picks change.
do $$ begin
  alter publication supabase_realtime add table public.docs;
exception when duplicate_object then null; when undefined_object then null;
end $$;
