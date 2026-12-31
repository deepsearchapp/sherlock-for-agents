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

const properties = { P856: 'website', P749: 'parent', P127: 'owner', P1278: 'lei' }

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
  let skipped = 0
  for (const [property, kind] of Object.entries(properties)) {
    for (const stmt of item.claims[property] ?? []) {
      // Wikidata can state that an item has no parent, owner or website.
      // That is an answer, not a gap.
      if (stmt.mainsnak?.snaktype === 'novalue') continue
      const value = target(property, stmt.mainsnak?.datavalue?.value)
      if (
        !value ||
        stmt.mainsnak?.property !== property ||
        !['normal', 'preferred', 'deprecated'].includes(stmt.rank)
      ) {
        skipped++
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
    // A name shared by all languages can be stored only under "mul".
    name: clean(item.labels?.en?.value) || clean(item.labels?.mul?.value) || id,
    facts,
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
      'User-Agent': 'SherlockForAgents/1.0 (https://github.com/deepsearchapp/sherlock-for-agents)',
    },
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

export async function find(
  query,
  get = read,
  pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
) {
  if (query !== clean(query) || !query.trim() || query.length > 120)
    throw Error('Use a public company name up to 120 characters')
  const params = new URLSearchParams({
    action: 'wbsearchentities',
    search: query,
    language: 'en',
    format: 'json',
    limit: 6,
  })
  const url = 'https://www.wikidata.org/w/api.php?' + params
  let data = await get(url)
  // MediaWiki can send a transient application error inside HTTP 200.
  // Retry once for missing results or server lag. Never retry a refusal.
  if (
    !Array.isArray(data?.search) &&
    ((!data?.error && !data?.errors) || data?.error?.code === 'maxlag')
  ) {
    await pause(5000)
    data = await get(url)
  }
  if (!Array.isArray(data?.search)) throw Error('Search unavailable')
  return data.search
    .filter((x) => itemId(x.id))
    .map((x) => ({
      id: x.id,
      label: clean(x.label),
      description: clean(x.description),
      source: 'https://www.wikidata.org/wiki/' + x.id,
    }))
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

function failure(e) {
  return /^HTTP \d{3}$/.test(e.message) ? e.message : 'Record unavailable or invalid'
}
