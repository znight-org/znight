import type { Application, OnReady } from '@znight/core'
import type { HttpPlugin } from '@znight/http'
import type { Logger, ObservabilityPluginInstance } from '@znight/observability'
import type { StorageConfig } from './config/storage.config.js'

import { Injectable } from '@znight/core'

/** Announces the service once every plugin listens: the HTTP plugin knows its port, even with `PORT=0`. */
@Injectable()
export class AppLifecycle implements OnReady {
  constructor(
    private readonly app: Application,
    private readonly http: HttpPlugin,
    private readonly storage: StorageConfig,
    private readonly logger: Logger,
  ) {}

  onReady(): void {
    const observability = this.app.getPlugin<ObservabilityPluginInstance>('observability')
    this.logger.info('Product catalog ready', {
      url: this.http.address?.url,
      metricsUrl: observability?.metricsServer?.url,
      database: this.storage.databaseUrl === undefined ? 'PGlite, in memory' : 'PostgreSQL',
      cache: this.storage.redisUrl === undefined ? 'memory of the process' : 'Redis',
    })
  }
}
