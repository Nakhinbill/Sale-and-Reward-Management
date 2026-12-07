"""Supabase access-token verification.

The actor UUID passed to every lucky_draw.* function comes ONLY from the `sub` claim of a token
verified here. Request bodies never carry an actor identity.

Supports Supabase's asymmetric JWT signing keys (ES256/RS256, via the project's JWKS endpoint) and,
optionally, the legacy shared HS256 secret when SUPABASE_JWT_SECRET is set.
"""

from __future__ import annotations

import uuid
from typing import Any, Callable

import jwt
from jwt import PyJWKClient

ASYMMETRIC_ALGS = ("ES256", "RS256", "EdDSA")


class AuthError(Exception):
    pass


class TokenVerifier:
    def __init__(
        self,
        supabase_url: str,
        jwt_secret: str | None = None,
        *,
        key_resolver: Callable[[str], Any] | None = None,
    ) -> None:
        base = supabase_url.rstrip("/")
        self.issuer = f"{base}/auth/v1"
        self.jwt_secret = jwt_secret or None
        if key_resolver is None:
            client = PyJWKClient(f"{self.issuer}/.well-known/jwks.json", cache_keys=True, lifespan=600, timeout=5)
            key_resolver = lambda token: client.get_signing_key_from_jwt(token).key  # noqa: E731
        self._resolve_key = key_resolver

    def verify(self, token: str) -> uuid.UUID:
        try:
            header = jwt.get_unverified_header(token)
        except jwt.PyJWTError as exc:
            raise AuthError("malformed token") from exc
        alg = header.get("alg")
        if alg == "HS256":
            if not self.jwt_secret:
                raise AuthError("HS256 tokens are not accepted (no legacy secret configured)")
            key: Any = self.jwt_secret
        elif alg in ASYMMETRIC_ALGS:
            try:
                key = self._resolve_key(token)
            except Exception as exc:  # unknown kid, JWKS unreachable, ...
                raise AuthError("signing key not found") from exc
        else:
            raise AuthError("unsupported algorithm")

        try:
            claims = jwt.decode(
                token,
                key,
                algorithms=[alg],
                audience="authenticated",
                issuer=self.issuer,
                leeway=30,
                options={"require": ["exp", "sub", "aud", "iss"]},
            )
        except jwt.PyJWTError as exc:
            raise AuthError("invalid token") from exc

        if claims.get("role") != "authenticated" or claims.get("is_anonymous") is True:
            raise AuthError("not a signed-in user")
        try:
            return uuid.UUID(str(claims["sub"]))
        except ValueError as exc:
            raise AuthError("invalid subject") from exc
