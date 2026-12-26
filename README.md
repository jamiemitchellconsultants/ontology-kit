# Ontology Kit

Installs a self-contained domain-ontology discipline into any git repository: a canonical
vocabulary file, an agent protocol, and a deterministic CI check that fails the build when prose
drifts from it. Optionally, an advisory model-assisted reviewer, a separate blocking semantic
review pilot, and enum lock tests.

See [docs/how-it-works.md](docs/how-it-works.md) for what the mechanism is and what it does and
does not catch.

## Installing via an AI agent

If you were pointed at this repository with a short prompt — "add the ontology kit to this repo" —
follow [docs/ai-agent-install.md](docs/ai-agent-install.md) instead of the manual steps below. It
covers the same install-and-seed path end to end, written for minimal back-and-forth with the
person who gave you the prompt.

## Install into a repository

```bash
npx github:jamiemitchellconsultants/ontology-kit --target /path/to/repo --dry-run
npx github:jamiemitchellconsultants/ontology-kit --target /path/to/repo
```

`npx` fetches the kit from GitHub and runs its installer, so it needs Node 18 or later and git. To
pin a release, add its tag, as in `github:jamiemitchellconsultants/ontology-kit#v0.1.1`. From a
checkout of the kit, `node bin/install-ontology.mjs` takes the same options.

| Option | Effect |
|---|---|
| `--target <repo>` | **Required.** The repository to install into. Must already be a git repository. |
| `--project-name <name>` | Name used in the ontology's title. Defaults to the target directory's name. |
| `--ontology-path <path>` | Where the ontology file goes. Defaults to `docs/ontology.md`. Must be repository-relative, with no `..` segment. |
| `--default-branch <name>` | Branch the workflows' `push` triggers fire on. Defaults to the remote's default branch (`origin/HEAD`), else the target's current branch, else `main`. The installer prints the branch it chose and where it came from. |
| `--with-drift-review` | Also install the advisory semantic reviewer, its tests, workflow and runbook. It authenticates with a short-lived Keycloak token (OIDC client credentials) or a legacy static key; see the installed runbook. Requests are budgeted at 200,000 characters by default; set the repository variable ONTOLOGY_MAX_REQUEST_CHARS to change it. |
| `--with-semantic-review` | Install the opt-in blocking semantic reviewer, its trusted workflows, tests and [setup runbook](templates/docs/ontology-semantic-review.md). The shipped config stays disabled until maintainers activate it. |
| `--with-semantic-index` | Install checkout-local semantic search, GitHub Release snapshot commands, the [setup reference](templates/docs/semantic-index.md), and a semantic index protocol block in the agent instruction file. |
| `--with-source-graph` | Install the opt-in source graph checker, reader, workflow and [runbook](templates/docs/source-knowledge-graph.md). |
| `--source-graph-root <path>` | Select the graph root and enable source graph installation. |
| `--with-enum-tests <lang>` | Also install a worked-example enum lock test: `csharp`, `typescript`, or `python`. Installed with a `.example` suffix — see [Then seed it](#then-seed-it). |
| `--dry-run` | Print the file plan and exit without writing. |
| `--force` | Overwrite existing **kit-owned** files — the scripts and CI workflows. Never touches adopter-owned files (`ontology.config.json`, the ontology document, the enum test); this is the correct way to upgrade an installed repository. |
| `--reset-content` | Also overwrite adopter-owned files, discarding their content back to the shipped templates. Destructive — only for someone who genuinely wants to start over. |
| `--help` | Print usage and exit 0. |

A core install writes:

```
scripts/ontology-config.mjs
scripts/owl-ontology.mjs
scripts/build-ontology.mjs
scripts/check-ontology-terms.mjs
ontology.config.json
docs/ontology.md
.github/workflows/ontology-lint.yml
```

and splices an "Ontology protocol" section into the repository's `AGENTS.md` (or `CLAUDE.md`, or a
new `AGENTS.md`) between HTML comment markers. Re-running updates that section in place, so an
upgrade is one command. If the agent file already has a hand-written "## Ontology protocol"
section with no markers, the installer refuses rather than adding a second, contradictory copy —
remove or mark the existing section first.

## Then seed it

The installer writes the mechanism, not the content. Filling in the ontology means reading the
repository and cataloguing what it already calls things. The `ontology-setup` skill in
[skills/ontology-setup](skills/ontology-setup/SKILL.md) does that, and triages the first check run.

Without the skill, the manual path is: edit `docs/ontology.md`, delete the sections and example
rows that do not apply, update `sections` in `ontology.config.json` to match, then run
`node scripts/check-ontology-terms.mjs` and work through what it reports.

## Optional semantic review pilot

After seeding the ontology, install the pilot with `--with-semantic-review` and follow its
[runbook](templates/docs/ontology-semantic-review.md). Requests are budgeted at 200,000 characters by default, shared with the drift reviewer: set the repository variable ONTOLOGY_MAX_REQUEST_CHARS to change it. An ontology still too large for the budget is reported as a non-blocking too-large result naming that variable. Each request carries the matched `OntologyProjection` by default. It includes the ontology entries selected by that piece of the file, their relationships, and a name index grouped by section, read from `ontology.ttl`. Set `semanticReview.projection: "full"` to restore the whole ontology. The runbook explains both modes. The model and endpoint are configured in the
adopter-owned `ontology.config.json` on the default branch; the model credential (a Keycloak client secret for
short-lived OIDC tokens, or a legacy static key) is an Actions environment secret restricted to
that branch. The reviewer runs from trusted default-branch code
and assesses complete changed Markdown files. Findings can block merge through the fixed
`ontology/semantic-match` status. Missing coverage is visible and permits merge unless the current
run also has an active finding.

## Optional semantic repository index

Install `--with-semantic-index` to search approved code, tests, and docs from a Git commit. The repository owner supplies an OpenAI-compatible embedding endpoint in the committed `semanticIndex` settings. Each checkout stores its vectors in the Git-ignored `.ontology-index/` directory. Developers can share a snapshot through a GitHub Release and reuse its source embeddings in another checkout. See the [setup reference](templates/docs/semantic-index.md) for configuration and commands.

## Optional source knowledge graph

The source graph records repository facts, their evidence and declared coverage at a Git revision. Install it explicitly with `--with-source-graph`; use `--source-graph-root <path>` to choose its location. This adds local reader, checker and Markdown renderer scripts, an agent protocol, read-only workflows and starter graph files. For an existing Markdown-only ontology, run `node scripts/build-ontology.mjs` and commit the resulting Turtle source first.

Read the current graph in the generated Markdown, by default `docs/source-knowledge-graph/README.md`, and follow a claim's evidence link to assess its accuracy. To start from an ontology term, run `node scripts/query-source-graph.mjs concept <term>`: it lists the graph nodes that denote the term and the source elements that implement it, offline. The installed agent protocol tells agents to look terms up before naming code and to record what they build in the graph in the same change; the runbook's "Authoring graph entries" section guides requests to add or refine an entry. Set `sourceGraph.repositoryUrl` in `ontology.config.json` to the repository's HTTPS browser URL (for example `https://github.com/owner/repository`); GitHub Enterprise hosts are supported. Set `sourceGraph.markdownPath` to override the output with another `.md` file inside the graph root. The operating guide remains separate at `docs/source-knowledge-graph.md`.

Commit the canonical source first, run `node scripts/render-source-graph.mjs`, then review, stage and validate the output with `node scripts/render-source-graph.mjs --check --staged` before committing the document in the same PR. The Markdown describes the whole current state and is never hand-edited. Evidence and Turtle links pin the validated source commit, so advancing the branch cannot change their meaning. CI checks freshness without writing documents. Require both `source-graph` and `source-graph-markdown` in branch protection when adopting this workflow. A passing check shows structural validity and a current rendering; maintainers judge whether claims are true. See the [source graph runbook](templates/docs/source-knowledge-graph.md) for the complete sequence and source-snapshot recovery.

## Optional graph naming review

The graph naming review is an opt-in, model-assisted check that compares the names of added or changed graph nodes with the proposed ontology and reports likely mismatches on the pull request. Results take effect only when someone with write access accepts them; they can also reject a result with a reason or defer it to an issue, in one `/graph-naming` comment. Install it with `--with-source-graph --with-graph-naming-review`, then enable `sourceGraph.namingReview` in `ontology.config.json` on the default branch. It reuses the semantic reviewer's environment and secrets and publishes the fixed `ontology/graph-naming` status; the source-graph check itself stays offline and unchanged. See the [graph naming runbook](templates/docs/graph-naming-review.md).

## Then, consider Narrative

This repository — ontology-kit itself — also uses [Project
Narrative](https://github.com/jamiemitchellconsultants/Narrative): a deterministic, review-first
decision history, complementary to the vocabulary discipline this kit installs. It is a separate
tool, not part of this kit, and installing the ontology mechanism never sets it up on its own.

If you'd like it too, set it up by following the instructions in the [Project Narrative
repository](https://github.com/jamiemitchellconsultants/Narrative).

## Upgrading an installed repository

Re-run the installer with `--force`. The scripts and CI workflows are identical in every
repository, so `--force` replaces them wholesale — a script fix becomes a one-command upgrade.
`--force` never touches `ontology.config.json`, `docs/ontology.md` (or wherever `--ontology-path`
points), or the enum test: those are yours, and an upgrade must not silently revert your seeded
ontology or your reasoned allowlist.

An upgrade that changes the source graph schema leaves the generated graph Markdown stale, so the render check fails until you run `node scripts/render-source-graph.mjs` and commit the result in the same pull request.

If you genuinely want the adopter-owned templates back — starting over, say — pass
`--reset-content` as well. It is destructive: it discards your ontology content and your allowlist
back to the blank shipped templates, so use it deliberately, not as a matter of routine.

## Independence

Installing copies files and creates no dependency on this repository. There is no shared
vocabulary, registry, server, or runtime link. Two repositories that install this have no
relationship to each other.

## Developing the kit

```bash
npm test
```

`node --test` over the test files in the repository, including the shipped tests in
`templates/scripts/`. No dependencies.

## License

[MIT](LICENSE)
