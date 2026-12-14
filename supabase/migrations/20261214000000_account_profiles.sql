-- ============================================================================
-- CarBook — account profile (display name)
--
-- The email lives in auth.users (Supabase Auth) and is never editable. The
-- display name has no home there, so it gets one row per user in
-- public.profiles, keyed by the auth user id.
--
-- Security:
--   * RLS is ENABLED and FORCED, like every other table.
--   * A user can read, insert and update ONLY their own row.
--   * No DELETE policy: the row is removed by the auth-user cascade when the
--     account itself is deleted (delete-account edge function).
-- ============================================================================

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

-- Keep updated_at honest on every write (the client does not send it).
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
