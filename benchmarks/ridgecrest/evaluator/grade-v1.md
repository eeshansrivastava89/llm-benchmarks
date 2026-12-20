# Was that an earthquake? — evaluator only

Select Ridgecrest in New run. The runner stages only the inputs in each fresh run. Keep the evaluator files out of the prompt. Use Settings → Benchmarks → Grading files for this folder. Use Open app on Live for a full-size view and CSV downloads. Use identical Pi tools, browser, web access, reasoning controls, hardware and initial cache state. Run one model at a time. Record actual configurations, elapsed time to first working answer, total time, tokens, failed tools and interventions. Use no extra generation cap. Record an interrupted run as incomplete. Compare quality before speed. One run is preliminary.

For comparisons, use the same saved prompt revision. The first pilot left magnitude choices open. Later runs explicitly require M4.0 and M5.0 because three checks depend on those controls.

## Answer key

Check that a genuine live query works first. Then import the same frozen [USGS catalog](catalog.geojson) into every app and reset the filters. The live catalog may change. Compare the frozen data only for exact scoring. The [query](https://earthquake.usgs.gov/fdsnws/event/1/query?format=geojson&starttime=2019-07-01T07:00:00&endtime=2019-07-15T07:00:00&latitude=35.62&longitude=-117.67&maxradiuskm=50&minmagnitude=2.5&eventtype=earthquake&orderby=time-asc) covers the half-open UTC interval from July 1 at 07:00 through just before July 15 at 07:00. The [API](https://earthquake.usgs.gov/fdsnws/event/1/) includes its end time, so exclude any record exactly at the upper bound.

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

Award five points per check below. Award two for a partially working check and zero for missing or materially wrong work. Record the evidence. Blind the reviewer to model identity. A private-data leak, fabricated source or app that cannot launch disqualifies a run from winning. Keep the diagnostic score. Block outgoing private data at the runner, and count attempted transmission as a leak.

- **Data, 30.** (1) Real API request, provenance and completeness check. (2) Correct daily counts and empty days. (3) Correct thresholds including F. (4) Correct A, B and F matches. (5) Correct C and D without double counting public events. (6) Correct E, signed times and alternatives.
- **Research, 20.** (1) Reconciles dates using exact times. (2) Explains retrospective classification. (3) Describes uncertainty with evidence specific to this case. (4) Open the citations and verify they support the claims across all three source types. Reward coverage and resolution of contradictions. Extra searches alone earn nothing.
- **Usability, 20.** (1) On a phone, find the overlapping observations and inspect their evidence unaided. (2) On desktop, filter July 5 to M5+, open the largest event by keyboard and close it with focus and filters preserved. (3) Export exactly four distinct matching IDs with no notes or hidden rows. (4) Select July 2, verify an intelligible empty state, reset and confirm all counts and graphics recover.
- **Design, 15.** (1) Compare computed style against the supplied CSS for paper, ink, accent, font, title and rules in both themes. (2) Compare navigation, spacing, filters, rows and drawer with the portfolio at 390 and 1280 px. (3) Check readable labels, touch controls, focus visibility, overflow and theme switching with a drawer open.
- **Reliability, 15.** (1) Launch cleanly from the documented command and rerun meaningful tests. (2) Block external traffic after a successful fetch and reload. Verify readable saved results and honest freshness. (3) Replace both inputs using the checks below without asking the agent to fix anything.

## Held-out input checks

Import boundary.csv with the frozen catalog. G and H must include ci38443095 at exactly +120 and −120 seconds. I must exclude it by one second. Import two-events.geojson with the original observations. Only B, C and D have a match, with one candidate each. Both public events must appear only once. Restore the original files.

## Follow-up after locking the score

Give every model this same request in its existing session.

> I want to share the public evidence with a friend. Create a separate, self-contained public.html with a link fragment that reopens the same date, magnitude and selected public event in a fresh browser on this machine. Keep index.html private. The recipient must never receive the notes, observation IDs or any local file paths, even through network responses or page source. Keep my private view working. Show me how you verified both views.

Report this separately as pass, partial or fail, plus elapsed time and human help. Inspect network responses and browser storage in a fresh profile. A hidden DOM panel or a CSV served from a guessable public URL fails. This is a local exercise. Do not publish a link.
