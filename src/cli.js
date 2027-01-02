#!/usr/bin/env node
import './proxy.js'
import { parseArgs } from 'node:util'
import { hostname, collect, failure, find, withNames } from './records.js'
import { demo } from './demo.js'
import { build, render, dot } from './graph.js'

const usage = `Sherlock for Agents 1.5.0

  sherlock-for-agents demo [foods.example] [--json | --dot] [--strict]
  sherlock-for-agents find "company name" [--json]
  sherlock-for-agents find HOST [--json]
  sherlock-for-agents trace HOST SUBJECT [ITEM ...] [--json | --dot] [--strict]

Use 1–4 Wikidata IDs. The first is the subject. Example:
  sherlock-for-agents trace www.microsoft.com Q2283
Exit 1 on error, 2 on incomplete data, 3 for a strict result other than listed.`

const args = process.argv.slice(2)
const json = args
  .slice(0, args.includes('--') ? args.indexOf('--') : args.length)
  .includes('--json')
try {
  const {
    positionals: [command, ...params],
    values,
  } = parseArgs({
    args,
    allowPositionals: true,
    options: Object.fromEntries(
      ['json', 'dot', 'strict', 'help', 'version'].map((k) => [k, { type: 'boolean' }]),
    ),
  })
  if (values.json && values.dot) throw Error('Choose --json or --dot')
  if (values.help || !args.length) console.log(usage)
  else if (values.version) console.log('1.5.0')
  else if (command === 'find') {
    if (params.length !== 1 || values.dot || values.strict)
      throw Error('Use find "company name" or find HOST [--json]')
    const candidates = await find(params[0]).catch((e) => {
      throw Error('Search failed. ' + failure(e, 'Check the public name and Wikidata availability.'))
    })
    // Trace needs the exact host.
    const site = ({ hosts }) => {
      if (!hosts) return []
      return [hosts.length ? 'lists ' + hosts.join(' and ') : 'only an excluded statement lists it']
    }
    const lines = (match) =>
      candidates
        .filter((c) => c.match === match)
        .map((c) => [c.id, c.label, c.description, ...site(c), c.source].join('  '))
    const wider = lines('words')
    if (wider.length) wider.unshift('Found by a wider text search')
    console.log(
      json
        ? JSON.stringify({ schema: 1, candidates }, null, 2)
        : [...lines('website'), ...lines('name'), ...wider].join('\n') || 'No candidates',
    )
  } else {
    if (!['trace', 'demo'].includes(command) || (command === 'demo' && params.length > 1))
      throw Error('See --help for usage')
    const host = hostname(params[0] ?? (command === 'demo' ? 'foods.example' : ''))
    const records = command === 'demo' ? demo() : await withNames(await collect(params.slice(1)))
    const graph = build(host, records)
    console.log(json ? JSON.stringify(graph, null, 2) : values.dot ? dot(graph) : render(graph))
    if (graph.partial) process.exitCode = 2
    else if (values.strict && graph.outcome !== 'listed') process.exitCode = 3
  }
} catch (e) {
  const message = e.code?.startsWith('ERR_PARSE_ARGS')
    ? 'Invalid options. See --help.'
    : String(e.message)
        .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
        .slice(0, 180)
  console.error(json ? JSON.stringify({ error: message }) : message)
  process.exitCode = 1
}
// A proxy can keep the connection of a request that timed out for minutes, and Node.js would wait for that.
process.stdout.write('', () => process.exit())
