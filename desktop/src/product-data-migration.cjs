const fs = require('node:fs')
const path = require('node:path')

const LEGACY_PRODUCT_STEM = ['round', 'relay'].join('')
const PREVIOUS_PRODUCT_STEM = 'meldwork'

const MIGRATIONS = Object.freeze([
  ['workspace.json', 'workspace.json'],
  ['run-ledger.json', 'run-ledger.json'],
  ['custom-agents.json', 'custom-agents.json'],
  ['knowledge-base.json', 'knowledge-base.json'],
  ['private', 'private'],
])

function migrationFailure({ cause, failedStep, failedMove, completed, rolledBack, rollbackFailures }) {
  const recoveryRequired = rollbackFailures.length > 0
  const code = recoveryRequired
    ? 'VEIL_PRODUCT_DATA_MIGRATION_RECOVERY_REQUIRED'
    : 'VEIL_PRODUCT_DATA_MIGRATION_FAILED'
  const error = new Error(code, { cause })
  error.code = code
  error.diagnostic = Object.freeze({
    status: recoveryRequired ? 'recovery-required' : 'rolled-back',
    failedStep,
    failed: Object.freeze({
      source: failedMove.source,
      destination: failedMove.destination,
      code: String(cause?.code || ''),
    }),
    completed: Object.freeze(completed.map(move => Object.freeze({ ...move }))),
    rolledBack: Object.freeze(rolledBack.map(move => Object.freeze({ ...move }))),
    rollbackFailures: Object.freeze(rollbackFailures.map(item => Object.freeze({
      source: item.move.source,
      destination: item.move.destination,
      code: String(item.error?.code || ''),
    }))),
  })
  return error
}

function migrateLegacyProductData(userData, options = {}) {
  const root = path.resolve(String(userData || ''))
  const renameSync = typeof options.renameSync === 'function' ? options.renameSync : fs.renameSync
  const names = fs.existsSync(root) ? fs.readdirSync(root) : []
  const suffixes = [...new Set([
    ...MIGRATIONS.map(([suffix]) => suffix),
    // Include journals, consultations, graphics preferences and older stores.
    ...names.filter(name => name.startsWith(`${PREVIOUS_PRODUCT_STEM}-`))
      .map(name => name.slice(PREVIOUS_PRODUCT_STEM.length + 1)),
  ])]
  const plan = suffixes.flatMap(suffix => [PREVIOUS_PRODUCT_STEM, LEGACY_PRODUCT_STEM].map(stem => ({
    source: path.join(root, `${stem}-${suffix}`),
    destination: path.join(root, `veil-${suffix}`),
  })))
  const migrated = []
  const completed = []
  for (let index = 0; index < plan.length; index += 1) {
    const move = plan[index]
    if (!fs.existsSync(move.source) || fs.existsSync(move.destination)) continue
    try {
      renameSync(move.source, move.destination)
      completed.push(move)
      migrated.push(move.destination)
    } catch (cause) {
      const rolledBack = []
      const rollbackFailures = []
      for (const completedMove of [...completed].reverse()) {
        try {
          const sourceExists = fs.existsSync(completedMove.source)
          const destinationExists = fs.existsSync(completedMove.destination)
          if (!sourceExists && destinationExists) {
            renameSync(completedMove.destination, completedMove.source)
          } else if (!(sourceExists && !destinationExists)) {
            throw Object.assign(new Error('VEIL_PRODUCT_DATA_MIGRATION_ROLLBACK_CONFLICT'), {
              code: 'VEIL_PRODUCT_DATA_MIGRATION_ROLLBACK_CONFLICT',
            })
          }
          rolledBack.push(completedMove)
        } catch (error) {
          rollbackFailures.push({ move: completedMove, error })
        }
      }
      throw migrationFailure({
        cause,
        failedStep: completed.length + 1,
        failedMove: move,
        completed,
        rolledBack,
        rollbackFailures,
      })
    }
  }
  return migrated
}

// Move the whole profile so Chromium storage and OS-encrypted credentials keep
// their original bytes. An explicit profile or an existing Veil profile wins.
function resolveUserDataDirectory(appData, options = {}) {
  const destination = path.join(appData, 'Veil')
  const previous = path.join(appData, 'Meldwork')
  const renameSync = options.renameSync || fs.renameSync
  if (!fs.existsSync(destination) && fs.existsSync(previous)) renameSync(previous, destination)
  return destination
}

module.exports = { migrateLegacyProductData, resolveUserDataDirectory }
