import assert from 'node:assert/strict'
import { find, collect } from '../src/records.js'
import { build } from '../src/graph.js'

const candidates = await find('Microsoft')
assert.ok(candidates.some((c) => c.id === 'Q2283'))
const official = await find('SKYWORKS SOLUTIONS, INC.')
assert.ok(official.some((c) => c.id === 'Q7538146' && c.match === 'words'))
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
const bare = build('microsoft.com', records)
assert.equal(bare.outcome, 'unlisted')
assert.ok(bare.near.some((id) => bare.edges.find((e) => e.id === id).to === 'www.microsoft.com'))
console.log(records.items.map((i) => i.source))
