# carb-convention fixture

Input for `scripts/route-change.mjs` (AC 2) and `tests/workflows/route-change.test.mjs`.

- `changes.txt`: `git diff --name-status` output for a change to the tracked source.
- `before/database/sources/additional-ingredients.json`: the tracked source, copied unchanged
  from the commit that added this fixture.
- `after/database/sources/additional-ingredients.json`: the same file with the carbohydrate
  value (`carbsPer100g`) of `ing_vegan_rashers`, `ing_chickpeas` and `ing_hummus` raised by
  0.1 g. Names, categories and allergens are unchanged, and every value stays non-zero, so only
  `nutrientsChanged` is set.

**These values are test data, not proposed corrections.** They only have to differ from the
base. The real fix for those three records (how their carbohydrate is defined and stored) is
the first real workflow run, in increment 2.
