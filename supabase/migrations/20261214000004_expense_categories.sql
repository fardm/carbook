-- Expense categories for standalone "other" expenses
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

drop policy if exists expense_categories_select_own on public.expense_categories;
create policy expense_categories_select_own on public.expense_categories
  for select to authenticated using (user_id = auth.uid());
drop policy if exists expense_categories_insert_own on public.expense_categories;
create policy expense_categories_insert_own on public.expense_categories
  for insert to authenticated with check (user_id = auth.uid());
drop policy if exists expense_categories_update_own on public.expense_categories;
create policy expense_categories_update_own on public.expense_categories
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists expense_categories_delete_own on public.expense_categories;
create policy expense_categories_delete_own on public.expense_categories
  for delete to authenticated using (user_id = auth.uid());

create unique index if not exists expense_categories_user_name_unique
  on public.expense_categories (user_id, name);
create index if not exists expense_categories_user_id_idx on public.expense_categories (user_id);

-- Link expenses to categories (nullable; set null on category delete)
alter table public.expenses
  add column if not exists category_id uuid references public.expense_categories (id) on delete set null;

create index if not exists expenses_category_id_idx on public.expenses (category_id);

-- Seed default categories for existing users (idempotent)
insert into public.expense_categories (id, user_id, name, icon, is_default)
select gen_random_uuid(), u.id, v.name, v.icon, true
from auth.users u
cross join (values
  ('لوازم یدکی', 'cogwheel'),
  ('لوازم جانبی', 'shapes'),
  ('نظافت', 'spray-can')
) as v(name, icon)
where not exists (
  select 1 from public.expense_categories c
  where c.user_id = u.id and c.name = v.name
);