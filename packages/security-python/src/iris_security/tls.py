"""TLS trust for outbound calls: system roots plus an optional private CA bundle.

Set ``IRIS_CA_BUNDLE`` to a PEM file (for example a cluster-internal CA) to trust it for
service-to-service calls and OIDC key fetching, in addition to the default roots.
"""

from __future__ import annotations

import os
import ssl
from functools import cache


@cache
def ssl_context() -> ssl.SSLContext:
    """Return the shared verifying context; hostname checks are always enabled."""
    context = ssl.create_default_context()
    bundle = os.environ.get("IRIS_CA_BUNDLE")
    if bundle:
        context.load_verify_locations(cafile=bundle)
    return context
