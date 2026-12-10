"""Self-signed certificate for the HTTPS listener (browsers only allow the microphone on HTTPS pages)."""
from __future__ import annotations

import datetime as dt
import ipaddress
import logging
import os
import socket

log = logging.getLogger("sentinel.tls")


def ensure_cert(directory: str) -> tuple[str, str]:
    """Return (cert, key) paths, creating a self-signed pair covering this machine's names and IPs if needed."""
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.x509.oid import NameOID

    os.makedirs(directory, exist_ok=True)
    cert_p, key_p = os.path.join(directory, "sentinel.crt"), os.path.join(directory, "sentinel.key")
    try:
        from .discovery import local_ips
        ips = set(local_ips()) | {"127.0.0.1"}
    except Exception:  # noqa: BLE001
        ips = {"127.0.0.1"}
    names = {"localhost", socket.gethostname(), f"{socket.gethostname()}.local"}
    if os.path.exists(cert_p) and os.path.exists(key_p):
        try:  # regenerate if this machine's IP changed
            c = x509.load_pem_x509_certificate(open(cert_p, "rb").read())
            san = c.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
            have = {str(i) for i in san.get_values_for_type(x509.IPAddress)}
            if ips <= have and c.not_valid_after_utc > dt.datetime.now(dt.timezone.utc) + dt.timedelta(days=30):
                return cert_p, key_p
        except Exception:  # noqa: BLE001
            pass
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Sentinel NVR")])
    now = dt.datetime.now(dt.timezone.utc)
    san = [x509.DNSName(n) for n in sorted(names)] + [x509.IPAddress(ipaddress.ip_address(i)) for i in sorted(ips)]
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
            .serial_number(x509.random_serial_number()).not_valid_before(now - dt.timedelta(days=1))
            .not_valid_after(now + dt.timedelta(days=825))
            .add_extension(x509.SubjectAlternativeName(san), critical=False)
            .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
            .sign(key, hashes.SHA256()))
    with open(key_p, "wb") as f:
        f.write(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    os.chmod(key_p, 0o600)
    with open(cert_p, "wb") as f:
        f.write(cert.public_bytes(serialization.Encoding.PEM))
    log.info("Created a self-signed HTTPS certificate for %s", ", ".join(sorted(ips)))
    return cert_p, key_p
