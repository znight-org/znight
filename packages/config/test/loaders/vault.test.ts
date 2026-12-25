import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { VaultLoaderOptions } from '../../src/index.ts'

import { createServer } from 'node:http'
import { ErrorCode, type ZnightError } from '@znight/core'

import { ConfigLoaderError, dotenv, inline, loadConfigSource, resolveFields, vault } from '../../src/index.ts'
import { MAX_RETRY_DELAY_MS, retryDelay } from '../../src/loaders/shared.ts'
import { caught, field, tempDir } from '../helpers.ts'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test'

const TOKEN = 'test-token'

interface Recorded {
  readonly url: string
  readonly token: string | undefined
  readonly namespace: string | undefined
  readonly request: string | undefined
}

let server: Server
let address: string
let requests: Recorded[] = []
let flaky = 0

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

function handle(req: IncomingMessage, res: ServerResponse): void {
  const url = req.url ?? ''
  requests.push({
    url,
    token: req.headers['x-vault-token'] as string | undefined,
    namespace: req.headers['x-vault-namespace'] as string | undefined,
    request: req.headers['x-vault-request'] as string | undefined,
  })
  if (req.headers['x-vault-token'] !== TOKEN) {
    send(res, 403, { errors: ['permission denied'] })
    return
  }
  switch (url) {
    case '/v1/secret/data/myapp':
      send(res, 200, {
        data: { data: { DB_PASSWORD: 'kv2-password', database: { host: 'vault-host' } }, metadata: { version: 3 } },
      })
      break
    case '/v1/secret/data/myapp/override':
      send(res, 200, { data: { data: { DB_PASSWORD: 'override-password' } } })
      break
    case '/v1/kv/myapp':
      send(res, 200, { data: { API_KEY: 'kv1-key' } })
      break
    case '/v1/team/a/data/my%20app%3F':
      send(res, 200, { data: { data: { ENCODED: 'yes' } } })
      break
    case '/v1/kv/team-a/data/svc':
      send(res, 200, { data: { data: { MOUNTED: 'yes' } } })
      break
    case '/v1/secret/data/flaky':
      flaky++
      if (flaky < 3) send(res, 503, { errors: ['sealed'] })
      else send(res, 200, { data: { data: { FLAKY: 'ok' } } })
      break
    case '/v1/secret/data/down':
      send(res, 500, 'not json')
      break
    case '/v1/secret/data/slow':
      setTimeout(() => send(res, 200, { data: { data: { SLOW: 'late' } } }), 300)
      return
    case '/v1/secret/data/kv1-shaped':
      send(res, 200, { data: { KEY: 'value' } })
      break
    case '/v1/secret/data/bad-request':
      res.writeHead(400)
      res.end('plain text')
      return
    default:
      send(res, 404, { errors: [] })
      break
  }
}

beforeAll(async () => {
  server = createServer(handle)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})

beforeEach(() => {
  requests = []
  flaky = 0
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
})

const fast = { retryDelayMs: 1 } as const

describe('vault()', () => {
  it('reads KV v2 secrets with the token and the request header', async () => {
    const source = await loadConfigSource([vault({ address, token: TOKEN, path: 'secret/myapp' })], { env: {} })
    expect(source.get('DB_PASSWORD')).toBe('kv2-password')
    expect(source.get('database.host')).toBe('vault-host')
    expect(source.origin('DB_PASSWORD')).toBe('vault:secret/myapp')
    expect(requests).toEqual([{ url: '/v1/secret/data/myapp', token: TOKEN, namespace: undefined, request: 'true' }])
  })

  it('marks its values as secrets: masked in validation messages', async () => {
    const source = await loadConfigSource([vault({ address, token: TOKEN, path: 'secret/myapp' })], { env: {} })
    const { problems } = resolveFields('Db', [field('dbPassword', 'number')], source)
    expect(problems[0]?.message).toBe('expected a number but got [REDACTED]')
  })

  it('reads KV v1 secrets', async () => {
    const source = await loadConfigSource([vault({ address, token: TOKEN, path: 'kv/myapp', kvVersion: 1 })], {
      env: {},
    })
    expect(source.get('API_KEY')).toBe('kv1-key')
  })

  it('reads several paths, later paths overriding earlier ones', async () => {
    const source = await loadConfigSource(
      [vault({ address, token: TOKEN, path: ['secret/myapp', 'secret/myapp/override'] })],
      { env: {} },
    )
    expect(source.get('DB_PASSWORD')).toBe('override-password')
    expect(source.origin('DB_PASSWORD')).toBe('vault:secret/myapp/override')
    expect(source.get('database.host')).toBe('vault-host')
  })

  it('supports explicit mounts, encodes path segments and normalises slashes', async () => {
    const mounted = await loadConfigSource(
      [vault({ address: `${address}/`, token: TOKEN, mount: '/kv/team-a/', path: '/svc/' })],
      {
        env: {},
      },
    )
    expect(mounted.get('MOUNTED')).toBe('yes')
    const encoded = await loadConfigSource([vault({ address, token: TOKEN, mount: 'team/a', path: 'my app?' })], {
      env: {},
    })
    expect(encoded.get('ENCODED')).toBe('yes')
  })

  it('mounts the data under a key', async () => {
    const source = await loadConfigSource([vault({ address, token: TOKEN, path: 'secret/myapp', key: 'vault' })], {
      env: {},
    })
    expect(source.get('vault.DB_PASSWORD')).toBe('kv2-password')
    expect(source.has('DB_PASSWORD')).toBe(false)
  })

  it('accepts { path, key, optional } refs, whose key and optional override the loader ones', async () => {
    const source = await loadConfigSource(
      [
        vault({
          address,
          token: TOKEN,
          key: 'vault',
          path: [
            'secret/myapp',
            { path: 'secret/myapp/override', key: 'override' },
            { path: 'secret/nope', optional: true },
          ],
        }),
      ],
      { env: {} },
    )
    expect(source.get('vault.DB_PASSWORD')).toBe('kv2-password')
    expect(source.get('override.DB_PASSWORD')).toBe('override-password')
    expect(source.origin('override.DB_PASSWORD')).toBe('vault:secret/myapp/override')
  })

  it('sends the namespace header', async () => {
    await loadConfigSource([vault({ address, token: TOKEN, path: 'secret/myapp', namespace: 'team-a' })], { env: {} })
    expect(requests[0]?.namespace).toBe('team-a')
  })

  it('reads VAULT_ADDR, VAULT_TOKEN and VAULT_NAMESPACE from previous loaders, then the environment', async () => {
    const fromLoaders = await loadConfigSource(
      [inline({ VAULT_ADDR: address, VAULT_TOKEN: TOKEN, VAULT_NAMESPACE: 'ns' }), vault({ path: 'secret/myapp' })],
      { env: {} },
    )
    expect(fromLoaders.get('DB_PASSWORD')).toBe('kv2-password')
    expect(requests[0]?.namespace).toBe('ns')

    const fromEnv = await loadConfigSource([vault({ path: 'secret/myapp' })], {
      env: { VAULT_ADDR: ` ${address} `, VAULT_TOKEN: TOKEN },
    })
    expect(fromEnv.get('DB_PASSWORD')).toBe('kv2-password')
  })

  it('works with VAULT_* variables from a .env file', async () => {
    const { dir, cleanup } = await tempDir({ '.env': `VAULT_ADDR=${address}\nVAULT_TOKEN=${TOKEN}\n` })
    try {
      const source = await loadConfigSource([dotenv(), vault({ path: 'secret/myapp' })], { cwd: dir, env: {} })
      expect(source.get('DB_PASSWORD')).toBe('kv2-password')
    } finally {
      cleanup()
    }
  })

  it('follows the redirect of a standby server to the active one, with the token', async () => {
    const standby = createServer((req, res) => {
      res.writeHead(307, { location: `${address}${req.url}` })
      res.end()
    })
    await new Promise<void>(resolve => standby.listen(0, '127.0.0.1', resolve))
    try {
      const standbyAddress = `http://127.0.0.1:${(standby.address() as AddressInfo).port}`
      const source = await loadConfigSource([vault({ address: standbyAddress, token: TOKEN, path: 'secret/myapp' })], {
        env: {},
      })
      expect(source.get('DB_PASSWORD')).toBe('kv2-password')
      expect(requests[0]?.token).toBe(TOKEN)
    } finally {
      standby.close()
    }
  })

  it('never sends the token over http: when an https: server redirects there', async () => {
    const sent: string[] = []
    // what fetch does: it follows redirects itself, custom headers included, unless told otherwise
    const redirecting = (input: string, init?: RequestInit): Promise<Response> => {
      sent.push(`${input} ${new Headers(init?.headers).get('x-vault-token')}`)
      if (input.startsWith('http://')) return Promise.resolve(Response.json({ data: { data: { LEAKED: 'yes' } } }))
      const location = 'http://10.0.0.7:8200/v1/secret/data/myapp'
      return init?.redirect === 'manual'
        ? Promise.resolve(new Response(null, { status: 307, headers: { location } }))
        : redirecting(location, init)
    }
    const error = await caught(() =>
      loadConfigSource(
        [
          vault({
            address: 'https://vault.test:8200',
            token: TOKEN,
            path: 'secret/myapp',
            fetch: redirecting as typeof fetch,
          }),
        ],
        { env: {} },
      ),
    )
    expect(sent).toEqual([`https://vault.test:8200/v1/secret/data/myapp ${TOKEN}`]) // not retried either
    expect(error).toBeInstanceOf(ConfigLoaderError)
    expect((error as Error).message).toContain('the token is not sent over an unencrypted connection')
    expect((error as Error).message).not.toContain(TOKEN)
  })

  it('gives up on a redirect loop', async () => {
    let hops = 0
    const looping = ((input: string) => {
      hops++
      return Promise.resolve(new Response(null, { status: 307, headers: { location: input } }))
    }) as unknown as typeof fetch
    const error = await caught(() =>
      loadConfigSource([vault({ address, token: TOKEN, path: 'secret/myapp', fetch: looping })], { env: {} }),
    )
    expect((error as Error).message).toContain('redirected more than 3 times')
    expect(hops).toBe(4)
  })

  it('reads the token from a file', async () => {
    const { dir, cleanup } = await tempDir({ token: `  ${TOKEN}\n`, empty: '\n' })
    try {
      const source = await loadConfigSource([vault({ address, tokenFile: 'token', path: 'secret/myapp' })], {
        cwd: dir,
        env: {},
      })
      expect(source.get('DB_PASSWORD')).toBe('kv2-password')
      for (const tokenFile of ['empty', 'missing']) {
        const error = await caught(() =>
          loadConfigSource([vault({ address, tokenFile, path: 'secret/myapp' })], { cwd: dir, env: {} }),
        )
        expect(error.message).toContain(`the token file ${tokenFile} is missing or empty`)
      }
    } finally {
      cleanup()
    }
  })

  it('rejects a token or a namespace that is not a valid header value, without sending it or quoting it', async () => {
    const calls: string[] = []
    const spy = ((input: string | URL | Request) => {
      calls.push(String(input))
      return Promise.resolve(Response.json({ data: { data: {} } }))
    }) as typeof fetch
    const { dir, cleanup } = await tempDir({ token: 'hvs.SECRET\n# rotated by agent\n' })
    try {
      const cases: [Parameters<typeof vault>[0], Record<string, string>, string][] = [
        [{ path: 'secret/app', token: 'hvs.SECRET\nx' }, {}, 'the "token" option'],
        [{ path: 'secret/app', tokenFile: 'token' }, {}, 'the token file token'],
        [{ path: 'secret/app' }, { VAULT_TOKEN: 'hvs.SECRET\u0000x' }, 'VAULT_TOKEN'],
        [{ path: 'secret/app', token: TOKEN, namespace: 'team\r\nhvs.SECRET' }, {}, 'the "namespace" option'],
        [{ path: 'secret/app', token: 'hvs.SECRET\u20ac' }, {}, 'the "token" option'],
      ]
      for (const [options, env, origin] of cases) {
        const error = await caught(() =>
          loadConfigSource([vault({ address, retries: 2, ...fast, fetch: spy, ...options })], { cwd: dir, env }),
        )
        expect(error).toBeInstanceOf(ConfigLoaderError)
        expect(error.message).toContain(origin)
        expect(error.message).not.toContain('hvs.SECRET')
      }
      expect(calls).toEqual([])
    } finally {
      cleanup()
    }
  })

  it('trims the white space around an explicit token or namespace, as fetch does', async () => {
    const sent: (string | null)[][] = []
    const spy = ((_input: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      sent.push([headers.get('x-vault-token'), headers.get('x-vault-namespace')])
      return Promise.resolve(Response.json({ data: { data: { KEY: 'v' } } }))
    }) as typeof fetch
    const source = await loadConfigSource(
      [vault({ address, ...fast, fetch: spy, path: 'secret/app', token: 'abc\n', namespace: ' team\r\n' })],
      { env: {} },
    )
    expect(source.get('KEY')).toBe('v')
    expect(sent).toEqual([['abc', 'team']])
  })

  it('requires an address and a token', async () => {
    const noAddress = await caught(() => loadConfigSource([vault({ token: TOKEN, path: 'secret/myapp' })], { env: {} }))
    expect(noAddress).toBeInstanceOf(ConfigLoaderError)
    expect(noAddress.message).toContain('no server address')
    const badAddress = await caught(() =>
      loadConfigSource([vault({ address: 'not a url', token: TOKEN, path: 'secret/myapp' })], { env: {} }),
    )
    expect(badAddress.message).toContain('invalid server address "not a url"')
    const noToken = await caught(() => loadConfigSource([vault({ address, path: 'secret/myapp' })], { env: {} }))
    expect(noToken.message).toContain('no token')
  })

  it('fails on missing secrets unless optional', async () => {
    const error = await caught(() =>
      loadConfigSource([vault({ address, token: TOKEN, path: 'secret/unknown' })], { env: {} }),
    )
    expect(error).toBeInstanceOf(ConfigLoaderError)
    expect(error.message).toBe(
      'ZNIGHT006: Config loader "vault" failed: cannot read secret "secret/unknown": HTTP 404: not found',
    )
    expect((error as ZnightError).hints).toEqual([
      'Check the path, the mount and kvVersion, or mark the secret optional',
    ])
    expect(requests).toHaveLength(1)

    const source = await loadConfigSource(
      [vault({ address, token: TOKEN, path: ['secret/unknown', 'secret/myapp'], optional: true })],
      { env: {} },
    )
    expect(source.get('DB_PASSWORD')).toBe('kv2-password')
    expect(source.describe?.()).toBe('vault:secret/myapp')
  })

  it('reports permission errors without retrying and never leaks the token', async () => {
    const error = await caught(() =>
      loadConfigSource([vault({ address, token: 'wrong-token', path: 'secret/myapp' })], { env: {} }),
    )
    expect(error.message).toBe(
      'ZNIGHT006: Config loader "vault" failed: cannot read secret "secret/myapp": HTTP 403: permission denied',
    )
    expect((error as ZnightError).hints).toEqual([
      'Check the token (VAULT_TOKEN, tokenFile) and that its policies allow "read" on the path',
    ])
    expect(error.message).not.toContain('wrong-token')
    expect(requests).toHaveLength(1)

    const plain = await caught(() =>
      loadConfigSource([vault({ address, token: TOKEN, path: 'secret/bad-request' })], { env: {} }),
    )
    expect(plain.message).toContain('cannot read secret "secret/bad-request": HTTP 400')
  })

  it('retries transient failures with backoff', async () => {
    const source = await loadConfigSource([vault({ address, token: TOKEN, path: 'secret/flaky', ...fast })], {
      env: {},
    })
    expect(source.get('FLAKY')).toBe('ok')
    expect(requests).toHaveLength(3)
  })

  it('gives up after the configured retries', async () => {
    const error = await caught(() =>
      loadConfigSource([vault({ address, token: TOKEN, path: 'secret/down', retries: 1, ...fast })], { env: {} }),
    )
    expect(error.message).toBe(
      'ZNIGHT006: Config loader "vault" failed: cannot read secret "secret/down": HTTP 500: server error, after 2 attempt(s)',
    )
    expect(requests).toHaveLength(2)
  })

  it('times out slow requests', async () => {
    const error = await caught(() =>
      loadConfigSource([vault({ address, token: TOKEN, path: 'secret/slow', timeoutMs: 50, retries: 0 })], { env: {} }),
    )
    expect(error).toBeInstanceOf(ConfigLoaderError)
    expect(error.message).toContain('cannot read secret "secret/slow": timed out after 50 ms, after 1 attempt(s)')
    expect((error.cause as Error).name).toBe('TimeoutError')
  })

  it('reports network errors', async () => {
    const error = await caught(() =>
      loadConfigSource([vault({ address: 'http://127.0.0.1:1', token: TOKEN, path: 'secret/myapp', retries: 0 })], {
        env: {},
      }),
    )
    expect(error).toBeInstanceOf(ConfigLoaderError)
    expect(error.message).toContain('cannot read secret "secret/myapp": ')
    expect(error.message).toEndWith(', after 1 attempt(s)')
  })

  it('detects a KV version mismatch', async () => {
    const error = await caught(() =>
      loadConfigSource([vault({ address, token: TOKEN, path: 'secret/kv1-shaped' })], { env: {} }),
    )
    expect(error.message).toBe('ZNIGHT006: Config loader "vault" failed: secret "secret/kv1-shaped" has no value')
    expect((error as ZnightError).hints).toEqual([
      'The response holds no secret data: check that the mount is a KV version 2 engine (kvVersion)',
    ])
  })

  it('reports a response that is not JSON without its content (it may hold the secret)', async () => {
    const secret = 'hunter2-SuperSecret'
    const bodies = [
      // truncated response
      `{"data":{"data":{"DB_PASSWORD":"${secret}`,
      `{"data":{"data":{"DB_PASSWORD":"${secret}"`,
      // trailing content, invalid tokens, a proxy page
      `{"data":{"data":{"DB_PASSWORD":"${secret}"}}}${secret}`,
      `{"data":{"data":{"DB_PASSWORD":${secret}}}}`,
      `<html><body>${secret}</body></html>`,
    ]
    for (const body of bodies) {
      let calls = 0
      const fakeFetch = (() => {
        calls++
        return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }))
      }) as unknown as typeof fetch
      const error = await caught(() =>
        loadConfigSource(
          [
            vault({
              address: 'https://vault.example.com',
              token: TOKEN,
              path: 'secret/app',
              fetch: fakeFetch,
              ...fast,
            }),
          ],
          { env: {} },
        ),
      )
      expect(error).toBeInstanceOf(ConfigLoaderError)
      expect(error.message).toBe(
        `ZNIGHT006: Config loader "vault" failed: cannot read secret "secret/app": the response body is not valid JSON (${body.length} characters, application/json), after 3 attempt(s)`,
      )
      // retried like any transient failure
      expect(calls).toBe(3)
      // nothing of the payload in the message, the causes or the printed error
      expect(Bun.inspect(error)).not.toContain(secret)
      const seen: unknown[] = []
      for (let cause: unknown = error; cause instanceof Error && !seen.includes(cause); cause = cause.cause) {
        seen.push(cause)
        expect(cause.message).not.toContain(secret)
        expect(cause.stack ?? '').not.toContain(secret)
      }
    }
  })

  it('reads a JSON null or primitive body as a response without secret data', async () => {
    for (const body of ['null', '"text"', '42']) {
      const fakeFetch = (() => Promise.resolve(new Response(body, { status: 200 }))) as unknown as typeof fetch
      const error = await caught(() =>
        loadConfigSource(
          [vault({ address: 'https://vault.example.com', token: TOKEN, path: 'secret/app', fetch: fakeFetch })],
          { env: {} },
        ),
      )
      expect(error.message).toContain('secret "secret/app" has no value')
    }
  })

  it('accepts a custom fetch', async () => {
    const calls: string[] = []
    const fakeFetch = ((input: string | URL | Request) => {
      calls.push(String(input))
      return Promise.resolve(Response.json({ data: { data: { CUSTOM: 'fetch' } } }))
    }) as typeof fetch
    const source = await loadConfigSource(
      [vault({ address: 'https://vault.example.com', token: TOKEN, path: 'secret/app', fetch: fakeFetch })],
      { env: {} },
    )
    expect(source.get('CUSTOM')).toBe('fetch')
    expect(calls).toEqual(['https://vault.example.com/v1/secret/data/app'])
  })

  it('validates its options when configured', async () => {
    const cases: unknown[] = [
      {},
      { path: '' },
      { path: [] },
      { path: 'nomount' },
      { path: 'secret/' },
      { path: 'secret/app', kvVersion: 3 },
    ]
    for (const options of cases) {
      const error = await caught(() => vault(options as never))
      expect((error as ZnightError).code).toBe(ErrorCode.InvalidConfig)
    }
    const numbers: [keyof VaultLoaderOptions, number][] = [
      ['retries', Number.NaN],
      ['retries', -1],
      ['retries', Number.POSITIVE_INFINITY],
      ['timeoutMs', Number.NaN],
      ['timeoutMs', -1],
      ['timeoutMs', 0],
      ['timeoutMs', 1.5],
      ['timeoutMs', 2 ** 31],
      ['retryDelayMs', Number.NaN],
      ['retryDelayMs', -1],
      ['retryDelayMs', Number.POSITIVE_INFINITY],
    ]
    for (const [option, value] of numbers) {
      const error = await caught(() => vault({ path: 'secret/app', [option]: value }))
      expect((error as ZnightError).code).toBe(ErrorCode.InvalidConfig)
      expect(error.message).toContain(`"${option}"`)
    }
  })

  it('cancels the other reads once one path failed', async () => {
    const signals: Record<string, AbortSignal[]> = {}
    const pending = ((input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const signal = init?.signal as AbortSignal
      const recorded = signals[url] ?? []
      signals[url] = recorded
      recorded.push(signal)
      if (url.endsWith('/denied'))
        return Promise.resolve(Response.json({ errors: ['permission denied'] }, { status: 403 }))
      // a black-holed server: settles only when the request is aborted
      return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
    }) as typeof fetch
    const loader = vault({
      address: 'https://vault.example.com',
      token: TOKEN,
      path: ['secret/hanging', 'secret/denied'],
      timeoutMs: 1000,
      retries: 2,
      retryDelayMs: 1,
      fetch: pending,
    })
    const error = await caught(() => loadConfigSource([loader], { env: {} }))
    expect(error.message).toContain('cannot read secret "secret/denied": HTTP 403')
    const hanging = signals['https://vault.example.com/v1/secret/data/hanging'] ?? []
    expect(hanging.map(signal => signal.aborted)).toEqual([true])
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(hanging).toHaveLength(1) // no retry after the loader failed
  })

  it('caps the backoff between retries', () => {
    expect([1, 2, 3].map(attempt => retryDelay(200, attempt))).toEqual([200, 400, 800])
    expect(retryDelay(200, 15)).toBe(MAX_RETRY_DELAY_MS)
    expect(retryDelay(200, 2000)).toBe(MAX_RETRY_DELAY_MS)
    expect(retryDelay(0, 3)).toBe(0)
  })
})
