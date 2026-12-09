/** Authenticated DSH channel for managing agy on the host serving the settings page. */
export const ANTIGRAVITY_CLI_CHANNEL = '/antigravity-cli'

const failure = (code, message) => ({ ok: false, error: { code, message, details: {} } })

/** Only the CLI manager's public status and version projections cross this channel. */
export function createAntigravityCliRpc(cli) {
  return async (method, payload) => {
    try {
      switch (method) {
        case 'status': return { ok: true, value: await cli.status() }
        case 'latest': return { ok: true, value: await cli.latest({ force: payload?.force === true }) }
        case 'install':
        case 'update':
          // Both actions continue on the host while the settings page polls status.
          void cli[method]()
          return { ok: true, value: await cli.status() }
        default: return failure('antigravity-cli/unknown-method', 'Unknown Antigravity CLI method')
      }
    } catch {
      return failure('antigravity-cli/request-failed', 'Antigravity CLI management request failed')
    }
  }
}
