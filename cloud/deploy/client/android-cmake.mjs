import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

const stage = realpathSync(process.argv[2])
const offset = relative(resolve(import.meta.dirname, '../../..'), stage)
assert.ok(isAbsolute(offset) || offset.startsWith(`..${sep}`), 'Use an isolated stage')
assert.equal(
  JSON.parse(readFileSync(join(stage, 'src/shared/private-cloud/deployment.json'), 'utf8')).kind,
  'selfHosted'
)
const cmake = join(stage, 'mobile/node_modules/react-native-libsodium/android/CMakeLists.txt')
assert.equal(realpathSync(cmake), cmake)
assert.equal(statSync(cmake).nlink, 1, 'Install with packageImportMethod=copy')
const source = readFileSync(cmake, 'utf8')
const normalize = 'file(TO_CMAKE_PATH "${NODE_MODULES_DIR}" NODE_MODULES_DIR)\n'
const original = source.replace(normalize, '')
assert.equal(
  createHash('sha256').update(original).digest('hex'),
  'ce42617e29160fac6583d6dfd33cfb4b52f086f9ff3e75c53e6bbc76bf12ad04',
  'Review libsodium CMake before adapting another version'
)
if (process.platform === 'win32' && original === source) {
  writeFileSync(cmake, source.replace('include_directories(', `${normalize}include_directories(`))
}
