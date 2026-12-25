import type { ConfigLayer } from '../source.ts'
import type { ConfigLoader, ConfigLoaderContext } from './types.ts'

import { ConfigLoaderError, errorMessage, invalidConfig } from '../errors.ts'
import { nestUnder } from '../source.ts'
import {
  isTimeout,
  normalizeSecrets,
  noValueError,
  readSecretLayers,
  requireOptions,
  secretLayer,
} from './secret-store.ts'
import {
  delay,
  isRecord,
  nonNegativeOption,
  readOptionalFile,
  resolveFile,
  retryDelay,
  setting,
  timeoutOption,
} from './shared.ts'

/** One secret read by {@link vault}. */
export interface VaultSecretRef {
  /** `<mount>/<path>`, or relative to the loader `mount` when it is set. */
  readonly path: string
  /** Key path under which the secret data is mounted. Default: the loader `key` (the root). */
  readonly key?: string
  /** Skip the secret when it does not exist (HTTP 404). Default: the loader `optional`. */
  readonly optional?: boolean
}

/** Options of {@link vault}. */
export interface VaultLoaderOptions {
  /**
   * Secrets to read, in precedence order (later paths override earlier ones). CLI style
   * `<mount>/<path>` (`secret/myapp` → `GET /v1/secret/data/myapp` with KV v2), or relative to
   * {@link mount} when it is set (mounts containing `/`).
   */
  readonly path: string | VaultSecretRef | readonly (string | VaultSecretRef)[]
  /** Vault server. Default: `VAULT_ADDR` (previous loaders, then the environment). */
  readonly address?: string
  /** Token. Default: the content of {@link tokenFile}, then `VAULT_TOKEN`. */
  readonly token?: string
  /** File containing the token (e.g. a Kubernetes/agent sink). Relative to the loader `cwd`. */
  readonly tokenFile?: string
  /** Secrets engine mount. Default: the first segment of each path. */
  readonly mount?: string
  /** KV secrets engine version. Default: `2`. */
  readonly kvVersion?: 1 | 2
  /** Enterprise namespace (`X-Vault-Namespace`). Default: `VAULT_NAMESPACE`. */
  readonly namespace?: string
  /** Key path under which the data of every secret is mounted (see `json()`). Default: the root. */
  readonly key?: string
  /** Skip secrets that do not exist (HTTP 404) instead of failing. Default: `false`. */
  readonly optional?: boolean
  /** Timeout of each HTTP request, in milliseconds. Default: `5000`. */
  readonly timeoutMs?: number
  /** Retries on network errors, timeouts, HTTP 429 and 5xx, and bodies that are not JSON. Default: `2`. */
  readonly retries?: number
  /** Base delay between retries (doubled each time, at most 30 s), in milliseconds. Default: `200`. */
  readonly retryDelayMs?: number
  /** `fetch` implementation (tests, proxies). Default: the global `fetch`. */
  readonly fetch?: typeof fetch
}

interface SecretLocation {
  /** `<mount>/<path>`, used in messages and origins. */
  readonly label: string
  /** API path, appended to the server address. */
  readonly apiPath: string
  /** Key path of the secret data, `undefined` for the root. */
  readonly key: string | undefined
  readonly optional: boolean
}

class RetryableError extends Error {}

function encodePath(path: string): string {
  return path
    .split('/')
    .filter(segment => segment !== '')
    .map(segment => encodeURIComponent(segment))
    .join('/')
}

function locate(options: VaultLoaderOptions, path: string): Pick<SecretLocation, 'label' | 'apiPath'> {
  const trimmed = path.replace(/^\/+|\/+$/g, '')
  let mount = options.mount?.replace(/^\/+|\/+$/g, '')
  let secret = trimmed
  if (mount === undefined || mount === '') {
    const slash = trimmed.indexOf('/')
    if (slash <= 0) {
      throw invalidConfig(`vault(): path "${path}" must be "<mount>/<secret path>" (or set the "mount" option)`)
    }
    mount = trimmed.slice(0, slash)
    secret = trimmed.slice(slash + 1)
  }
  const kv2 = (options.kvVersion ?? 2) === 2
  if (secret === '') throw invalidConfig(`vault(): path "${path}" has no secret path after the mount "${mount}"`)
  const apiPath = `/v1/${encodePath(mount)}/${kv2 ? 'data/' : ''}${encodePath(secret)}`
  return { label: `${mount}/${secret}`, apiPath }
}

/** The `errors` of a Vault error body, joined; `''` when there are none. */
async function vaultErrors(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { errors?: unknown }
    if (Array.isArray(body.errors) && body.errors.length > 0) return body.errors.map(String).join('; ')
  } catch {
    // not JSON: the status is enough
  }
  return ''
}

/** `HTTP <status>: <Vault errors>`, or `HTTP <status>: <fallback>` when the body names none. */
async function httpReason(response: Response, fallback: string): Promise<string> {
  const errors = await vaultErrors(response)
  return `HTTP ${response.status}: ${errors === '' ? fallback : errors}`
}

/** `cannot read secret "<label>": <reason>`: the common message of the secret-store loaders. */
function readFailure(
  label: string,
  reason: string,
  options: { readonly cause?: unknown; readonly hints?: readonly string[] } = {},
): ConfigLoaderError {
  return new ConfigLoaderError('vault', `cannot read secret "${label}": ${reason}`, options)
}

/** Redirects followed per read: a standby server answers with the address of the active one. */
const MAX_REDIRECTS = 3
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308])

/**
 * `GET url`, following the redirects of a Vault cluster itself, like the official client: `fetch`
 * would send the token header along to any address, in clear text when an `https:` server redirects
 * to `http:` (a standby whose `api_addr` is wrong). That downgrade is refused.
 */
async function request(
  fetchImpl: typeof fetch,
  target: string,
  init: { readonly headers: Record<string, string>; readonly signal: AbortSignal },
  label: string,
): Promise<Response> {
  let url = target
  for (let redirects = 0; ; redirects++) {
    const response = await fetchImpl(url, { ...init, redirect: 'manual' })
    const location = REDIRECT_STATUSES.has(response.status) ? response.headers.get('location') : null
    if (location === null) return response
    await response.body?.cancel()
    if (!URL.canParse(location, url)) {
      throw readFailure(label, `HTTP ${response.status}: redirected to an invalid address`)
    }
    const next = new URL(location, url)
    if (next.protocol !== 'https:' && (next.protocol !== 'http:' || url.startsWith('https:'))) {
      throw readFailure(
        label,
        `HTTP ${response.status}: redirected from ${new URL(url).origin} to ${next.protocol}//${next.host}, the token is not sent over an unencrypted connection`,
        { hints: ['Check api_addr on the Vault servers: a standby redirects to the api_addr of the active one'] },
      )
    }
    if (redirects === MAX_REDIRECTS) {
      throw readFailure(label, `HTTP ${response.status}: redirected more than ${MAX_REDIRECTS} times`)
    }
    url = next.href
  }
}

/**
 * The JSON body of a secret response. A body that does not parse (truncated, a proxy page...) is a
 * retryable failure reported without the parser message, which quotes the payload: the secret.
 */
async function secretBody(response: Response): Promise<unknown> {
  const text = await response.text()
  try {
    return JSON.parse(text) as unknown
  } catch {
    const type = response.headers.get('content-type')
    throw new RetryableError(
      `the response body is not valid JSON (${text.length} characters${type === null ? '' : `, ${type}`})`,
    )
  }
}

/** Whether `value` holds a line break, NUL or a character above U+00FF (not allowed in a header value). */
function isInvalidHeaderValue(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code === 0 || code === 10 || code === 13 || code > 0xff) return true
  }
  return false
}

/**
 * Normalises a header value as `fetch` does (leading and trailing HTTP white space removed: a token
 * read from a file keeps its final newline), then rejects what `fetch` would refuse. `fetch` quotes
 * the value in its error (Node.js), so the check runs first and names where the value came from,
 * never the value: it may be a secret.
 */
function headerValue(raw: string, what: string, origin: string): string {
  const value = raw.replace(HTTP_WHITESPACE_EDGES, '')
  if (isInvalidHeaderValue(value)) {
    throw new ConfigLoaderError(
      'vault',
      `the ${what} from ${origin} is not a valid HTTP header value (line break, NUL or a character above U+00FF)`,
      { hints: [`Check ${origin}: it must hold the ${what} alone, on one line`] },
    )
  }
  return value
}

/** Leading and trailing HTTP white space (tab, line feed, carriage return, space). */
const HTTP_WHITESPACE_EDGES = /^[\t\n\r ]+|[\t\n\r ]+$/g

async function resolveToken(context: ConfigLoaderContext, options: VaultLoaderOptions): Promise<string> {
  if (options.token !== undefined && options.token !== '') {
    return headerValue(options.token, 'token', 'the "token" option')
  }
  if (options.tokenFile !== undefined) {
    const text = await readOptionalFile('vault', resolveFile(context, options.tokenFile), options.tokenFile)
    const token = text?.trim()
    if (token === undefined || token === '') {
      throw new ConfigLoaderError('vault', `the token file ${options.tokenFile} is missing or empty`)
    }
    return headerValue(token, 'token', `the token file ${options.tokenFile}`)
  }
  const token = setting(context, undefined, 'VAULT_TOKEN')
  if (token === undefined) {
    throw new ConfigLoaderError('vault', 'no token: pass { token } or { tokenFile }, or set VAULT_TOKEN')
  }
  return headerValue(token, 'token', 'VAULT_TOKEN')
}

/**
 * Reads KV secrets from HashiCorp Vault (KV v1 or v2) over its HTTP API. Each path is a layer whose
 * values are the secret's key/value pairs (`{ DB_PASSWORD: '...' }` matches `@Secret('DB_PASSWORD')`,
 * nested values match key paths). Requests have a timeout and are retried on transient failures.
 *
 * ```ts
 * ConfigPlugin.configure({
 *   loaders: [dotenv(), env(), vault({ path: 'secret/myapp' })], // VAULT_ADDR / VAULT_TOKEN from the env
 * })
 * ```
 */
export function vault(options: VaultLoaderOptions): ConfigLoader {
  requireOptions('vault()', options)
  const secrets = normalizeSecrets<VaultSecretRef & Record<string, unknown>>('vault()', 'path', options.path, {
    optional: options.optional,
  })
  if (options.kvVersion !== undefined && options.kvVersion !== 1 && options.kvVersion !== 2) {
    throw invalidConfig('vault(): "kvVersion" must be 1 or 2')
  }
  const key = options.key === '' ? undefined : options.key
  const locations: SecretLocation[] = secrets.map(secret => ({
    ...locate(options, secret.id),
    key: secret.key ?? key,
    optional: secret.optional,
  }))
  const timeoutMs = timeoutOption('vault()', options.timeoutMs, 5000)
  const retries = Math.floor(nonNegativeOption('vault()', 'retries', options.retries, 2))
  const retryDelayMs = nonNegativeOption('vault()', 'retryDelayMs', options.retryDelayMs, 200)

  return {
    name: 'vault',
    async load(context) {
      const address = setting(context, options.address, 'VAULT_ADDR')?.replace(/\/+$/, '')
      if (address === undefined) {
        throw new ConfigLoaderError('vault', 'no server address: pass { address } or set VAULT_ADDR')
      }
      if (!URL.canParse(address)) {
        throw new ConfigLoaderError('vault', `invalid server address ${JSON.stringify(address)}`)
      }
      const token = await resolveToken(context, options)
      const headers: Record<string, string> = {
        'X-Vault-Token': token,
        'X-Vault-Request': 'true',
        Accept: 'application/json',
      }
      const namespace = setting(context, options.namespace, 'VAULT_NAMESPACE')
      if (namespace !== undefined) {
        const origin =
          options.namespace !== undefined && options.namespace !== '' ? 'the "namespace" option' : 'VAULT_NAMESPACE'
        headers['X-Vault-Namespace'] = headerValue(namespace, 'namespace', origin)
      }
      const fetchImpl = options.fetch ?? globalThis.fetch
      const kv2 = (options.kvVersion ?? 2) === 2

      const read = async (location: SecretLocation, cancel: AbortSignal): Promise<ConfigLayer | undefined> => {
        let lastError: unknown
        for (let attempt = 0; attempt <= retries; attempt++) {
          if (attempt > 0) await delay(retryDelay(retryDelayMs, attempt), cancel)
          // another path failed: the loader already rejected
          if (cancel.aborted) throw cancel.reason
          try {
            const response = await request(
              fetchImpl,
              `${address}${location.apiPath}`,
              { headers, signal: AbortSignal.any([cancel, AbortSignal.timeout(timeoutMs)]) },
              location.label,
            )
            if (response.status === 404) {
              await response.body?.cancel()
              if (location.optional) return undefined
              throw readFailure(location.label, 'HTTP 404: not found', {
                hints: ['Check the path, the mount and kvVersion, or mark the secret optional'],
              })
            }
            if (response.status === 429 || response.status >= 500) {
              throw new RetryableError(await httpReason(response, 'server error'))
            }
            if (!response.ok) {
              throw readFailure(location.label, await httpReason(response, 'request refused'), {
                hints:
                  response.status === 403
                    ? ['Check the token (VAULT_TOKEN, tokenFile) and that its policies allow "read" on the path']
                    : [],
              })
            }
            const body = (await secretBody(response)) as { data?: { data?: unknown } } | null
            const data = kv2 ? body?.data?.data : body?.data
            if (!isRecord(data)) {
              throw noValueError('vault', location.label, [
                `The response holds no secret data: check that the mount is a KV version ${kv2 ? 2 : 1} engine (kvVersion)`,
              ])
            }
            return secretLayer(`vault:${location.label}`, nestUnder(data, location.key))
          } catch (error) {
            if (error instanceof ConfigLoaderError) throw error
            lastError = error
          }
        }
        const reason = isTimeout(lastError) ? `timed out after ${timeoutMs} ms` : errorMessage(lastError)
        throw readFailure(location.label, `${reason}, after ${retries + 1} attempt(s)`, { cause: lastError })
      }

      return readSecretLayers(locations, read)
    },
  }
}
