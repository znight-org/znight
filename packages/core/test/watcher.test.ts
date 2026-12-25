/**
 * The end of the process under `bun --watch` and `bun --hot`, in real Bun processes: both keep the
 * process alive once its event loop is empty, so a signal has to end it.
 */
import { fileURLToPath } from 'node:url'

import { sleep } from './helpers.ts'
import { describe, expect, it } from 'bun:test'

const APP = fileURLToPath(new URL('./fixtures/watched-app.ts', import.meta.url))
const TIMEOUT = 20_000

function spawn(flag: string, env: Record<string, string> = {}) {
  const child = Bun.spawn([process.execPath, flag, APP], {
    env: { ...process.env, ...env },
    stdout: 'pipe',
    stderr: 'ignore',
  })
  let output = ''
  const read = (async () => {
    const decoder = new TextDecoder()
    for await (const chunk of child.stdout) output += decoder.decode(chunk, { stream: true })
  })()
  return {
    child,
    async printed(text: string): Promise<void> {
      while (!output.includes(text)) {
        if (child.exitCode !== null) throw new Error(`exited with ${child.exitCode} before "${text}":\n${output}`)
        await sleep(10)
      }
    },
    /** The exit code, or `'alive'` after `ms`. */
    exit: (ms: number): Promise<number | 'alive'> =>
      Promise.race([child.exited, sleep(ms).then(() => 'alive' as const)]),
    async kill(): Promise<void> {
      child.kill('SIGKILL')
      await child.exited
      await read
    },
  }
}

describe('under a Bun watcher', () => {
  it.each([
    ['--watch', 'SIGINT'],
    ['--watch', 'SIGTERM'],
    ['--hot', 'SIGINT'],
  ] as const)(
    'bun %s: a single %s stops the application and ends the process',
    async (flag, signal) => {
      const app = spawn(flag)
      try {
        await app.printed('READY')
        app.child.kill(signal)
        expect(await app.exit(5_000)).toBe(0)
      } finally {
        await app.kill()
      }
    },
    TIMEOUT,
  )

  it(
    'keeps the exit code of a failed shutdown',
    async () => {
      const app = spawn('--watch', { FAIL_STOP: '1' })
      try {
        await app.printed('READY')
        app.child.kill('SIGINT')
        expect(await app.exit(5_000)).toBe(1)
      } finally {
        await app.kill()
      }
    },
    TIMEOUT,
  )

  it(
    'still waits for a file change when the application stops without a signal',
    async () => {
      const app = spawn('--watch', { EXPLICIT_STOP: '1' })
      try {
        await app.printed('STOPPED')
        expect(await app.exit(500)).toBe('alive')
      } finally {
        await app.kill()
      }
    },
    TIMEOUT,
  )
})
