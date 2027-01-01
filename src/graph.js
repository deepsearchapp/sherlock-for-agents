import { leadKinds } from './records.js'

const upward = ['parent', 'owner', 'operator']
const leadsUp = (edge) => upward.includes(edge.kind)

// The shortest way up from one of the items, only through explicitly selected parents, owners or operators.
function relatedPath(items, goals, edges) {
  const queue = items.map((id) => ({ id, path: [] }))
  const seen = new Set(items)
  for (const { id, path } of queue) {
    for (const edge of edges) {
      if (edge.from !== id || !leadsUp(edge) || seen.has(edge.to)) continue
      const next = [...path, edge.id]
      if (goals.includes(edge.to)) return next
      seen.add(edge.to)
      queue.push({ id: edge.to, path: next })
    }
  }
  return []
}

// Two hosts that differ only by "www.", or where one lies under the other.
function similar(a, b) {
  const [x, y] = [a, b].map((host) => '.' + host.replace(/^www\./, ''))
  return x.endsWith(y) || y.endsWith(x)
}

export function build(host, records) {
  const { ids, items, registry, names = {}, gaps, checkedAt, fictional = false } = records
  const subject = ids[0]
  const nodes = new Map(),
    groups = new Map()
  const node = (id, type, label = id) => {
    if (!nodes.has(id) || label !== id) nodes.set(id, { id, type, label })
  }
  node(host, 'host')
  for (const id of ids) node(id, 'item')
  for (const item of items) {
    node(item.id, 'item', item.name)
    for (const fact of item.facts) {
      const { kind, value, excluded, ...evidence } = fact
      node(value, kind === 'website' ? 'host' : kind === 'lei' ? 'lei' : 'item', names[value])
      const key = [item.id, kind, value, excluded].join('|')
      if (!groups.has(key))
        groups.set(key, {
          from: item.id,
          kind,
          to: value,
          excluded,
          source: item.source,
          evidence: [],
        })
      groups.get(key).evidence.push(evidence)
    }
  }
  const edges = [...groups.values()]
  for (const r of registry) {
    const to = 'legal:' + r.id
    node(to, 'legal-name', r.name)
    edges.push({
      from: r.id,
      kind: 'registered-name',
      to,
      source: r.source,
      excluded: null,
      evidence: [{ entityStatus: r.entityStatus, registration: r.registration }],
    })
  }
  edges.forEach((e, n) => {
    e.id = 'E' + (n + 1)
  })
  const usable = edges.filter((e) => !e.excluded)
  const matches = usable.filter((e) => e.kind === 'website' && e.to === host)
  const holders = matches.map((e) => e.from)
  const direct = matches.find((e) => e.from === subject)
  const path = direct ? [] : relatedPath([subject], holders, usable)
  const last = edges.find((e) => e.id === path.at(-1))?.to
  const historical = edges.filter(
    (e) => e.excluded && e.from === subject && e.kind === 'website' && e.to === host,
  )
  let outcome
  if (!items.some((i) => i.id === subject)) outcome = 'unknown'
  else if (direct) outcome = holders.length > 1 ? 'shared' : 'listed'
  else if (path.length) outcome = 'related-only'
  else if (matches.length) outcome = 'other-item'
  else if (historical.length) outcome = 'excluded-only'
  else outcome = 'unlisted'
  const near = direct
    ? []
    : usable.filter((e) => e.kind === 'website' && e.to !== host && similar(e.to, host))
  // The subject can also own the item that lists the host. That listing stays the other item's.
  const toSubject = outcome === 'other-item' ? relatedPath(holders, [subject], usable) : []
  // A listing says nothing about who owns or runs the site. Name the records that don't say it either.
  const withoutOwner = items
    .filter(
      (i) =>
        !i.none?.some((kind) => upward.includes(kind)) &&
        !usable.some((e) => e.from === i.id && leadsUp(e)),
    )
    .map((i) => i.id)
  const proof = direct
    ? matches.map((e) => e.id)
    : last
      ? [...path, matches.find((e) => e.from === last).id]
      : [...matches, ...historical].map((e) => e.id)
  return {
    schema: 1,
    fictional,
    checkedAt,
    host,
    subject,
    selected: ids,
    outcome,
    holders,
    proof,
    toSubject,
    withoutOwner,
    near: near.map((e) => e.id),
    partial: gaps.length > 0,
    gaps,
    nodes: [...nodes.values()],
    edges,
    sources: [...items, ...registry].map(({ id, source }) => ({ id, source })),
    limit:
      'Website listings are Wikidata claims. An LEI record names a legal entity. Neither establishes domain control or safety.',
  }
}

const summary = {
  listed: 'The subject lists this exact host.',
  shared: 'Several selected items list this host, including the subject.',
  'related-only':
    'A parent, owner or operator lists this host. The subject has no eligible listing for it.',
  'other-item': 'Another item lists this host. No eligible path from the subject was found.',
  above: 'Another item lists this host. The subject is above it as a parent, owner or operator.',
  'excluded-only': 'Only excluded statements link this subject to the host.',
  unlisted: 'No eligible listing for this host in the records read.',
  unknown: 'The subject could not be checked.',
}

export function render(g) {
  const labels = new Map(g.nodes.map((n) => [n.id, n.label]))
  const label = (id) =>
    id.startsWith('legal:')
      ? labels.get(id)
      : labels.get(id) === id
        ? id
        : labels.get(id) + ' (' + id + ')'
  const lines = [
    g.fictional ? 'FICTIONAL EXAMPLE' : g.checkedAt,
    label(g.subject) + '  /  ' + g.host,
    (g.partial ? 'PARTIAL · ' : '') +
      g.outcome.toUpperCase() +
      '   ' +
      summary[g.toSubject.length ? 'above' : g.outcome],
  ]
  for (const gap of g.gaps) lines.push('! ' + gap.id + '  ' + gap.reason)
  function line(e) {
    const info = e.evidence[0]
    const detail = info.property
      ? info.property + (e.evidence.length > 1 ? ' ×' + e.evidence.length : '')
      : [info.entityStatus, info.registration].join(' / ')
    return (
      '  ' +
      e.id +
      '  ' +
      label(e.from) +
      ' → ' +
      e.kind +
      ' → ' +
      label(e.to) +
      '  [' +
      detail +
      ']' +
      (e.excluded ? '  excluded (' + e.excluded + ')' : '')
    )
  }
  const listed = (ids) => ids.map((id) => line(g.edges.find((e) => e.id === id)))
  if (g.proof.length) lines.push('', 'Evidence', ...listed(g.proof))
  const shown = [...g.proof, ...g.toSubject]
  if (g.toSubject.length) lines.push('', 'From that item up to the subject', ...listed(g.toSubject))
  else
    for (const id of [g.subject, ...(g.outcome === 'other-item' ? g.holders : [])]) {
      if (!g.withoutOwner.includes(id)) continue
      const leads = g.edges
        .filter((e) => e.from === id && leadKinds.includes(e.kind) && !e.excluded)
        .map((e) => e.id)
      lines.push(
        '',
        'No eligible parent, owner or operator statement for ' + label(id),
        ...listed(leads),
      )
      shown.push(...leads)
    }
  if (g.near.length) lines.push('', 'Similar host, not the one you asked for', ...listed(g.near))
  shown.push(...g.near)
  const others = g.edges.filter((e) => !shown.includes(e.id))
  const rest = others.filter((e) => !e.excluded)
  const ignored = others.filter((e) => e.excluded)
  if (rest.length) lines.push('', 'Other statements', ...rest.map(line))
  if (ignored.length) {
    lines.push('', 'Excluded statements', ...ignored.slice(0, 4).map(line))
    if (ignored.length > 4) lines.push('  + ' + (ignored.length - 4) + ' more in --json')
  }
  lines.push('', 'Sources', ...g.sources.map((s) => '  ' + s.id + '  ' + s.source), '', g.limit)
  return lines.join('\n')
}

export function dot(g) {
  const q = JSON.stringify
  const lines = [
    'digraph Sherlock {',
    '  rankdir=LR;',
    '  graph [label=' +
      q(
        [g.fictional && 'Fictional', g.partial && 'Partial', g.outcome, g.limit]
          .filter(Boolean)
          .join(' · '),
      ) +
      '];',
  ]
  for (const n of g.nodes) {
    lines.push(
      '  ' +
        q(n.id) +
        ' [label=' +
        q(n.label) +
        ',shape=' +
        (n.type === 'host' ? 'box' : 'ellipse') +
        (n.id === g.subject || n.id === g.host ? ',penwidth=3' : '') +
        '];',
    )
  }
  for (const e of g.edges) {
    lines.push(
      '  ' +
        q(e.from) +
        ' -> ' +
        q(e.to) +
        ' [label=' +
        q(e.id + ' ' + e.kind + (e.excluded ? ' (' + e.excluded + ')' : '')) +
        ',tooltip=' +
        q(e.source) +
        (e.excluded
          ? ',style=dashed'
          : [...g.proof, ...g.toSubject].includes(e.id)
            ? ',penwidth=3'
            : '') +
        '];',
    )
  }
  return lines.join('\n') + '\n}'
}
