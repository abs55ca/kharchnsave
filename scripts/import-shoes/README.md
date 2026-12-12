# Bulk shoe uploader

Imports folders of pre-loved adult shoe photos as **draft** products, with every photo in order,
through the same database functions as the admin product pages, signed in as you (admin email,
password and 6-digit code; nothing is stored). Then it prices them with the shop's score pricing.
Your photo folders are only read: nothing in them is renamed, moved, changed or deleted.

## How to name the photos

Put each pair in **its own folder** (any folder names, any depth). The pair's photos keep their
camera names (`20261206_115826.jpg` …); the **last** photo is renamed with the pair's details:

```
BRAND - SHOE NAME - GENDER - CONDITION - PERCENTAGE - EU SIZE.jpg
PUMA - Rebound V6 Low - u - p - 50 - 43.jpg
ASICS - GEL-KAYANO 30 - m - g - 30 - 44-5.jpg
```

| Part | Values |
| --- | --- |
| Gender | `m` men · `f` women · `u` unisex (listed under both Men and Women, one product, one stock) |
| Condition | `p+` Premium+ · `p` Premium · `e` Excellent · `vg` Very Good · `g` Good |
| Percentage | 0–100: the pair's **score**. Price = group maximum × score ÷ 100, then the price ending (…95) and the price spread. 0 = imported unpriced |
| EU size | `43`, or a half size as `41-5` or `41.5` (never rounded) |

Capitals and extra spaces don't matter in the codes. Hyphens inside names (`GEL-KAYANO`) are kept:
only a hyphen with a space next to it separates parts. Brand and name keep your spelling, except
that a brand already in the shop is written the shop's way (`NIKE` → `Nike` if the shop has `Nike`).

**Order on the site:** the camera photos in name order (`…_115826` before `…_120412`; `2` before
`10`), then the details photo last. The first photo is the main photo and thumbnail.

JPEG, PNG and WebP; at most 12 photos per pair; each photo goes through the site's usual photo
processing (rotation applied, location data removed, stored as WebP up to 2,000 px).

**Several pairs in one folder** are only split when every photo has a capture time (in its name,
or the camera's "date taken" for the details photo) and each details photo ends a run of photos.
Otherwise the folder is flagged for review: give each pair its own folder.

## Run it (PowerShell, from the project folder)

```powershell
cd C:\Users\abs55\Documents\KharchnSave\kharchnsave

# 1. Dry run: checks every name and photo, writes the preview. Nothing is uploaded; no sign-in.
#    Add --group-max <rupees> to see estimated prices.
npm run import:shoes -- --dir "C:\Users\abs55\Documents\KharchnSave\images\edited\test" --dry-run

# 2. Import + price (signs in, shows the plan, asks "yes" before creating anything,
#    then shows the database's price preview and asks "yes" again):
npm run import:shoes -- --dir "C:\Users\abs55\Documents\KharchnSave\images\edited\test" --group "Adult Shoes"

#    Try one pair first (numbers from the dry run):
npm run import:shoes -- --dir "C:\...\test" --group "Adult Shoes" --only 1
```

Other options: `--group-max 12000` creates the pricing group with that maximum if it doesn't exist
(and refuses if it exists with a different maximum); `--no-pricing` imports unpriced drafts;
`--details details.json` adds colour, styles, a description or condition notes per pair;
`--state-dir <folder>` keeps state and reports elsewhere.

```json
{ "PUMA - Rebound V6 Low - u - p - 50 - 43.jpg": { "colour": "White/Black", "styles": ["sneakers", "casual"] } }
```

Without details, the colour is "See photos", there is no style, and the description is built from
the file name only. A pair needs a style, a description, a price and a photo before it can be
published. Review the drafts in **Admin → Products**, then publish them there.

The database must have `supabase/migrations/20261212120000_premium_conditions_and_unisex.sql`
(Premium+/Premium and unisex) before the first import: run it once in the Supabase SQL Editor.

## Running it again, and if it stops

Everything is kept in `C:\Users\abs55\Documents\KharchnSave\shoe-imports\`:
`state-<project>.json` (what was imported where), `history.jsonl` (one line per run) and
`reports\` (each dry run and import: a `.md` with the table, the photo order per pair and the
results, and a `.csv` for Excel).

- **Same folder again:** already-imported pairs are skipped as duplicates; nothing is uploaded twice.
- **Interrupted or failed** (no internet, session expired): run the same command again. It continues
  each unfinished pair from its next photo. A pair that fails is listed with the reason, and the
  others carry on; an unfinished pair is an unpublished draft.
- **State file lost:** a rerun still recognises imported pairs by their photos (each photo's database
  id comes from the product and the photo's contents).
- **Two pairs with identical details** (same brand, name, size, grade and price) are different photos,
  so they become two products (`…-eu43` and `…-eu43-2`).
- A pair is identified by its photos' contents: editing or re-exporting a photo makes it a new pair.

## Tests

`npm run test:import-shoes` (names, grouping and order, plan, resume and retry rules with a stand-in
for the shop), and `db-tests/shoe-import.test.ts` in `npm run test:db` (the whole import and the
pricing on real PostgreSQL with every migration).
