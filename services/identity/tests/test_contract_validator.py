from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path

import pytest
import yaml

SCRIPT_PATH = Path(__file__).parents[3] / "scripts" / "validate-contracts.py"
SPEC = spec_from_file_location("validate_contracts", SCRIPT_PATH)
assert SPEC is not None and SPEC.loader is not None
VALIDATOR = module_from_spec(SPEC)
SPEC.loader.exec_module(VALIDATOR)


def test_openapi_contract_has_unique_keys_and_valid_references() -> None:
    path_count, operation_count = VALIDATOR.validate_contract()
    assert path_count > 0
    assert operation_count > 0


def test_duplicate_yaml_keys_are_rejected() -> None:
    with pytest.raises(VALIDATOR.ContractValidationError, match="Duplicate YAML mapping key"):
        yaml.load("root:\n  key: one\n  key: two\n", Loader=VALIDATOR.UniqueKeyLoader)
