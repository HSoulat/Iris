#!/bin/sh
# nginx image start-up hook, sorted before 20-envsubst-on-templates.sh: that hook skips
# rendering when NGINX_ENVSUBST_OUTPUT_DIR does not exist, and /tmp starts empty (the root
# filesystem is read-only), so create the directory the Studio boot snippet is written to.
set -eu
mkdir -p /tmp/iris-nginx
