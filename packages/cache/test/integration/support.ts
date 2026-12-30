/** Helpers of the integration tests on real servers (testcontainers), enabled with ZNIGHT_INTEGRATION=1. */
import net from 'node:net'

export const integration: boolean = process.env['ZNIGHT_INTEGRATION'] === '1'

export function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/** Polls `predicate` until it holds. */
export async function eventually(predicate: () => boolean | Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + 30_000
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`)
    await sleep(20)
  }
}

/**
 * Starts a container, again when the first one of the run loses the Testcontainers race that creates the
 * Ryuk reaper before its image is pulled ("No such image: testcontainers/ryuk:...").
 */
export async function startContainer<T>(start: () => Promise<T>, attempts = 3): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await start()
    } catch (error) {
      const race = error instanceof Error && /No such image: testcontainers\/ryuk/.test(error.message)
      if (attempt >= attempts || !race) throw error
      await sleep(2_000 * attempt)
    }
  }
}

/** A TCP proxy in front of a server: the test cuts the network, stalls it, and restores it. */
export interface Network extends AsyncDisposable {
  readonly port: number
  /** `cut`: connections are closed, and refused. `stall`: open connections, on which nothing goes through. */
  mode: 'open' | 'cut' | 'stall'
}

export async function networkTo(host: string, port: number): Promise<Network> {
  const pairs = new Set<readonly [net.Socket, net.Socket]>()
  let mode: Network['mode'] = 'open'
  const server = net.createServer(client => {
    if (mode === 'cut') return void client.destroy()
    const upstream = net.connect(port, host)
    const pair = [client, upstream] as const
    pairs.add(pair)
    for (const [from, to] of [pair, [upstream, client] as const]) {
      from.on('data', chunk => {
        if (mode === 'open') to.write(chunk)
      })
      from.on('error', () => {})
      from.on('close', () => {
        to.destroy()
        pairs.delete(pair)
      })
    }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const closeAll = (): void => {
    for (const pair of pairs) for (const socket of pair) socket.destroy()
  }
  return {
    port: (server.address() as net.AddressInfo).port,
    get mode() {
      return mode
    },
    set mode(next) {
      mode = next
      if (next === 'cut') closeAll()
    },
    async [Symbol.asyncDispose]() {
      closeAll()
      await new Promise(resolve => server.close(resolve))
    },
  }
}
