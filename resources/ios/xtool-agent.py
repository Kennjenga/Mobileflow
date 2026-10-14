#!/usr/bin/env python3
"""Read-only xtool supervisor. No shell, pairing, account or device mutations."""
import argparse
import json
import os
import signal
import socket
import subprocess
import sys
import threading
import time

parser = argparse.ArgumentParser()
parser.add_argument('--tool', required=True)
parser.add_argument('--operation', required=True, choices=('version', 'devices'))
parser.add_argument('--require-usbmuxd', action='store_true')
args = parser.parse_args()
if os.name != 'posix' or not os.path.isabs(args.tool) or any(ord(c) < 32 or ord(c) == 127 for c in args.tool):
    print(json.dumps(dict(version=1, status='failed', stdout='', code=1)))
    sys.exit(1)
# Linux USB enumeration can otherwise report an empty list with no daemon.
if args.require_usbmuxd and sys.platform.startswith('linux'):
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as probe:
            probe.settimeout(1)
            probe.connect('/var/run/usbmuxd')
    except OSError:
        print(json.dumps(dict(version=1, status='unavailable', stdout='', code=1)))
        sys.exit(0)
stop = threading.Event()
state = {'overflow': False}
buffers = {'stdout': bytearray(), 'stderr': bytearray()}

def stdin_watch():
    # Any input, as well as EOF, is a cancellation request; no command protocol.
    try:
        os.read(sys.stdin.fileno(), 1)
    finally:
        stop.set()

def drain(pipe, name):
    try:
        while True:
            data = pipe.read(4096)
            if not data:
                break
            if len(buffers[name]) + len(data) > 65536:
                state['overflow'] = True
                stop.set()
                break
            buffers[name].extend(data)
    finally:
        pipe.close()

def group_signal(pid, sig):
    try:
        os.killpg(pid, sig)
    except ProcessLookupError:
        pass

child = None
status = 'failed'
code = 1
threads = []
try:
    command = [args.tool] + (['--version'] if args.operation == 'version' else ['devices', '--usb', '--no-wait'])
    child = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True)
    threading.Thread(target=stdin_watch, daemon=True).start()
    for name in buffers:
        thread = threading.Thread(target=drain, args=(getattr(child, name), name), daemon=True)
        thread.start()
        threads.append(thread)
    deadline = time.monotonic() + 8
    while child.poll() is None and not stop.wait(0.025) and time.monotonic() < deadline:
        pass
    if state['overflow']:
        status = 'overflow'
    elif stop.is_set():
        status = 'cancelled'
    elif child.poll() is None:
        status = 'timeout'
    else:
        status = 'ok' if child.returncode == 0 else 'failed'
    if child.poll() is None:
        group_signal(child.pid, signal.SIGINT)
        try:
            child.wait(timeout=0.5)
        except subprocess.TimeoutExpired:
            group_signal(child.pid, signal.SIGTERM)
            try:
                child.wait(timeout=0.5)
            except subprocess.TimeoutExpired:
                group_signal(child.pid, signal.SIGKILL)
                child.wait(timeout=0.5)
    code = child.returncode
except Exception:
    status = 'failed'
finally:
    if child is not None:
        # Clean descendants even when the original xtool process has exited.
        group_signal(child.pid, signal.SIGKILL)
        for thread in threads:
            thread.join(timeout=0.5)
        if any(thread.is_alive() for thread in threads):
            status = 'failed'
    print(json.dumps(dict(version=1, status=status, stdout=buffers['stdout'].decode('utf-8', errors='replace'), code=code)))
