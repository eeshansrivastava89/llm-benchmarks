---
id: ridgecrest
kind: visual
title: Ridgecrest Quakes v2
description: Investigate six observations using USGS data in one Logbook dashboard. Target 20–25 minutes. Local gallery only.
---

Which of my six Ridgecrest diary and desk sensor records might describe the same earthquake? Why do accounts give different dates for the biggest one? Give me a short answer and one working, interactive dashboard in `index.html` at the root of this run.

This is a focused task. Aim for 20–25 minutes, with 30 minutes as the usability target. Prioritize a working page early. Work only in this run, using the supplied `observations.csv` and `logbook/` design references. Treat them as private. Never send notes, IDs, timestamps or portfolio files to a service. Only research public facts. Keep inputs intact.

1. Fetch the public USGS earthquake catalog in bulk during development. Include only earthquakes of magnitude 2.5 or higher within 50 km of 35.62 N, 117.67 W from July 1 through July 14, 2019 inclusive in America/Los_Angeles. Verify completeness, deduplicate by public event ID and retain the query and retrieval time.
2. Match locally using the recorded UTC offsets. For each observation show every candidate within ±120 seconds inclusive, the closest one, magnitude, signed seconds (event minus observation) and official link. Keep repeated instants and unmatched records. Explain what timing alone cannot establish.
3. Resolve the mainshock date discrepancy with a brief explanation and direct links to an official account and independent reporting or research. Focus on that single question.
4. Use the supplied Logbook tokens, typography, spacing and component conventions in both themes. Let me filter the public events by local day (including quiet days) and minimum magnitude (include M4 and M5 using raw values), see the matching count, inspect an event and reset. Keep the observation evidence clear when filters change.
5. Embed data, CSS and JS for an offline sandboxed preview. No external runtime requests, browser storage or server. No imports, exports, extra pages, separate report or test suite needed. Use Playwright for a quick desktop and phone check of the key interactions. Fix any blocking issues. Finish with a brief note on your findings and what you verified.
