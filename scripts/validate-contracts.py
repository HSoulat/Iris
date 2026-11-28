"""Validate OpenAPI/event contracts: uniqueness, references, security, errors, idempotency."""

import re
import sys
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import yaml

ROOT = Path(__file__).resolve().parents[1]
OPENAPI_PATH = ROOT / "contracts" / "openapi.yaml"
EVENTS_PATH = ROOT / "contracts" / "events.md"
EVENT_ALLOWLIST_PATH = ROOT / "packages" / "events-python" / "src" / "iris_events" / "orm.py"
# Retryable commands that must carry an Idempotency-Key (contract x-iris-conventions.retries).
IDEMPOTENT_OPERATIONS = frozenset(
    {
        "createBooking",
        "cancelBooking",
        "withdrawFromWaitlist",
        "applyPassToBooking",
        "createCheckout",
        "refundUnusedPass",
        "cancelClass",
        "inviteTeacher",
    }
)
# Fields that must never appear in a response schema unless explicitly write-only/one-time.
_SECRET_FIELD = re.compile(r"(password|secret|recoveryCode|providerToken|cardNumber)", re.I)
HTTP_METHODS = {"get", "put", "post", "delete", "options", "head", "patch", "trace"}


class ContractValidationError(ValueError):
    """Raised when a machine-checkable API contract invariant is violated."""


class UniqueKeyLoader(yaml.SafeLoader):
    """Safe YAML loader that rejects duplicate mapping keys."""


def _construct_unique_mapping(
    loader: UniqueKeyLoader, node: yaml.MappingNode, deep: bool = False
) -> dict[object, Any]:
    mapping: dict[object, Any] = {}
    for key_node, value_node in node.value:
        key = loader.construct_object(key_node, deep=deep)
        if key in mapping:
            raise ContractValidationError(f"Duplicate YAML mapping key: {key!r}")
        mapping[key] = loader.construct_object(value_node, deep=deep)
    return mapping


UniqueKeyLoader.add_constructor(
    yaml.resolver.BaseResolver.DEFAULT_MAPPING_TAG,
    _construct_unique_mapping,
)


def _walk(value: object) -> Iterator[object]:
    yield value
    if isinstance(value, dict):
        for item in value.values():
            yield from _walk(item)
    elif isinstance(value, list):
        for item in value:
            yield from _walk(item)


def _resolve_pointer(document: dict[str, Any], ref: str) -> None:
    if not ref.startswith("#/"):
        raise ContractValidationError(f"External or malformed reference is not allowed: {ref}")
    current: object = document
    for encoded_part in ref[2:].split("/"):
        part = encoded_part.replace("~1", "/").replace("~0", "~")
        if isinstance(current, dict) and part in current:
            current = current[part]
        else:
            raise ContractValidationError(f"Unresolved OpenAPI reference: {ref}")


def validate_contract(path: Path = OPENAPI_PATH) -> tuple[int, int]:
    """Validate contract shape and return path/operation counts."""
    try:
        document = yaml.load(path.read_text(encoding="utf-8"), Loader=UniqueKeyLoader)
    except yaml.YAMLError as exc:
        raise ContractValidationError(f"Invalid OpenAPI YAML: {exc}") from exc
    if not isinstance(document, dict):
        raise ContractValidationError("OpenAPI document root must be a mapping")
    if document.get("openapi") != "3.1.0":
        raise ContractValidationError("OpenAPI version must be 3.1.0")

    servers = document.get("servers")
    if not isinstance(servers, list) or not servers:
        raise ContractValidationError("OpenAPI server must declare the /api/v1 base path")
    if any(
        not isinstance(server, dict)
        or not isinstance(server.get("url"), str)
        or not server["url"].rstrip("/").endswith("/api/v1")
        for server in servers
    ):
        raise ContractValidationError("Every OpenAPI server URL must end in /api/v1")

    paths = document.get("paths")
    if not isinstance(paths, dict) or not paths:
        raise ContractValidationError("OpenAPI paths must be a non-empty mapping")
    operation_ids: set[str] = set()
    operation_count = 0
    for path_name, path_item in paths.items():
        if not isinstance(path_name, str) or path_name.startswith("/api/v1/"):
            raise ContractValidationError("Paths must be relative to the /api/v1 server URL")
        if not isinstance(path_item, dict):
            continue
        for method, operation in path_item.items():
            if method.lower() not in HTTP_METHODS or not isinstance(operation, dict):
                continue
            operation_id = operation.get("operationId")
            if not isinstance(operation_id, str) or not operation_id:
                raise ContractValidationError(f"Missing operationId: {method.upper()} {path_name}")
            if operation_id in operation_ids:
                raise ContractValidationError(f"Duplicate operationId: {operation_id}")
            operation_ids.add(operation_id)
            operation_count += 1
            _check_operation(document, path_name, method, operation, path_item)

    for item in _walk(document):
        if isinstance(item, dict) and isinstance(item.get("$ref"), str):
            _resolve_pointer(document, item["$ref"])

    performance = document.get("x-performance-targets")
    initial_load = performance.get("initialLoad") if isinstance(performance, dict) else None
    request_mix = initial_load.get("requestMixPercent") if isinstance(initial_load, dict) else None
    if not isinstance(request_mix, dict) or sum(request_mix.values()) != 100:
        raise ContractValidationError("Initial-load request mix percentages must total 100")
    for profile_name in (
        "bookingAttemptOutcomesPercent",
        "waitlistOperationMixPercent",
        "studentBookingOperationMixPercent",
    ):
        profile = initial_load.get(profile_name)
        if not isinstance(profile, dict) or sum(profile.values()) != 100:
            raise ContractValidationError(f"Initial-load {profile_name} percentages must total 100")

    _check_event_contract()
    return len(paths), operation_count


def _check_operation(
    document: dict[str, Any],
    path_name: str,
    method: str,
    operation: dict[str, Any],
    path_item: dict[str, Any],
) -> None:
    label = f"{method.upper()} {path_name}"
    security = operation.get("security", document.get("security"))
    if security is None:
        raise ContractValidationError(f"No authorization policy declared: {label}")
    if path_name.startswith("/internal/") and security != [{"serviceAuth": []}]:
        raise ContractValidationError(f"Internal operation must require serviceAuth: {label}")
    responses = operation.get("responses", {})
    public = security in ([], [{}])
    if not public and not any(str(code).startswith("4") for code in responses):
        raise ContractValidationError(f"No documented client errors: {label}")
    if operation.get("operationId") in IDEMPOTENT_OPERATIONS:
        parameters = [*path_item.get("parameters", []), *operation.get("parameters", [])]
        refs = {item.get("$ref") for item in parameters if isinstance(item, dict)}
        if "#/components/parameters/IdempotencyKey" not in refs:
            raise ContractValidationError(f"Retryable command lacks Idempotency-Key: {label}")
    for code, response in responses.items():
        if str(code).startswith("2"):
            for item in _walk(response):
                if isinstance(item, dict) and isinstance(item.get("properties"), dict):
                    for name, schema in item["properties"].items():
                        if _SECRET_FIELD.search(name) and not (
                            isinstance(schema, dict) and schema.get("writeOnly")
                        ):
                            raise ContractValidationError(
                                f"Secret-like field {name!r} in success response: {label}"
                            )


def _check_event_contract() -> None:
    """Every event type the services may emit must be documented in events.md."""
    if not EVENTS_PATH.exists() or not EVENT_ALLOWLIST_PATH.exists():
        return
    documented = set(re.findall(r"`([a-z]+\.[a-z.]+)`", EVENTS_PATH.read_text(encoding="utf-8")))
    allowlist = EVENT_ALLOWLIST_PATH.read_text(encoding="utf-8")
    block = allowlist.split("_EVENT_DATA_FIELDS = {", 1)[-1].split("}\n", 1)[0]
    emitted = set(re.findall(r'"((?:studio|commerce|identity)\.[a-z.]+)"', block))
    missing = sorted(emitted - documented)
    if missing:
        raise ContractValidationError(f"Event types missing from events.md: {missing}")


def main() -> int:
    try:
        path_count, operation_count = validate_contract()
    except (ContractValidationError, OSError) as exc:
        print(f"Contract validation failed: {exc}", file=sys.stderr)
        return 1
    print(f"OpenAPI contract valid: {path_count} paths, {operation_count} operations")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
