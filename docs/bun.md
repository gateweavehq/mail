# Working with Bun

Bun 1.5 installs Mail's packages and runs its scripts. Node.js stays on PATH, because the scripts
themselves run on it: Vite, Vitest, Wrangler and the files in `scripts/`. The deployed Worker runs
in workerd. Wrangler does not support Bun's runtime: under it, `wrangler dev` can't pass requests on
to the Worker. So don't add `--bun` to a script.

```sh
bun install --frozen-lockfile
bun run verify
```

Use `bun run <script>`, with `run`. `bun build`, `bun test` and `bun check` without it are commands
of Bun's own, and `bun test` would run Mail's Vitest suites without their setup.

A command for one package names its folder: `bun run --cwd apps/web test`.

## Changing dependencies

- Pin exact versions. A version shared by several packages goes in `workspaces.catalog` in the root
  `package.json`, and packages refer to it as `catalog:`.
- `bunfig.toml` refuses a version younger than 3 days: a poisoned release is usually found within
  hours to a few days. An exception is a package in `minimumReleaseAgeExcludes`, with its reason in
  a comment. A fix for a known security hole does not wait: add the package there in the same pull
  request, with the GHSA or CVE id in the comment, and take it out once that version is 3 days old.
- **Bun applies that rule when it resolves a version, not when it installs from `bun.lock`.** A
  frozen install, in CI too, accepts a younger version that the lock already holds. Look at the
  newly locked versions when you review a pull request.
- Only the packages in `trustedDependencies` (esbuild and workerd) may run install scripts.
- `scripts/install-policy.test.mjs` checks these rules, and that `bun.lock` keeps the fields that
  choose the right Linux binary. Dependabot's updates drop those fields. When that test fails on
  one, start a branch from the latest `main` and run `bun run repair:lock <number>` with the pull
  request's number. It takes over the changes to `package.json` files, makes the lock again from
  `main`'s, and stops at a version or hash that neither the pull request nor `main` has. Open the
  result as a pull request of its own and close Dependabot's.
- Bun refuses a version younger than the release age in `repair:lock` too. A security fix that cannot
  wait is named with its exact version and advisory:
  `bun run repair:lock <number> --security-fix name@version GHSA-xxxx-xxxx-xxxx`. The pull request
  must lock that version. Only that package is let through, with the optional dependencies the pull
  request locks for it, and only for that run: `bunfig.toml` does not change. Name the version and
  the advisory in the pull request.
- Bun leaves out an optional dependency it may not take, such as a platform's binary younger than the
  release age, without a word, and that lock still installs. So `repair:lock` stops when the new lock
  lacks an optional dependency that the pull request locks.

`bun run audit:dependencies` reads what the npm registry reports for `bun.lock`. A critical finding
always fails. So does a high one: Bun's report leaves out the paths that an exception in
`scripts/dependency-audit-policy.json` has to match, so a high finding is fixed, not accepted.

## Copies that Workers Builds deploys

A build command that starts with `pnpm` stops as soon as `package.json` names Bun, and the copy
keeps its old version. `npm run build` and `npm run deploy` work before and after the move, so the
guides and release notes name those two. See [Updating](self-hosting.md#updating).

## Overrides

`overrides` in `package.json` keep dependencies of dependencies on patched versions:

| Package    | Kept at | Why                                                                                                                                                                                                     |
| ---------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `undici` 7 | 7.30.1  | High advisories below it (GHSA-xjj6-f33q-929c, GHSA-4w7w-5xrc-9h26, GHSA-2m5v-pch6-74hx and others). `bun.lock` holds no undici 7 today: miniflare, for local dev and tests, now brings 8.13.1.         |
| `ws`       | 8.23.4  | GHSA-37g9-w4hg-h9qr and GHSA-rx28-c24h-x234. The override raises the 8.23.1 of miniflare. An older rule sends 8.0 to 8.22 to 8.23.0; `bun.lock` has none today.                                         |
| `js-yaml`  | 4.3.3   | GHSA-2xrw-5p2q-h55j. xmlbuilder2 asks for 4.3.2, and the override raises it.                                                                                                                            |
| `esbuild`  | 0.25.12 | Up to 0.24.2 any website can read a running esbuild dev server (GHSA-67mh-4wv8-2f99). drizzle-kit brings 0.18.20 through `@esbuild-kit/core-utils`, which only transforms and never starts that server. |
