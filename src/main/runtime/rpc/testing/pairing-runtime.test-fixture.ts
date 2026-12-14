import { onTestFinished } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'

export class PairingRuntime extends OrcaRuntimeService {
  constructor() {
    super()
    const db = new OrchestrationDb(':memory:')
    this.setOrchestrationDb(db)
    onTestFinished(() => db.close())
  }
}
