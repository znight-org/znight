import type { Database } from '../db/database.js'

import { Controller, Get, ServiceUnavailableException } from '@znight/http'

/**
 * GET /health: 200 when the database answers, 503 otherwise. Redis is not part of it: without the
 * cache the application is slower, and still works. Taking its instances out of the load balancer
 * would turn an outage of the cache into an outage of the service.
 */
@Controller('/health')
export class HealthController {
  constructor(private readonly db: Database) {}

  @Get()
  async check(): Promise<{ status: 'ok' }> {
    try {
      await this.db.query('SELECT 1')
    } catch (error) {
      throw new ServiceUnavailableException('Database unavailable', undefined, { cause: error })
    }
    return { status: 'ok' }
  }
}
