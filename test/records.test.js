import test from 'node:test'
import assert from 'node:assert/strict'
import { hostname, parseItem, parseRegistry, find, collect } from '../src/records.js'
import { build } from '../src/graph.js'

const stmt = (property, value, extra = {}) => ({
  id: 'Q1$fiction',
  rank: 'normal',
  mainsnak: { property, datavalue: { value } },
  ...extra,
})
const site = (extra = {}) => stmt('P856', 'https://www.example.com/en?private=value', extra)
const item = (claims, id = 'Q1') => ({
  entities: { [id]: { id, type: 'item', lastrevid: 101, claims } },
})
const lei = '00000000000000000000'
const record = (id) => ({
  data: {
    id,
    attributes: {
      lei: id,
      entity: { legalName: { name: 'North Example' }, status: 'ACTIVE' },
      registration: { status: 'LAPSED' },
    },
  },
})

test('international DNS names use ASCII and keep subdomains distinct', () => {
  assert.equal(hostname('WWW.BÜCHER.example.'), 'www.xn--bcher-kva.example')
})
test('rejects URLs, IPs, credentials, malformed labels and ports', () => {
  for (const s of [
    'https://example.com',
    'a.example@b.example',
    '127.1',
    'a..b',
    '-a.b',
    'foo.bar:80',
    'foo.bar/',
    'a.b\n',
    'a.b%00',
    'a'.repeat(64) + '.com',
  ])
    assert.throws(() => hostname(s))
})
test('keeps the source revision, references and statement ID without leaking paths', () => {
  const r = parseItem('Q1', item({ P856: [site({ references: [{}, {}] })] }))
  assert.match(r.source, /oldid=101$/)
  assert.equal(r.facts[0].value, 'www.example.com')
  assert.equal(r.facts[0].references, 2)
  assert.equal(r.facts[0].statement, 'Q1$fiction')
  assert.ok(!JSON.stringify(r).includes('private'))
})
test('skips credential URLs, invalid properties and unsupported values', () => {
  const r = parseItem(
    'Q1',
    item({
      P856: [
        stmt('P856', 'https://a@b.com'),
        stmt('P856', 'file:///etc'),
        stmt('P749', 'https://x.test'),
        stmt('P856', null),
      ],
    }),
  )
  assert.equal(r.skipped, 4)
  assert.equal(r.facts.length, 0)
})
test('a statement that there is no parent is an answer, an unknown parent is a gap', async () => {
  const without = (property, snaktype) => ({ rank: 'normal', mainsnak: { property, snaktype } })
  for (const [snaktype, partial] of [
    ['novalue', false],
    ['somevalue', true],
  ]) {
    const r = await collect(['Q1'], async () =>
      item({ P856: [site()], P749: [without('P749', snaktype)] }),
    )
    const g = build('www.example.com', r)
    assert.equal(g.outcome, 'listed')
    assert.equal(g.partial, partial)
  }
})
test('uses the shared label when there is no English one', () => {
  const named = (labels) => {
    const data = item({})
    data.entities.Q1.labels = labels
    return parseItem('Q1', data).name
  }
  const mul = { language: 'mul', value: 'Instagram' }
  assert.equal(named({ mul, de: { language: 'de', value: 'Instagram (Dienst)' } }), 'Instagram')
  assert.equal(named({ mul, en: { language: 'en', value: 'Instagram app' } }), 'Instagram app')
  assert.equal(named({ de: { language: 'de', value: 'Bäckerei' } }), 'Q1')
})
test('rank, end, snapshot, unknown and future qualifiers', () => {
  const date = (time) => ({ qualifiers: { P580: [{ datavalue: { value: { time } } }] } })
  const r = parseItem(
    'Q1',
    item({
      P856: [
        site({ rank: 'deprecated' }),
        site({ qualifiers: { P582: [] } }),
        site({ qualifiers: { P585: [] } }),
        site(date('+2030-01-01T00:00:00Z')),
        site(date(undefined)),
        site(date('+2020-01-01T00:00:00Z')),
        site({ rank: 'preferred' }),
      ],
    }),
    '2026-12-26',
  )
  assert.deepEqual(
    r.facts.map((f) => f.excluded),
    [
      'deprecated',
      'end-qualified',
      'point-in-time',
      'future-or-unknown-start',
      'future-or-unknown-start',
      null,
      null,
    ],
  )
})
test('wrong or absent record IDs cannot silently resolve', () => {
  assert.throws(() => parseItem('Q2', item({})))
  assert.throws(() => parseRegistry(lei, record('bad')))
})
test('find encodes the query, strips controls and returns candidates without selecting', async () => {
  const r = await find('Bread & Co', async (url) => {
    assert.equal(new URL(url).searchParams.get('search'), 'Bread & Co')
    return { search: [{ id: 'Q1', label: 'Bread\u001bCo' }, { id: 'Q2' }, { id: '../' }] }
  })
  assert.deepEqual(
    r.map((c) => c.id),
    ['Q1', 'Q2'],
  )
  assert.equal(r[0].label, 'Bread Co')
})
test('validates the whole selection before sending any traffic', async () => {
  let calls = 0
  for (const ids of [[], ['Q1', 'Q1'], ['Q1', 'Q2', 'Q3', 'Q4', 'Q5'], ['Q1', 'x']])
    await assert.rejects(collect(ids, () => calls++))
  assert.equal(calls, 0)
})
test('one registry request per distinct LEI, no requests to claimed domains or parents', async () => {
  const urls = []
  const r = await collect(['Q1', 'Q2'], async (url) => {
    urls.push(url)
    return url.includes('gleif.org')
      ? record(lei)
      : item(
          { P1278: [stmt('P1278', lei)], P749: [stmt('P749', { id: 'Q3' })], P856: [site()] },
          url.includes('Q1') ? 'Q1' : 'Q2',
        )
  })
  assert.deepEqual(
    urls.map((u) => new URL(u).hostname),
    ['www.wikidata.org', 'www.wikidata.org', 'api.gleif.org'],
  )
  assert.equal(r.registry[0].registration, 'LAPSED')
  const g = build('north.example', r)
  assert.equal(g.outcome, 'unlisted')
  assert.ok(g.edges.some((e) => e.kind === 'registered-name'))
})
test('caps registry requests, including failures', async () => {
  let count = 0
  const r = await collect(['Q1'], async (url) => {
    if (url.includes('gleif.org')) {
      count++
      throw Error('HTTP 429')
    }
    return item({ P1278: Array.from({ length: 5 }, (_, i) => stmt('P1278', lei.slice(1) + i)) })
  })
  assert.equal(count, 4)
  assert.equal(r.gaps.length, 5)
})
test('failed registry lookup preserves partial website evidence', async () => {
  const r = await collect(['Q1'], async (url) => {
    if (url.includes('gleif.org')) throw Error('hidden')
    return item({ P856: [site()], P1278: [stmt('P1278', lei)] })
  })
  const g = build('www.example.com', r)
  assert.equal(g.outcome, 'listed')
  assert.equal(g.partial, true)
  assert.ok(!JSON.stringify(g).includes('hidden'))
})

test('requires both LEI status fields before reporting a registry result', () => {
  const r = record(lei)
  delete r.data.attributes.registration
  assert.throws(() => parseRegistry(lei, r))
})

test('unreadable comparison item leaves a partial graph, never a clean strict pass', async () => {
  const r = await collect(['Q1', 'Q2'], async (url) => {
    if (url.includes('Q2')) throw Error('HTTP 503')
    return item({ P856: [site()] })
  })
  const g = build('www.example.com', r)
  assert.deepEqual(g.gaps, [{ id: 'Q2', reason: 'HTTP 503' }])
  assert.equal(g.partial, true)
  assert.equal(g.outcome, 'listed')
})
test('a transient incomplete search gets one delayed retry, a refusal gets none', async () => {
  let calls = 0,
    waited = 0
  const results = await find(
    'Bakery',
    async () => (++calls === 1 ? {} : { search: [{ id: 'Q1' }] }),
    (ms) => {
      waited += ms
    },
  )
  assert.equal(waited, 5000)
  assert.equal(results[0].id, 'Q1')
  await assert.rejects(
    find('Bakery', async () => {
      calls++
      return { error: { code: 'ratelimited' } }
    }),
  )
  assert.equal(calls, 3)
})
