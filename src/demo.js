// Reserved .example hosts and deliberately non-Wikidata IDs.
export function demo() {
  const fact = (kind, value, excluded = null) => ({
    kind,
    value,
    excluded,
    property: kind === 'website' ? 'P856' : 'P749',
  })
  return {
    fictional: true,
    checkedAt: null,
    ids: ['BAKERY', 'GROUP'],
    registry: [],
    gaps: [],
    items: [
      {
        id: 'BAKERY',
        name: 'Harbor Bread',
        source: 'demo:bakery',
        facts: [
          fact('website', 'bread.example'),
          fact('parent', 'GROUP'),
          fact('website', 'old.example', 'end-qualified'),
        ],
      },
      {
        id: 'GROUP',
        name: 'Harbor Foods',
        source: 'demo:group',
        facts: [fact('website', 'foods.example')],
      },
    ],
  }
}
