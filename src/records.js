import { isIP } from 'node:net'
import { domainToASCII } from 'node:url'

export const itemId = (id) => typeof id === 'string' && /^Q[1-9]\d{0,11}$/.test(id)
export const leiId = (id) => typeof id === 'string' && /^[0-9A-Z]{18}\d{2}$/.test(id)
export const clean = (s) =>
  typeof s === 'string'
    ? s
        .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
        .trim()
        .slice(0, 200)
    : ''

export function hostname(input) {
  const invalid = () => {
    throw Error('Expected a bare DNS hostname, e.g. www.microsoft.com')
  }
  if (typeof input !== 'string' || !/^[\p{L}\p{M}\p{N}.\-]+$/u.test(input)) invalid()
  const h = domainToASCII(input).replace(/\.$/, '')
  if (
    h.length > 253 ||
    isIP(h) ||
    !h.includes('.') ||
    h.split('.').some((s) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s))
  )
    invalid()
  return h
}

const properties = {
  P856: 'website',
  P749: 'parent',
  P127: 'owner',
  P137: 'operator',
  P178: 'developer',
  P123: 'publisher',
  P126: 'maintainer',
  P1278: 'lei',
}
// Who makes or maintains a service is a lead to the company behind it, not a statement that it owns or runs it.
export const leadKinds = ['developer', 'publisher', 'maintainer']

function target(property, value) {
  if (property === 'P856') {
    if (typeof value !== 'string' || !/^https?:\/\/[^/?#@\\\s]+(?:[/?#]|$)/i.test(value)) return
    try {
      const url = new URL(value)
      if (url.username || url.password) return
      return hostname(url.hostname)
    } catch {
      return
    }
  }
  if (property === 'P1278') return leiId(value) ? value : undefined
  return itemId(value?.id) ? value.id : undefined
}

// A name shared by all languages can be stored only under "mul". Of 800 companies with a website
// 102 had neither that nor an English name, so take one in any other language.
const text = (texts) =>
  [texts?.en, texts?.mul, ...Object.values(texts ?? {})]
    .map((entry) => clean(entry?.value))
    .find(Boolean) ?? ''
const label = (item) => text(item?.labels)

// Keep the statement ID and revision. Multiple translations of one host are
// multiple statements, never multiple independent sources.
export function parseItem(id, data, today = new Date().toISOString().slice(0, 10)) {
  const item = data?.entities?.[id]
  if (
    !itemId(id) ||
    item?.id !== id ||
    item.type !== 'item' ||
    !item.claims ||
    typeof item.claims !== 'object' ||
    Array.isArray(item.claims) ||
    !Number.isSafeInteger(item.lastrevid)
  )
    throw Error('Invalid or missing Wikidata item')
  const facts = []
  const none = []
  let skipped = 0
  for (const [property, kind] of Object.entries(properties)) {
    for (const stmt of item.claims[property] ?? []) {
      // Wikidata can state that an item has no parent, owner or website.
      // That is an answer, not a gap.
      if (stmt.mainsnak?.snaktype === 'novalue') {
        if (stmt.rank !== 'deprecated') none.push(kind)
        continue
      }
      const value = target(property, stmt.mainsnak?.datavalue?.value)
      if (
        !value ||
        stmt.mainsnak?.property !== property ||
        !['normal', 'preferred', 'deprecated'].includes(stmt.rank)
      ) {
        if (!leadKinds.includes(kind)) skipped++
        continue
      }
      const q = stmt.qualifiers ?? {}
      let excluded = null
      if (stmt.rank === 'deprecated') excluded = 'deprecated'
      else if ('P582' in q) excluded = 'end-qualified'
      else if ('P585' in q) excluded = 'point-in-time'
      else if ('P580' in q) {
        const dates = q.P580.map(
          (s) => s.datavalue?.value?.time?.match(/^\+(\d{4}-\d\d-\d\d)T/)?.[1],
        )
        if (!dates.length || dates.some((d) => !d || d > today))
          excluded = 'future-or-unknown-start'
      }
      facts.push({
        kind,
        value,
        property,
        rank: stmt.rank,
        excluded,
        statement: clean(stmt.id),
        references: Array.isArray(stmt.references) ? stmt.references.length : 0,
        qualifiers: Object.keys(q).filter((k) => /^P\d+$/.test(k)),
      })
    }
  }
  return {
    id,
    name: label(item) || id,
    facts,
    none,
    skipped,
    source: 'https://www.wikidata.org/w/index.php?title=' + id + '&oldid=' + item.lastrevid,
  }
}

export function parseRegistry(id, body) {
  const a = body?.data?.attributes
  const name = clean(a?.entity?.legalName?.name)
  if (
    !leiId(id) ||
    body?.data?.id !== id ||
    a?.lei !== id ||
    !name ||
    !clean(a.entity.status) ||
    !clean(a.registration?.status)
  )
    throw Error('Unexpected LEI record')
  return {
    id,
    name,
    entityStatus: clean(a.entity.status),
    registration: clean(a.registration?.status),
    source: 'https://api.gleif.org/api/v1/lei-records/' + id,
  }
}

async function read(url) {
  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: {
      Accept: 'application/json',
      'User-Agent': 'SherlockForAgents/1.1 (https://github.com/deepsearchapp/sherlock-for-agents)',
    },
  }).catch((error) => {
    // Node.js only says "fetch failed". The reason is behind it, such as a proxy that blocks the site.
    while (error.cause) error = error.cause
    throw Error('Could not reach ' + new URL(url).host + ': ' + (error.message || error.code))
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw Error('HTTP ' + response.status)
  }
  const parts = []
  let size = 0
  for await (const part of response.body) {
    size += part.length
    if (size > 8 * 1024 * 1024) throw Error('Record exceeds 8 MiB')
    parts.push(part)
  }
  return JSON.parse(Buffer.concat(parts).toString())
}

// Registers and contracts add a legal form that Wikidata's names mostly leave out.
const legalForms = new Set(
  (
    'inc incorporated corp corporation co company public private pvt ltd limited proprietary pty pte llc llp ' +
    'lp plc pbc sdn bhd berhad ag aktiengesellschaft se kg kgaa ohg gbr gmbh ggmbh mbh ug haftungsbeschränkt ev ' +
    'eg sa sas sarl sàrl sca scsp snc spa srl societa società per azioni sl slu sab sac sapi sderl de cv lda ' +
    'ltda limitada nv bv ab publ aktiebolag as asa aps oy oyj abp oü uab sia spzoo spółka akcyjna ' +
    'zograniczoną odpowiedzialnością sro spolsro kft zrt nyrt korlátolt felelősségű társaság doo dd ad ead ' +
    'eood hf ehf aş şti anonim şirketi tbk jsc pjsc and &'
  ).split(' '),
)
function coreName(name) {
  // In some countries the form comes first and the name follows in quotation marks.
  const quoted = name.match(/["«„“]([^"«»„“”]{3,})["»“”]/u)?.[1]
  const words = (quoted ?? name)
    .normalize('NFKC')
    .replace(/\s*\/\s*[A-Z]{2,3}\s*\/?$/i, '')
    .replace(/株式会社|有限会社|合同会社|股份有限公司|有限责任公司|有限公司|주식회사|유한회사|\(주\)|בע"?מ/g, ' ')
    .split(/[^\p{L}\p{M}\p{N}&'’./-]+/u)
    .filter((word) => /[\p{L}\p{N}&]/u.test(word))
    .map((word) => word.replace(/^-+/, ''))
  // Letters of a form can stand apart, as in "S. A." or "s. r. o."
  const ending = (n) => words.slice(-n).join('').toLowerCase().replace(/i̇/g, 'i').replace(/[./'’]/g, '')
  for (let n = 1; n < 5; n++)
    if (words.length > n && legalForms.has(ending(n))) {
      words.length -= n
      n = 0
    }
  return words.join(' ')
}

// The text search marks the words it found and escapes its text as HTML.
const signs = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#039;': "'" }
const unmark = (html) =>
  typeof html === 'string'
    ? html.replace(/<[^<>]*>/g, '').replace(/&(?:amp|lt|gt|quot|#039);/g, (sign) => signs[sign])
    : ''

// Wikidata's name search also finds "Temù" for "Temu".
const plain = (name) => name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().trim()

export async function find(
  query,
  get = read,
  pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
) {
  if (query !== clean(query) || !query.trim() || query.length > 120)
    throw Error('Use a public company name up to 120 characters')
  async function search(params) {
    const url = 'https://www.wikidata.org/w/api.php?' + new URLSearchParams({ format: 'json', ...params })
    const results = (data) => data?.search ?? data?.query?.search
    let data = await get(url)
    // MediaWiki can send a transient application error inside HTTP 200.
    // Retry once for missing results, server lag or a busy search. Never retry a refusal.
    if (
      !Array.isArray(results(data)) &&
      ((!data?.error && !data?.errors) ||
        ['maxlag', 'cirrussearch-too-busy-error'].includes(data?.error?.code))
    ) {
      await pause(5000)
      data = await get(url)
    }
    if (!Array.isArray(results(data))) {
      const { code, info } = data?.error ?? {}
      throw Error(
        code ? `Wikidata could not answer: ${clean(info) || clean(code)}` : 'Search unavailable',
      )
    }
    return results(data)
  }
  const candidates = (rows, match) =>
    rows
      .filter((x) => itemId(x.id))
      .map((x) => ({
        id: x.id,
        label: clean(x.label),
        description: clean(x.description),
        match,
        source: 'https://www.wikidata.org/wiki/' + x.id,
      }))
  // Items that give a website as theirs, with or without "www."
  async function listing(host) {
    const bare = host.replace(/^www\./, '')
    const api = 'https://www.wikidata.org/w/api.php?'
    const ask = (params) => get(api + new URLSearchParams({ format: 'json', ...params }))
    // Items that link to the site anywhere, also in a reference. A company mostly gives the shortest address.
    const links = await ask({
      action: 'query',
      list: 'exturlusage',
      euquery: bare,
      eunamespace: 0,
      eulimit: 50,
    })
    let rows = (links?.query?.exturlusage ?? []).sort((a, b) => a.url?.length - b.url?.length)
    // A well-known site has more links than one answer holds. Wikidata also finds statements, but only
    // by the whole address. Of 797 companies 744 had one without a path, and /en was the most common path.
    if (links?.continue || !links?.query) {
      const addresses = ['https://', 'http://'].flatMap((scheme) =>
        ['www.', ''].flatMap((www) =>
          ['/', '', '/en/', '/en'].map((path) => scheme + www + bare + path),
        ),
      )
      const exact = await search({
        action: 'query',
        list: 'search',
        srsearch: 'haswbstatement:' + addresses.map((address) => 'P856=' + address).join('|'),
        srprop: '',
        srlimit: 10,
      })
      if (exact.length) rows = exact
    }
    const ids = [...new Set(rows.map((x) => x.title))].filter(itemId).slice(0, 10)
    if (!ids.length) return []
    const data = await ask({
      action: 'wbgetentities',
      ids: ids.join('|'),
      props: 'info|labels|descriptions|claims',
    })
    const items = ids.map((id) => ({
      id,
      label: label(data?.entities?.[id]),
      description: text(data?.entities?.[id]?.descriptions),
    }))
    return candidates(items, 'website').flatMap((candidate) => {
      const sites = parseItem(candidate.id, data).facts.filter(
        ({ kind, value }) => kind === 'website' && value.replace(/^www\./, '') === bare,
      )
      const hosts = sites.filter(({ excluded }) => !excluded).map(({ value }) => value)
      return sites.length ? { ...candidate, hosts: [...new Set(hosts)] } : []
    })
  }
  const words = coreName(query)
  async function wider(match, limit, ...conditions) {
    const rows = await search({
      action: 'query',
      list: 'search',
      // In capitals these three words would be search operators.
      srsearch: [
        words.replace(/\b(?:AND|OR|NOT)\b/g, (word) => word.toLowerCase()),
        ...conditions.map((condition) => 'haswbstatement:' + condition),
      ].join(' '),
      srprop: 'titlesnippet|snippet',
      srlimit: limit,
    })
    return candidates(
      rows.map((x) => ({
        id: x.title,
        label: unmark(x.titlesnippet),
        description: unmark(x.snippet),
      })),
      match,
    )
  }
  let host
  try {
    host = hostname(query)
  } catch {}
  const listed = host ? await listing(host) : []
  // Former websites come last.
  if (listed.length) return listed.sort((a, b) => !a.hosts.length - !b.hosts.length)
  const rows = await search({
    action: 'wbsearchentities',
    search: query,
    language: 'en',
    limit: 50,
  })
  const named = candidates(rows, 'name')
  // Villages, people and songs can share the name of a company. Put the items first that trace can
  // use. Of those, the best known ones come first and then others with exactly this name.
  if (named.length > 6 && words) {
    const usable = await wider('name', 50, 'P856|P749|P127|P137|P1278')
    const names = new Map(rows.map((x) => [x.id, x.match?.text ?? x.label]))
    const isSame = (x) => plain(names.get(x.id) ?? x.label) === plain(query)
    const rank = (x) => {
      if (!usable.some((y) => y.id === x.id)) return 3
      return named.slice(0, 6).includes(x) ? 0 : isSame(x) ? 1 : 2
    }
    return [...named, ...usable.filter((x) => !names.has(x.id) && isSame(x))]
      .sort((a, b) => rank(a) - rank(b))
      .slice(0, 10)
  }
  // An official name often finds nothing, or only a court case or a duplicate that spells it out.
  // Look for its words in items that trace can use and that look like a company. They have a
  // headquarters, a legal form or a stock listing, or are classed as a business or company.
  if (!words || named.length > 1 || (named.length && words === query)) return named
  const others = await wider(
    'words',
    6,
    'P856|P749|P127|P1278',
    'P159|P1454|P414|P31=Q4830453|P31=Q783794',
  )
  return [...named, ...others.filter((x) => !named.some((y) => y.id === x.id))].slice(0, 6)
}

export async function collect(ids, get = read) {
  if (!ids.length || ids.length > 4 || !ids.every(itemId) || new Set(ids).size !== ids.length)
    throw Error('Choose 1–4 distinct Wikidata IDs, e.g. Q2283')
  const items = [],
    registry = [],
    gaps = []
  for (const id of ids) {
    try {
      const item = parseItem(
        id,
        await get('https://www.wikidata.org/wiki/Special:EntityData/' + id + '.json'),
      )
      items.push(item)
      if (item.skipped) gaps.push({ id, reason: item.skipped + ' unsupported statement(s)' })
    } catch (e) {
      gaps.push({ id, reason: failure(e) })
    }
  }
  const leis = new Set(
    items.flatMap((i) =>
      i.facts.filter((f) => f.kind === 'lei' && !f.excluded).map((f) => f.value),
    ),
  )
  for (const [index, id] of [...leis].entries()) {
    if (index >= 4) {
      gaps.push({ id: 'GLEIF', reason: 'Stopped after four LEI lookups' })
      break
    }
    try {
      registry.push(parseRegistry(id, await get('https://api.gleif.org/api/v1/lei-records/' + id)))
    } catch (e) {
      gaps.push({ id, reason: failure(e) })
    }
  }
  return { ids, items, registry, gaps, checkedAt: new Date().toISOString() }
}

// Statements lead to items by number. Ask for the names of those that nobody selected.
// They are no evidence, and without them the report still holds.
export async function withNames(records, get = read) {
  const others = records.items
    .flatMap((i) => i.facts)
    .filter((f) => itemId(f.value) && !records.ids.includes(f.value))
    .sort((a, b) => !!a.excluded - !!b.excluded)
    .map((f) => f.value)
  const ids = [...new Set(others)].slice(0, 50)
  if (!ids.length) return records
  const data = await get(
    'https://www.wikidata.org/w/api.php?' +
      new URLSearchParams({
        action: 'wbgetentities',
        ids: ids.join('|'),
        props: 'labels',
        format: 'json',
      }),
  ).catch(() => {})
  const names = Object.fromEntries(ids.map((id) => [id, label(data?.entities?.[id]) || id]))
  return { ...records, names }
}

export function failure(e, otherwise = 'Record unavailable or invalid') {
  return /^HTTP \d{3}$|^Could not reach |^Wikidata could not answer: /.test(e.message)
    ? e.message
    : otherwise
}
