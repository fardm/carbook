-- ============================================================================
-- CarBook — Supabase schema (accounts + cloud persistence)
--
-- The schema mirrors the app's ACTUAL Dataset data model 1:1 (see
-- src/domain/types.ts): vehicles, maintenance_items, service_history,
-- reminders, app_settings. No parallel or simplified model.
--
-- Rules enforced here:
--   * Every table is user-owned: user_id uuid references auth.users(id).
--   * RLS is ENABLED and FORCEd on every table (forced = even table owners
--     cannot bypass the policies).
--   * Users can SELECT/INSERT/UPDATE/DELETE only their own rows.
--   * INSERT is additionally guarded by WITH CHECK (user_id = auth.uid()),
--     so a user can never insert a row belonging to someone else.
--   * The frontend uses ONLY the publishable (anon) key — never the
--     service-role key — so RLS always applies.
--
-- Run once in the Supabase SQL editor.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- vehicles
-- ---------------------------------------------------------------------------
create table if not exists public.vehicles (
  id                      uuid primary key,
  user_id                 uuid not null references auth.users (id) on delete cascade,
  name                    text not null,
  make                    text not null default '',
  model                   text not null default '',
  year                    numeric,
  fuel_type               text,
  average_annual_distance numeric,
  current_odometer        numeric,
  odometer_updated_at     timestamptz,
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- maintenance_items  (MaintenanceItem; rule fields are flattened)
-- ---------------------------------------------------------------------------
create table if not exists public.maintenance_items (
  id              uuid primary key,
  user_id         uuid not null references auth.users (id) on delete cascade,
  vehicle_id      uuid references public.vehicles (id) on delete cascade,
  catalog_id      text,
  name            text not null,
  category        text not null,
  icon            text not null,
  interval_km     numeric,
  interval_months numeric,
  trigger         text not null default 'any',
  display_mode    text not null default 'auto',
  active          boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- service_history  (ServiceRecord)
-- ---------------------------------------------------------------------------
create table if not exists public.service_history (
  id                  uuid primary key,
  user_id             uuid not null references auth.users (id) on delete cascade,
  maintenance_item_id uuid not null references public.maintenance_items (id) on delete cascade,
  vehicle_id          uuid references public.vehicles (id) on delete cascade,
  date                date not null,
  odometer            numeric,
  notes               text not null default '',
  cost                numeric,
  created_at          timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- repairs  (Repair title; no health/lifetime calculation)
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

-- ---------------------------------------------------------------------------
-- repair_history  (RepairRecord)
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

-- ---------------------------------------------------------------------------
-- tires  (independent tire entities; position is only the current location)
-- ---------------------------------------------------------------------------
create table if not exists public.tires (
  id                    uuid primary key,
  user_id               uuid not null references auth.users (id) on delete cascade,
  vehicle_id            uuid not null references public.vehicles (id) on delete cascade,
  brand                 text not null,
  model                 text,
  dot_code              text,
  installation_date     date not null,
  installation_odometer numeric not null default 0,
  purchase_price        numeric,
  expected_lifespan_km  integer,
  condition             text not null default 'new',
  previous_kilometers   numeric,
  current_position      text not null,
  status                text not null default 'active',
  notes                 text not null default '',
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- tire_events  (one row per shared purchase / rotation / replacement / retire)
-- ---------------------------------------------------------------------------
create table if not exists public.tire_events (
  id                 uuid primary key,
  user_id            uuid not null references auth.users (id) on delete cascade,
  vehicle_id         uuid not null references public.vehicles (id) on delete cascade,
  event_type         text not null,
  event_date         date not null,
  odometer_at_event  numeric not null default 0,
  notes              text not null default '',
  total_cost         numeric,
  created_at         timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- tire_event_items  (per-tire position/status change inside a shared event)
-- ---------------------------------------------------------------------------
create table if not exists public.tire_event_items (
  id                  uuid primary key,
  user_id             uuid not null references auth.users (id) on delete cascade,
  tire_event_id       uuid not null references public.tire_events (id) on delete cascade,
  tire_id             uuid not null references public.tires (id) on delete cascade,
  from_position       text,
  to_position         text,
  new_tire_id         uuid references public.tires (id) on delete set null,
  new_status          text,
  individual_cost     numeric,
  created_at          timestamptz not null default now()
);

-- At most one ACTIVE tire per position, and at most one spare per vehicle.
create unique index if not exists tires_active_position_unique
  on public.tires (vehicle_id, current_position)
  where status = 'active' and current_position <> 'spare';
create unique index if not exists tires_active_spare_unique
  on public.tires (vehicle_id)
  where status = 'active' and current_position = 'spare';

-- ---------------------------------------------------------------------------
-- reminders  (Reminder; notificationOffsets kept as jsonb — a list of at
-- most one {days}/{km} object per kind, exactly as the app models it)
-- ---------------------------------------------------------------------------
create table if not exists public.reminders (
  id                    uuid primary key,
  user_id               uuid not null references auth.users (id) on delete cascade,
  vehicle_id            uuid not null references public.vehicles (id) on delete cascade,
  title                 text not null,
  description           text not null default '',
  service_id            uuid references public.maintenance_items (id) on delete set null,
  tire_id               uuid references public.tires (id) on delete set null,
  sync_with_service     boolean not null default false,
  type                  text not null default 'date',
  due_date              date,
  due_mileage           numeric,
  notification_offsets  jsonb not null default '[]'::jsonb,
  repeat                text not null default 'none',
  repeat_weekday        numeric,
  repeat_every_km       numeric,
  enabled               boolean not null default true,
  last_completed_date   date,
  last_completed_mileage numeric,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);

-- Existing databases: add the optional tire link without migrating data.
alter table public.reminders
  add column if not exists tire_id uuid references public.tires (id) on delete set null;

-- ---------------------------------------------------------------------------
-- app_settings  (Settings — one row per user, keyed by user_id)
-- ---------------------------------------------------------------------------
create table if not exists public.app_settings (
  user_id            uuid primary key references auth.users (id) on delete cascade,
  due_soon_percent   numeric not null default 20,
  due_percent        numeric not null default 5,
  theme              text not null default 'system',
  calendar           text not null default 'jalali',
  currency           text not null default 'IRR',
  default_vehicle_id uuid references public.vehicles (id) on delete set null,
  updated_at         timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- profiles  (display name; one row per user)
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

create or replace function public.touch_profiles_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists profiles_touch_updated_at on public.profiles;
create trigger profiles_touch_updated_at
  before update on public.profiles
  for each row execute function public.touch_profiles_updated_at();

-- ---------------------------------------------------------------------------
-- expenses  (standalone "other" expenses / هزینهٔ سایر)
-- ---------------------------------------------------------------------------
create table if not exists public.expenses (
  id          uuid primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  vehicle_id  uuid references public.vehicles (id) on delete cascade,
  title       text not null,
  amount      numeric not null,
  notes       text not null default '',
  date        date not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Helper: predictable policy names + ownership predicates
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
begin
  for t in select * from unnest(array['vehicles', 'maintenance_items', 'service_history', 'repairs', 'repair_history', 'tires', 'tire_events', 'tire_event_items', 'reminders', 'app_settings', 'expenses'])
  loop
    execute format('alter table public.%I enable row level security;', t);
    execute format('alter table public.%I force row level security;', t);

    if t <> 'app_settings' then
      execute format($p$
        create policy %I on public.%I
          for select to authenticated
          using (user_id = auth.uid());
      $p$, t || '_select_own', t);
      execute format($p$
        create policy %I on public.%I
          for insert to authenticated
          with check (user_id = auth.uid());
      $p$, t || '_insert_own', t);
      execute format($p$
        create policy %I on public.%I
          for update to authenticated
          using (user_id = auth.uid())
          with check (user_id = auth.uid());
      $p$, t || '_update_own', t);
      execute format($p$
        create policy %I on public.%I
          for delete to authenticated
          using (user_id = auth.uid());
      $p$, t || '_delete_own', t);
    else
      -- app_settings is keyed by user_id (its primary key).
      execute format($p$
        create policy %I on public.%I
          for all to authenticated
          using (user_id = auth.uid())
          with check (user_id = auth.uid());
      $p$, t || '_all_own', t);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Indexes (per-user access patterns)
-- ---------------------------------------------------------------------------
create index if not exists vehicles_user_id_idx            on public.vehicles (user_id);
create index if not exists maintenance_items_user_id_idx   on public.maintenance_items (user_id);
create index if not exists service_history_user_id_idx     on public.service_history (user_id);
create index if not exists repairs_user_id_idx             on public.repairs (user_id);
create index if not exists repair_history_user_id_idx      on public.repair_history (user_id);
create index if not exists repair_history_repair_id_idx    on public.repair_history (repair_id);
create index if not exists expenses_user_id_idx           on public.expenses (user_id);
create index if not exists expenses_vehicle_id_idx       on public.expenses (vehicle_id);

create index if not exists reminders_user_id_idx           on public.reminders (user_id);
create index if not exists tires_user_id_idx               on public.tires (user_id);
create index if not exists tires_vehicle_id_idx            on public.tires (vehicle_id);
create index if not exists tire_events_user_id_idx         on public.tire_events (user_id);
create index if not exists tire_events_vehicle_id_idx      on public.tire_events (vehicle_id);
create index if not exists tire_event_items_event_idx      on public.tire_event_items (tire_event_id);
create index if not exists tire_event_items_tire_idx       on public.tire_event_items (tire_id);

-- Expense categories
create table if not exists public.expense_categories (
  id          uuid primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  name        text not null,
  icon        text not null default 'shapes',
  is_default  boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
alter table public.expense_categories enable row level security;
alter table public.expense_categories force row level security;
create unique index if not exists expense_categories_user_name_unique on public.expense_categories (user_id, name);

alter table public.expenses add column if not exists category_id uuid references public.expense_categories (id) on delete set null;
