"""One narrow invite receipt and mail-attempt record; neither stores a token or message."""
from __future__ import annotations

import hashlib
import json
from uuid import UUID, uuid4

from sqlalchemy import text

from app.api.contracts import VersionedApiError
from app.services.security_audit import append_security_audit_event


def invite_request_hash(email: str, role_key: str, lifetime_seconds: int) -> str:
    return hashlib.sha256(json.dumps([email.strip().lower(), role_key, lifetime_seconds]).encode()).hexdigest()


async def invite_receipt(session, *, org_id: UUID, actor_user_id: UUID, operation_id: UUID, request_hash: str):
    await session.execute(text("select pg_advisory_xact_lock(hashtextextended(:key,0))"),
                          {"key": f"invite-operation:{org_id}:{actor_user_id}:{operation_id}"})
    row = (await session.execute(text("""select request_hash,invite_id from public.org_invite_operation_receipts
        where org_id=cast(:org as uuid) and actor_user_id=cast(:actor as uuid) and operation_id=cast(:op as uuid)"""),
        {"org": str(org_id), "actor": str(actor_user_id), "op": str(operation_id)})).mappings().one_or_none()
    if row and row["request_hash"] != request_hash:
        raise VersionedApiError(409, "idempotency_conflict", "The operation identifier was already used for another request.")
    return row


async def store_invite_receipt(session, *, org_id, actor_user_id, operation_id, request_hash, invite_id):
    await session.execute(text("""insert into public.org_invite_operation_receipts
        (org_id,actor_user_id,operation_id,command,request_hash,invite_id)
        values (cast(:org as uuid),cast(:actor as uuid),cast(:op as uuid),'invite.create',:hash,cast(:invite as uuid))"""),
        {"org": str(org_id), "actor": str(actor_user_id), "op": str(operation_id), "hash": request_hash, "invite": str(invite_id)})


async def begin_invite_mail_attempt(session, *, org_id, actor_user_id, operation_id, invite_id, email, resend):
    attempt_id = uuid4()
    await session.execute(text("""insert into public.org_invite_mail_attempts
        (id,org_id,actor_user_id,invite_id,operation_id,kind,outcome)
        values (cast(:id as uuid),cast(:org as uuid),cast(:actor as uuid),cast(:invite as uuid),cast(:op as uuid),:kind,'pending')"""),
        {"id": str(attempt_id), "org": str(org_id), "actor": str(actor_user_id), "invite": str(invite_id),
         "op": str(operation_id), "kind": "resent" if resend else "created"})
    await append_security_audit_event(session, org_id=org_id, actor_user_id=actor_user_id,
        event_type="invite_email_requested", source_key=f"invite-mail:{attempt_id}:requested",
        target_email=email, resource_type="organization_invite", resource_id=invite_id,
        operation_id=operation_id, metadata={"attempt_id": str(attempt_id)})
    return attempt_id


async def invite_mail_outcome(session, *, org_id, actor_user_id, operation_id):
    return (await session.execute(text("""select outcome from public.org_invite_mail_attempts
        where org_id=cast(:org as uuid) and actor_user_id=cast(:actor as uuid) and operation_id=cast(:op as uuid)
        order by created_at desc,id desc limit 1"""),
        {"org": str(org_id), "actor": str(actor_user_id), "op": str(operation_id)})).scalar_one_or_none()


async def finish_invite_mail_attempt(session, *, org_id, actor_user_id, attempt_id, outcome, error_code=None):
    if outcome not in {"accepted", "failed", "unknown"}:
        raise ValueError("Invalid invite mail outcome")
    row = (await session.execute(text("""update public.org_invite_mail_attempts
        set outcome=:outcome,error_code=:error,completed_at=clock_timestamp()
        where id=cast(:id as uuid) and org_id=cast(:org as uuid) and actor_user_id=cast(:actor as uuid)
          and outcome='pending' returning invite_id,operation_id"""),
        {"id": str(attempt_id), "org": str(org_id), "actor": str(actor_user_id), "outcome": outcome, "error": error_code})).mappings().one_or_none()
    if row is not None:
        await append_security_audit_event(session, org_id=org_id, actor_user_id=actor_user_id,
            event_type=f"invite_email_{outcome}", source_key=f"invite-mail:{attempt_id}:outcome",
            resource_type="organization_invite", resource_id=row["invite_id"], operation_id=row["operation_id"],
            metadata={"attempt_id": str(attempt_id), **({"error_code": error_code} if error_code else {})})
