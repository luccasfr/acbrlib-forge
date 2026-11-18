# Contributing

Run `bun install --frozen-lockfile`, `bun run check` and `bun run test`. Where a change affects output, build from a clean clone and report the SVN revision, target, modules and smoke-test result.

Keep source patches narrowly scoped and record the affected upstream file, reason and revision. Preserve upstream notices for copied source and patch excerpts. When proposing a new target, include how to build it on a clean host and load the resulting library on its own platform.

Changing the recipe or default modules requires a new matrix run and signed approval before tagging a release.
