-- Expenses table for standalone "other" expenses (هزینهٔ سایر)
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

alter table public.expenses enable row level security;
alter table public.expenses force row level security;

drop policy if exists expenses_select_own on public.expenses;
create policy expenses_select_own on public.expenses
  for select to authenticated using (user_id = auth.uid());
drop policy if exists expenses_insert_own on public.expenses;
create policy expenses_insert_own on public.expenses
  for insert to authenticated with check (user_id = auth.uid());
drop policy if exists expenses_update_own on public.expenses
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists expenses_delete_own on public.expenses;
create policy expenses_delete_own on public.expenses
  for delete to authenticated using (user_id = auth.uid());

create index if not exists expenses_user_id_idx on public.expenses (user_id);
create index if not exists expenses_vehicle_id_idx on public.expenses (vehicle_id);