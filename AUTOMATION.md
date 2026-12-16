# Weekly indexing across two Git repositories

See [SYSTEM-FLOW.md](SYSTEM-FLOW.md) for the system diagram, detailed workflow, and failure paths. For a learning guide to every YAML and shell line, see [WORKFLOW-EXPLAINED.md](WORKFLOW-EXPLAINED.md).

The **private indexing repository** owns PDF processing, the Git-backed cache, and the scheduled/manual `Update newspaper search` workflow. The **public website repository** owns the search UI, generated indexes at its root, and the separate `Deploy search website` Pages workflow.

## One-time migration and configuration

1. Commit the indexing repository files, including `cache/manifest.json`, `cache/issues/*.json`, and `.github/workflows/update-search.yml`, to the default branch of `oesterer/piedmontpost_indexing`. Use a private repository if the maintenance data should be private. Generated `output/` and installed dependencies are ignored.
2. Commit the root-level website files and `.github/workflows/deploy-pages.yml` in `oesterer/piedmontpost`. Ensure its previous combined indexing workflow and `archive-search/` directory are removed. Keep **Settings → Pages → Source → GitHub Actions**. The site URL changes to **https://oesterer.github.io/piedmontpost/**; update Wix links/iframes.
3. Create a fine-grained personal access token limited to the **public website repository only**, granting **Contents: read/write**. The token's user must have repository write access. Store it in the indexing repository as the Actions repository secret **`SEARCH_SITE_TOKEN`**. It is used only for checking out and pushing the website repo. A short-lived GitHub App installation token with equivalent permission can replace this arrangement later.
4. Add the Actions repository secret **`PIEDMONT_ARCHIVE_PASSWORD`** in the indexing repository. This is the only password used to access the Wix archive. No hosting credentials are needed. Secrets left in the old public repository are no longer used by these workflows and can be removed after migration.
5. Optionally set indexing repository variables **`SEARCH_SITE_REPOSITORY`** (default: `<indexing-repo-owner>/piedmontpost`) and **`SEARCH_SITE_BRANCH`** (default: `main`). The public Pages workflow's push filter assumes `main`; update it if the website's default branch differs.
6. Ensure repository policy allows the indexing workflow's built-in token to commit cache changes to its default branch. The public website token must be permitted to push its branch too. If branch protections block direct pushes, explicitly arrange a permitted automation identity or adapt to a PR workflow; no force pushes are performed.
7. Enable Actions in both repositories. In the indexing repository, run **Actions → Update newspaper search → Run workflow**. Leave **rebuild unchecked** and **publish checked**. Confirm the Wix login succeeds, the private cache commit is saved, and a public index commit starts **Deploy search website** in the website repository. Test the new root site URL.
8. Configure maintainers' GitHub notification preferences for failures in **both** repositories. This workflow reports indexing/verification/public push status; the separate Pages run reports actual deployment status. It does not send custom email or Slack messages.

A repository's built-in `GITHUB_TOKEN` cannot push to the other repository. Using a separate repository-scoped PAT also ensures its public push triggers the website's Pages workflow. No indexing workflow is needed in the website repository and no Pages permissions are needed in the indexing repository.

## Staff operation

Staff upload the PDF, update the issue link at `https://www.piedmont-post.com/issues` in Wix, and publish their Wix changes. Routine indexing happens automatically. For an immediate run, bookmark **Update newspaper search** in the private indexing repository and choose **Run workflow**. GitHub repository write access is required, but no local software or command line is needed.

Older issues already in the tracked cache remain searchable when the Wix list is shortened. Discovery adds or updates listed issues; it does not delete older dates absent from the page. The source page can be overridden with `PIEDMONT_ARCHIVE_URL` (or locally with `--archive-url URL`). A local `npm run index:archive -- --browser-channel chrome --discover-only` checks link discovery without downloading PDFs or updating the generated index.

**rebuild** normally stays unchecked. It re-downloads/re-extracts all discovered PDFs and can take substantially longer. **publish** normally stays checked. Unchecking it tests and commits cache updates privately without changing the public indexes. A later scheduled run generates and publishes the pending changes.

To republish a site after a Pages failure, run **Deploy search website** in the public repository; reindexing PDFs is unnecessary.

## Schedule and processing

Cron times use UTC. Automated runs occur on **Wednesdays only in fixed PST (UTC−8)**:

- **10:00 a.m. PST** → Wednesday 18:00 UTC.
- **2:00 p.m. PST** → Wednesday 22:00 UTC.
- **11:00 p.m. PST** → Thursday 07:00 UTC.

These are fixed standard-time offsets, not daylight-saving adjustments. During PDT, the local clock times are Wednesday 11 a.m., Wednesday 3 p.m., and Thursday midnight. Manual runs remain available at any time.

GitHub may delay scheduled runs. The hosted job uses macOS for Swift/PDFKit and installs Playwright Chromium automatically, so staff machines can use any OS. Private macOS runner usage can incur GitHub charges; set a billing budget and adjust frequency if needed. Public-repository schedules can be disabled after 60 days without activity; a private indexing repo avoids that particular public-repository behavior.

Each run checks out both repositories, tests the frontend from the public checkout, discovers issues, processes only new/missing PDFs, generates the indexes, and verifies all output against cache. The cutoff for quarterly files is calculated automatically in Los Angeles time; no weekly configuration edits are needed.

After successful verification, cache progress is committed privately. If indexing succeeded and publishing is enabled, only generated `manifest.json` and referenced JSON indexes are copied into the website checkout. Existing frontend files and older immutable index generations remain untouched. If files changed, the job commits and pushes them with `SEARCH_SITE_TOKEN`. That public commit triggers Pages. If nothing changed, no public commit or deployment occurs.

Private cache commits do not trigger another indexing run: the indexer has only scheduled/manual triggers. Its default token is scoped to the indexing checkout; the website checkout uses the separately scoped token.

## Recovery and concurrency

Only one indexing workflow runs at a time. A separate Pages concurrency group serializes website deployments. Avoid pushing to either default branch during an active update; a concurrent human commit can cause a safe push rejection. Rerun against the newest branches if that happens; no forced history replacement is attempted.

If some PDFs fail, verified private cache progress is saved, the workflow ends red, and public indexes are left unchanged. The next normal run retries missing issues and cached issues marked `refreshFailure` after a failed rebuild; older cached text is preserved until its refresh succeeds. If verification fails, generated changes are not saved or published. If the public push fails, the private cache is already saved; the next run regenerates and retries the publication. If the public push succeeds but Pages fails, rerun the website deployment workflow and inspect its log.

If login/discovery fails, production remains available. Check whether the archive password or Wix layout changed. Renew the repository PAT before it expires; set an expiry reminder. Never embed these secrets in a public update button or browser code.

If indexing fails before writing `output/manifest.json`, verification is skipped and no cache progress is committed. The run still fails and directs you to **Discover and index online issues** for the original error. A missing generated manifest is a consequence of that earlier failure. If a partial indexing run does generate a manifest, verification still runs so valid cache progress can be saved; public publication remains blocked.

For HTTP 401/403 responses, discovery checks for a visible password form and attempts the normal login before rejecting the page. If there is no visible password form, it stops with an access-denied diagnostic. A Wix access restriction or runner-specific block needs to be resolved separately; supplying the archive password cannot fix a page that does not present the login form.

The macOS workflow checks installed Google Chrome and runs discovery with `--browser-channel chrome --headed`. This matches the local mode that successfully opened Wix when headless Chrome returned HTTP 403. This does not guarantee that Wix will accept traffic from GitHub's network. The CLI and local updater also default to headed mode; `--headless` is an explicit opt-in and needs separate testing against Wix.

For corrections to recent issues, first publish the corrected PDF links/dates in Wix. In **Run workflow**, set **rebuild_recent** to the number of newest weekly PDFs to force refresh, for example `2`, leaving **rebuild** unchecked. The default `0` disables this forced refresh. Other issues continue through normal incremental indexing; all older cached dates remain available. Locally use `npm run index:archive -- --browser-channel chrome --rebuild-recent 2`, or `npm run update:local -- --rebuild-recent 2` for the complete update/push process.

## Git history

Moving files does not erase their history from the original public repository. Older cache data and scripts remain in its existing commits unless a separate history cleanup is performed. Published search indexes are intentionally public regardless of where the private cache lives. Large full rebuilds grow private Git history, whereas ordinary weekly updates add small per-issue files. Never combine the cache into one enormous JSON file.

Only JSON index files are generated and published. Legacy `.json.gz` and `.json.br` files are removed automatically from generated output and the public checkout.
