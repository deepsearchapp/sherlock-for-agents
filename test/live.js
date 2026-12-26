import assert from 'node:assert/strict'
import { find, collect } from '../src/records.js'
import { build } from '../src/graph.js'

const candidates = await find('Microsoft')
assert.ok(candidates.some((c) => c.id === 'Q2283'))
const records = await collect(['Q364', 'Q28771536', 'Q2283'])
assert.deepEqual(records.gaps, [])
assert.ok(
  records.registry.some(
    (r) => r.id === 'INR2EJN1ERAN0W5ZP974' && r.name.toUpperCase().includes('MICROSOFT'),
  ),
)
for (const [host, expected] of [
  ['www.microsoft.com', 'related-only'],
  ['github.com', 'shared'],
  ['missing.example', 'unlisted'],
]) {
  const g = build(host, records)
  console.log(host, g.outcome, g.proof)
  assert.equal(
    g.outcome,
    expected,
    'Public data can change. Inspect the statements before updating the expectation.',
  )
}
console.log(records.items.map((i) => i.source))
