#!/usr/bin/env python3
"""Verify the installed SQLAlchemy→asyncpg TLS options; optional unauthenticated TLS handshake.

No database startup message, user name, password, token or SQL is sent. Run inside
the exact candidate image with the pinned public CA installed at its task path.
"""
import argparse
import hashlib
import inspect
import json
import os
from pathlib import Path
import socket
import ssl
import struct

CA_SHA='700723581420dd1ac98fd7e9ac529f0ef210eadcaf87fc868a3ad7d114c2f3b7'
HOST='aws-1-us-east-1.pooler.supabase.com'
REF='vgdauxefjaneuexozwbw'


def make_context(ca):
    import asyncpg
    from asyncpg import connect_utils
    import sqlalchemy
    from sqlalchemy.engine import make_url
    from sqlalchemy.dialects.postgresql.asyncpg import dialect
    os.environ['PGSSLROOTCERT']=str(ca)
    url=make_url(f'postgresql+asyncpg://app_runtime.{REF}:synthetic-noncredential@{HOST}:5432/postgres?ssl=verify-full')
    args,kw=dialect().create_connect_args(url)
    assert args==[] and kw['ssl']=='verify-full' and 'sslmode' not in kw
    fn=connect_utils._parse_connect_dsn_and_args
    params={name:None for name in inspect.signature(fn).parameters}
    params.update(kw)
    addresses,parsed=fn(**params)
    context=parsed.ssl
    assert context.check_hostname is True and context.verify_mode==ssl.CERT_REQUIRED
    assert context.keylog_filename is None
    der=ssl.PEM_cert_to_DER_cert(ca.read_text())
    assert der in context.get_ca_certs(binary_form=True)
    return context,{'asyncpg':asyncpg.__version__,'sqlalchemy':sqlalchemy.__version__,
      'driver_ssl_option':'verify-full','certificate_required':True,'hostname_required':True,
      'reviewed_ca_loaded':True,'tls_session_key_logging':False}


def handshake(context,hostname):
    with socket.create_connection((HOST,5432),timeout=10) as raw:
        raw.sendall(struct.pack('!II',8,80877103))
        if raw.recv(1)!=b'S':raise RuntimeError('PostgreSQL TLS negotiation refused')
        with context.wrap_socket(raw,server_hostname=hostname) as secured:
            return secured.version()


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--ca-file',type=Path,default=Path('/app/deploy/certs/supabase-prod-ca-2021.crt'))
    parser.add_argument('--tls-handshake',action='store_true');args=parser.parse_args()
    if hashlib.sha256(args.ca_file.read_bytes()).hexdigest()!=CA_SHA:raise RuntimeError('Pinned CA changed')
    context,result=make_context(args.ca_file)
    result.update(ca_sha256=CA_SHA,credentials_sent=False,database_startup_sent=False,sql_sent=False,
      actual_release_image_required=True)
    if args.tls_handshake:
        result['host']=HOST;result['valid_ca_and_hostname']=handshake(context,HOST)
        badca=ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        cases=[('untrusted_ca_rejected',badca,HOST),('wrong_hostname_rejected',context,'deliberately-wrong-host.example')]
        for key,ctx,hostname in cases:
            try:handshake(ctx,hostname)
            except ssl.SSLCertVerificationError as error:
                result[key]=True;result[key+'_verify_code']=error.verify_code
            else:raise RuntimeError('A required TLS rejection did not occur')
    else:result['tls_handshake_performed']=False
    print(json.dumps(result,indent=2))

if __name__=='__main__':main()
