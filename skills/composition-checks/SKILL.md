---
name: composition-checks
description: Run deterministic accuracy checks on food records (units, mass balance, sub-components, energy against macros, vitamin conversions, zeros to justify, state, allergens from names, duplicates, provenance) and get findings plus a grade ceiling per record. Use before any review of food composition data.
license: Apache-2.0
compatibility: Node 18+. Offline. No dependencies, no environment variables.
metadata:
  version: '1.1.0'
  origin: original
---

# Composition checks

Arithmetic and consistency checks that a reviewer should never do by eye. Run them first,
then spend judgement on what arithmetic cannot see.

## Run

```bash
node skills/composition-checks/scripts/check-records.mjs <input> --format json --no-fail
```

`<input>` is a store directory (`database/fdc`), a shard or any JSON array of records, or the
tracked source (`database/sources/additional-ingredients.json`). Without `--no-fail` the exit
code is 1 when any error is found.

`--out <file>` writes the report to a file instead of stdout. The path must resolve inside
`reports/` under the working directory (no `..`, no link out); missing folders there are
created. Any other path is refused with exit 2, and nothing is written.

## What it checks

- Units against the canonical FDC unit per nutrient number.
- Negatives; any gram component above 100 g per 100 g; energy above 900 kcal.
- Proximate sums (protein + fat + carbohydrate + alcohol, plus water and ash when present).
- Sugars and fibre within carbohydrate; saturated fat within fat; fatty acid class sums
  below total lipid; individual fatty acids within their class totals.
- Energy against the macros (fibre at 2 kcal/g, alcohol at 7), with the same thresholds as
  the repo validator: warning when the gap exceeds 15 % of the stated energy (10 kcal floor),
  error above 35 % (20 kcal floor). When fibre exceeds carbohydrate, the carbohydrate is read
  as available carbohydrate, so the energy estimate can differ from the validator's for that
  record; the convention error is reported instead.
- Micronutrient ceilings per 100 g (above the ceiling: warning; above 10×: error, almost
  always a unit slip).
- Derived vitamins: RAE from retinol and carotenoids, folate DFE, vitamin D from D2 + D3.
- Cholesterol, B12 or retinol in foods whose name doesn't indicate an animal food (or names a
  plant base, such as oat or soy).
- Core coverage (the 8 guaranteed nutrients).
- Zeros that need a reason (structural zeros such as fibre in unprocessed meat are exempt).
- Grains and legumes whose energy contradicts "cooked" or "dry" in the name.
- State missing from names of foods that change with cooking; composite dishes.
- Allergen tags missing for obvious name keywords (not a substitute for the dietitian).
- Identical names or identical core nutrient vectors on different records.
- Provenance on non-reference records.

## Reading the output

The report follows the shared output contract (`agents/AGENTS.md`). Findings have ids
`DC-nnn`; cite them by id in your own findings. `recordGrades` gives a **ceiling** (A–D):
the food chemist confirms or lowers it. A passing check is not proof of accuracy: anything
that needs knowledge of the food (identity, state, allergens implied by what a dish is made
of, plausibility for that food) can pass every arithmetic check.
