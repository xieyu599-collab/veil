const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const { migrateLegacyProductData, resolveUserDataDirectory } = require('../src/product-data-migration.cjs')

const LEGACY_STEM = ['round', 'relay'].join('')
const MIGRATION_SUFFIXES = [
  'workspace.json', 'run-ledger.json', 'custom-agents.json',
  'knowledge-base.json', 'private',
]

function legacyPath(directory, suffix) {
  return path.join(directory, `${LEGACY_STEM}-${suffix}`)
}

function currentPath(directory, suffix) {
  return path.join(directory, `veil-${suffix}`)
}

function writeLegacyData(directory, suffix) {
  const target = legacyPath(directory, suffix)
  if (suffix === 'private') {
    fs.mkdirSync(target)
    fs.writeFileSync(path.join(target, 'outcomes.json'), '{}')
  } else {
    fs.writeFileSync(target, JSON.stringify({ suffix }))
  }
}

test('migrates legacy product data to Veil names without overwriting current data', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-data-migration-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const legacyWorkspace = path.join(directory, `${LEGACY_STEM}-workspace.json`)
  const legacyPrivate = path.join(directory, `${LEGACY_STEM}-private`)
  fs.writeFileSync(legacyWorkspace, '{"groups":[]}')
  fs.mkdirSync(legacyPrivate)
  fs.writeFileSync(path.join(legacyPrivate, 'outcomes.json'), '{}')
  const migrated = migrateLegacyProductData(directory)

  assert.deepEqual(migrated.sort(), [
    path.join(directory, 'veil-private'),
    path.join(directory, 'veil-workspace.json'),
  ].sort())
  assert.equal(fs.existsSync(legacyWorkspace), false)
  assert.equal(fs.readFileSync(path.join(directory, 'veil-workspace.json'), 'utf8'), '{"groups":[]}')
  assert.equal(fs.readFileSync(path.join(directory, 'veil-private', 'outcomes.json'), 'utf8'), '{}')
})

test('rolls back every completed rename when any migration position fails', async (t) => {
  for (let failurePosition = 1; failurePosition <= MIGRATION_SUFFIXES.length; failurePosition += 1) {
    await t.test(`rename ${failurePosition}`, () => {
      const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-data-rollback-'))
      t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
      for (const suffix of MIGRATION_SUFFIXES) writeLegacyData(directory, suffix)
      let forwardRenameCount = 0
      const renameSync = (source, destination) => {
        if (path.basename(source).startsWith(`${LEGACY_STEM}-`)) {
          forwardRenameCount += 1
          if (forwardRenameCount === failurePosition) {
            throw Object.assign(new Error(`TEST_RENAME_${failurePosition}`), { code: 'EIO' })
          }
        }
        fs.renameSync(source, destination)
      }

      assert.throws(
        () => migrateLegacyProductData(directory, { renameSync }),
        error => error.code === 'VEIL_PRODUCT_DATA_MIGRATION_FAILED'
          && error.diagnostic?.status === 'rolled-back'
          && error.diagnostic?.failedStep === failurePosition,
      )
      for (const suffix of MIGRATION_SUFFIXES) {
        assert.equal(fs.existsSync(legacyPath(directory, suffix)), true, suffix)
        assert.equal(fs.existsSync(currentPath(directory, suffix)), false, suffix)
      }

      assert.equal(migrateLegacyProductData(directory).length, MIGRATION_SUFFIXES.length)
      assert.deepEqual(migrateLegacyProductData(directory), [])
    })
  }
})

test('completes a mixed migration state without overwriting existing Veil targets', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-data-mixed-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  fs.writeFileSync(currentPath(directory, 'workspace.json'), '{"current":true}')
  fs.mkdirSync(currentPath(directory, 'private'))
  fs.writeFileSync(path.join(currentPath(directory, 'private'), 'current.json'), '{}')
  for (const suffix of MIGRATION_SUFFIXES.slice(1, -1)) writeLegacyData(directory, suffix)

  const migrated = migrateLegacyProductData(directory)

  assert.equal(migrated.length, 3)
  assert.equal(fs.readFileSync(currentPath(directory, 'workspace.json'), 'utf8'), '{"current":true}')
  assert.equal(fs.readFileSync(path.join(currentPath(directory, 'private'), 'current.json'), 'utf8'), '{}')
  assert.deepEqual(migrateLegacyProductData(directory), [])
})

test('migrates all previous product files and sidecars without touching credential bytes', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-previous-data-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const content = Buffer.from([1, 5, 0, 255, 120])
  for (const suffix of ['workspace.json', 'run-ledger.json', 'run-ledger.json.journal', 'consultations.json', 'graphics.json']) {
    fs.writeFileSync(path.join(directory, `meldwork-${suffix}`), content)
  }
  fs.mkdirSync(path.join(directory, 'meldwork-private'))
  fs.writeFileSync(path.join(directory, 'meldwork-private', 'encrypted.json'), content)
  fs.writeFileSync(path.join(directory, 'deepseek-account-credential.json'), content)
  fs.writeFileSync(path.join(directory, 'roundrelay-workspace.json'), 'older profile')
  assert.equal(migrateLegacyProductData(directory).length, 6)
  assert.deepEqual(fs.readFileSync(path.join(directory, 'veil-workspace.json')), content)
  assert.deepEqual(fs.readFileSync(path.join(directory, 'veil-run-ledger.json.journal')), content)
  assert.deepEqual(fs.readFileSync(path.join(directory, 'veil-private', 'encrypted.json')), content)
  assert.deepEqual(fs.readFileSync(path.join(directory, 'deepseek-account-credential.json')), content)
  assert.equal(fs.readFileSync(path.join(directory, 'roundrelay-workspace.json'), 'utf8'), 'older profile')
  assert.deepEqual(migrateLegacyProductData(directory), [])
})

test('adopts the previous profile directory and never overwrites an existing Veil profile', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-profile-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const previous = path.join(directory, 'Meldwork'), current = path.join(directory, 'Veil')
  fs.mkdirSync(previous)
  fs.writeFileSync(path.join(previous, 'Local State'), 'encrypted profile state')
  assert.equal(resolveUserDataDirectory(directory), current)
  assert.equal(fs.existsSync(previous), false)
  assert.equal(fs.readFileSync(path.join(current, 'Local State'), 'utf8'), 'encrypted profile state')
  fs.mkdirSync(previous)
  fs.writeFileSync(path.join(previous, 'keep.json'), '{}')
  assert.equal(resolveUserDataDirectory(directory), current)
  assert.equal(fs.existsSync(path.join(previous, 'keep.json')), true)
})

test('reports rollback failure and a second launch recovers the remaining mixed state', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-data-recovery-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  for (const suffix of MIGRATION_SUFFIXES) writeLegacyData(directory, suffix)
  let forwardRenameCount = 0
  const renameSync = (source, destination) => {
    if (path.basename(source).startsWith(`${LEGACY_STEM}-`)) {
      forwardRenameCount += 1
      if (forwardRenameCount === 3) throw Object.assign(new Error('TEST_FORWARD_FAILURE'), { code: 'EIO' })
    } else if (path.basename(source) === 'veil-run-ledger.json') {
      throw Object.assign(new Error('TEST_ROLLBACK_FAILURE'), { code: 'EBUSY' })
    }
    fs.renameSync(source, destination)
  }

  assert.throws(
    () => migrateLegacyProductData(directory, { renameSync }),
    error => error.code === 'VEIL_PRODUCT_DATA_MIGRATION_RECOVERY_REQUIRED'
      && error.diagnostic?.status === 'recovery-required'
      && error.diagnostic?.rollbackFailures?.length === 1,
  )
  assert.equal(fs.existsSync(currentPath(directory, 'run-ledger.json')), true)
  assert.equal(fs.existsSync(legacyPath(directory, 'run-ledger.json')), false)
  assert.equal(fs.existsSync(legacyPath(directory, 'workspace.json')), true)
  assert.equal(fs.existsSync(currentPath(directory, 'workspace.json')), false)

  assert.equal(migrateLegacyProductData(directory).length, 4)
  for (const suffix of MIGRATION_SUFFIXES) {
    assert.equal(fs.existsSync(currentPath(directory, suffix)), true, suffix)
    assert.equal(fs.existsSync(legacyPath(directory, suffix)), false, suffix)
  }
  assert.deepEqual(migrateLegacyProductData(directory), [])
})
