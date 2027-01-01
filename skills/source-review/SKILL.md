---
name: source-review
description: Checklist for reviewing a food composition data source before any of it enters the database - licence fit for commercial redistribution, provenance, method quality, conventions (carbohydrate definition, energy factors, basis), nutrient mapping and identity. Use when proposing, importing or updating a provider or source file.
license: Apache-2.0
compatibility: Any runtime. Offline. Procedure only, no scripts.
metadata:
  version: '1.0.0'
  origin: original
---

# Source review

A source is reviewed once, in writing, before any value from it is imported. The review is
the record that lets a commercial customer trust where a number came from.

## 1. Licence and terms

- Identify the licence from the source's own licence text, not from a summary.
- Decide commercial fit: public domain and permissive licences are fine; attribution
  licences (for example the UK Open Government Licence) are fine with the attribution text
  recorded; share-alike licences (ODbL) and non-commercial licences are **not** fit for the
  commercial package. Unclear terms: stop and ask the maintainer.
- Record the attribution the project must carry.

## 2. Identity and version

- Source name, publisher, release or version, release date, and the stable record id scheme.
- How the source will be cited per record (`<provider>:<externalId>` plus release).

## 3. Method quality

- Which analytical methods, whether validated, how many samples, range or variance reported.
- Per-value derivation (analysed, calculated, imputed, borrowed, label, estimated).
- Below-detection values: how the source marks them ("trace", "Tr", "<LOQ"); they map to a
  qualifier or `null`, never to `0`.

## 4. Conventions

- Carbohydrate: by difference (FDC 205, fibre included) or available (fibre separate;
  some tables express starch and sugars as monosaccharide equivalents).
- Energy: general Atwater, specific Atwater, or another factor set; kcal or kJ.
- Protein: nitrogen conversion factor(s).
- Basis: per 100 g edible portion; raw or cooked; drained or not; dry weight.
- Fibre method (older and newer methods give different values).

A convention that differs from the project's canonical fields must be converted at import or
stored in its own field. Never store one convention under another's definition.

## 5. Mapping

- Map each source nutrient to an FDC nutrient number and canonical unit; list unmapped ones.
- Map food names to existing canonical ingredients where they are the same food; record the
  match method (exact id, curated, fuzzy) and confidence. Don't merge different states.
- Categories and allergens: what the source provides and what must be added.

## 6. Decision

Write the result as a short review: source, licence and attribution, conventions and how
they are handled, mapping coverage, known weaknesses, and a decision (import, import with
conditions, or reject). Keep it with the provider's code or source file.
