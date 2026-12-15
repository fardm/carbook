-- ============================================================================
-- Atomic full-dataset replacement for the signed-in user
--
-- All deletes and inserts run in ONE PostgreSQL transaction. The owner is
-- always auth.uid(); a user_id value in the client payload is ignored.
--
-- p_require_empty = true is used by guest→account migration: the function
-- re-checks every data table inside the transaction before deleting anything
-- and raises account_not_empty on a race, so existing cloud data is never
-- overwritten.
--
-- Inserts follow Foreign Key dependencies (parents before children); deletes
-- run child-first.
-- ============================================================================

create or replace function public.replace_user_dataset(
  p_dataset jsonb,
  p_require_empty boolean default false
)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  uid uuid := auth.uid();
  t text;
  has_rows boolean;
begin
  if uid is null then
    raise exception 'not_authenticated' using errcode = '28000';
  end if;

  if p_dataset is null or jsonb_typeof(p_dataset) <> 'object' then
    raise exception 'invalid_dataset' using errcode = '22023';
  end if;

  if coalesce(p_require_empty, false) then
    foreach t in array array[
      'vehicles',
      'maintenance_items',
      'service_history',
      'reminders',
      'tires',
      'tire_events',
      'tire_event_items',
      'repairs',
      'repair_history',
      'expenses',
      'expense_categories'
    ]
    loop
      execute format('select exists (select 1 from public.%I where user_id = $1)', t)
        into has_rows
        using uid;
      if has_rows then
        raise exception 'account_not_empty' using errcode = 'P0001';
      end if;
    end loop;
  end if;

  -- Delete child rows before their parents. All statements target only the
  -- authenticated user; RLS also enforces user_id = auth.uid().
  delete from public.tire_event_items where user_id = uid;
  delete from public.tire_events where user_id = uid;
  delete from public.reminders where user_id = uid;
  delete from public.tires where user_id = uid;
  delete from public.repair_history where user_id = uid;
  delete from public.repairs where user_id = uid;
  delete from public.expenses where user_id = uid;
  delete from public.expense_categories where user_id = uid;
  delete from public.service_history where user_id = uid;
  delete from public.maintenance_items where user_id = uid;
  delete from public.app_settings where user_id = uid;
  delete from public.vehicles where user_id = uid;

  -- Insert parent rows before children. Explicit column lists (never
  -- user_id from the payload) make ownership and schema mapping explicit.
  insert into public.vehicles (
    id, user_id, name, make, model, year, fuel_type,
    average_annual_distance, current_odometer, odometer_updated_at,
    created_at, updated_at
  )
  select
    r.id, uid, r.name, coalesce(r.make, ''), coalesce(r.model, ''), r.year, r.fuel_type,
    r.average_annual_distance, r.current_odometer, r.odometer_updated_at,
    coalesce(r.created_at, now()), coalesce(r.updated_at, now())
  from jsonb_populate_recordset(
    null::public.vehicles,
    coalesce(p_dataset->'vehicles', '[]'::jsonb)
  ) as r;

  insert into public.maintenance_items (
    id, user_id, vehicle_id, catalog_id, name, category, icon,
    interval_km, interval_months, trigger, display_mode, active,
    created_at, updated_at
  )
  select
    r.id, uid, r.vehicle_id, r.catalog_id, r.name, r.category, r.icon,
    r.interval_km, r.interval_months, coalesce(r.trigger, 'any'),
    coalesce(r.display_mode, 'auto'), coalesce(r.active, true),
    coalesce(r.created_at, now()), coalesce(r.updated_at, now())
  from jsonb_populate_recordset(
    null::public.maintenance_items,
    coalesce(p_dataset->'maintenanceItems', '[]'::jsonb)
  ) as r;

  insert into public.service_history (
    id, user_id, maintenance_item_id, vehicle_id, date,
    odometer, notes, cost, created_at
  )
  select
    r.id, uid, r.maintenance_item_id, r.vehicle_id, r.date,
    r.odometer, coalesce(r.notes, ''), r.cost, coalesce(r.created_at, now())
  from jsonb_populate_recordset(
    null::public.service_history,
    coalesce(p_dataset->'serviceHistory', '[]'::jsonb)
  ) as r;

  -- Tires MUST be inserted before reminders (reminders.tire_id FK) and
  -- before tire_event_items. Deleting old rows first frees positions for
  -- rotations/swaps before the unique active-position index is checked.
  insert into public.tires (
    id, user_id, vehicle_id, brand, model, dot_code,
    installation_date, installation_odometer, purchase_price,
    expected_lifespan_km, condition, previous_kilometers,
    current_position, status, notes, created_at, updated_at
  )
  select
    r.id, uid, r.vehicle_id, r.brand, r.model, r.dot_code,
    r.installation_date, coalesce(r.installation_odometer, 0), r.purchase_price,
    r.expected_lifespan_km, coalesce(r.condition, 'new'), r.previous_kilometers,
    r.current_position, coalesce(r.status, 'active'), coalesce(r.notes, ''),
    coalesce(r.created_at, now()), coalesce(r.updated_at, now())
  from jsonb_populate_recordset(
    null::public.tires,
    coalesce(p_dataset->'tires', '[]'::jsonb)
  ) as r;

  insert into public.tire_events (
    id, user_id, vehicle_id, event_type, event_date,
    odometer_at_event, notes, total_cost, created_at
  )
  select
    r.id, uid, r.vehicle_id, r.event_type, r.event_date,
    coalesce(r.odometer_at_event, 0), coalesce(r.notes, ''), r.total_cost,
    coalesce(r.created_at, now())
  from jsonb_populate_recordset(
    null::public.tire_events,
    coalesce(p_dataset->'tireEvents', '[]'::jsonb)
  ) as r;

  insert into public.tire_event_items (
    id, user_id, tire_event_id, tire_id, from_position, to_position,
    new_tire_id, new_status, individual_cost, created_at
  )
  select
    r.id, uid, r.tire_event_id, r.tire_id, r.from_position, r.to_position,
    r.new_tire_id, r.new_status, r.individual_cost, coalesce(r.created_at, now())
  from jsonb_populate_recordset(
    null::public.tire_event_items,
    coalesce(p_dataset->'tireEventItems', '[]'::jsonb)
  ) as r;

  insert into public.reminders (
    id, user_id, vehicle_id, title, description, service_id, tire_id,
    sync_with_service, type, due_date, due_mileage, notification_offsets,
    repeat, repeat_weekday, repeat_every_km, enabled,
    last_completed_date, last_completed_mileage, created_at, updated_at
  )
  select
    r.id, uid, r.vehicle_id, r.title, coalesce(r.description, ''),
    r.service_id, r.tire_id, coalesce(r.sync_with_service, false),
    coalesce(r.type, 'date'), r.due_date, r.due_mileage,
    coalesce(r.notification_offsets, '[]'::jsonb),
    coalesce(r.repeat, 'none'), r.repeat_weekday, r.repeat_every_km,
    coalesce(r.enabled, true), r.last_completed_date, r.last_completed_mileage,
    coalesce(r.created_at, now()), coalesce(r.updated_at, now())
  from jsonb_populate_recordset(
    null::public.reminders,
    coalesce(p_dataset->'reminders', '[]'::jsonb)
  ) as r;

  insert into public.repairs (
    id, user_id, vehicle_id, catalog_id, name, icon, active,
    created_at, updated_at
  )
  select
    r.id, uid, r.vehicle_id, r.catalog_id, r.name, r.icon,
    coalesce(r.active, true), coalesce(r.created_at, now()),
    coalesce(r.updated_at, now())
  from jsonb_populate_recordset(
    null::public.repairs,
    coalesce(p_dataset->'repairs', '[]'::jsonb)
  ) as r;

  insert into public.repair_history (
    id, user_id, repair_id, vehicle_id, date, odometer, cost, notes, created_at
  )
  select
    r.id, uid, r.repair_id, r.vehicle_id, r.date,
    r.odometer, r.cost, coalesce(r.notes, ''), coalesce(r.created_at, now())
  from jsonb_populate_recordset(
    null::public.repair_history,
    coalesce(p_dataset->'repairHistory', '[]'::jsonb)
  ) as r;

  insert into public.expense_categories (
    id, user_id, name, is_default, created_at, updated_at
  )
  select
    r.id, uid, r.name, coalesce(r.is_default, false),
    coalesce(r.created_at, now()), coalesce(r.updated_at, now())
  from jsonb_populate_recordset(
    null::public.expense_categories,
    coalesce(p_dataset->'expenseCategories', '[]'::jsonb)
  ) as r;

  insert into public.expenses (
    id, user_id, vehicle_id, title, amount, notes, date,
    category_id, created_at, updated_at
  )
  select
    r.id, uid, r.vehicle_id, r.title, r.amount, coalesce(r.notes, ''),
    r.date, r.category_id, coalesce(r.created_at, now()),
    coalesce(r.updated_at, now())
  from jsonb_populate_recordset(
    null::public.expenses,
    coalesce(p_dataset->'expenses', '[]'::jsonb)
  ) as r;

  insert into public.app_settings (
    user_id, due_soon_percent, due_percent, theme, calendar,
    currency, default_vehicle_id, updated_at
  )
  select
    uid, coalesce(r.due_soon_percent, 20), coalesce(r.due_percent, 5),
    coalesce(r.theme, 'system'), coalesce(r.calendar, 'jalali'),
    coalesce(r.currency, 'IRR'), r.default_vehicle_id,
    coalesce(r.updated_at, now())
  from jsonb_populate_recordset(
    null::public.app_settings,
    case
      when jsonb_typeof(p_dataset->'settings') = 'object'
        then jsonb_build_array(p_dataset->'settings')
      else '[]'::jsonb
    end
  ) as r;
end;
$$;

revoke all on function public.replace_user_dataset(jsonb, boolean) from public;
revoke all on function public.replace_user_dataset(jsonb, boolean) from anon;
grant execute on function public.replace_user_dataset(jsonb, boolean) to authenticated;

notify pgrst, 'reload schema';
