import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import AjvModule from 'ajv'
import addFormatsModule from 'ajv-formats'
import { describe, expect, it } from 'vitest'

// ajv and ajv-formats are CJS: under NodeNext the default import is the module object.
type AjvCtor = typeof AjvModule.default
type FormatsFn = typeof addFormatsModule.default
const Ajv = ((AjvModule as unknown as { default?: AjvCtor }).default ?? AjvModule) as unknown as AjvCtor
const addFormats = ((addFormatsModule as unknown as { default?: FormatsFn }).default ??
  addFormatsModule) as unknown as FormatsFn

const root = resolve(import.meta.dirname, '..')
const schemaPath = resolve(root, 'test/fixtures/mcp-registry/server.schema.2025-12-11.json')
const SCHEMA_URL = 'https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json'
const SCHEMA_SHA256 = '3fba09590c99f61735d234822279f4223fab9e300c0a81e81c91ab62a4114de0'
const NAME = 'io.github.opamiai/opami-protect-mcp'

const schemaBytes = readFileSync(schemaPath)
const schema = JSON.parse(schemaBytes.toString('utf8')) as Record<string, unknown>
const server = JSON.parse(readFileSync(resolve(root, 'server.json'), 'utf8')) as Record<string, any>
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as Record<string, any>

describe('vendored registry schema', () => {
  it('is pinned by sha256 and its $id matches server.json $schema', () => {
    expect(createHash('sha256').update(schemaBytes).digest('hex')).toBe(SCHEMA_SHA256)
    expect(schema['$id']).toBe(server['$schema'])
  })
})

describe('server.json schema validation', () => {
  it('is valid against the official schema', () => {
    const ajv = new Ajv({ allErrors: true, strict: false })
    addFormats(ajv)
    const validate = ajv.compile(schema)
    const ok = validate(server)
    expect(ok, ajv.errorsText(validate.errors)).toBe(true)
  })
})

describe('registry rules', () => {
  it('uses the pinned schema URL', () => {
    expect(server['$schema']).toBe(SCHEMA_URL)
  })

  it('name equals mcpName and both are the chosen registry name', () => {
    expect(server['name']).toBe(NAME)
    expect(pkg['mcpName']).toBe(NAME)
    expect(server['name']).toBe(pkg['mcpName'])
  })

  it('has exactly one npm package and no remotes', () => {
    expect(server['remotes']).toBeUndefined()
    expect(server['packages']).toHaveLength(1)
    const p = server['packages'][0]
    expect(p.registryType).toBe('npm')
    if (p.registryBaseUrl !== undefined) expect(p.registryBaseUrl).toBe('https://registry.npmjs.org')
    expect(p.identifier).toBe('opami-protect-mcp')
    expect(p.identifier).toBe(pkg['name'])
    expect(p.transport).toEqual({ type: 'stdio' })
  })

  it('versions equal package.json version', () => {
    expect(server['version']).toBe(pkg['version'])
    expect(server['packages'][0].version).toBe(pkg['version'])
  })

  it('declares OPAMI_API_KEY as the only env var, required and secret, with no value', () => {
    const env = server['packages'][0].environmentVariables
    expect(env).toHaveLength(1)
    expect(env[0].name).toBe('OPAMI_API_KEY')
    expect(env[0].isRequired).toBe(true)
    expect(env[0].isSecret).toBe(true)
    expect(env[0]).not.toHaveProperty('value')
    expect(env[0]).not.toHaveProperty('default')
  })

  it('has no _meta key except the publisher-provided one', () => {
    const metas = [server['_meta'], server['packages'][0]['_meta']].filter(Boolean)
    for (const m of metas) {
      expect(Object.keys(m).filter((k) => k !== 'io.modelcontextprotocol.registry/publisher-provided')).toEqual([])
    }
  })
})

const DISPATCH_RE = /^on:\s*\n\s+workflow_dispatch:/m
const OTHER_TRIGGER_RE =
  /^\s*(push|pull_request|pull_request_target|release|schedule|workflow_run|workflow_call|repository_dispatch|merge_group)\s*:/m
const isDispatchOnly = (text: string): boolean => DISPATCH_RE.test(text) && !OTHER_TRIGGER_RE.test(text)

describe('nothing submits server.json before launch', () => {
  it('dispatch-only check accepts a dispatch workflow and rejects a push trigger', () => {
    expect(isDispatchOnly('name: x\non:\n  workflow_dispatch:\n    inputs:\n      a:\n        type: string\njobs: {}\n')).toBe(true)
    expect(isDispatchOnly('name: x\non:\n  workflow_dispatch:\n  push:\n    branches: [main]\njobs: {}\n')).toBe(false)
  })

  const forbidden = /mcp-publisher|registry\.modelcontextprotocol\.io/

  it('no package script mentions the publisher or registry', () => {
    for (const [name, value] of Object.entries((pkg['scripts'] ?? {}) as Record<string, string>)) {
      expect(forbidden.test(value), `script ${name}: ${value}`).toBe(false)
    }
  })

  it('no workflow except publish.yml mentions them, and publish.yml is dispatch-only', () => {
    const dir = resolve(root, '.github/workflows')
    const files = existsSync(dir) ? readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)) : []
    for (const f of files) {
      const text = readFileSync(resolve(dir, f), 'utf8')
      if (f === 'publish.yml') {
        expect(isDispatchOnly(text), 'publish.yml is dispatch-only').toBe(true)
      } else {
        expect(forbidden.test(text), `workflow ${f}`).toBe(false)
      }
    }
  })
})
