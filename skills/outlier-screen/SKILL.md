---
name: outlier-screen
description: Flag nutrient values that sit far from similar foods using a robust modified z-score (median and median absolute deviation) within each category. Use to find unit slips, decimal errors, wrong foods and mis-categorised records that pass the arithmetic checks.
license: Apache-2.0
compatibility: Node 18+. Offline. No package dependencies, no environment variables. Requires the composition-checks skill (reuses its record loader).
metadata:
  version: '1.1.0'
  origin: original
---

# Outlier screen

Compares each record with the other records in its group and flags values that are
unusually far from the group's median. It catches what internal arithmetic can't: a record
whose sums add up but whose values belong to a different food, state or unit.

## Run

```bash
node skills/outlier-screen/scripts/outlier-screen.mjs <input> --format json
```

Options: `--group category|dataType|none` (default `category`, from `category:` tags),
`--min-group 5` (smaller groups are skipped), `--threshold 3.5`.

`--out <file>` writes the report to a file instead of stdout. The path must resolve inside
`reports/` under the working directory (no `..`, no link out); missing folders there are
created. Any other path is refused with exit 2, and nothing is written.

## Method

For each group and each core nutrient with at least `--min-group` values:

- score = 0.6745 × (value − median) / MAD, where MAD is the median absolute deviation
- when the MAD is 0 (half the group shares one value, common for zeros), the mean absolute
  deviation × 1.253314 is used instead; when that is 0 too, nothing is flagged
- |score| above the threshold is reported as a `warning` with category `variability`

Median and MAD are used because a few bad values pull a mean and standard deviation towards
themselves and hide each other; the median barely moves.

## Reading the output

**An outlier is a question, not a verdict.** Before calling one an error, rule out:

- a real property of the food (salted, cured or processed foods; oils; dried foods)
- a different state or basis from the rest of the group (dry vs cooked, drained vs not)
- a group that mixes unlike foods: then the fix is the category, not the value

Three or more outliers on one record, or one at more than twice the threshold, deserve a
source check first. Small groups (under about 10) give unstable medians: treat their
findings as low confidence. Every finding says which group and statistics it used.
