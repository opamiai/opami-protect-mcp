import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const workflowDir = resolve(import.meta.dirname, '..', '.github', 'workflows')
const files = existsSync(workflowDir)
  ? readdirSync(workflowDir).filter((f) => /\.ya?ml$/.test(f))
  : []

const GUARD =
  "github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository"

// Splits the `jobs:` section into [jobId, lines] using 2-space job indentation.
function jobs(text: string): Array<[string, string[]]> {
  const lines = text.split('\n')
  const start = lines.findIndex((l) => /^jobs:/.test(l))
  if (start === -1) return []
  const out: Array<[string, string[]]> = []
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i]!
    if (/^\S/.test(l)) break
    const m = /^ {2}([\w-]+):\s*$/.exec(l)
    if (m) out.push([m[1]!, []])
    else out.at(-1)?.[1].push(l)
  }
  return out
}

const selfHosted = /^ {4}runs-on:.*(self-hosted|opami-ci|opami-root)/

describe('self-hosted jobs never run fork pull requests', () => {
  it('finds the workflow files', () => {
    expect(files.length).toBeGreaterThan(0)
  })

  for (const f of files) {
    const text = readFileSync(resolve(workflowDir, f), 'utf8')
    for (const [id, body] of jobs(text)) {
      if (!body.some((l) => selfHosted.test(l))) continue
      it(`${f} job ${id} carries the fork guard`, () => {
        const cond = body.find((l) => /^ {4}if:/.test(l))
        expect(cond, 'job needs a top-level if:').toBeDefined()
        expect(cond).toContain(GUARD)
      })
    }
  }

  it('ci.yml has at least one self-hosted job (detector sanity)', () => {
    const n = jobs(readFileSync(resolve(workflowDir, 'ci.yml'), 'utf8')).filter(
      ([, b]) => b.some((l) => selfHosted.test(l)),
    ).length
    expect(n).toBeGreaterThan(0)
  })
})
