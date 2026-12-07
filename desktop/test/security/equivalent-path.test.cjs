const test = require('node:test')
const assert = require('node:assert/strict')
const { equivalentPath, pathIdentity } = require('../../src/security/equivalent-path.cjs')

test('Windows native and extended spellings share an identity', () => {
  assert(equivalentPath('E:\\Work\\Project', '\\\\?\\E:\\work\\Project\\', 'win32'))
  assert(equivalentPath('\\\\server\\share\\Work', '\\\\?\\UNC\\SERVER\\share\\Work', 'win32'))
  assert.equal(pathIdentity('E:\\', 'win32'), pathIdentity('\\\\?\\E:\\', 'win32'))
  assert(!equivalentPath('E:\\Work', 'E:\\Work-other', 'win32'))
  assert(!equivalentPath('E:\\Work', 'F:\\Work', 'win32'))
})

test('POSIX comparison retains case sensitivity and actual directory changes', () => {
  assert(equivalentPath('/work/a/../b', '/work/b', 'linux'))
  assert(!equivalentPath('/work/B', '/work/b', 'linux'))
})
