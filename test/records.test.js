import { execFile, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import assert from 'node:assert/strict'
import { promisify } from 'node:util'
import { hostname, parseItem, parseRegistry, find, collect, failure, withNames } from '../src/records.js'
import { build, render } from '../src/graph.js'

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
test('reads who operates a service', () => {
  const r = parseItem('Q1', item({ P137: [stmt('P137', { id: 'Q2' })] }))
  assert.deepEqual(
    r.facts.map((f) => [f.kind, f.value, f.property]),
    [['operator', 'Q2', 'P137']],
  )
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
test('an unknown developer leaves no gap, and a stated absence is kept', () => {
  const r = parseItem(
    'Q1',
    item({
      P178: [
        { rank: 'normal', mainsnak: { property: 'P178', snaktype: 'somevalue' } },
        stmt('P178', { id: 'Q2' }),
      ],
      P127: [{ rank: 'normal', mainsnak: { property: 'P127', snaktype: 'novalue' } }],
      P749: [{ rank: 'deprecated', mainsnak: { property: 'P749', snaktype: 'novalue' } }],
    }),
  )
  assert.equal(r.skipped, 0)
  assert.deepEqual(
    r.facts.map((f) => [f.kind, f.value]),
    [['developer', 'Q2']],
  )
  assert.deepEqual(r.none, ['owner'])
})
test('one more request names the items that the records lead to', async () => {
  const urls = []
  const get = async (url) => {
    urls.push(url)
    if (!url.includes('wbgetentities'))
      return item({
        P749: [stmt('P749', { id: 'Q9' }, { rank: 'deprecated' })],
        P127: [stmt('P127', { id: 'Q2' }), stmt('P127', { id: 'Q3' })],
        P178: [stmt('P178', { id: 'Q2' })],
      })
    return {
      entities: {
        Q2: { labels: { mul: { value: 'Harbor Foods' } } },
        Q3: { labels: {} },
        Q9: { labels: { en: { value: 'Old Mill' } } },
      },
    }
  }
  const text = render(build('north.example', await withNames(await collect(['Q1'], get), get)))
  const query = new URL(urls.at(-1)).searchParams
  assert.equal(urls.length, 2)
  assert.equal(query.get('ids'), 'Q2|Q3|Q9')
  assert.equal(query.get('props'), 'labels')
  assert.match(text, /owner → Harbor Foods \(Q2\) /)
  assert.match(text, /owner → Q3 /)
  assert.match(text, /parent → Old Mill \(Q9\) .*deprecated/)

  const failing = async (url) => {
    if (url.includes('wbgetentities')) throw Error('HTTP 503')
    return get(url)
  }
  const g = build('north.example', await withNames(await collect(['Q1'], failing), failing))
  assert.equal(g.partial, false)
  assert.match(render(g), /owner → Q2 /)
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
  assert.equal(named({ de: { language: 'de', value: 'Instagram (Dienst)' }, mul }), 'Instagram')
  // Many companies have a name in their own language only.
  assert.equal(named({ de: { language: 'de', value: 'Bäckerei' } }), 'Bäckerei')
  assert.equal(named({ en: { language: 'en', value: ' ' }, de: { value: 'Bäckerei' } }), 'Bäckerei')
  assert.equal(named({}), 'Q1')
  assert.equal(named(undefined), 'Q1')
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
// Answers both Wikidata searches and keeps the texts sent to them.
function wikidata(named, wider = []) {
  const sent = []
  const get = async (url) => {
    const params = new URL(url).searchParams
    const text = params.get('search')
    sent.push(text ?? params.get('srsearch').split(' haswbstatement:')[0])
    return text ? { search: named } : { query: { search: wider } }
  }
  return { get, sent }
}
test('an official name is also searched as text, without its legal form', async () => {
  const { get, sent } = wikidata(
    [{ id: 'Q1', label: 'Bread v. Baker' }],
    [
      {
        title: 'Q2',
        titlesnippet: '<span class="searchmatch">Bread</span> &amp; Butter',
        snippet: 'a &lt;small&gt; bakery\u001b',
      },
      { title: 'Q1', titlesnippet: 'Bread v. Baker' },
      { title: 'Property:P1' },
      { title: 'Q3' },
    ],
  )
  const r = await find('Bread & Butter Co., Inc.', get)
  assert.deepEqual(sent, ['Bread & Butter Co., Inc.', 'Bread & Butter'])
  assert.deepEqual(
    r.map((c) => [c.id, c.label, c.description, c.match]),
    [
      ['Q1', 'Bread v. Baker', '', 'name'],
      ['Q2', 'Bread & Butter', 'a <small> bakery', 'words'],
      ['Q3', '', '', 'words'],
    ],
  )
})
test('legal forms are removed only from the end of a name', async () => {
  for (const [name, words] of [
    ['SKYWORKS SOLUTIONS, INC.', 'SKYWORKS SOLUTIONS'],
    ['DEERE & CO', 'DEERE'],
    ['WELLS FARGO & COMPANY/MN', 'WELLS FARGO'],
    ['Cemex, S.A.B. de C.V.', 'Cemex'],
    ['Getinge AB (publ)', 'Getinge'],
    ["ENEL - SOCIETA' PER AZIONI", 'ENEL'],
    ['Bread S. de R.L. de C.V.', 'Bread'],
    ['Bread S.à r.l.', 'Bread'],
    ['Bread, s. r. o.', 'Bread'],
    ['Bread Sp. z o.o.', 'Bread'],
    ['Bread spółka z ograniczoną odpowiedzialnością', 'Bread'],
    ['Bread d.o.o.', 'Bread'],
    ['Bread (Pty) Ltd', 'Bread'],
    ['Bread Sdn. Bhd.', 'Bread'],
    ['Türkiye Petrol Rafinerileri Anonim Şirketi', 'Türkiye Petrol Rafinerileri'],
    ['AS "Latvijas balzams"', 'Latvijas balzams'],
    ['Публичное акционерное общество «Мечел»', 'Мечел'],
    ['トヨタ自動車株式会社', 'トヨタ自動車'],
    ['Company of Heroes', 'Company of Heroes'],
    ['Generation Z Inc.', 'Generation Z'],
    ['Inc.', 'Inc.'],
    // In capitals these words would be search operators.
    ['BARNES AND NOBLE INC', 'BARNES and NOBLE'],
    ['Bread "or: -Butter* Ltd', 'Bread or Butter'],
  ]) {
    const { get, sent } = wikidata([])
    assert.deepEqual(await find(name, get), [])
    assert.deepEqual(sent, [name, words])
  }
})
test('one search is enough for a name that finds several items or needs no change', async () => {
  for (const [name, named] of [
    ['Bread Inc.', [{ id: 'Q1' }, { id: 'Q2' }]],
    ['Bread', [{ id: 'Q1' }]],
  ]) {
    const { get, sent } = wikidata(named, [{ title: 'Q3' }])
    assert.equal((await find(name, get)).length, named.length)
    assert.deepEqual(sent, [name])
  }
})
test('of many items with one name, those that trace can use come first', async () => {
  const named = [
    'Breadú',
    'Bread',
    'Bread',
    'Bread',
    'Bread',
    'Breaden',
    'Bread',
    'Breadland',
    'Flour',
  ].map((label, i) => ({ id: 'Q' + (i + 1), label, match: { text: i === 8 ? 'BREAD' : label } }))
  const { get, sent } = wikidata(
    named,
    [
      ['Q8', 'Breadland'],
      ['Q6', 'Breaden'],
      ['Q12', 'Bread'],
      ['Q7', 'Bread'],
      ['Q13', 'Bread and butter'],
      ['Q9', 'Flour'],
    ].map(([title, titlesnippet]) => ({ title, titlesnippet })),
  )
  const r = await find('Bread', get)
  assert.deepEqual(sent, ['Bread', 'Bread'])
  assert.deepEqual(
    r.map((c) => c.id),
    // Known and usable, same name and usable, usable, and the others.
    ['Q6', 'Q7', 'Q9', 'Q12', 'Q8', 'Q1', 'Q2', 'Q3', 'Q4', 'Q5'],
  )
  assert.ok(r.every((c) => c.match === 'name'))
  // Up to six need no second search.
  const few = wikidata(named.slice(0, 6), [])
  assert.equal((await find('Bread', few.get)).length, 6)
  assert.deepEqual(few.sent, ['Bread'])
})
test('a website leads to the items that list it, with the exact host for a trace', async () => {
  const lists = (...urls) => urls.map((url) => stmt('P856', url))
  const claims = {
    Q1: lists('https://www.shop.example/company/home'),
    Q2: [stmt('P856', 'https://www.shop.example/en/', { qualifiers: { P582: [] } })],
    Q3: lists('http://shop.example', 'https://shop.example/en', 'https://www.shop.example/'),
    Q4: lists('https://www.news.example/', 'https://other.example/'),
    Q5: lists('https://other.example/'),
    Q6: lists('https://shop.example.org/a'),
    Q7: lists('https://farm.example/'),
  }
  const many = (host, ...first) => [
    ...Array.from({ length: 49 }, (_, n) => ['Q' + (100 + n), 'https://' + host + '/story/' + n]),
    ...first,
  ]
  // Every item that links to the site, also in a reference. Two of the sites have more links.
  const links = {
    'shop.example': [
      ['Q5', 'https://shop.example/press/1'],
      ['Q1', 'https://www.shop.example/company/home'],
      ['Q2', 'https://www.shop.example/en/'],
      ['Property:P1', 'https://shop.example/'],
      ['Q3', 'http://shop.example'],
      ['Q5', 'https://shop.example/a'],
    ],
    'news.example': many('news.example', ['Q5', 'https://news.example/a']),
    'shop.example.org': many('shop.example.org', ['Q6', 'https://shop.example.org/a']),
  }
  const sent = []
  const get = async (url) => {
    const ask = Object.fromEntries(new URL(url).searchParams)
    const { action, list, srsearch, euquery, ids, search } = ask
    sent.push(srsearch ?? euquery ?? ids ?? search)
    if (action === 'wbsearchentities') return { search: [{ id: 'Q9', label: 'Shop' }] }
    if (list === 'search') {
      const title = { news: 'Q4', farm: 'Q7' }[srsearch.match(/www\.(\w+)\.example\//)?.[1]]
      return { query: { search: title ? [{ title }] : [] } }
    }
    if (list) {
      assert.deepEqual([ask.eunamespace, ask.eulimit], ['0', '50'])
      if (euquery === 'farm.example') return { error: { code: 'internal_api_error' } }
      const found = (links[euquery] ?? []).map(([title, url]) => ({ title, url }))
      return {
        ...(found.length === 50 && { continue: { eucontinue: '50' } }),
        query: { exturlusage: found },
      }
    }
    const entities = ids.split('|').map((id) => {
      const entity = item({ P856: claims[id] }, id).entities[id]
      const labels = { ca: { value: 'Botiga ' + id } }
      const descriptions = { [id === 'Q3' ? 'en' : 'ca']: { value: 'pa\u001b' } }
      return [id, { ...entity, labels, descriptions }]
    })
    return { entities: Object.fromEntries(entities) }
  }
  const findAll = async (host) => {
    sent.length = 0
    const found = await find(host, get)
    return found.map(({ id, label, description, match, hosts }) => {
      assert.deepEqual([label, description, match], ['Botiga ' + id, 'pa', 'website'])
      return [id, ...hosts]
    })
  }
  for (const host of ['shop.example', 'www.shop.example', 'Shop.example']) {
    assert.deepEqual(await findAll(host), [
      ['Q3', 'shop.example', 'www.shop.example'],
      ['Q1', 'www.shop.example'],
      // Only an excluded statement lists it.
      ['Q2'],
    ])
    assert.deepEqual(sent, ['shop.example', 'Q3|Q5|Q2|Q1'])
  }
  // Wikidata searches statements only by the whole address.
  assert.deepEqual(await findAll('news.example'), [['Q4', 'www.news.example']])
  const addresses = sent[1].replace('haswbstatement:', '').split('|')
  assert.ok(addresses.includes('P856=https://www.news.example/'))
  assert.ok(addresses.includes('P856=http://news.example/en'))
  assert.equal(new Set(addresses).size, 16)
  assert.deepEqual(sent.slice(2), ['Q4'])
  // If that finds nothing, the shortest links are still worth a look.
  assert.deepEqual(await findAll('shop.example.org'), [['Q6', 'shop.example.org']])
  assert.equal(sent[2].split('|').length, 10)
  // Wikidata can refuse to list the links.
  assert.deepEqual(await findAll('farm.example'), [['Q7', 'farm.example']])
  // Without an item for the site, the text can still be a name.
  sent.length = 0
  const [named] = await find('J.Crew', get)
  assert.deepEqual([named.id, named.match, named.hosts], ['Q9', 'name', undefined])
  assert.deepEqual(sent, ['j.crew', 'J.Crew'])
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

test('a busy search gets one delayed retry', async () => {
  const answers = [{ error: { code: 'cirrussearch-too-busy-error' } }, { search: [{ id: 'Q1' }] }]
  const waits = []
  const results = await find(
    'Bakery',
    async () => answers.shift(),
    (ms) => waits.push(ms),
  )
  assert.deepEqual(waits, [5000])
  assert.equal(results[0].id, 'Q1')
})

test('a search that Wikidata cannot answer says why', async () => {
  const info = 'Search is currently too busy. Please try again later.'
  for (const [error, message] of [
    [{ code: 'cirrussearch-too-busy-error', info }, 'Wikidata could not answer: ' + info],
    [{ code: 'ratelimited' }, 'Wikidata could not answer: ratelimited'],
    [{ code: 'internal_api_error', info: 'a\u001b[2J\nb' }, 'Wikidata could not answer: a [2J b'],
  ]) {
    const e = await find('Bakery', async () => ({ error }), () => {}).catch((e) => e)
    assert.equal(e.message, message)
    assert.equal(failure(e), message)
  }
  const e = await find('Bakery', async () => ({}), () => {}).catch((e) => e)
  assert.equal(failure(e, 'Check the name.'), 'Check the name.')
})

const needsProxySupport = !process.allowedNodeEnvironmentFlags.has('--use-env-proxy') && 'needs Node.js 22.21'
test('the proxy from the environment is used, and a blocked site is named', {skip: needsProxySupport}, async () => {
  const asked = []
  const proxy = createServer().on('connect', (request, socket) => {
    asked.push(request.url)
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')
  })
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve))
  const address = '127.0.0.1:' + proxy.address().port
  const env = {...process.env, https_proxy: address, HTTPS_PROXY: address, no_proxy: '', NO_PROXY: '', NODE_USE_ENV_PROXY: ''}
  const run = promisify(execFile)(process.execPath, ['src/cli.js', 'find', 'Example'], {env})
  const {code, stderr} = await run.catch(error => error)
  proxy.close()
  assert.deepEqual(asked, ['www.wikidata.org:443'])
  assert.equal(code, 1)
  assert.match(stderr, /^Search failed\. Could not reach www\.wikidata\.org: .*403/)
})

const blocked = 'data:text/javascript,globalThis.fetch=async()=>new Response("",{status:403,headers:{"x-deny-reason":"host_not_allowed"}})'
test('a proxy that answers in place of the site is recognized', () => {
  const {status, stderr} = spawnSync(process.execPath, ['--import', blocked, 'src/cli.js', 'find', 'Example'], {encoding: 'utf8'})
  assert.equal(status, 1)
  assert.match(stderr, /Could not reach www\.wikidata\.org: a proxy blocked the request/)
})

test('a command ends with its answer or when it is stopped, even if the proxy never answers', {skip: needsProxySupport}, async t => {
  const proxy = createServer().on('connect', (request, socket) => {
    socket.on('error', () => {})
    t.after(() => socket.destroy())
  })
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve))
  t.after(() => proxy.close())
  const address = '127.0.0.1:' + proxy.address().port
  const env = {...process.env, https_proxy: address, HTTPS_PROXY: address, no_proxy: '', NO_PROXY: '', NODE_USE_ENV_PROXY: ''}
  const args = ['src/cli.js', 'find', 'Example']
  const soon = 'data:text/javascript,const{timeout}=AbortSignal;AbortSignal.timeout=()=>timeout.call(AbortSignal,500)'
  const run = promisify(execFile)(process.execPath, ['--import', soon, ...args], {env, timeout: 10000})
  const {code, stderr} = await run.catch(error => error)
  assert.equal(code, 1)
  assert.match(stderr, /due to timeout/)

  // Windows can't replace one process with another, so there the second one goes on for a while.
  if (process.platform === 'win32') return
  const child = spawn(process.execPath, args, {env})
  await once(proxy, 'connect')
  child.kill('SIGKILL')
  // The output stays open as long as any process can write to it.
  await once(child, 'close', {signal: AbortSignal.timeout(5000)})
})
