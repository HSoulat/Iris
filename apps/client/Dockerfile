# Web build of the Expo client, served by unprivileged nginx.
# Pinned by digest; bump tag and digest together.
FROM node:26.12.1-bookworm@sha256:5c4012d11d9857c42713ba511fbc19645cac1706bb710d51d42b0d301dff7f88 AS build
ENV CI=1
WORKDIR /work
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY patches/ patches/
COPY apps/client/package.json apps/client/
COPY packages/api-client/package.json packages/api-client/
# Node 25+ no longer bundles corepack; install the pnpm version from package.json's packageManager.
RUN npm install -g pnpm@10.8.1 && pnpm install --frozen-lockfile
COPY apps/client/ apps/client/
COPY packages/api-client/ packages/api-client/
# Public, non-secret build-time configuration (inlined into the bundle by Expo).
ARG EXPO_PUBLIC_API_BASE_URL
# Release images set the tag (vX.Y.Z) so the source link opens that tree; empty means the
# default branch of the source repository.
ARG EXPO_PUBLIC_IRIS_SOURCE_REVISION=""
RUN cd apps/client \
    && EXPO_PUBLIC_API_BASE_URL="$EXPO_PUBLIC_API_BASE_URL" \
       EXPO_PUBLIC_IRIS_SOURCE_REVISION="$EXPO_PUBLIC_IRIS_SOURCE_REVISION" \
       npx expo export --platform web --output-dir dist \
    && node scripts/inject-font-preloads.mjs dist

FROM nginxinc/nginx-unprivileged:1.31.7-alpine@sha256:b5047b9b76845eac124358373c6852377c52e4b05834a47647e955dd91cb8f1e
# Alpine security fixes not yet in the pinned base (brotli, curl, expat, libxml2, libxslt, musl,
# zlib; release 0.2.0 image scan). Remove once nginx republishes 1.31.x-alpine with them.
USER root
RUN apk upgrade --no-cache
COPY apps/client/nginx.conf /etc/nginx/conf.d/default.conf
COPY apps/client/security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY --from=build /work/apps/client/dist /usr/share/nginx/html
# The Studio boot-fragment URL is rendered at container start by the image's envsubst hook
# (only these variables, so nginx's own $uri etc. stay intact) into a writable /tmp snippet.
COPY apps/client/docker/nginx-templates/ /etc/nginx/templates/
COPY --chmod=755 apps/client/docker/19-iris-nginx-dir.sh /docker-entrypoint.d/19-iris-nginx-dir.sh
ENV NGINX_ENTRYPOINT_LOCAL_RESOLVERS=1 \
    NGINX_ENVSUBST_FILTER='^(IRIS_STUDIO_URL|NGINX_LOCAL_RESOLVERS)$' \
    NGINX_ENVSUBST_OUTPUT_DIR=/tmp/iris-nginx \
    IRIS_STUDIO_URL=https://iris-studio:8000
# Runs at container start (nginx image entrypoint): injects the studio-level Open Graph tags
# from IRIS_PUBLIC_STUDIO_NAME, IRIS_PUBLIC_TAGLINE, IRIS_PUBLIC_SHARE_IMAGE (FR-006).
COPY --chmod=755 apps/client/docker/inject-og.sh /usr/local/share/iris/inject-og.sh
COPY --chmod=755 apps/client/docker/40-iris-og.sh /docker-entrypoint.d/40-iris-og.sh
USER 101
EXPOSE 8080
