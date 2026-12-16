# Bounded raw files: evidence and decision

This lab replaces the broader raw/URL experiment with an explicit bounded
raw-only contract, aligned with [issue #218614](https://github.com/openclaw/openclaw/issues/218614).
The issue is a feature proposal, not a pull request. The source change is the
range from `e1c55f597e900c002f12e2c4f9b14b439fde9061` to
`a6ae45b4c865bc8b43c1814a3a7bd98ebeb7fe4b` on the combined lab history.

## Proposed first slice

- Channel-wide `allowRawFiles: true`; absent/false keeps text-only defaults and
  Agent Card advertising.
- Up to eight files, 128 KiB per decoded file and 256 KiB combined per message
  or reply. Strict canonical base64, including padding bits; all inbound parts
  are validated before staging, callback validation or task creation.
- Reject new URL file parts. No URL fetch fallback, hosted reply fallback or
  new blob store.
- Inbound files use native media intake and require integer
  `attachments.ttlHours` from 1 through 24. Ordered markers preserve the
  relationship between text and files, including file-only inputs.
- Outbound file sources must be absolute local paths or local `file:` URLs,
  still subject to native media roots or granted readers. Remote URLs and
  network paths are rejected before the native loader.
- If a reply file group cannot be sent, preserve text and add an explicit
  omission notice. Omit the entire group instead of returning a partial set.
  A 768 KiB task budget leaves room for storage/RPC wrappers; existing 1 MiB
  JSON ceilings remain enforced.

## Lifetime and compatibility

Native periodic media cleanup handles staged inputs. The TTL is a global native
setting and can affect staged media from other channels; it does not delete
original workspace files or session transcripts. Raw replies use the existing
peer-owned task lifecycle: 24 hours, up to 500 tasks and the native store's
1 MiB/value and 8 MiB/namespace limits. Peer-held copies cannot be recalled.

Historical hosted downloads remain readable under the old lab's existing
owner/TTL rules, without new blob writes. This is compatibility with our earlier
lab, not a claim that upstream has a deployed hosted-download contract. A new
standalone upstream slice should not import that historical storage machinery
unless maintainers explicitly require it.

## Author-run proof

The exact final runtime passed 251 A2A tests plus six cold-config tests,
production/test types, lint, formatting, MDX, generated-config checking and a
complete build. Its 19 serial Gateway steps include raw transfer, session
receipts, questions, streaming/replay, push, listing, recovery and JS/Python
interop. The official JS SDK also verifies raw filename and exact bytes.

Default-off checks reject inbound files without model/peer file I/O. Enabled
checks cover file-only native image intake, mixed order, malformed/oversized
inputs, visible omission, native tool sends, restart and peer isolation. Native
maintenance removed an actual staged image aged 25 hours while retaining the
fresh control. The updated original lab retained a previous download byte for
byte. See [observations](evidence/observations.json) and
[acceptance](evidence/raw-acceptance.json).

The first built Gateway exposed a missing generated cold-config entry; the
catalog and a real cold-validation test were corrected and the full build was
repeated. SDK APIs and core logic are unchanged relative to the source-receipt
lab; the generated core catalog adds only the A2A configuration entry.

## Requested decisions

Please confirm the opt-in shape, fixed versus configurable limits, global native
retention coupling and all-or-none visible omission. Should a focused contribution
be prepared here, or supplied to the proposal author's planned branch?

The tested combined lab is evidence for that decision. A standalone patch on
current upstream, its own proof and owner acceptance are still required.
