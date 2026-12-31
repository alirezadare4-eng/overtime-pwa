"""Start missing LAN listeners and open the attendance application."""
import argparse
import ctypes
import http.client
import ssl
import subprocess
import sys
import time
import webbrowser
from pathlib import Path

ROOT = Path(__file__).resolve().parent
TLS = ROOT / 'private' / 'mission-tls'
HOST = '192.168.10.190'


def ready(port):
    connection = None
    try:
        if port == 5443:
            context = ssl.create_default_context(cafile=str(TLS / 'company-root.pem'))
            connection = http.client.HTTPSConnection(HOST, port, timeout=2, context=context)
        else:
            connection = http.client.HTTPConnection(HOST, port, timeout=2)
        connection.request('GET', '/manifest.json')
        response = connection.getresponse()
        return response.status == 200 and b'"start_url"' in response.read()
    except OSError:
        return False
    finally:
        if connection:
            connection.close()


def start(port):
    if ready(port):
        return
    python = Path(sys.executable).with_name('python.exe')
    command = [str(python), str(ROOT / 'server.py'), '--host', HOST, '--port', str(port)]
    if port == 5443:
        command.extend(['--cert',str(TLS / 'server.pem'),'--key',str(TLS / 'key.pem')])
    log = ROOT / 'private' / f'launcher-{port}.log'
    with log.open('a', encoding='utf-8') as output:
        process = subprocess.Popen(command, cwd=ROOT, stdin=subprocess.DEVNULL, stdout=output,
                                   stderr=subprocess.STDOUT, creationflags=subprocess.CREATE_NO_WINDOW)
    for _ in range(40):
        if ready(port):
            return
        if process.poll() is not None:
            break
        time.sleep(.25)
    raise RuntimeError(f'سرویس پورت {port} اجرا نشد. گزارش: {log}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--no-browser', action='store_true')
    args = parser.parse_args()
    try:
        for port in (5000, 5443):
            start(port)
        if not args.no_browser:
            webbrowser.open(f'http://{HOST}:5000/')
    except Exception as exc:
        if args.no_browser:
            raise
        ctypes.windll.user32.MessageBoxW(None,str(exc),'راه‌اندازی اضافه‌کاری',0x10)
        sys.exit(1)
