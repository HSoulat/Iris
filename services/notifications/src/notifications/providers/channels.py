"""Provider-neutral email and push ports. No adapter is enabled until a provider decision
is recorded in the provider decision log; deliveries are then 'suppressed'."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol


class PermanentDeliveryError(Exception):
    """The provider rejected the recipient permanently (e.g. invalid device token)."""


@dataclass(frozen=True, slots=True)
class EmailMessage:
    to: str
    subject: str
    text: str


@dataclass(frozen=True, slots=True)
class PushMessage:
    token: str
    platform: str
    category: str
    resource_reference: str | None


class EmailSender(Protocol):
    async def send(self, message: EmailMessage) -> None: ...


class PushSender(Protocol):
    name: str

    async def send(self, message: PushMessage) -> None: ...
