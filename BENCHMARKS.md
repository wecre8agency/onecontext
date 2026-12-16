# OneContext benchmarks

Local snapshot from December 13, 2026 (UTC), on an Apple M4 running macOS arm64 and Node.js 25.8.0. Token counts are estimates using `Math.ceil(chars / 4)`, where `chars` is JavaScript string length.

## Fresh handoffs

Three fresh sessions used **12,252 → 2,872 estimated tokens** in total, about **76% less context**. The expected note ranked first in all three MCP searches.

To repeat the comparison, use an isolated vault and a 25-file project. Save one decision through `PostCompact` before each new session. Ask how to recover long output, resume the catalog, then rank a domain match against a trigger.

- For each baseline, combine the two relevant source files, `git log --oneline -5`, and the prior decision. The file pairs were firewall/post-tool-use, session-start/wiki, and index-db/MCP stdio.
- For OneContext, combine the additional context from `SessionStart` and `UserPromptSubmit`, the project-scoped `onecontext_recall` response (limit 3), and `onecontext_read` for the matching note. Verify the answer is present.
- Omit the identical prompt on both sides. Concatenate all three sessions per side before rounding. These results include explicit MCP calls. The prompt hook alone did not retrieve the decisions.

## Noisy tool output

Pass each fixture through `PostToolUse`. Count visible stdout plus stderr or MCP text before filtering and in `updatedToolOutput`. Estimate each row separately and sum the counts.

| Fixture | Before | After | Reduction |
| --- | ---: | ---: | ---: |
| Failing npm test suite, one assertion failure in about 45 KB of output | 11,281 | 129 | 98.86% |
| Git diff for 535 changed routes plus build log | 20,772 | 102 | 99.51% |
| JSON inventory API response with 355 records | 14,885 | 140 | 99.06% |
| **Total** | **46,938** | **371** | **99.21%** |

## Local lookup

Direct SQLite FTS5 search took **0.41 ms p50 / 0.47 ms p95**. With 23 indexed pages, warm up three times, then time 30 calls to `searchPages` with a monotonic clock. Use the same project-scoped query (“Perform the portal sign-in check.”), limit 1, and verify the matching playbook each time. Sort durations and use nearest-rank percentiles. This excludes process startup, hooks, and MCP transport.

The fixtures describe one run. Paths, versions, index size, and log volume affect results. Short outputs leave less to filter, and reading full logs adds context back. Actual savings depend on the host applying the replacement, the provider tokenizer, and cache hits. No provider billing or cache hit rates were measured.

## Runtime regression checks

Run `TMPDIR=/tmp node --test test/runtime-hardening.test.mjs`. A roughly 50 KB log places 100 passing tests and warnings before an assertion. The test requires the original assertion, expected and received values, and stack locations to survive while removing at least 90% of the bytes. Separate fixtures modeled on the suite, 535-route diff and 355-record inventory above must each remove at least 95%. These are regression thresholds. The table records the original December 13 run.

Two cold `SessionStart` calls with different session IDs and reordered catalog entries must produce byte-identical context for unchanged notes. Stable ordering preserves the shared prefix for providers that support prompt caching. This check measures neither cache hits nor billing.
