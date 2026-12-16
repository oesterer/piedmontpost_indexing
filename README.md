# Piedmont Post indexing

This repository contains offline newspaper indexing and automation. The public search website lives separately in **[piedmontpost](https://github.com/oesterer/piedmontpost)** and is served at **https://oesterer.github.io/piedmontpost/**.

## Alternative parser

An opt-in Python/pdfplumber parser is available; **Swift remains the default**. The scheduled GitHub workflow still uses Swift/macOS.

Install the alternative using Python 3.11+:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements-python.txt
npm run test:python
```

If `python3` is macOS's older system Python, use your newer interpreter to create the environment, such as `/opt/homebrew/bin/python3`. Package downloads were blocked during implementation, so the real-PDF tests must be run after installation before switching production.

Try the local sample without changing any cache or public index:

```sh
.venv/bin/python scripts/index-pdfs.py --extract-one \
  "10-21-26 Post v2 - Web.pdf" /tmp/oct21-python.json \
  "https://example.org/original-issue.pdf" 2026-10-21
```

That URL is test metadata; substitute the real PDF URL before using output in production. To compare online extraction in isolated, ignored directories:

```sh
npm run index:archive -- --parser python --browser-channel chrome \
  --cache-dir cache-python --output-dir output-python
```

After reviewing results, use the primary cache intentionally:

```sh
# Incremental update: reuse existing cache; process new or failed issues.
npm run index:archive -- --parser python --browser-channel chrome

# Re-extract every discovered issue with Python.
npm run index:archive -- --parser python --browser-channel chrome --rebuild

# Verify and copy the primary generated indexes into the website checkout.
npm run verify:indexes
npm run publish:site
```

Parser choice alone does not invalidate successfully cached issues. `verify:indexes` above checks the primary cache/output, not the isolated `cache-python` comparison.

For the complete local update, including Git updates, tests, commits and pushes:

```sh
npm run update:local -- --parser python
# Add --rebuild to re-extract all discovered PDFs.
```

Use `--python /absolute/path/to/python` or `PDF_PYTHON` to select another interpreter. The default is this repository's `.venv` interpreter when available, then `python3`.

See [PYTHON-PARSER.md](PYTHON-PARSER.md) for details, limitations, tests and the Swift dependency audit.

## One-command local update

After committing and pushing your code changes, run `npm run update:local` on your Mac. It updates both checkouts, indexes/verifies PDFs, commits the cache, and pushes generated indexes to the public repository. See [LOCAL-UPDATE.md](LOCAL-UPDATE.md) for prerequisites, flags and recovery.

## Local setup

Keep the repositories side by side:

```text
code/
  piedmontpost/           # public HTML/JS/CSS, manifest.json, indexes/
  piedmontpost_indexing/  # scripts/, tests/, cache/, settings.json
```

The default Swift parser requires macOS with Swift/PDFKit (Xcode Command Line Tools), Node.js 22+, and a browser. The opt-in Python parser supports Linux without Swift; see [PYTHON-PARSER.md](PYTHON-PARSER.md). Install dependencies once:

```sh
cd ../piedmontpost_indexing
npm ci
```

Index new online issues using installed Chrome:

```sh
npm run index:archive -- --browser-channel chrome
npm run verify:indexes
npm run publish:site
```

Enter the archive password at the hidden prompt, or provide `PIEDMONT_ARCHIVE_PASSWORD` through a secret/environment variable. No password is stored in Git. Alternatively install Playwright Chromium with `npx playwright install chromium` and omit `--browser-channel chrome`.

The browser opens in **headed mode by default**, because headless Chrome received HTTP 403 from Wix while headed Chrome worked in local testing. `--headed` remains an explicit option; `--headless` opts into background mode, which requires a site that permits it and can still be rejected by Wix. Headed mode requires a graphical desktop; Linux servers without one need a display or a different execution environment. The GitHub macOS job explicitly uses installed Chrome with `--headed`; successful access from your own computer does not guarantee access from a GitHub runner.

The issue list defaults to `https://www.piedmont-post.com/issues`. Override it with `PIEDMONT_ARCHIVE_URL` or the indexer's `--archive-url URL` option. Discovery reads dated PDF links and dates in the surrounding issue card/table row, including abbreviated month names, image descriptions and HTML date attributes. It collects links before switching year controls or loading more issues.

To check discovery without downloading or parsing PDFs:

```sh
npm run index:archive -- --browser-channel chrome --discover-only
```

This prints the number of weekly links, their date range and a sample. The full list is saved to ignored `cache/discovered-links.json`; existing cached issues and generated search indexes are unchanged. Use this check after Wix layout changes.

The indexer generates data in ignored `output/`. `publish:site` copies only validated generated index files and the manifest into the sibling website checkout; it never modifies frontend code or commits/pushes automatically when run locally. Review and commit the cache here and the generated data in the website repository separately.

To use a different website checkout, set `SEARCH_SITE_DIR` to its absolute path. Set `SEARCH_OUTPUT_DIR` to override `output/`. Tests also use `SEARCH_SITE_DIR` to load the real website JS and worker, avoiding duplicate frontend templates in this repository.

## Cache and incremental behavior

Keep `cache/manifest.json` and `cache/issues/*.json` in Git. They hold successfully extracted page text and detected article titles. A normal run skips PDFs already cached by source URL path. Downloads use a 10-second timeout with two retries; failures are retried on a later run. If a rebuild fails for an already-cached issue, the old text remains available and `refreshFailure` is recorded in its manifest entry. A subsequent normal run retries that issue instead of skipping its older cache; successful extraction clears the flag. Program/parade links are ignored.

A successfully indexed current dated link supersedes an unlisted cached URL for the same date. An old cache JSON may remain for recovery but is excluded from publication. Missing dates and failed replacements remain intact. Two PDFs explicitly listed for the same date remain separate.

The online issue list is **not** the inventory of the complete archive: if Wix removes older links or shows only recent issues, all previously cached issues for other dates remain in the archive and published search indexes. This also applies to `--rebuild`, which refreshes only discovered PDFs. Keep the tracked cache files to preserve this history; issues no longer linked online cannot be recovered from the current list alone.

Compiled Swift binaries, compiler caches, discovery snapshots, lock files, `node_modules/`, and `output/` stay ignored. No PDF copies or page images are published.

To re-extract all discovered issues, including headline detection changes:

```sh
npm run index:archive -- --browser-channel chrome --rebuild
```

To refresh only the newest two discovered weekly PDFs after correcting the issue links in Wix:

```sh
npm run index:archive -- --browser-channel chrome --rebuild-recent 2
npm run verify:indexes
npm run publish:site
```

`--rebuild-recent N` forces fresh download and extraction of the newest N unique weekly PDF URLs, ranked by the current listing date, then URL date, then cached date if needed. It does not depend on Wix link order. Undated PDFs cannot be selected for forced refresh, but still follow normal incremental indexing. Other cached issues remain searchable; new/missing issues and failed refreshes are processed normally, even outside the newest N. A failed refresh preserves its old text and is retried on a later normal run. If fewer than N dated PDFs are discovered, all of those are selected. Do not combine this option with `--rebuild`; `--limit` still caps download attempts if supplied. This option does not validate the listing date against the PDF cover: fix the source listing first.

The full local update command also accepts `npm run update:local -- --rebuild-recent 2`. In GitHub's manual workflow form, set **rebuild_recent** to `2` and leave **rebuild** unchecked; the default `0` keeps ordinary incremental behavior.

To regroup existing text without downloading/extracting PDFs:

```sh
npm run publish:indexes
npm run verify:indexes
npm run publish:site
```

## Automatic quarter grouping

`settings.json` contains only search batch size and memory-cache size:

```json
{
  "batchSize": 20,
  "memoryCacheBytes": 16777216
}
```

There is no manually maintained quarter cutoff. Each publication computes the end of the most recently completed calendar quarter using the newspaper's **America/Los_Angeles** timezone. All dates through that cutoff use quarterly indexes; newer issues use individual weekly indexes.

For example, during October–December 2026, the cutoff is September 30, 2026. Starting January 1, 2027, it becomes December 31, 2026. The next publication automatically consolidates Q4, even if no new PDF was added. The computed date is recorded as `quarterThrough` in `manifest.json` as output metadata, not configuration.

Published indexes use content-hashed immutable filenames. Old generations in the public repository are retained so visitors with an older manifest can finish searching. The manifest is copied last. Unchanged polling preserves its timestamp to avoid unnecessary commits/deployments. On a fresh runner, publication compares against the website checkout's manifest.

## Article titles and non-article text

Detected headlines are approximate. Recurring delivery/subscription boxes, publishing instructions, and staff-role listings are treated as non-article layout boundaries. Their full page text remains searchable, but it is not attached to a nearby article title. The search UI already falls back to a neutral page link when a match has no detected article heading. Existing cached issues need re-extraction to receive extractor changes; republishing alone does not recalculate headlines.

## Validation

```sh
npm test
npm run verify:indexes
```

Tests exercise incremental behavior, retries, replacement PDFs, headline/subtitle handling, automatic quarter boundaries, JSON publishing, browser search sessions, worker/UI behavior, and copying generated data without overwriting frontend code. Tests require the website checkout; index verification requires generated `output/` (run `publish:indexes` first on a fresh checkout).

`verify:indexes` checks every generated page, title, and PDF URL against the persistent cache. Search itself remains entirely client-side; GitHub-hosted indexing is maintenance only.

For staff-friendly scheduled and manual operation, see **[AUTOMATION.md](AUTOMATION.md)**.

Only JSON index files are generated and published. Legacy `.json.gz` and `.json.br` files are removed automatically from generated output and the public checkout.

For diagrams and a detailed explanation of the browser search algorithm, see [CLIENT-SEARCH.md](CLIENT-SEARCH.md).

Data and parser references:

- [DATA-FILES.md](DATA-FILES.md): file inventory, field schemas, examples, IDs, hashes and validation.
- [PDF-PARSING.md](PDF-PARSING.md): Swift/PDFKit extraction, text cleanup, headline detection, subtitle grouping and limitations.
