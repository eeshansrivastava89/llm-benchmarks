# Visual Bench

[Live gallery](https://localai.eeshans.com/) · [Changelog](CHANGELOG.md) · [Source](https://github.com/eeshansrivastava89/llm-benchmarks)

Visual Bench runs the same task across local and hosted models. Watch Pi build an animation or a data-driven web app, compare the resulting HTML side by side, and track quality, time and token use across repeated runs.

## Quick start

Use Node.js 22.19 or newer. Running a model requires `sandbox-exec` on macOS or `bwrap` on Linux. The app uses the Pi dependency installed by npm and discovers your configured providers. Check **Settings** for model availability.

```bash
npm ci
npx playwright install chromium
npm run build
npm start
```

Open **http://127.0.0.1:4321**.

For UI development with HMR (proxies `/api`, `/media`, `/preview-html` to `:4321`):

```bash
npm run dev      # Hono API server on 127.0.0.1:4321
npm run dev:ui   # Vite dev server on 127.0.0.1:4322
```

### Always-on macOS setup (zero CLI daily use)

```bash
sh deploy/install.sh          # builds UI, loads LaunchAgent (127.0.0.1:4321) + optional Tailscale Serve
sh deploy/install.sh status   # check server health & tailnet status
sh deploy/install.sh remove   # unload agent
```

## Run a benchmark

Open **New run** (`n`), pick a provider and model, then select one or more benchmarks. **Add model** lets you compare providers. **Start** runs the selection immediately. **Save plan** stores it without calling a model.

- For an interactive run, start one model with Baseline, one repeat and no shuffle. You can steer the model in **Live** and send follow-ups in the last session.
- Saved plans and controlled comparisons use a fresh Pi session for each job. Follow-ups are disabled. Jobs run one at a time. Local models retain server-managed generation settings and the runner unloads models it loaded.
- **Live** shows the current profile, next job, tool activity and token usage. The preview appears when the model writes `index.html`. On completion, Playwright captures a preview and measures FPS. **View results** opens the plan report.

### Compare context profiles

Select profiles under **New run → Advanced → Context engineering**. Each selected profile gets its own run. Hover or focus a profile for details, or tap the row label on a phone.

| Profile | What Pi receives |
| --- | --- |
| A · Baseline | The original task with the standard harness and tools. This profile is locked. |
| B · Guidelines | Baseline plus general instructions to check assumptions, sources and the finished result. |
| C · Guidelines + Skills | Guidelines plus procedures selected for the task, such as data validation for Ridgecrest or motion checks for animations. |

For a three-way comparison, choose one model, one benchmark, all three profiles and one repeat. Choose C alone to get guidelines and skills in one run. **Settings → Profiles** saves edits as new revisions.

**Runs per execution** = models × benchmarks × profiles × repeats. Shuffle changes the order of model and profile combinations within each benchmark and repeat. It becomes available when there is more than one combination.

### Manage a saved plan

Open **Plans** from the sidebar or phone tab bar. **Configuration** shows the frozen prompts, resolved instructions, input hashes and job order. Reconnect any unavailable models before starting. Hosted runs may incur charges.

| Action | Effect |
| --- | --- |
| Pause after run | Finish the current job, then wait. |
| Stop & pause | Interrupt the current job. Resume retries unfinished work in the same execution. A server restart also requires an explicit resume. |
| Run again | Keep the previous execution and repeat the frozen plan in its original order. |
| Duplicate | Open the selections in New run with current benchmark prompts. Saving creates an independent plan. |
| Delete plan | After confirmation, remove the configuration, execution history and aggregate statistics. Pause active plans first. Individual runs, reviews and HTML retain their privacy settings in Gallery. |

### Read and export results

**History** groups attempts by execution. **Results** lets you filter executions, expand a row for statistics, and select up to four outputs for **Compare**. A completed job produced HTML. Quality scores require a review.

- **Plans** measures elapsed time including setup, tools and preview capture. **Compare** shows time from run creation to the final answer, before capture. First HTML records when the runner first observes the file at a tool boundary. That draft may still need fixes.
- **Live** separates the latest request's token count from output across completed replies. Output tokens per elapsed second include tool and capture time. Token reporting varies by provider.
- Results group by task, provider, model and profile revision. Different recorded settings or rubric versions form separate groups. Only the final attempt counts toward success. Means, medians, sample standard deviations and sample sizes use completed jobs with recorded values. Missing values stay blank.
- **CSV** exports one row per attempt. **JSON** adds group summaries. Both honor the execution filter and omit prompts, raw traces and local paths. Check plan names and model identifiers before sharing.

Use one server per workspace. Plans and revisions live in `.bench-runtime/experiments/library.json`. Statistics come from local run records and reviews. Deleting an individual run removes its output and measurements. Provider settings may change between executions.

## Ridgecrest Quakes

Select **Ridgecrest Quakes v2** in New run and deselect the other benchmarks. Pi uses [six fictional observations and Logbook design references](benchmarks/ridgecrest/inputs/) to investigate a [research question](benchmarks/ridgecrest.md) with live USGS data. **Live → Open app** opens the offline dashboard at full size.

1. Open **Settings → Benchmarks → Grading files** for the [v2 rubric and answer key](benchmarks/ridgecrest/evaluator/GRADE.md). Grade the final HTML against the reference catalog and test interactions offline on desktop and phone. The 30-minute target affects efficiency points only.
2. Save the review at `benchmarks/ridgecrest/evaluator/reviews/<runId>.json` using the [review schema](server/ridgecrest-review.ts). Include `rubricVersion: 2`, the HTML SHA-256, summary, disqualification flag and evidence for each section. Assign 0, 2 or 5 points per check in rubric order.
3. Open Results or Compare to inspect the score. Changing the graded HTML invalidates the review. The original pilot used [v1](benchmarks/ridgecrest/evaluator/grade-v1.md). Keep comparisons within a rubric version.

Pi runs with restricted writes and the evaluator directory masked. It can still read other host files and access the network. A hosted provider receives the model context. Use synthetic inputs and keep sensitive material and grading keys out of profiles.

## Publishing (`localai.eeshans.com`)

Ridgecrest and controlled plan runs stay out of the public gallery. Runs, saved plans and manual reviews are ignored by Git. The repository includes the synthetic benchmark inputs, design references and reference catalog.

Use **Settings → Publishing → Export** to refresh `public/export/`. Review the snapshot before committing it. Every push to `main` triggers the Pages workflow with the tracked snapshot.

- Export converts snapshots to compact 960px `preview.webp` thumbnails (~27 KB each) and injects a strict offline `Content-Security-Policy` into every exported `index.html`.
- The privacy audit checks for prepared prompts, raw responses, session logs, local paths, loopback URLs and credentials.
- GitHub Actions builds `dist-static` and deploys directly to GitHub Pages at `https://localai.eeshans.com/` with zero external media hosting or video files.

## Changelog

Enable the pre-push check once per clone with `git config --local core.hooksPath .githooks`. If you already use a hooks directory, call `.githooks/pre-push` from your existing hook and pass it Git’s input.

For a product change, add a short bullet to [CHANGELOG.md](CHANGELOG.md) under the newest `## YYYY-MM-DD` heading. Use **Added**, **Changed**, **Fixed**, **Removed** or **Security**. Describe what changed for the reader. One note can cover several related commits in the same push.

```markdown
- **Fixed** Live reconnects when a sleeping tab becomes active again.
```

The hook checks committed changes going to `main`. Documentation, tests and `public/export/` updates alone need no new entry. Benchmark prompts and grading instructions count as product changes. Pages runs the same check against the push and the last successful deployment, including on manual retries. If it fails, commit the missing note and push again. Direct pushes remain enabled.

## Validation

```bash
npm run check
npm test
npm run build
npm run build:static
```
