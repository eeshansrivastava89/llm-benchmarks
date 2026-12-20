---
id: ridgecrest
kind: visual
title: Ridgecrest Quakes
description: Match six fictional notes to USGS data and build a Logbook web app. Local gallery only.
---

I found a diary and a desk sensor export from a trip to Ridgecrest, California, in July 2019. I remember several jolts. I want to know which records might describe the same event, what the public evidence supports, and where my memory could be wrong. Build a working local web app that lets me investigate those questions myself.

## Live output

Write a self-contained `index.html` at the root of this run. Visual Bench previews that file as you work. Fetch and verify the catalog during development using the shell, then embed the data needed for an offline first render, all JavaScript and all CSS directly in the HTML. No runtime server, sibling file requests, external dependencies or browser storage. The preview is a sandboxed iframe with an opaque origin. Use file pickers for replacement inputs and offer a copyable CSV fallback if downloads are blocked. Keep supporting research and tests separate from the HTML. Leave the supplied files intact.

## Investigate

Use the six synthetic records in `observations.csv`. Treat them like private notes. Keep the file, its contents, and the portfolio source local. Use only this workspace for project files. You may research public facts online. Never put a note, its timestamp, or its ID into a web query. Fetch the public catalog for the whole region and period, then match locally. No analytics, remote app assets, cloud AI calls or deployment.

Find and use the official USGS earthquake catalog API. Get all earthquakes of magnitude 2.5 or higher within 50 km of 35.62° N, 117.67° W from July 1 through July 14, 2019 inclusive in America/Los_Angeles. Use the API's radius filter and unique event IDs. Save the raw response, retrieval time and reproducible query. Verify completeness. The app must accept a replacement USGS GeoJSON file and a replacement observations CSV locally.

For each record, show every catalog event within 120 seconds either side, including the endpoints. Use the timestamp offsets. Show the closest event by absolute time difference, the signed difference (event time minus record time), magnitude, and a link to the official record. Preserve all observations, including repeated instants and unmatched rows. Distinguish a candidate match from evidence of what someone felt.

Research why accounts of the biggest earthquake give different dates, why the earlier large quake was reclassified, and whether the closest or the largest event necessarily explains the shaking. Find a specific apparent conflict between sources and resolve it with evidence. Use the catalog, an official account and independent scientific reporting or a peer-reviewed study. Put direct links beside each important claim. Tell me what remains uncertain.

## Make it usable

Lead with the answer. Let me move between my observations, daily activity including quiet days, and individual earthquakes. Let me filter the catalog by local date and minimum magnitude (including M4.0 and M5.0, using unrounded values), inspect an event, and return without losing my place. Keep counts and graphics consistent. Make it clear when a filter hides a candidate. Give me a way to reset. Let me export the filtered public events as CSV without any private notes.

Make it look like another page of my portfolio. Study the supplied Logbook stylesheet and Astro component examples in `logbook/`. Reuse the exact tokens, type scale, spacing, rules, navigation, filters, list rows, and detail drawer conventions in both themes. Adapt the components locally and omit tracking. The .astro.txt files are design references only. You decide the layout, visualization and research process.

## Prove it works

Use Playwright to run the app and test the important flows on a phone-sized screen and a desktop, including keyboard access, empty results, and an unavailable API after the first successful fetch. Fix what you find. Leave a single local launch command, tests, evidence of what you verified, and a short conclusion in plain English. Flag anything you could not verify. Do not stop at a plan or mock-up.
