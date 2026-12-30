# Contributing to Znight

Thanks for your interest in Znight! Bug reports, ideas, documentation fixes and pull requests are all
welcome. This page is the practical short version; the
[full contributing guide](./docs/contributing/index.md) goes deeper into the conventions and the
documentation site.

Everyone taking part in the project follows the [code of conduct](./CODE_OF_CONDUCT.md).

## Ways to contribute

- **Report a bug.** Open an issue with the Znight version, the runtime and its version (Node.js or
  Bun), a minimal reproduction and, for a build or boot error, the full `ZNIGHTxxx` diagnostic.
- **Suggest a feature.** Open an issue or a discussion first. Significant changes (a new package, a
  new decorator, a change to the generated metadata) go through an [RFC](#propose-an-rfc).
- **Improve the documentation.** Typos, unclear explanations and missing examples are worth a pull
  request.
- **Report a vulnerability privately.** Do not open a public issue: use GitHub's
  [private vulnerability reporting](https://github.com/znight-org/znight/security/advisories/new)
  (the **Security** tab of the repository, then **Report a vulnerability**).

## Setup

You need [Bun](https://bun.sh) 1.5 (the version pinned in `package.json#packageManager`) and
Node.js 24 or later (`.nvmrc`).

```sh
git clone https://github.com/znight-org/znight.git
cd znight
bun install
bun run test
```

`bun install` also installs the pre-commit hook, which runs Biome on the staged files. Nothing needs to be built to run
the tests: the repository scripts load the TypeScript sources of the packages.

## Commands

| Command                 | What it does                                                                             |
| ----------------------- | ---------------------------------------------------------------------------------------- |
| `bun run test`          | Tests of the packages, the docs and the repository (`tests/`), packages used from source |
| `bun run test:examples` | The `test` script of every example application                                           |
| `bun run typecheck`     | `tsc --noEmit` for every workspace (sources and tests) and `tests/`                      |
| `bun run check:fix`     | Biome lint + format, with fixes (`bun run check` only reports)                           |
| `bun run build`         | Build every package with tsdown                                                          |
| `bun run docs:dev`      | Documentation site in development mode                                                   |

The [full guide](./docs/contributing/index.md#setup) lists the others: coverage, end-to-end and integration tests.

## Run an example

The examples load the `dist` of the packages: build the framework once, then start one in development mode.

```sh
bun run build
cd examples/rest-api
bun run dev   # rebuilds and restarts on every change
```

If `znight` reports that `dist/cli.mjs` is missing, run `bun run build` again from the repository root.

## Repository layout

```txt
packages/   the published packages: core, compiler, http, openapi, messaging, schedule, graphql,
            websocket, events, cache, config, observability, cloudflare, testing, cli
            (sources in src/, tests in test/)
examples/   runnable example applications, with their tests
benchmarks/ performance benchmarks against NestJS and others, run by hand (not in CI)
tests/      repository-wide tests: package boundaries, golden test of the examples, release scripts
docs/       the documentation site (VitePress); docs/internals/architecture.md is the specification
rfcs/       design documents for significant changes
scripts/    repository tooling (brand assets, documentation diagrams, release scripts)
```

The [full contributing guide](./docs/contributing/index.md#repository-layout) describes each package.

## Conventions

- **The specification comes first.** [`docs/internals/architecture.md`](./docs/internals/architecture.md) is the
  contract between the compiler and the runtime packages. When an implementation needs to deviate, update the
  specification in the same change.
- **Tests are required.** Every change comes with tests, and a bug fix starts with a failing one.
- **Biome formats and lints everything.** `bun run check` must pass.
- **Package sources run as is on Node.js 24 and Bun.** Relative imports use the `.ts` extension, exports have explicit
  types, and `src/` has no decorators, enums, namespaces or parameter properties.
- **Integrations** (Fastify, amqplib...) are optional peer dependencies, loaded from subpath exports. Published packages
  declare caret ranges; development dependencies are pinned to exact versions.
- **Documentation ships with the code.** The docs tests check every `@znight/*` import of the Markdown files, and
  `bun run docs:build` fails on dead links.
- **Commits** follow [Conventional Commits](https://www.conventionalcommits.org): `feat(http): ...`,
  `fix(compiler): ...`, `docs: ...`, with `!` for a breaking change.

The [full guide](./docs/contributing/index.md#conventions) has the details: the source condition, the opt-in test
suites, how to add an error code.

## Pull requests

Every change to `main` goes through a pull request, the maintainers' included, and is merged once CI passes.

- Keep each pull request focused on one change, and link the issue or the RFC it addresses.
- Before pushing, run `bun run check`, `bun run typecheck` and `bun run test`. Add `bun run test:examples` when an
  example changes, and `bun run docs:build` when the docs change.
- Describe what changed, why, and how it was tested.

## Add a changeset

A pull request that changes a published package for its users (a feature, a fix, a behaviour or dependency change) adds
a [changeset](https://changesets.dev):

1. Run `bun run changeset`.
2. Pick the bump. Before 1.0, a breaking change is a `minor`, everything else a `patch`.
3. Write the changelog entry, and commit the generated `.changeset/*.md` file with your change.

Docs-, tests-, examples- or CI-only changes need none. CI reminds you with a warning when packages change without one.
Maintainers release from there: [RELEASING.md](RELEASING.md).

## Propose an RFC

Significant changes start as a design document in [`rfcs/`](./rfcs/README.md), discussed before any
implementation:

1. Open an issue or a discussion to check that the idea fits the project.
2. Add `rfcs/NNNN-short-title.md` with the next free number, and a row in
   [`rfcs/README.md`](./rfcs/README.md).
3. Follow the shape of the existing RFCs:
   - a header table: status, date, affected packages, decision;
   - a summary, and what exists today, checked against the code;
   - goals and non-goals;
   - the detailed design: user-facing API, compile-time analysis and diagnostics, generated metadata, runtime;
   - the alternatives considered and a test plan.
4. The RFC is discussed in its pull request. Once it is accepted, the implementation updates the
   specification and the documentation.

## Further reading

- [Full contributing guide](./docs/contributing/index.md): conventions, the documentation site,
  releases.
- [Architecture specification](./docs/internals/architecture.md): the contract between the
  compiler and the runtime packages.
- [Error reference](./docs/reference/error-codes.md) and [RFC index](./rfcs/README.md).
