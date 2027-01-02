# [2.1.0](https://github.com/EduardoAC/food-ingredients-database/compare/v2.0.0...v2.1.0) (2027-01-02)

### Bug Fixes

- **data:** restamp updatedAt on chickpeas and hummus ([#15](https://github.com/EduardoAC/food-ingredients-database/issues/15)) ([0dbb9fa](https://github.com/EduardoAC/food-ingredients-database/commit/0dbb9fa9ac6b900b0fc100a168179872f0e556c7)), closes [#13](https://github.com/EduardoAC/food-ingredients-database/issues/13)
- **workflows:** close out increment 2 before the data audits ([#14](https://github.com/EduardoAC/food-ingredients-database/issues/14)) ([b80966c](https://github.com/EduardoAC/food-ingredients-database/commit/b80966c92737204bd3f971aa768ed67de737598f)), closes [#13](https://github.com/EduardoAC/food-ingredients-database/issues/13)

### Features

- **workflows:** data-change workflow (increment 1) ([#11](https://github.com/EduardoAC/food-ingredients-database/issues/11)) ([857be31](https://github.com/EduardoAC/food-ingredients-database/commit/857be31b289f4354590c1a4ef1e26af4c0767e1e))
- **workflows:** data-change workflow (increment 1) ([#12](https://github.com/EduardoAC/food-ingredients-database/issues/12)) ([b7fb83f](https://github.com/EduardoAC/food-ingredients-database/commit/b7fb83f5226b9c2b6d601c23ea456ddd2209fd50))
- **workflows:** data-fix workflow with reference-store value checks (increment 2) ([#13](https://github.com/EduardoAC/food-ingredients-database/issues/13)) ([fadf0bd](https://github.com/EduardoAC/food-ingredients-database/commit/fadf0bd7a02533a8bbfae8a4077f13130a995933))

# [2.0.0](https://github.com/EduardoAC/food-ingredients-database/compare/v1.2.0...v2.0.0) (2027-01-01)

- feat!: safe base for the ingredient database (packaging, null amounts, namespaced ids, validation) ([#9](https://github.com/EduardoAC/food-ingredients-database/issues/9)) ([fb9ca4b](https://github.com/EduardoAC/food-ingredients-database/commit/fb9ca4b81b6d5b4d8420b356186cc8a6c3fe77b0)), closes [#2](https://github.com/EduardoAC/food-ingredients-database/issues/2) [#3](https://github.com/EduardoAC/food-ingredients-database/issues/3) [#5](https://github.com/EduardoAC/food-ingredients-database/issues/5) [#6](https://github.com/EduardoAC/food-ingredients-database/issues/6) [#7](https://github.com/EduardoAC/food-ingredients-database/issues/7) [#10](https://github.com/EduardoAC/food-ingredients-database/issues/10) [#11](https://github.com/EduardoAC/food-ingredients-database/issues/11) [#21](https://github.com/EduardoAC/food-ingredients-database/issues/21)

### BREAKING CHANGES

- Tracked-source food ids are now namespaced as
  `additional-ingredients:<id>` (e.g. `additional-ingredients:ing_apple`
  instead of `ing_apple`). findFoodById still resolves bare ids and old
  stores migrate on read, but code comparing `food.id` to bare ids must use
  `toAdditionalIngredientFoodId()`.
- Nutrient amounts are typed `number | null`
  (`NutrientRecord.value`, `StoredNutrient.amount`); `null` means unknown.
  Code doing arithmetic on amounts must handle null.
- The Orval MSW/faker mock factories from
  `src/api/fdc/fdc.msw.ts` are no longer exported from the package.

# [1.2.0](https://github.com/EduardoAC/food-ingredients-database/compare/v1.1.0...v1.2.0) (2026-12-31)

### Bug Fixes

- secure FDC key handling, CLI entry points and FDC paging; add context docs ([#8](https://github.com/EduardoAC/food-ingredients-database/issues/8)) ([503071a](https://github.com/EduardoAC/food-ingredients-database/commit/503071a455ed5f1be381eed1d314dd3860569755))

### Features

- import additional meals ingredients ([#7](https://github.com/EduardoAC/food-ingredients-database/issues/7)) ([5f2f450](https://github.com/EduardoAC/food-ingredients-database/commit/5f2f45085796cc8e8caca79108c92143db98cc53))

# [1.1.0](https://github.com/EduardoAC/food-ingredients-database/compare/v1.0.1...v1.1.0) (2026-03-20)

### Features

- Import new ingredients and add database-backed meal coverage confidence ([#6](https://github.com/EduardoAC/food-ingredients-database/issues/6)) ([28c2fa9](https://github.com/EduardoAC/food-ingredients-database/commit/28c2fa9a49275666bfe896376565371f8580fb86))

## [1.0.1](https://github.com/EduardoAC/food-ingredients-database/compare/v1.0.0...v1.0.1) (2026-03-20)

### Bug Fixes

- format for changelog ([#4](https://github.com/EduardoAC/food-ingredients-database/issues/4)) ([c75e208](https://github.com/EduardoAC/food-ingredients-database/commit/c75e2087936077d4762991e7a757f79fdfac1d96))
- migrate to trusted packages ([#5](https://github.com/EduardoAC/food-ingredients-database/issues/5)) ([8737ea6](https://github.com/EduardoAC/food-ingredients-database/commit/8737ea662cad6c882c3ad7a1c5c7a5dbb4eefa6b))
- restore bundled shard loading and build config ([#3](https://github.com/EduardoAC/food-ingredients-database/issues/3)) ([5e89fb7](https://github.com/EduardoAC/food-ingredients-database/commit/5e89fb749db70c33b5197aefc74943d96f5e5b8b))

# Changelog

All notable changes to this project will be documented in this file. The format is based on [Semantic Versioning](https://semver.org/), and releases are automated via [semantic-release](https://github.com/semantic-release/semantic-release).

> Note: The changelog will be populated automatically on the first release.

## 1.0.0 (2025-10-06)

### Bug Fixes

- release workflow ([3376a47](https://github.com/EduardoAC/food-ingredients-database/commit/3376a478a5a9c3afd096f6aca45756181a50949c))
- Update permissions token ([c9085e5](https://github.com/EduardoAC/food-ingredients-database/commit/c9085e56ab04d54a9b183a1ed4ee6a8128b5e871))

### Features

- abstract food providers and normalize sharded storage ([#1](https://github.com/EduardoAC/food-ingredients-database/issues/1)) ([3162f57](https://github.com/EduardoAC/food-ingredients-database/commit/3162f57cbd8e56f5a3654b3eb5a22a3ebe546e46))
- configure publishing automation and quality gates ([#2](https://github.com/EduardoAC/food-ingredients-database/issues/2)) ([538854c](https://github.com/EduardoAC/food-ingredients-database/commit/538854c83f8123ac4a7bf8269dcb585c7f6aca4e))
