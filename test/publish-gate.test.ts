import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '..')
const workflowDir = resolve(root, '.github', 'workflows')
const publishName = 'publish.yml'

const workflows = existsSync(workflowDir)
  ? readdirSync(workflowDir).filter((f) => /\.ya?ml$/.test(f))
  : []
const read = (f: string) => readFileSync(resolve(workflowDir, f), 'utf8')

// Returns the lines of the top-level `on:` block (or the inline value).
function onBlock(text: string): string[] {
  const lines = text.split('\n')
  const i = lines.findIndex((l) => /^on:/.test(l))
  if (i === -1) return []
  const out = [lines[i]!]
  for (let j = i + 1; j < lines.length; j++) {
    const l = lines[j]!
    if (l.trim() === '' || /^\s/.test(l)) out.push(l)
    else break
  }
  return out
}

describe('publish gate', () => {
  it('publish.yml exists and is triggered only by workflow_dispatch', () => {
    expect(workflows).toContain(publishName)
    const block = onBlock(read(publishName))
    expect(block.length).toBeGreaterThan(0)
    const triggers = block
      .filter((l) => /^ {2}[A-Za-z_]+:/.test(l))
      .map((l) => l.trim().split(':')[0])
    expect(triggers).toEqual(['workflow_dispatch'])
    expect(block[0]).toMatch(/^on:\s*(#.*)?$/)
    expect(block.join('\n')).not.toMatch(
      /\b(push|pull_request|pull_request_target|schedule|release|workflow_run|workflow_call|repository_dispatch)\b/,
    )
  })

  it('no other workflow can publish or touches publish secrets', () => {
    const forbidden = ['npm publish', 'mcp-publisher', 'NPM_TOKEN', 'MCP_REGISTRY', 'id-token']
    for (const f of workflows.filter((w) => w !== publishName)) {
      const text = read(f)
      for (const s of forbidden) expect(text, `${f}: ${s}`).not.toContain(s)
    }
  })

  it('package.json scripts cannot publish', () => {
    const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>
    }
    for (const [key, value] of Object.entries(pkg.scripts ?? {})) {
      expect(key, `script key ${key}`).not.toMatch(/publish|release/i)
      expect(value, `script ${key}`).not.toContain('npm publish')
      expect(value, `script ${key}`).not.toContain('mcp-publisher')
    }
  })

  it('publish.yml uses no npm token: no secrets reference and no NODE_AUTH_TOKEN', () => {
    const text = read(publishName)
    expect(text).not.toMatch(/\bsecrets\./)
    expect(text).not.toContain('NODE_AUTH_TOKEN')
  })

  it('publish.yml publishes with OIDC: id-token is write and Node is exactly 24.24.0', () => {
    const text = read(publishName)
    expect(text).toMatch(/^\s*id-token:\s*write\s*(#.*)?$/m)
    expect(text).toMatch(/^\s*node-version:\s*24\.24\.0\s*(#.*)?$/m)
  })

  it('no root .npmrc holds an auth token', () => {
    const f = resolve(root, '.npmrc')
    if (existsSync(f)) expect(readFileSync(f, 'utf8')).not.toContain('_authToken')
  })
})
