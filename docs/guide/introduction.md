---
description: What Znight is, how compile-time dependency injection works and how it compares to runtime DI frameworks such as NestJS.
---

# Introduction

Znight is a backend framework for TypeScript, in the spirit of NestJS and Spring Boot. You write
classes: services, repositories, controllers, message consumers. A container creates them and passes
each one what it needs.

The difference is _when_ that wiring is worked out. **Znight does it at build time.**

```ts
@Injectable()
export class NotificationService {
  constructor(
    private readonly email: EmailService, // a class
    private readonly users: UserRepository, // an interface: the compiler finds its implementation
  ) {}
}
```

A compiler reads this constructor, finds a provider for each parameter, checks the whole dependency
graph and writes a plain TypeScript module. At runtime, the container only calls the functions of
that module, in an order that is already known.

[Micronaut](https://micronaut.io/) and [Dagger](https://dagger.dev/) work this way in the JVM world.
Znight brings the approach to TypeScript.

## What you get

- **Wiring mistakes fail the build.** A missing provider, a cycle or an invalid route is an error with
  a code, a location and a hint. It never reaches production.
- **No modules.** Write a class, export it, inject it. There is no list of providers to maintain.
- **Interfaces are injected by type.** No string tokens, no `@Inject(USER_REPOSITORY)`.
- **No reflection.** Neither `reflect-metadata` nor `emitDecoratorMetadata`.
- **Wiring you can read.** The generated container is ordinary code: open it, diff it, put a
  breakpoint in it.

You keep what makes NestJS productive: decorators, constructor injection, scopes, lifecycle hooks,
plugins, guards, interceptors and tests with automatic mocks.

## No modules: the wiring is automatic {#no-modules}

Mark a class with a decorator such as `@Injectable()` or `@Controller()`, and export it. The compiler
finds it by scanning `src/`. From there, it:

1. binds every constructor parameter to a provider, and every interface to the class that
   `implements` it;
2. works out the creation order;
3. stops the build when something is missing, ambiguous or circular.

It then writes the `createApplication()` function that your `main.ts` calls.

[Automatic wiring](./automatic-wiring) puts a NestJS module next to its Znight equivalent.

## How it fits together

![Build time: @znight/compiler (Vite plugin, CLI or Bun preload) reads your decorated classes and generates the metadata module src/.znight/container.generated.ts; ZNIGHT errors fail the build. Run time: main.ts calls its createApplication({ plugins }), where the @znight/core container runs the generated factories in order and plugins such as HttpPlugin add the runtime features](/diagrams/overview.svg)

| Piece                                                                     | Role                                                                                                                  |
| ------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| [`@znight/compiler`](/packages/compiler)                                  | Reads your code and generates the container. Build time only.                                                         |
| [`@znight/core`](/packages/core)                                          | Runs the generated container: scopes, lifecycle, plugins, hooks.                                                      |
| [Feature packages](/packages/)                                            | HTTP, OpenAPI, GraphQL, WebSocket, messaging, events, scheduling, caching, config, observability, Cloudflare Workers. |
| [`@znight/testing`](/packages/testing) and [`@znight/cli`](/packages/cli) | Tests, scaffolding and the development loop.                                                                          |

Install only the feature packages you use. Each one brings its decorators, the compiler support that
checks them, and a plugin that you list in `createApplication({ plugins })`.

## Runtime DI vs compile-time DI

A runtime container discovers the dependency graph while the application boots. Decorators record
metadata, TypeScript emits the types of constructor parameters, and the container reflects on both
to create instances. Two consequences follow: a wiring mistake is a crash at startup, and an
interface, which no longer exists at runtime, needs a hand-written token.

Znight does this work once, in the compiler:

| Concern                         | Runtime DI (NestJS, InversifyJS, tsyringe)     | Znight                                                        |
| ------------------------------- | ---------------------------------------------- | ------------------------------------------------------------- |
| Source of the types             | `emitDecoratorMetadata` and `reflect-metadata` | Your source code, read by the compiler                        |
| Interfaces                      | String or symbol tokens with `@Inject()`       | Injected by type                                              |
| Missing provider                | Found at boot, or on first use                 | [`ZNIGHT001`](/reference/error-codes#znight001) at build time |
| Dependency cycle                | Found at boot                                  | [`ZNIGHT002`](/reference/error-codes#znight002) at build time |
| Singleton using a request value | Silent bug or runtime error                    | [`ZNIGHT003`](/reference/error-codes#znight003) at build time |
| Organisation                    | Modules with `imports`, `exports`, `providers` | One flat container                                            |
| Startup work                    | Reflect, resolve and sort the graph            | Call generated factories in a known order                     |
| Debugging the wiring            | Step through the framework                     | Read `container.generated.ts`                                 |
| Bundle                          | Decorator calls and metadata                   | Decorators stripped; unused providers can be pruned           |

## When to use Znight

Znight suits HTTP APIs, message consumers, scheduled jobs, workers and serverless functions where
cold starts matter. It also suits teams that like the structure of NestJS but not its modules and its
reflection.

Know the trade-offs before you start:

- **There is a build step.** The compiler is part of your toolchain, through Vite, the CLI or the Bun
  preload. [The compiler](./compiler) explains what it does.
- **There is no ORM.** You bring your database client and Znight wires it ([Data access](./data-access)).
- **It is a backend framework.** It renders no views and has no frontend part.

## Principles

1. **Compile-time DI.** What can be resolved at build time is resolved at build time.
2. **Decorators are markers.** They do nothing at runtime. The compiler reads them from the source,
   and the Vite plugin removes them from the bundle.
3. **Flat DI.** One container, no modules. Adding a provider is adding a file.
4. **Composable.** One feature, one package.
5. **Runtime agnostic.** The same code runs on Node.js 24+ and Bun 1.3+, as ES modules.
6. **Fast.** The compiler is built on [oxc](https://oxc.rs) and caches each file. The runtime creates
   independent async singletons concurrently.
7. **Fail loudly, early, precisely.** Build errors carry a `ZNIGHTxxx` code, a location and a hint.
   Runtime errors carry a code, the dependency path and the original `cause`.

## Project status

::: warning Before 1.0
Every `@znight/*` package is published on npm under one version, and tested on Node.js 24 and 26
and on Bun. Until 1.0, a minor version may still change an API. The [roadmap](/roadmap) lists what each
release brought and what comes next. Feedback and contributions are welcome on
[GitHub](https://github.com/znight-org/znight).
:::

## Next steps

- [Getting started](./getting-started): create your first application.
- [Automatic wiring](./automatic-wiring): why there are no modules, and what replaces them.
- [Dependency injection](./dependency-injection): interfaces, qualifiers, factories.
- [Migrating from NestJS](./migrating-from-nestjs): each decorator and its equivalent.
- [Examples](/examples): complete applications to read and run.
