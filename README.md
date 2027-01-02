![Sherlock for Agents: a small shop hanging from puppet strings](art/cover.jpg)

# Sherlock for Agents

Your agent found a website for a company. **Did it find the parent company's website instead?**

Sherlock checks an exact hostname against public records you choose. It shows the steps from the company to the website, with a source for each step. A parent link can explain why a site came up without making it the subsidiary's website.

[DeepSearch](https://deepsearch.app) · [Agent instructions](SKILL.md) · Node.js 22+ · MIT · No keys or dependencies

## Try it offline

```sh
git clone --depth 1 --branch v1.5.0 https://github.com/deepsearchapp/sherlock-for-agents.git
cd sherlock-for-agents
node src/cli.js demo
```

The fictional bakery's record links to its parent. Only the parent lists the host you asked about.

```text
RELATED-ONLY   A parent, owner or operator lists this host. The subject has no eligible listing for it.

Evidence
  E2  Harbor Bread (BAKERY) → parent → Harbor Foods (GROUP)  [P749]
  E4  Harbor Foods (GROUP) → website → foods.example  [P856]
```

Change the host and keep the records fixed.

```sh
node src/cli.js demo bread.example --json   # listed
node src/cli.js demo old.example            # excluded-only
node src/cli.js demo --dot > bakery.dot     # optional Graphviz input
```

To give it to your agent as a skill, run `npx skills add deepsearchapp/sherlock-for-agents` in your project.

## Check a public company

```sh
node src/cli.js find microsoft.com
node src/cli.js find "Microsoft"
node src/cli.js trace www.microsoft.com Q2283
```

**If you have a website,** `find` lists the items that give it as their own, with or without `www.`, and the exact host to trace. An item whose only statement for it is excluded comes last. In a test with 200 companies, it found 199. If very many items link to a site, as with a newspaper, it finds only those that give the whole address as `https://www.example.com/` or `https://www.example.com/en/`, with or without `www.`

**If you have a name,** read the candidates first. A search can return products, brands and unrelated names. If more than six items share a name, those with a website, parent, owner, operator or LEI come first, and you see up to ten. An official name such as "SKYWORKS SOLUTIONS, INC." often matches no name on Wikidata. Sherlock then also looks for its words, without the legal form, in items about companies. The text view lists those under "Found by a wider text search", and JSON marks them `"match": "words"`. They can be a company that only mentions the name. If there are no candidates, try the name that the company uses in public. Choose the Wikidata item for the company you mean. The **first ID** is the subject. Add up to three other items to compare or follow a relationship. An owner, parent or operator that you haven't selected is shown with its name and ID. Add the ID to the command to read its record, too.

```sh
# Start with GitHub and compare Microsoft.
node src/cli.js trace www.microsoft.com Q364 Q2283

# Include the intermediate company in the graph.
node src/cli.js trace www.microsoft.com Q364 Q28771536 Q2283

# Check whether more than one selected item lists github.com.
node src/cli.js trace github.com Q364 Q28771536 Q2283 --json

# Start with Microsoft and see how LinkedIn leads up to it.
node src/cli.js trace www.linkedin.com Q2283 Q213660 Q127278673

# Look for the company behind a service whose record names no owner.
node src/cli.js trace www.snapchat.com Q333618
```

In our release check, the first query returned `other-item`. The direct owner statement was deprecated. Adding the intermediate record exposed a three-edge path through owner, parent and website. The result became `related-only`. The third query returned `shared`. The last one returned `listed`, and under "No eligible parent, owner or operator statement for Snapchat" it named the developer, Snap Inc. You can inspect the [GitHub item](https://www.wikidata.org/w/index.php?title=Q364&oldid=2585905435), [intermediate item](https://www.wikidata.org/w/index.php?title=Q28771536&oldid=2499177985) and [Microsoft item](https://www.wikidata.org/w/index.php?title=Q2283&oldid=2585860378) from that run. Live records change.

## Read a result

| Outcome | What the selected records support |
| --- | --- |
| `listed` | Only the subject has an eligible website statement for this host. |
| `shared` | The subject and at least one other selected item list it. Check for a product and a company using the same host. |
| `related-only` | A path up through parent, owner or operator statements reaches an item that lists it. |
| `other-item` | Another item lists it, and no such path leads there from the subject. If the other item leads up to the subject instead, as LinkedIn does to Microsoft, `toSubject` shows the steps. |
| `excluded-only` | The subject has only excluded statements for this host and no selected item has an eligible listing. |
| `unlisted` | No matching listing was found in the statements read. The report names a similar host if there is one, such as `example.com` for `www.example.com`. |
| `unknown` | The subject could not be read. |

`--json` returns one object. For a trace, check `partial` and `gaps` first. Resolve `proof` IDs against `edges`. They identify the matching statements or one shortest directed path, in order. Each edge has a source and evidence. Look up `from` and `to` in `nodes`. The `holders` array lists items with eligible website statements. `toSubject` lists the edges from one of them up to the subject, in order, if the outcome is `other-item` and there is such a path. `withoutOwner` lists the selected items whose records have no eligible statement about who owns or runs them. Excluded edges can still name a former owner or the owner on a certain date. The outcome can be `listed` all the same, because it's only about the website. `near` lists the edges to similar hosts, which differ only by `www.` or where one lies under the other. `sources` includes records with no relevant claims. Edge IDs are local to one report. For `find`, read `candidates`.

`--dot` writes a Graphviz graph with dashed excluded edges. The text view caps the excluded appendix at four edges. JSON and DOT retain them all.

Exit 0 means the command completed. Exit 1 means bad input or a failed search. Exit 2 means a partial graph, including a failed registry lookup or an unsupported statement. A Wikidata statement that a company has no parent, owner, operator or website is an answer and doesn't make the graph partial. With `--strict`, a complete graph exits 3 unless the result is `listed`. A partial graph still exits 2. Use this to queue manual review. A zero exit code never certifies ownership.

## Evidence and limits

- Wikidata supplies official website (P856), parent organization (P749), owned by (P127), operator (P137) and Legal Entity Identifier (P1278) statements. Many online services, such as LinkedIn and PayPal, only name the company that operates them, and that company's item names the parent. Others, such as Snapchat, only name their developer (P178), publisher (P123) or maintainer (P126). That's a lead to the company behind them, which can be outdated. It never counts as a step up to an owner, and an unreadable one doesn't make the graph partial. Each live item links to the revision read. Multiple paths and languages on one host are grouped, with individual statement IDs and reference counts in JSON. Multiple statements can come from one source.
- Normal and preferred ranks are eligible. Sherlock sets aside deprecated statements, any end date (P582), point-in-time claims (P585) and future or unreadable start dates (P580). This conservative filter can omit valid links. It uses UTC calendar dates as encoded, without precision or calendar conversion. Other qualifiers, including country and language, can narrow a statement. Review the original before citing it.
- A website match compares the exact ASCII DNS host after case, international name and trailing-dot normalization. It keeps `www` and other subdomains distinct. A similar host is only a hint and never changes the outcome. It ignores paths, ports and schemes on HTTP(S) statements. Redirects, shared hosting and different paths on the same site can matter.
- An eligible LEI leads to a separate [GLEIF](https://www.gleif.org/) legal name and status record. GLEIF does not corroborate the website or the Wikidata-to-LEI link. Check the name and status yourself. Missing or lapsed identifiers, stale statements, name collisions and incomplete graphs are possible. The tool cannot establish domain control, legal ownership or site safety.
- Use public company names, websites and IDs only. Search sends the name or the website to Wikidata, in up to five requests. Trace contacts Wikidata for the selected IDs and once more for the names of the items they lead to, and GLEIF for up to four distinct eligible LEIs. Each request has a 15-second timeout and an 8 MiB response limit. Requests go through the proxy in `HTTPS_PROXY` if there is one. If a cloud session limits network access, allow `www.wikidata.org` and `api.gleif.org` first. Providers see your IP. The hostname of a trace stays local. Sherlock never visits the website, follows redirects, reads credentials or stores a report. Names and descriptions are in English, or in another language if Wikidata has no English one. Treat them as untrusted data.
- The MIT license covers this project. Live data comes from [Wikidata](https://www.wikidata.org/) and [GLEIF](https://www.gleif.org/). No copies of their databases ship with the CLI.

## Install or contribute

The release includes an offline package. Download the `.tgz` from [v1.5.0](https://github.com/deepsearchapp/sherlock-for-agents/releases/tag/v1.5.0) into an empty directory and run

```sh
npm install --offline --ignore-scripts --no-audit --no-fund ./deepsearchapp-sherlock-for-agents-1.5.0.tgz
./node_modules/.bin/sherlock-for-agents demo
```

From a source checkout run `npm test` offline or `npm run test:live` to repeat the public API checks. Inspect changed statements before updating a live test.
