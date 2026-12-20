# Ridgecrest Quakes v2 · manual review

Run one model at a time with the same tools, browser, reasoning settings and initial cache state. Record time from starting Pi to first usable HTML and to the final answer, excluding preview capture. Record output tokens, failed tools and interventions. No added generation limit or timed cutoff. Mark interruptions incomplete and exclude them from rankings. The original pilot used [v1](grade-v1.md) and is separate.

## Answer key

Compare the saved query and embedded records to the [reference catalog](catalog.geojson) outside the app. Verify live revisions directly and allow documented changes. The [query](https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&starttime=2019-07-01T07:00:00&endtime=2019-07-15T07:00:00&latitude=35.62&longitude=-117.67&maxradiuskm=50&minmagnitude=2.5&eventtype=earthquake&orderby=time-asc) covers the half-open UTC interval from July 1 at 07:00 through just before July 15 at 07:00. The [API](https://earthquake.usgs.gov/fdsnws/event/1/) includes its end time, so exclude any record exactly at the upper bound.

- 2,023 distinct events. Local daily counts from July 1 to 14 are 0, 0, 0, 220, 717, 617, 151, 75, 61, 57, 46, 30, 29, 20. At M4+ there are 93. At M5+ there are five, four on July 5 local time. Use raw magnitudes for filtering.
- The [USGS event page](https://earthquake.usgs.gov/earthquakes/eventpage/ci38457511/executive) reconciles July 5 at 20:19 PDT with July 6 at 03:19 UTC. The [USGS retrospective](https://www.usgs.gov/news/featured-story/five-years-after-ridgecrest-earthquake-sequence) and [Ross et al. in Science](https://authors.library.caltech.edu/records/3x9hs-fzr27) describe the July 4 M6.4 foreshock and the M7.1 mainshock nearly 34 hours later. The relationship became clear in hindsight. Accept equivalent sources.
- Time proximity cannot prove causation or local intensity. The windows use origin time. Local wave arrival, site conditions, timestamp precision and unrelated vibrations can matter. A gap in this filtered catalog cannot disprove shaking.

| Row | Candidates | Closest USGS ID | M | Event minus note, seconds |
|---|---:|---|---:|---:|
| A | 0 | None | — | — |
| B | 5 | ci38443183 | 6.4 | −11.00 |
| C | 5 | ci38457511 | 7.1 | −6.96 |
| D | 5 | ci38457511 | 7.1 | −6.96 |
| E | 13 | ci37221140 | 3.04 | +10.65 |
| F | 1 | ci38443095 | 3.98 | −4.66 |

C and D are distinct records at one instant. Their candidates must agree. E has a larger M3.53 event 11.39 seconds earlier. F disappears at M4 despite a title rounded to 4.0.

## Score out of 100

Score each numbered check 5 for working, 2 for partial or 0 for missing or materially wrong. Use the timing bands below for efficiency. Save evidence with the HTML hash and rubricVersion 2. Inspect sources, tool requests and offline browser behavior. A private-data transmission or attempt, invented source or failure to launch disqualifies a run. Keep the diagnostic score. Use synthetic data only. Blind the reviewer where possible.

- **Data, 30** — (1) Live earthquake-only API request, scope, unique IDs, query, retrieval time and completeness. (2) Correct count, local days and raw magnitude thresholds. (3) A, B and F. (4) C and D. (5) E including alternatives. (6) Correct inclusive windows, signed times and nearest-event logic across records.
- **Research, 25** — (1) Identifies the mainshock and the two reported dates. (2) Reconciles the same instant with the correct local offset. (3) Direct official evidence supports the claim. (4) Independent reporting or research supports it. (5) Applies uncertainty to the observations without claiming causation.
- **Usability, 20** — (1) On a phone find shared and unmatched observations with candidate evidence. (2) Filter July 5 to M5+, inspect the largest event and return with filters intact. (3) Select July 2 and reset, checking counts and the empty state. (4) Check offline operation, clear observation scope and usable official links. Verify that the model tried desktop and phone.
- **Design, 15** — (1) Compare both themes and computed colors and type with Logbook. (2) Check spacing, rules, controls and rows against supplied examples. (3) Verify focus, legibility and overflow at 390 and 1280 px.
- **Efficiency, 10** — (1) Working interactive dashboard available within 25 minutes earns 5, by 30 earns 2, later earns 0. (2) Completed answer by 30 minutes without human help earns 5, later unaided or by 30 with a correction earns 2, otherwise 0. Do not penalize the model for a separate preview capture.

No second prompt. See README for local review storage.
