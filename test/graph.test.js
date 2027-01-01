import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { demo } from '../src/demo.js'
import { build, render, dot } from '../src/graph.js'

const run = (...args) => spawnSync(process.execPath, ['src/cli.js', ...args], { encoding: 'utf8' })
const host = 'foods.example'
const subject = (d) => d.items[0]
const group = (d) => d.items[1]

test('the demo is a two-step path with sources', () => {
  const g = build(host, demo())
  assert.equal(g.outcome, 'related-only')
  assert.deepEqual(
    g.proof.map((id) => g.edges.find((e) => e.id === id).kind),
    ['parent', 'website'],
  )
  assert.ok(
    g.edges.every(
      (e) =>
        e.source &&
        e.evidence.length &&
        [e.from, e.to].every((id) => g.nodes.some((n) => n.id === id)),
    ),
  )
  assert.match(render(g), /FICTIONAL EXAMPLE/)
})
for (const [domain, status] of [
  ['bread.example', 'listed'],
  ['old.example', 'excluded-only'],
  ['www.bread.example', 'unlisted'],
  ['bread.example.evil.test', 'unlisted'],
]) {
  test(domain + ' is ' + status, () => assert.equal(build(domain, demo()).outcome, status))
}
test('names a similar host without accepting it', () => {
  const near = (domain) => {
    const g = build(domain, demo())
    return g.near.map((id) => g.edges.find((e) => e.id === id).to)
  }
  assert.deepEqual(near('www.bread.example'), ['bread.example'])
  assert.deepEqual(near('shop.foods.example'), ['foods.example'])
  // An exact listing, an ended one and another name with the same ending need no hint.
  for (const domain of ['bread.example', 'www.old.example', 'mybread.example'])
    assert.deepEqual(near(domain), [])
  assert.match(render(build('www.bread.example', demo())), /UNLISTED[^]*Similar host[^]*→ bread\.example/)
})
test('no transitive inference through a deprecated parent', () => {
  const d = demo()
  subject(d).facts[1].excluded = 'deprecated'
  assert.equal(build(host, d).outcome, 'other-item')
})
test('never follows relationships backwards', () => {
  const d = demo()
  d.ids.reverse()
  assert.equal(build('bread.example', d).outcome, 'other-item')
})
test('the way up from another item to the subject is shown, and its listing stays its own', () => {
  const d = demo()
  d.ids.reverse()
  const g = build('bread.example', d)
  assert.equal(g.outcome, 'other-item')
  assert.deepEqual(
    g.toSubject.map((id) => g.edges.find((e) => e.id === id).kind),
    ['parent'],
  )
  assert.match(
    render(g),
    /The subject is above it[^]*up to the subject\n.*Harbor Bread.* → parent → Harbor Foods/,
  )
  subject(d).facts[1].excluded = 'deprecated'
  const without = build('bread.example', d)
  assert.deepEqual(without.toSubject, [])
  assert.match(render(without), /No eligible parent, owner or operator statement for Harbor Bread/)
  assert.deepEqual(build('bread.example', demo()).toSubject, [])
})
test('a listing without an owner says so and names who makes the service as a lead', () => {
  const d = demo()
  assert.deepEqual(build('bread.example', d).withoutOwner, ['GROUP'])
  assert.doesNotMatch(render(build('bread.example', d)), /No eligible parent/)

  subject(d).facts[1].excluded = 'end-qualified'
  subject(d).facts.push({ kind: 'developer', value: 'GROUP', property: 'P178' })
  const g = build('bread.example', d)
  assert.equal(g.outcome, 'listed')
  assert.deepEqual(g.withoutOwner, ['BAKERY', 'GROUP'])
  assert.match(
    render(g),
    /\n\nNo eligible parent, owner or operator statement for Harbor Bread \(BAKERY\)\n  E4 .* → developer → Harbor Foods \(GROUP\)  \[P178\]\n\n/,
  )
  // A developer is no step up to the group, whose website is its own.
  assert.equal(build(host, d).outcome, 'other-item')

  // The record can also state that there is no owner.
  subject(d).none = ['website']
  assert.deepEqual(build('bread.example', d).withoutOwner, ['BAKERY', 'GROUP'])
  subject(d).none = ['owner']
  assert.deepEqual(build('bread.example', d).withoutOwner, ['GROUP'])
})
test('an operator leads up like a parent or owner', () => {
  const d = demo()
  subject(d).facts[1].kind = 'operator'
  assert.equal(build(host, d).outcome, 'related-only')
  d.ids.reverse()
  assert.equal(build('bread.example', d).toSubject.length, 1)
})
test('repeated locale statements retain their evidence and count as one host', () => {
  const d = demo()
  subject(d).facts.push(subject(d).facts[0])
  const g = build('bread.example', d)
  assert.equal(g.outcome, 'listed')
  assert.equal(g.edges[0].evidence.length, 2)
  assert.deepEqual(g.holders, ['BAKERY'])
})
test('two items can share a host', () => {
  const d = demo()
  subject(d).facts.push(group(d).facts[0])
  const g = build(host, d)
  assert.equal(g.outcome, 'shared')
  assert.equal(g.proof.length, 2)
})
test('walks multiple hops without looping or accepting an excluded shortcut', () => {
  const d = demo()
  d.ids.push('TOP')
  d.items.push({ id: 'TOP', name: 'Top', source: 'demo:top', facts: group(d).facts })
  group(d).facts = [
    { kind: 'owner', value: 'BAKERY' },
    { kind: 'parent', value: 'TOP' },
  ]
  subject(d).facts.push({ kind: 'owner', value: 'TOP', excluded: 'deprecated' })
  assert.equal(build(host, d).proof.length, 3)
  assert.equal(build('absent.example', d).outcome, 'unlisted')
})
test('unreadable subject does not become a negative result', () => {
  const d = demo()
  d.items.shift()
  d.gaps.push({ id: 'BAKERY', reason: 'HTTP 429' })
  const g = build(host, d)
  assert.equal(g.outcome, 'unknown')
  assert.ok(g.partial)
  assert.match(render(g), /PARTIAL.*UNKNOWN/)
})
test('DOT escapes quotes and distinguishes exclusions', () => {
  const d = demo()
  subject(d).name = 'A "quoted" label'
  const output = dot(build(host, d))
  assert.ok(output.includes(JSON.stringify(subject(d).name)))
  assert.match(output, /style=dashed/)
})
test('strict JSON produces a usable report even on exit 3', () => {
  const r = run('demo', '--json', '--strict')
  assert.equal(r.status, 3)
  assert.equal(JSON.parse(r.stdout).outcome, 'related-only')
  assert.equal(r.stderr, '')
})
test('strict direct match returns success', () => {
  assert.equal(run('demo', 'BREAD.EXAMPLE.', '--strict').status, 0)
})
test('bad arguments fail locally with machine-readable errors', () => {
  for (const args of [
    ['trace', 'bad'],
    ['trace', host, '../Q1'],
    ['trace', host],
    ['demo', '--dot'],
    ['find'],
    ['--typo'],
  ]) {
    const r = run(...args, '--json')
    assert.equal(r.status, 1)
    assert.equal(r.stdout, '')
    assert.ok(JSON.parse(r.stderr).error)
  }
})
