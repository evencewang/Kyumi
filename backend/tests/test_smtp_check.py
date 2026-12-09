import os
import smtplib
import socket
import ssl
import unittest
from contextlib import redirect_stderr, redirect_stdout
from io import StringIO
from unittest.mock import MagicMock, patch

from app import smtp_check
from app.services.mailer import SmtpSettings


SMTP_ENV = {
    "KYUMI_SMTP_HOST": "relay.example.test",
    "KYUMI_SMTP_PORT": "465",
    "KYUMI_SMTP_SECURITY": "ssl",
    "KYUMI_SMTP_USERNAME": "relay-user",
    "KYUMI_SMTP_PASSWORD": "example-secret",
    "KYUMI_SMTP_ALLOWED_RECIPIENTS": "team@example.test",
}


class SmtpCheckTest(unittest.TestCase):
    def run_probe(self, env, relay=None, error=None):
        stdout, stderr = StringIO(), StringIO()
        with (
            patch.dict(os.environ, env, clear=True),
            patch.object(smtp_check, "open_smtp", return_value=relay, side_effect=error) as open_smtp,
            redirect_stdout(stdout),
            redirect_stderr(stderr),
        ):
            status = smtp_check.main()
        return status, stdout.getvalue(), stderr.getvalue(), open_smtp

    def test_connects_and_closes_without_issuing_envelope_or_data_commands(self):
        relay = MagicMock()
        status, output, errors, open_smtp = self.run_probe(SMTP_ENV, relay=relay)
        open_smtp.assert_called_once_with(
            SmtpSettings(
                host="relay.example.test",
                port=465,
                security="ssl",
                username="relay-user",
                password="example-secret",
                allowed_recipients=frozenset({"team@example.test"}),
            )
        )
        self.assertEqual(status, 0)
        self.assertIn("A signup tests delivery", output)
        self.assertEqual(errors, "")
        relay.__enter__.assert_called_once()
        relay.__exit__.assert_called_once()
        client = relay.__enter__.return_value
        client.ehlo_or_helo_if_needed.assert_called_once()
        self.assertEqual([name for name, _, _ in client.method_calls], ["ehlo_or_helo_if_needed"])

    def test_rejects_invalid_configuration_without_attempting_connection(self):
        invalid_configs = (
            {},
            {**SMTP_ENV, "KYUMI_SMTP_HOST": " "},
            {**SMTP_ENV, "KYUMI_SMTP_SECURITY": "bogus"},
            {**SMTP_ENV, "KYUMI_SMTP_PORT": "abc"},
            {**SMTP_ENV, "KYUMI_SMTP_PORT": "65536"},
        )
        for env in invalid_configs:
            with self.subTest(env=env):
                status, output, errors, open_smtp = self.run_probe(env)
                self.assertEqual(status, 1)
                self.assertEqual(output, "")
                self.assertIn("Invalid SMTP configuration", errors)
                open_smtp.assert_not_called()

    def test_requires_username_when_password_is_set(self):
        status, output, errors, open_smtp = self.run_probe({**SMTP_ENV, "KYUMI_SMTP_USERNAME": ""})
        self.assertEqual(status, 1)
        self.assertEqual(output, "")
        self.assertIn("Set SMTP_USER", errors)
        self.assertNotIn("example-secret", errors)
        open_smtp.assert_not_called()

    def test_reports_helpful_categories_without_relay_replies_or_secrets(self):
        detail = "example-secret from relay-user"
        failures = (
            (socket.gaierror(detail), "resolve the SMTP relay"),
            (TimeoutError(detail), "connection timed out"),
            (ssl.SSLCertVerificationError(detail), "TLS failed"),
            (smtplib.SMTPAuthenticationError(535, detail.encode()), "authentication failed"),
            (smtplib.SMTPNotSupportedError(detail), "configured TLS or authentication"),
            (UnicodeError(detail), "Check their format"),
            (ConnectionRefusedError(detail), "connection failed (network)"),
            (smtplib.SMTPConnectError(421, detail.encode()), "connection failed (smtp_421)"),
        )
        for error, message in failures:
            with self.subTest(failure=type(error).__name__):
                status, output, errors, _ = self.run_probe(SMTP_ENV, error=error)
                self.assertEqual(status, 1)
                self.assertEqual(output, "")
                self.assertIn(message, errors)
                self.assertNotIn("example-secret", errors)
                self.assertNotIn("relay-user", errors)
