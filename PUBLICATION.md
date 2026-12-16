# Public export provenance

This standalone harness branch exports the local package
`1a3c81890f889c3d259ad98decfee519ca9d5f99`. Its executable files are byte-identical
to the tested checkout `407c26fdd9466f5034902e7c28f9fb5e311bc835`.
The OpenClaw runtime remains the published
`a6ae45b4c865bc8b43c1814a3a7bd98ebeb7fe4b`.

The local commit identifiers are provenance references, not promises that those
commits are available in this public branch. A separate export history prevents
publishing unredacted historical machine metadata. Original sources, local Git
history and full evidence remain preserved locally.

The [export manifest](export-manifest.json) lists SHA-256 values before and after
export for all 185 original package files. Only README/qualification documentation
and evidence exports differ. Local workspace/home prefixes become
`/redacted-workspace` and `/redacted-home`. Three Docker-info logs retain only
platform, resources, versions and timestamps; daemon identity, proxy configuration,
plugin paths and unrelated resource counts are omitted. These are explicitly
redacted exports, not byte-identical original logs. The manifest itself and the
three named added files are identified by the public Git tree.

No result, assertion, stage status, duration, source/input hash, tested commit or
image identity is changed. Synthetic fixture values and ephemeral IDs belonging
to this proof are retained. The export adds the existing OpenClaw MIT notice.
It does not publish private credentials, protected service inventories or the
original workspace. Public fixture tokens are intentionally non-secret.

The 54-stage cold run and lifecycle controls are the author-run qualification
already recorded in [QUALIFICATION.md](QUALIFICATION.md). Export verification
checks every executable/input byte against the tested checkout, evidence hashes,
JSON parsing, local documentation links and the public checkout/entrypoint.
It does not claim another Gateway run or independent review.

Fresh runs collect local diagnostics, including Docker information and paths.
Review and redact those before publishing your own reports. The existing runner
is unchanged by this export.
