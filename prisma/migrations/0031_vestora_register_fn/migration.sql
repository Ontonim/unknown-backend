-- POST /auth/register: phone lock, ghonta-r SMS limit, send record, (purono invite registration batil), registration insert
-- ek call-e (1 RTT, ager 5: BEGIN, lock, send, create, COMMIT).
-- Return: 0 = toiri hoyeche; > 0 = ghonta-r limit shesh, koto second pore abar para jabe (kichu lekha hoy na).
-- plpgsql-e protita statement notun snapshot pay, tai lock-er porer count parallel request-er commit kora send-o dekhe.
-- Lock key resend-er sathe ek ('vs:otp:' || phone). Big O: (phone, sentAt) index, O(log N + k), k <= p_max_sends.
CREATE FUNCTION "vestora_registration_start"(
  p_id TEXT,
  p_account_type TEXT,
  p_full_name TEXT,
  p_entity_name TEXT,
  p_country TEXT,
  p_email TEXT,
  p_phone TEXT,
  p_password_hash TEXT,
  p_risk_accepted BOOLEAN,
  p_terms_version TEXT,
  p_invitation_id TEXT,
  p_code_hash TEXT,
  p_send_id TEXT,
  p_now TIMESTAMP(3),
  p_code_expires_at TIMESTAMP(3),
  p_max_sends INTEGER
) RETURNS INTEGER LANGUAGE plpgsql AS $$
DECLARE
  nth_send TIMESTAMP(3);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('vs:otp:' || p_phone));

  -- Gato ghonta-y p_max_sends-tom notun send thakle limit shesh: oita ghonta par hole abar para jabe
  SELECT "sentAt" INTO nth_send FROM "vestora_otp_sends"
  WHERE "phone" = p_phone AND "sentAt" > p_now - INTERVAL '1 hour'
  ORDER BY "sentAt" DESC
  OFFSET p_max_sends - 1 LIMIT 1;
  IF FOUND THEN
    RETURN GREATEST(1, CEIL(EXTRACT(EPOCH FROM (nth_send + INTERVAL '1 hour' - p_now)))::INTEGER);
  END IF;

  INSERT INTO "vestora_otp_sends" ("id", "phone", "sentAt") VALUES (p_send_id, p_phone, p_now);

  -- Ek invite-er ager adha-shesh registration batil
  IF p_invitation_id IS NOT NULL THEN
    DELETE FROM "vestora_registrations" WHERE "invitationId" = p_invitation_id AND "completedAt" IS NULL;
  END IF;

  INSERT INTO "vestora_registrations" (
    "id", "accountType", "fullName", "entityName", "country", "email", "phone", "passwordHash",
    "riskAcceptedAt", "termsAcceptedAt", "termsVersion", "invitationId",
    "codeHash", "codeSentAt", "codeExpiresAt", "attempts", "createdAt"
  ) VALUES (
    p_id, p_account_type::"VAccountType", p_full_name, p_entity_name, p_country, p_email, p_phone, p_password_hash,
    CASE WHEN p_risk_accepted THEN p_now END, p_now, p_terms_version, p_invitation_id,
    p_code_hash, p_now, p_code_expires_at, 0, p_now
  );

  RETURN 0;
END $$;
