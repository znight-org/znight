---
description: Typed configuration with @znight/config - declare config classes, map them to environment variables, validate every value at boot, layer .env files, JSON/YAML and secret stores, use config in plugin options, Bun's .env loading and tests.
---

# Configuration

With `@znight/config`, configuration is a **class**. Each property is a typed setting:

```ts
import { Config, Secret } from '@znight/config'

@Config('database')
export class DatabaseConfig {
  host = 'localhost' // DATABASE_HOST, 'localhost' by default
  port = 5432 // DATABASE_PORT, converted to a number

  @Secret('DB_PASSWORD')
  password!: string // DB_PASSWORD, required
}
```

Values come from the environment, `.env` files, JSON or YAML files, or a secret store. They are
validated when the application boots: a missing password stops the deployment instead of failing a
request later.

This page shows how to configure an application. The [package reference](/packages/config) lists every
decorator, type and loader option.

## Set up {#setup}

```sh
npm install @znight/config
```

```ts
import { ConfigPlugin } from '@znight/config'
import { HttpPlugin } from '@znight/http'
import { createApplication } from './.znight/container.generated.js'

const app = await createApplication({
  plugins: [ConfigPlugin.configure(), HttpPlugin.configure({ port: 3000 })],
})
```

Without options, `ConfigPlugin` loads the `.env` files, then the real environment, which wins. It then
validates every config class, before any provider is created. Its place in the list does not matter.

## Declare a config class {#config-classes}

```ts
import { Config, Default, Env, Secret } from '@znight/config'

@Config('database')
export class DatabaseConfig {
  @Env('DB_HOST')
  @Default('localhost')
  host!: string

  @Env('DB_PORT')
  port = 5432 // a literal initializer works like @Default

  @Secret('DB_PASSWORD')
  password!: string

  @Env('DB_SSL')
  ssl = false

  @Env('DB_POOL_SIZE')
  poolSize?: number // optional: undefined when not set
}
```

A config class is a provider, so inject it where you need the values:

```ts
@Factory()
export class DatabaseFactory {
  @Provides({ dispose: 'end' })
  async createPool(config: DatabaseConfig): Promise<Pool> {
    return new Pool({ host: config.host, port: config.port, password: config.password, ssl: config.ssl })
  }
}
```

Write one class per concern: `ServerConfig`, `DatabaseConfig`, `MailConfig`. Each provider then depends
only on what it reads, and a test builds only what it needs.

## How names map to variables {#names}

You rarely need `@Env`. By default, the variable is `<PREFIX>_<PROPERTY>` in `CONSTANT_CASE`:

| Declaration                                     | Variable                   | Key path in files and secrets |
| ----------------------------------------------- | -------------------------- | ----------------------------- |
| `maxConnections` in `@Config('database')`       | `DATABASE_MAX_CONNECTIONS` | `database.maxConnections`     |
| `maxConnections` in `@Config()`                 | `MAX_CONNECTIONS`          | `maxConnections`              |
| `@Env('DB_PORT') port` in `@Config('database')` | `DB_PORT`                  | `database.port`               |
| `@Key('db.host') host` in `@Config('database')` | `DATABASE_HOST`            | `db.host`                     |

Names must be literals or constants, because the compiler reads them.

## Types {#types}

A value is converted to the **declared type** of its property:

| Type                       | Accepted in the environment                     |
| -------------------------- | ----------------------------------------------- |
| `string`                   | Anything                                        |
| `number`                   | A decimal number; `12px` is refused             |
| `boolean`                  | `true`/`false`, `1`/`0`, `yes`/`no`, `on`/`off` |
| `string[]`, `number[]`     | Values separated by commas                      |
| `URL`                      | A valid URL                                     |
| `'debug' \| 'info'`, enums | One of the values                               |
| An object                  | JSON                                            |

Any other type, such as `boolean[]` or a function, is a build error
([`ZNIGHT012`](/reference/error-codes#znight012)). The [types table](/packages/config#types) of the
reference has every detail.

The value of a property is the first one found among: its variable, its key path, `@Default`, its
initializer. An invalid value is an error. It never falls back to the default.

## Required values and boot validation {#validation}

A property is **required** unless it has a default, an initializer, or an optional type (`?`,
`| undefined`).

All config classes are validated at once. When something is wrong, the boot fails with
[`ZNIGHT006`](/reference/error-codes#znight006) and lists **every** problem, with the origin of each value:

```txt
ZnightError: ZNIGHT006: Invalid configuration: 2 problems
  - DatabaseConfig.password: missing required value; set DB_PASSWORD (or key "database.password")
  - DatabaseConfig.port: expected a number but got "54 32" (DB_PORT from .env.local)
```

The process stops before it accepts traffic, so a rolling deployment keeps the previous version running
([Deployment](./deployment#configuration-and-secrets)).

## Sources and layering {#sources}

A **loader** reads values from one source. Loaders run in order, and the last one wins. The default is
`[dotenv(), env()]`. List your own to read more sources:

```ts
import { ConfigPlugin, dotenv, env, json, vault, yaml } from '@znight/config'

ConfigPlugin.configure({
  loaders: [
    yaml('config/app.yaml'), // defaults committed with the code
    json('config/local.json', { optional: true }),
    dotenv(), // .env, .env.local, .env.<NODE_ENV>, .env.<NODE_ENV>.local
    env(), // the real environment
    vault({ path: 'secret/myapp' }), // secrets last: they win
  ],
})
```

- Values are read **once**, at boot. A rotated secret is picked up by the next restart.
- `dotenv()` leaves `process.env` untouched, and skips `.env.local` in tests.
- A loader can use what the previous ones loaded: a `.env` file can hold the `VAULT_ADDR` or the
  `AWS_REGION` of the secret store that follows it.

The [loaders reference](/packages/config#sources) has the options and the errors of each loader.

## Secrets {#secrets}

Mark a sensitive property with `@Secret` instead of `@Env`. Its value is masked in validation messages,
in logs and in `JSON.stringify(config)`. A value that comes from a secret store is masked too, even
without `@Secret`.

Choose the loader of your platform:

| Platform                       | Loader                                                                                 |
| ------------------------------ | -------------------------------------------------------------------------------------- |
| Containers, Kubernetes secrets | `env()`, or `dotenv({ path })` on a mounted file                                       |
| HashiCorp Vault                | [`vault()`](/packages/config#vault)                                                    |
| AWS                            | [`awsSecretsManager()`](/packages/config#aws-secrets-manager)                          |
| Google Cloud                   | [`gcpSecretManager()`](/packages/config#gcp-secret-manager)                            |
| Azure                          | [`azureKeyVault()`](/packages/config#azure-key-vault)                                  |
| Oracle Cloud                   | [`ociVault()`](/packages/config#oci-vault)                                             |
| Anything else                  | a [custom loader](/packages/config#custom-loaders): an object with `name` and `load()` |

All secret stores follow the [same rules](/packages/config#secret-stores) for keys, missing secrets,
timeouts and errors. The [Security guide](./security#secrets) covers rotation and logs.

## Config in plugin options {#plugin-options}

To read the configuration in the options of a plugin, pass a function. It runs once the configuration is
loaded and validated, whatever the order of the plugins:

```ts
import { ConfigPlugin } from '@znight/config'
import { HttpPlugin } from '@znight/http'
import { ObservabilityPlugin } from '@znight/observability'

const plugins = [
  ObservabilityPlugin.configure(container => ({ logging: { level: container.get(ServerConfig).logLevel } })),
  ConfigPlugin.configure(),
  HttpPlugin.configure(container => ({ port: container.get(ServerConfig).port })),
]
```

In NestJS, this takes `ConfigModule.forRoot()` and a `forRootAsync({ useFactory, inject })` per module.
The [`rest-api` example](/examples#rest-api) reads its whole server configuration this way.

## Bun's automatic `.env` loading {#bun-env-loading}

Bun loads the `.env` files into `process.env` by itself, **before** your code runs. Its rules differ from
those of `dotenv()`, so the same files can give different values on Node.js and on Bun.

Turn it off, and let `dotenv()` load the files the same way on both runtimes:

::: code-group

```toml [bunfig.toml]
env = false
```

:::

Or run `bun --no-env-file dist/main.js`. When you forget, `env()` prints a `ZnightWarning` that names the
variables Bun loaded.

::: details What differs, and how to keep Bun's loading

- **Mode.** Bun uses `production` or `test` when `NODE_ENV` is exactly that, and `development` otherwise.
- **Order.** `.env.local` wins over `.env.<mode>`.
- **References.** `${VAR}` is expanded.
- **Priority.** `env()` sees the values as the real environment. They win over `dotenv()`, and errors
  report them as coming from `process.env`.

To use Bun's loading on purpose, pass `process.env` explicitly: `env({ env: process.env })` skips the
warning.
:::

## Testing {#testing}

**In a unit test**, [`TestBed`](./testing#testbed-unit-tests-with-auto-mocks) builds config classes from
their defaults and from the values you pass: `config: { database: { host: 'db' } }`.

**In an application test**, pass fixed values with `inline()`. The test then never depends on the `.env`
files of the machine:

```ts
import { ConfigPlugin, inline } from '@znight/config'

ConfigPlugin.configure({ loaders: [inline({ API_KEY: 'test-key', DB_PASSWORD: 'secret' })] })
```

The [production wiring](./testing#production-wiring) pattern shows how to pass them through the same
`plugins()` function as `main.ts`.

::: warning Overriding a config class
`overrides: [[DatabaseConfig, { host: 'localhost', port: 5432 }]]` replaces the instance, but
`ConfigPlugin` validates every class **before** overrides apply. Prefer `inline()`, or turn the validation
off with `ConfigPlugin.configure({ validate: false })`.
:::
