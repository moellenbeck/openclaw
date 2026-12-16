ARG NODE_IMAGE=docker.io/library/node:24.22.1-trixie@sha256:e8bc2eedd0e82fb45a4d9a68aff03d1fbe478fc5794a67d7dc06b72a2caaa2ec
ARG PYTHON_IMAGE=docker.io/library/python:3.13-slim@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7
FROM ${NODE_IMAGE} AS source
ARG SOURCE_URL
ARG SOURCE_SHA256
ADD --checksum=sha256:${SOURCE_SHA256} ${SOURCE_URL} /tmp/source.tar.gz
WORKDIR /app
RUN tar -xzf /tmp/source.tar.gz --strip-components=1 -C /app && rm /tmp/source.tar.gz
RUN corepack enable
ENV NODE_OPTIONS=--max-old-space-size=6144
RUN pnpm install --frozen-lockfile && rm -rf /root/.local/share/pnpm/store /root/.npm/_cacache
# The worker bundle includes Darwin addons even when built on Linux. Fetch and
# verify their lockfile-pinned archives before the offline product build.
RUN node --import ./scripts/tsx.mjs --input-type=module -e "import { prepareWorkerDarwinNativeAssets } from './scripts/lib/fs-safe-worker-native-assets.mts'; import { resolveFsSafePackageManifest } from './scripts/lib/fs-safe-windows-helper-asset.mts'; const assets = await prepareWorkerDarwinNativeAssets(process.cwd(), resolveFsSafePackageManifest(process.cwd())); console.log(JSON.stringify(assets.map(({fileName, sha256}) => ({fileName, sha256}))));" > /lab-worker-assets.json

FROM source AS gateway
ARG SOURCE_COMMIT
RUN --network=none GIT_COMMIT="${SOURCE_COMMIT}" pnpm build
COPY inputs.json /lab-inputs.json
COPY expected-runtime-sources.json /lab-expected-source.json
COPY scripts /lab-scripts
RUN mkdir -p /lab && chown node:node /lab
USER node
CMD ["node", "openclaw.mjs", "--profile", "a2a-lab", "gateway", "run", "--port", "18789", "--bind", "lan"]

FROM ${NODE_IMAGE} AS fixtures
COPY scripts /lab-scripts
USER node
CMD ["node", "/lab-scripts/model-fixture.mjs"]

FROM ${NODE_IMAGE} AS sdk-client
WORKDIR /client
COPY js-client/package.json js-client/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY scripts /client/scripts
USER node
CMD ["node", "/client/scripts/prove-sdk-raw-files.mjs"]

FROM ${PYTHON_IMAGE} AS python-client
WORKDIR /client
COPY python-requirements.lock /client/requirements.lock
RUN pip install --no-cache-dir --require-hashes --report /client/install-report.json -r /client/requirements.lock
COPY scripts /client/scripts
USER 1000:1000
ENV PYTHONDONTWRITEBYTECODE=1
CMD ["python", "/client/scripts/prove-python-interop.py"]
