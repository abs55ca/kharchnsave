-- Two new pre-loved condition grades and unisex adult listings (2026-12-12).
--
-- * Conditions, highest to lowest after "new": premium-plus (shown "Premium+"),
--   premium, excellent, very-good, good. The stored value is "premium-plus",
--   never "premium+": a "+" in a URL query string reads as a space, so the
--   shop's ?condition= filter and every other place use the hyphenated value.
--   Both new grades are pre-loved: products_condition_matches_item_status
--   (item_status 'new' exactly when condition 'new') is unchanged.
-- * Department "unisex": one product (one size, one stock count) that the
--   shop lists in both the men's and the women's sections
--   (lib/catalog/labels.ts, inDepartment). No rows are copied.
--
-- Widening only: every existing value stays valid, no row is changed, and
-- no function needs replacing (admin_create_product and admin_save_product
-- pass department and condition through to these checks).
--
-- Apply it to kharchnsave-dev in the SQL Editor before importing products
-- with these values (scripts/import-shoes/README.md).

alter table public.products drop constraint products_condition_valid;
alter table public.products add constraint products_condition_valid
  check (condition in ('new', 'premium-plus', 'premium', 'excellent', 'very-good', 'good'));

alter table public.products drop constraint products_department_valid;
alter table public.products add constraint products_department_valid
  check (department in ('men', 'women', 'unisex', 'kids'));
