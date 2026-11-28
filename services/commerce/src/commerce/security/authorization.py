"""Commerce service exports for resource-scope and workload authorization."""

from iris_security.authorization import (
    Action,
    Principal,
    ResourceScope,
    Role,
    is_authorized,
)
from iris_security.workload import (
    AccessTokenVerifier,
    WorkloadIdentity,
    verify_workload_identity,
)

__all__ = [
    "AccessTokenVerifier",
    "Action",
    "Principal",
    "ResourceScope",
    "Role",
    "WorkloadIdentity",
    "is_authorized",
    "verify_workload_identity",
]
