# Report fixtures for `scripts/workflow.mjs check`

- `food-chemist-2.md`: **a real agent output**, not written by hand. It is the food-chemist
  report from the step 0b rerun (`reports/workflows/BUILD_PROMPT.md`, step 0b-3), saved byte
  for byte from the agent's final message. It reviews `ing_vegan_rashers`, `ing_chickpeas` and
  `ing_hummus` and passed the citation check with 0 errors.
- `checks.json` and `outliers.json`: the composition-checks (1.0.0) and outlier-screen (1.0.0)
  outputs that report was checked against.

The report was written by food-chemist 0.1.1 (`"promptVersion": "0.1.1"`). The tests set the
agent card in their temporary copy to 0.1.1 to match, and derive the tampered cases (wrong
agent, wrong version, a nonexistent finding id, a finding id with the wrong target) from this
file. Don't reformat these files: Prettier and ESLint accept them as they are.
