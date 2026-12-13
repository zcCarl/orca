import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ShellPool } from './pool'
import { bashEnvironment, findBash } from './environment'
import { restrictedPreparer, scopedDirectory } from './permission'

it('isolates commands and retained output, then refuses queued work after close', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-shell-check-'))
  const bash = await findBash(process.env)
  if (!bash) {
    throw new Error('Bash is required for the command pool check')
  }
  const pool = new ShellPool(bash, await bashEnvironment(bash, process.env))
  try {
    const first = await pool.runMany(
      root,
      ['export ORCA_POOL_TEST=changed; cd ..; printf first', 'printf second'],
      5000,
      4
    )
    expect(first.map((r) => r.result.exitCode)).toEqual([0, 0])
    expect(first.map((r) => r.result.output)).toEqual(['fi', 'se'])
    expect(await readFile(first[0].result.outputFile!, 'utf8')).toBe('first')
    expect(await readFile(first[1].result.outputFile!, 'utf8')).toBe('second')
    const next = await pool.runMany(root, ['printf "${ORCA_POOL_TEST-unset}"'], 5000, 100)
    expect(next[0].result.output).toBe('unset')
    const closing = pool.close()
    const refused = await pool.runMany(root, ['printf must-not-run'], 5000, 100)
    await closing
    expect(refused[0].result.exitCode).toBeNull()
    expect(refused[0].result.output).toBe('')
    await expect(scopedDirectory(root, '..', 'write')).rejects.toThrow()
    await expect(restrictedPreparer(root, root, bash)('mkdir new-folder')).rejects.toThrow()
  } finally {
    await pool.close()
    await rm(root, { recursive: true, force: true })
  }
})
