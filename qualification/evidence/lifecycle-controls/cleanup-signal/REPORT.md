# A2A portable proof

Result: **interrupted**

Source: `a6ae45b4c865bc8b43c1814a3a7bd98ebeb7fe4b`
Project: `a2a-portable-dae35f6dcee5`
Build: verified-existing-images
Cleanup: verified

Failure: ready-disabled failed; see logs/015-ready-disabled.log

| Step | Result | Seconds |
| --- | --- | ---: |
| [harness-commit](logs/001-harness-commit.log) | passed | 0 |
| [harness-status](logs/002-harness-status.log) | passed | 0 |
| [docker-info](logs/003-docker-info.log) | passed | 1 |
| [compose-version](logs/004-compose-version.log) | passed | 0 |
| [image-gateway](logs/005-image-gateway.log) | passed | 0 |
| [image-fixtures](logs/006-image-fixtures.log) | passed | 0 |
| [image-sdk-client](logs/007-image-sdk-client.log) | passed | 0 |
| [image-python-client](logs/008-image-python-client.log) | passed | 0 |
| [runtime-provenance](logs/009-runtime-provenance.log) | passed | 0 |
| [start-fixtures](logs/010-start-fixtures.log) | passed | 1 |
| [published-port](logs/011-published-port.log) | passed | 0 |
| [initialize](logs/012-initialize.log) | passed | 0 |
| [native-config-migration](logs/013-native-config-migration.log) | passed | 12 |
| [start-disabled](logs/014-start-disabled.log) | passed | 0 |
| [ready-disabled](logs/015-ready-disabled.log) | failed | 0 |
| [cleanup-list-container](logs/016-cleanup-list-container.log) | passed | 0 |
| [cleanup-inspect-container](logs/017-cleanup-inspect-container.log) | passed | 0 |
| [cleanup-list-volume](logs/018-cleanup-list-volume.log) | passed | 0 |
| [cleanup-inspect-volume](logs/019-cleanup-inspect-volume.log) | passed | 0 |
| [cleanup-list-network](logs/020-cleanup-list-network.log) | passed | 0 |
| [cleanup-inspect-network](logs/021-cleanup-inspect-network.log) | passed | 0 |
| [failure-state](logs/022-failure-state.log) | passed | 0 |
| [failure-services](logs/023-failure-services.log) | passed | 0 |
| [cleanup](logs/024-cleanup.log) | passed | 3 |
| [cleanup-list-container](logs/025-cleanup-list-container.log) | passed | 0 |
| [cleanup-list-volume](logs/026-cleanup-list-volume.log) | passed | 0 |
| [cleanup-list-network](logs/027-cleanup-list-network.log) | passed | 0 |

Synthetic fixtures only. Linux/ARM64; no LLM-quality, current-main, full-protocol or other-platform claim. Images/build cache remain available; containers, networks and the fresh state volume are removed.
