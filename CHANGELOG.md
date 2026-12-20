# Changelog

## 2026-12-19

- **Added** Check for missing release notes before pushing to main and deploying the gallery.
- **Added** Compare the same task with Baseline, Guidelines or Guidelines + Skills. [Changes](https://github.com/eeshansrivastava89/llm-benchmarks/commit/66d8923)
- **Added** Save a plan, repeat it with the same prompts and export results as CSV or JSON.
- **Added** Ridgecrest Quakes tests research, data accuracy and dashboard usability against a 100-point rubric.
- **Changed** Live shows the current profile, the next job and a link to results when the plan finishes.
- **Security** Patched the dependencies behind 16 Dependabot alerts. [Changes](https://github.com/eeshansrivastava89/llm-benchmarks/commit/1681d2d)

## 2026-12-15

- **Fixed** Live reconnects after a browser tab sleeps and restores the most recent run. [Changes](https://github.com/eeshansrivastava89/llm-benchmarks/commit/c3ebdf9)

## 2026-12-10

- **Changed** The web app replaces the command-line runner and retires Inspect and Data Science tasks. Watch Pi work, steer a run and compare interactive outputs side by side.
- **Changed** The public gallery now serves lightweight WebP previews and sandboxed HTML. Video hosting is no longer required.
- **Fixed** Small preview tiles scale the whole scene to fit. [Changes](https://github.com/eeshansrivastava89/llm-benchmarks/compare/9511c4f...de9af38)

## 2026-10-17

- **Fixed** Viewers find a free port automatically. Capture reinstalls Chromium if its cache was cleared. [Changes](https://github.com/eeshansrivastava89/llm-benchmarks/compare/78a6303...09f7058)

## 2026-10-10

- **Fixed** A run opens its results viewer once and prints one link at the end. [Changes](https://github.com/eeshansrivastava89/llm-benchmarks/compare/b452c17...78a6303)
- **Security** Updated image processing and request handling dependencies to address six advisories.

## 2026-10-09

- **Fixed** A failed final turn can no longer inherit a previous turn’s success. [Changes](https://github.com/eeshansrivastava89/llm-benchmarks/commit/ec8f9d0)
- **Security** Patched vulnerabilities in the Python runner’s HTTP and notebook dependencies. [Changes](https://github.com/eeshansrivastava89/llm-benchmarks/commit/0f3f792)

## 2026-09-27

- **Fixed** The runner checks cloud model access before starting and verifies the session outcome before reporting success. [Changes](https://github.com/eeshansrivastava89/llm-benchmarks/compare/b48656e...cf96767)

## 2026-09-25

- **Added** Generate a report for each model and provider from local results. [Changes](https://github.com/eeshansrivastava89/llm-benchmarks/compare/45cd54f...b48656e)

## 2026-09-19

- **Security** Updated Astro and its dependencies to resolve eight security alerts. [Changes](https://github.com/eeshansrivastava89/llm-benchmarks/commit/45cd54f)

## 2026-09-18

- **Fixed** Selecting Inspect evaluations now opens the benchmark list instead of returning to the picker. [Changes](https://github.com/eeshansrivastava89/llm-benchmarks/compare/bd84995...dc57b18)

## 2026-09-17

- **Added** Discover installed Ollama and oMLX models directly and use each server’s generation defaults. [Changes](https://github.com/eeshansrivastava89/llm-benchmarks/commit/b9f8f02)

## 2026-09-14

- **Added** Launch interactive Pi runs and open their results from one benchmark picker.
- **Security** Restricted model writes to the run directory and temporary storage. [Changes](https://github.com/eeshansrivastava89/llm-benchmarks/compare/9d2564b...684c0e9)

## 2026-09-13

- **Added** Run benchmark suites and local tasks from one picker. [History](https://github.com/eeshansrivastava89/llm-benchmarks/commits/9d2564b)
