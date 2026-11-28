# Dev test accounts (local `wrangler dev` D1 only — not real credentials)

Created during Session A browser testing. They exist only in `cloud/.wrangler/` local state.

| username  | display | password            |
|-----------|---------|---------------------|
| carol_ui  | Carol   | nexora-test-pass-1  |
| dave_ui   | Dave    | nexora-test-pass-1  |

`scripts/cloud-smoke.py` creates fresh random `alice_*/bob_*/eve_*` accounts on each run.
