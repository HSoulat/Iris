"""Typed problem responses: a stable `type` and `title` clients can match on."""

from iris_security.authorization import Action, Principal, ResourceScope, denial_code
from starlette.exceptions import HTTPException

# Stable `code` added by feature 007 (FR-035); clients translate it.
VOUCHER_CODE_TAKEN = "voucher_code_taken"
VOUCHER_PERCENTAGE_TOO_HIGH = "voucher_percentage_too_high"
VOUCHER_DATES_INVALID = "voucher_dates_invalid"
VOUCHER_CURRENCY_MISMATCH = "voucher_currency_mismatch"
# code -> (HTTP status, field) as in contracts/openapi-additions.yaml § Problem.code.
VOUCHER_PROBLEMS_007: dict[str, tuple[int, str]] = {
    VOUCHER_CODE_TAKEN: (409, "code"),
    VOUCHER_PERCENTAGE_TOO_HIGH: (422, "discountValue"),
    VOUCHER_DATES_INVALID: (422, "validUntil"),
    VOUCHER_CURRENCY_MISMATCH: (422, "currency"),
}


class TypedProblem(HTTPException):
    """An HTTP error rendered with its own problem `type` and `title`, and optional `code`."""

    def __init__(
        self,
        status_code: int,
        problem_type: str,
        title: str,
        *,
        code: str | None = None,
        field: str | None = None,
    ) -> None:
        super().__init__(status_code=status_code, detail=title)
        self.problem_type = problem_type
        self.title = title
        self.code = code
        self.field = field


class ForbiddenProblem(HTTPException):
    """A 403 that may carry ``code`` (``auth.recent_mfa_required`` when only MFA is missing)."""

    def __init__(self, detail: str, code: str | None = None) -> None:
        super().__init__(status_code=403, detail=detail)
        self.code = code


def forbidden(
    principal: Principal, action: Action, scope: ResourceScope, detail: str
) -> HTTPException:
    """The 403 for a denied ``action``, with the recent-MFA code when that is the only gap."""
    return ForbiddenProblem(detail, denial_code(principal, action, scope))
