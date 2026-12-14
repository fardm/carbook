-- ============================================================================
-- CarBook — drop replaced-parts / shop columns from repair_history
--
-- The repair form no longer collects "قطعات تعویض‌شده" or "تعمیرگاه", so
-- these columns are removed from the data model. Existing values are
-- discarded (the UI no longer displays them). Other tables/data are untouched.
-- ============================================================================

alter table public.repair_history drop column if exists parts;
alter table public.repair_history drop column if exists shop;
