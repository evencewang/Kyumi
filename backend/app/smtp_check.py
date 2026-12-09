"""Check the configured SMTP connection without sending a message."""

import smtplib
import socket
import ssl
import sys

from app.services.mailer import failure_code, open_smtp, smtp_settings_from_env


def main() -> int:
    try:
        settings = smtp_settings_from_env()
    except (KeyError, ValueError, RuntimeError):
        print("Invalid SMTP configuration. Check SMTP_HOST, SMTP_PORT, and SMTP_SECURITY.", file=sys.stderr)
        return 1
    if settings.password and not settings.username:
        print("SMTP_PASSWORD is set. Set SMTP_USER to check authentication.", file=sys.stderr)
        return 1

    try:
        with open_smtp(settings) as client:
            client.ehlo_or_helo_if_needed()
    except socket.gaierror:
        print("Could not resolve the SMTP relay. Check SMTP_HOST and DNS.", file=sys.stderr)
    except TimeoutError:
        print("SMTP connection timed out. Check the relay port, firewall, and outbound SMTP access.", file=sys.stderr)
    except ssl.SSLError:
        print("SMTP TLS failed. Check SMTP_SECURITY, the relay hostname, and its certificate.", file=sys.stderr)
    except smtplib.SMTPAuthenticationError:
        print("SMTP authentication failed. Check SMTP_USER and SMTP_PASSWORD.", file=sys.stderr)
    except smtplib.SMTPNotSupportedError:
        print("The SMTP relay lacks the configured TLS or authentication capability.", file=sys.stderr)
    except ValueError:
        print("The SMTP client could not use the relay hostname or credentials. Check their format.", file=sys.stderr)
    except OSError as error:
        print(f"SMTP connection failed ({failure_code(error)}). Check the relay settings and network.", file=sys.stderr)
    else:
        print("SMTP connection, configured TLS, and optional authentication passed. A signup tests delivery.")
        return 0
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
