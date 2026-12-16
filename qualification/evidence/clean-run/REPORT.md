# A2A portable proof

Result: **passed**

Source: `a6ae45b4c865bc8b43c1814a3a7bd98ebeb7fe4b`
Project: `a2a-portable-b79ab93db55e`
Build: cold-build
Cleanup: verified

| Step | Result | Seconds |
| --- | --- | ---: |
| [harness-commit](logs/001-harness-commit.log) | passed | 0 |
| [harness-status](logs/002-harness-status.log) | passed | 0 |
| [docker-info](logs/003-docker-info.log) | passed | 1 |
| [compose-version](logs/004-compose-version.log) | passed | 0 |
| [build-gateway](logs/005-build-gateway.log) | passed | 575 |
| [image-gateway](logs/006-image-gateway.log) | passed | 0 |
| [build-fixtures](logs/007-build-fixtures.log) | passed | 4 |
| [image-fixtures](logs/008-image-fixtures.log) | passed | 0 |
| [build-sdk-client](logs/009-build-sdk-client.log) | passed | 2 |
| [image-sdk-client](logs/010-image-sdk-client.log) | passed | 0 |
| [build-python-client](logs/011-build-python-client.log) | passed | 9 |
| [image-python-client](logs/012-image-python-client.log) | passed | 0 |
| [runtime-provenance](logs/013-runtime-provenance.log) | passed | 0 |
| [start-fixtures](logs/014-start-fixtures.log) | passed | 1 |
| [published-port](logs/015-published-port.log) | passed | 0 |
| [initialize](logs/016-initialize.log) | passed | 1 |
| [native-config-migration](logs/017-native-config-migration.log) | passed | 14 |
| [start-disabled](logs/018-start-disabled.log) | passed | 0 |
| [ready-disabled](logs/019-ready-disabled.log) | passed | 7 |
| [default-off](logs/020-default-off.log) | passed | 5 |
| [stop-for-enable](logs/021-stop-for-enable.log) | passed | 1 |
| [enable-raw](logs/022-enable-raw.log) | passed | 1 |
| [start-enabled](logs/023-start-enabled.log) | passed | 0 |
| [ready-enabled](logs/024-ready-enabled.log) | passed | 7 |
| [raw-files](logs/025-raw-files.log) | passed | 15 |
| [sdk-raw](logs/026-sdk-raw.log) | passed | 5 |
| [retention-prepare](logs/027-retention-prepare.log) | passed | 0 |
| [retention-restart](logs/028-retention-restart.log) | passed | 1 |
| [retention-ready](logs/029-retention-ready.log) | passed | 7 |
| [source-receipts](logs/030-source-receipts.log) | passed | 23 |
| [outbound](logs/031-outbound.log) | passed | 5 |
| [outbound-questions](logs/032-outbound-questions.log) | passed | 2 |
| [questions](logs/033-questions.log) | passed | 9 |
| [streaming](logs/034-streaming.log) | passed | 5 |
| [streaming-restart](logs/035-streaming-restart.log) | passed | 1 |
| [streaming-ready](logs/036-streaming-ready.log) | passed | 8 |
| [streaming-replay](logs/037-streaming-replay.log) | passed | 0 |
| [sdk-streaming](logs/038-sdk-streaming.log) | passed | 6 |
| [push](logs/039-push.log) | passed | 23 |
| [listing](logs/040-listing.log) | passed | 23 |
| [recovery](logs/041-recovery.log) | passed | 22 |
| [cross-client](logs/042-cross-client.log) | passed | 15 |
| [native-retention](logs/043-native-retention.log) | passed | 129 |
| [final-model-state](logs/044-final-model-state.log) | passed | 0 |
| [cleanup-list-container](logs/045-cleanup-list-container.log) | passed | 0 |
| [cleanup-inspect-container](logs/046-cleanup-inspect-container.log) | passed | 0 |
| [cleanup-list-volume](logs/047-cleanup-list-volume.log) | passed | 0 |
| [cleanup-inspect-volume](logs/048-cleanup-inspect-volume.log) | passed | 0 |
| [cleanup-list-network](logs/049-cleanup-list-network.log) | passed | 0 |
| [cleanup-inspect-network](logs/050-cleanup-inspect-network.log) | passed | 0 |
| [cleanup](logs/051-cleanup.log) | passed | 1 |
| [cleanup-list-container](logs/052-cleanup-list-container.log) | passed | 0 |
| [cleanup-list-volume](logs/053-cleanup-list-volume.log) | passed | 0 |
| [cleanup-list-network](logs/054-cleanup-list-network.log) | passed | 0 |

Synthetic fixtures only. Linux/ARM64; no LLM-quality, current-main, full-protocol or other-platform claim. Images/build cache remain available; containers, networks and the fresh state volume are removed.
