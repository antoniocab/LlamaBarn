"""Wake-on-LAN with nothing but the standard library."""

from __future__ import annotations

import re
import socket

WOL_PORT = 9
DEFAULT_BROADCAST = "255.255.255.255"

# Six pairs of hex digits, all separated by ":" or all by "-".
MAC_PATTERN = re.compile(r"[0-9A-Fa-f]{2}([:-])(?:[0-9A-Fa-f]{2}\1){4}[0-9A-Fa-f]{2}")


def parse_mac(mac: str) -> bytes:
    """The six bytes of AA:BB:CC:DD:EE:FF or AA-BB-CC-DD-EE-FF."""
    value = mac.strip()
    if not MAC_PATTERN.fullmatch(value):
        raise ValueError(f"Not a MAC address: {mac!r}")
    return bytes.fromhex(value.replace(":", "").replace("-", ""))


def magic_packet(mac: str) -> bytes:
    """Six 0xFF bytes followed by the MAC address sixteen times: 102 bytes."""
    return b"\xff" * 6 + parse_mac(mac) * 16


def send_magic_packet(mac: str, broadcast: str = DEFAULT_BROADCAST, port: int = WOL_PORT) -> None:
    """Broadcast the magic packet over UDP. Raises OSError if it cannot be sent."""
    packet = magic_packet(mac)
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        sock.sendto(packet, (broadcast, port))
