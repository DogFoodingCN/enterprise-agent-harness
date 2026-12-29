import { EnterpriseAgentGateway } from './gateway.js'

const port = Number(process.env['PORT'] ?? '3080')
const host = process.env['HOST'] ?? '0.0.0.0'
const demoApiKey = process.env['DEMO_API_KEY'] ?? 'demo-tenant-key'

const gateway = new EnterpriseAgentGateway({
  apiKeys: {
    [demoApiKey]: { tenantId: 'tenant-demo', userId: 'user-demo' },
  },
})

const bound = await gateway.listen(port, host)
console.info(`[EnterpriseAgentGateway] listening on ${bound.url}`)

const shutdown = async () => {
  console.info('[EnterpriseAgentGateway] shutting down...')
  await gateway.close()
  process.exit(0)
}
process.on('SIGINT', () => void shutdown())
process.on('SIGTERM', () => void shutdown())
