import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { unzipSync } from 'fflate'

const machines = new Map([
  ['arm64-v8a', ['ELF64', 'AArch64']],
  ['armeabi-v7a', ['ELF32', 'ARM']],
  ['x86', ['ELF32', 'Intel 80386']],
  ['x86_64', ['ELF64', 'Advanced Micro Devices X86-64']]
])

export function verifyAndroidLibraries(apk) {
  const platform = { win32: 'windows', darwin: 'darwin', linux: 'linux' }[process.platform]
  assert.ok(platform, 'Unsupported NDK build host')
  const readelf = join(
    process.env.ANDROID_HOME,
    'ndk',
    '27.1.12297006',
    'toolchains/llvm/prebuilt',
    `${platform}-x86_64`,
    'bin',
    process.platform === 'win32' ? 'llvm-readelf.exe' : 'llvm-readelf'
  )
  const seen = new Set()
  const entries = unzipSync(apk, {
    filter: ({ name }) => {
      if (!name.startsWith('lib/') || !name.endsWith('.so')) {
        return false
      }
      assert.match(name, /^lib\/[^/]+\/[^/]+\.so$/)
      assert.ok(!seen.has(name), name)
      seen.add(name)
      return true
    }
  })
  const libs = {}
  const results = {}
  for (const [path, input] of Object.entries(entries)) {
    const [, abi, file] = path.split('/')
    assert.ok(machines.has(abi), path)
    const [bits, machine] = machines.get(abi)
    const headers = execFileSync(readelf, ['-h', '-lW', '-'], {
      input,
      windowsHide: true,
      encoding: 'utf8'
    })
    assert.equal(headers.match(/^\s*Class:\s*(\S+)/m)?.[1], bits, path)
    assert.equal(headers.match(/^\s*Machine:\s*(.+)$/m)?.[1].trim(), machine, path)
    assert.match(headers, /^\s*Type:\s+DYN\b/m, path)
    const segments = headers.split(/\r?\n/).filter((line) => /^\s*LOAD\s/.test(line))
    assert.ok(segments.length, path)
    const page = bits === 'ELF64' ? 16384 : 4096
    const min = Math.min(
      ...segments.map((line) => {
        const fields = line.trim().split(/\s+/)
        const alignment = Number(fields.at(-1))
        assert.ok(
          Number.isSafeInteger(alignment) &&
            alignment >= page &&
            Number.isInteger(Math.log2(alignment)),
          path
        )
        assert.equal(Number(fields[1]) % alignment, Number(fields[2]) % alignment, path)
        return alignment
      })
    )
    ;(libs[abi] ??= []).push(file)
    const key = `${abi}:${min}`
    results[key] = (results[key] ?? 0) + 1
  }
  assert.deepEqual(Object.keys(libs).sort(), [...machines.keys()])
  console.log('ELF: ABI and minimum LOAD alignment in bytes', JSON.stringify(results))
  return libs
}
