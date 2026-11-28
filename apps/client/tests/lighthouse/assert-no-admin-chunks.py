#!/usr/bin/env python3
"""Fail if the home page requested a route chunk that holds admin code (SC-006, T145).

Usage: assert-no-admin-chunks.py <exported dist dir> <lighthouse results dir>

Route-group splitting (expo-router `asyncRoutes.web`) puts each screen in its own chunk named
after the file, so the group is not in the name. Admin chunks are found by content instead: only
admin screens call `t("admin.<section>.<key>")`, so a script other than the shared bundles that
contains such a string is admin code.
"""

import json
import re
import sys
from pathlib import Path

dist, results = Path(sys.argv[1]), Path(sys.argv[2])
chunks = sorted((dist / "_expo/static/js/web").glob("*.js"))
admin = {
    chunk.name
    for chunk in chunks
    if re.search(
        r'["\']admin\.[a-zA-Z]+\.[a-zA-Z]+', chunk.read_text(encoding="utf-8", errors="ignore")
    )
    and not chunk.name.startswith(("entry-", "__common-", "__expo-metro-runtime-"))
}
if not admin:
    sys.exit("no admin chunk found: route-group code splitting is not in effect")

reports = list(results.glob("lhr-*.json"))
if not reports:
    sys.exit(f"no Lighthouse report in {results}")
failed = False
for report in reports:
    items = json.loads(report.read_text())["audits"]["network-requests"]["details"]["items"]
    requested = {item["url"].rsplit("/", 1)[-1] for item in items}
    leaked = sorted(requested & admin)
    if leaked:
        failed = True
        print(f"{report.name}: admin chunks requested on /: {leaked}")
print(
    f"{len(admin)} admin chunks; none requested on / in {len(reports)} run(s)" if not failed else ""
)
sys.exit(1 if failed else 0)
