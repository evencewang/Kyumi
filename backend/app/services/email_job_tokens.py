"""Opaque delivery-specific unsubscribe tokens; no address appears in the URL."""
import base64
import hashlib
import hmac
from uuid import UUID


class EmailJobTokenCodec:
    def __init__(self, secret: str):
        if len(secret) < 32:
            raise ValueError("A strong unsubscribe signing secret is required.")
        self.secret = secret.encode()

    def encode(self, delivery_id: UUID) -> str:
        payload = f"ej1.{delivery_id}"
        signature = base64.urlsafe_b64encode(hmac.new(self.secret, payload.encode(), hashlib.sha256).digest()).rstrip(b"=").decode()
        return f"{payload}.{signature}"

    def decode(self, token: str) -> UUID:
        try:
            version, identifier, _ = token.split(".")
            delivery_id = UUID(identifier)
            if version != "ej1" or not hmac.compare_digest(token, self.encode(delivery_id)):
                raise ValueError
            return delivery_id
        except (ValueError, TypeError) as error:
            raise ValueError("This unsubscribe link is not valid.") from error
