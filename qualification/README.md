# Cleanup fault controls

After a successful build, run from the harness checkout:

```sh
node qualification/check-cleanup.mjs . runs/cleanup-controls
```

Choose a new results directory for each invocation. The helper uses the exact
fingerprinted images from the normal runner; it creates fresh projects and
volumes for each control. It first interrupts the runner while four services
and a state volume exist, then starts another fresh run and kills only that
run's Gateway during readiness. Before fault injection it verifies project
and ownership labels. Both controls require the expected nonzero status,
a persisted report and zero remaining project containers, networks or volumes.

This is deliberate local fault injection, not an ordinary successful proof run.
It does not target an existing lab. Logs, injection records and a JSON summary
remain in the selected results directory.
