// Run by ../watcher.test.ts under `bun --watch` / `bun --hot`.
import { Application, type Plugin, silentLogger } from '../../src/index.ts'
import { meta } from '../helpers.ts'

let timer: ReturnType<typeof setInterval> | undefined
/** Keeps the event loop busy while the application runs, like an HTTP server. */
const server: Plugin = {
  name: 'server',
  onStart() {
    timer = setInterval(() => undefined, 1_000)
  },
  onStop() {
    clearInterval(timer)
    console.log('STOPPED')
    if (process.env['FAIL_STOP'] === '1') throw new Error('cannot drain')
  },
}

const app = await Application.create({ metadata: meta({}), logger: silentLogger, plugins: [server] })
await app.start()
console.log('READY')
if (process.env['EXPLICIT_STOP'] === '1') await app.stop()
