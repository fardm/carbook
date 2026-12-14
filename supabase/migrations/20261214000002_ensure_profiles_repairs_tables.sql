-- ============================================================================
-- CarBook — ensure account profiles + repairs tables exist
--
-- Some deployments were created before the repairs/account-profile features
-- were added, so public.repairs, public.repair_history and public.profiles
-- may be missing. This migration is idempotent: it creates the tables only
-- when they are absent and leaves existing data untouched.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- profiles (display name; one row per user)
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id           uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default '',
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.profiles force row level security;

drop policy if exists profiles_select_own on public.profiles;
create policy profiles_select_own on public.profiles
  for select to authenticated
  using (id = auth.uid());

drop policy if exists profiles_insert_own on public.profiles;
create policy profiles_insert_own on public.profiles
  for insert to authenticated
  with check (id = auth.uid());

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles
  for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

-- ---------------------------------------------------------------------------
-- repairs (Repair title; no health/lifetime calculation)
-- ---------------------------------------------------------------------------
create table if not exists public.repairs (
  id          uuid primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  vehicle_id  uuid references public.vehicles (id) on delete cascade,
  catalog_id  text,
  name        text not null,
  icon        text not null,
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

alter table public.repairs enable row level security;
alter table public.repairs force row level security;

drop policy if exists repairs_select_own on public.repairs;
create policy repairs_select_own on public.repairs
  for select to authenticated
  using (user_id = auth.uid());

drop policy if exists repairs_insert_own on public.repairs;
create policy repairs_insert_own on public.repairs
  for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists repairs_update_own on public.repairs;
create policy repairs_update_own on public.repairs
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists repairs_delete_own on public.repairs;
create policy repairs_delete_own on public.repairs
  for delete to authenticated
  using (user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- repair_history (RepairRecord)
-- ---------------------------------------------------------------------------
create table if not exists public.repair_history (
  id         uuid primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  repair_id  uuid not null references public.repairs (id) on delete cascade,
  vehicle_id uuid references public.vehicles (id) on delete cascade,
  date       date not null,
  odometer   numeric,
  cost       numeric,
  notes      text not null default '',
  created_at timestamptz not null default now()
);

alter table public.repair_history enable row level security;
alter table public.repair_history force row level security;

drop policy if exists repair_history_select_own on public.repair_history;
create policy repair_history_select_own on public.repair_history
  for select to authenticated
  using (user_id = auth.uid());

drop policy if exists repair_history_insert_own on public.repair_history;
create policy repair_history_insert_own on public.repair_history
  for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists repair_history_update_own on public.repair_history;
create policy repair_history_update_own on public.repair_history
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

drop policy if exists repair_history_delete_own on public.repair_history;
create policy repair_history_delete_own on public.repair_history
  for delete to authenticated
  using (user_id = auth.uid());

-- Drop legacy columns if an older schema created them.
alter table public.repair_history drop column if exists parts;
alter table public.repair_history drop column if exists shop;

-- ---------------------------------------------------------------------------
-- Indexes
-- ---------------------------------------------------------------------------
create index if not exists repairs_user_id_idx on public.repairs (user_id);
create index if not exists repair_history_user_id_idx on public.repair_history (user_id);
create index if not exists repair_history_repair_id_idx on public.repair_history (repair_id);

-- Ask PostgREST to reload its schema cache.
notify pgrst, 'reload schema';
