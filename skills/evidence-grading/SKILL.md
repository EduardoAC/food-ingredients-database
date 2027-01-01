---
name: evidence-grading
description: Procedure for grading the evidence behind a health-related statement, tag or derived label, and for judging whether a composition source is trustworthy. Use before any statement about health effects enters data or docs, and when two sources disagree.
license: Apache-2.0
compatibility: Any runtime. Offline. Procedure only, no scripts.
metadata:
  version: '1.0.0'
  origin: original
---

# Evidence grading

Composition is data; health effects are claims. A claim needs an evidence level, a named
grading framework and a citation, or it does not go in.

## 1. Classify the statement

- **Composition fact** ("lentils contain fibre"): needs a composition source, not a study.
- **Nutrient effect** ("sodium raises blood pressure"), **food effect** ("nuts and heart
  disease") or **pattern effect** ("Mediterranean diet"): graded separately. Never transfer
  evidence from one level to another.
- **Regulatory statement** ("source of fibre"): needs the market's rule and its basis, not a
  grade.

## 2. Grade human evidence

Start from the study design, then adjust.

| Start                                                 | Level    |
| ----------------------------------------------------- | -------- |
| Consistent meta-analyses of randomised trials         | high     |
| Randomised trials, or cohorts with strong consistency | moderate |
| Observational studies only                            | low      |
| Mechanistic, animal or in vitro only; expert opinion  | very low |

Lower the level for: risk of bias; inconsistent results; indirectness (different population,
dose, food form, or a surrogate marker instead of a hard outcome); imprecision; likely
publication bias. Raise it only for a large, consistent effect or a clear dose response.

Watch for the classic distortions of nutrition evidence:

- self-reported intake under-reports energy, and food frequency questionnaires rank people
  rather than measure intake
- one day's intake is not habitual intake
- confounding (smoking, body weight, activity, income) and reverse causation (diet changes
  after a diagnosis)
- models that change several things at once, or don't account for total energy
- surrogate markers (LDL cholesterol, blood pressure, HbA1c) treated as outcomes

Name the framework you used (for example GRADE) and state the level with its reasons.

## 3. Judge a composition source

| Stronger                                              | Weaker                                           |
| ----------------------------------------------------- | ------------------------------------------------ |
| Standard methods (AOAC, ISO) with validation reported | Methods not named or not validated               |
| Several samples, with range or variance               | One sample, one lab, one batch                   |
| Derivation given per value (analysed, calculated...)  | Values without derivation                        |
| Reference table (national compilation)                | Label declarations; estimates; AI or chat output |

## 4. Resolve conflicts

When sources disagree, first check whether the gap is within natural variation for that
nutrient; then check state, basis, variety, method and units. Report both values, the likely
cause and which to keep. Never average them silently.

## 5. Cite honestly

Mark a citation `verified` only if you read it in this run. Never produce a DOI, PMID or
reference from memory as if verified; describe the evidence and mark it `unverified`.
The `citation-check` skill enforces this on reports.
