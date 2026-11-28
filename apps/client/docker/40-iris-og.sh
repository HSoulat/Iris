#!/bin/sh
# nginx image start-up hook: see inject-og.sh.
exec /usr/local/share/iris/inject-og.sh /usr/share/nginx/html/index.html /tmp/iris-og/index.html
