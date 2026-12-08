"""Wake-on-LAN: the magic packet, sending it, and POST /api/connections/{id}/wake."""

from __future__ import annotations

import socket
from typing import Any
from unittest import mock

import pytest
from fastapi.testclient import TestClient

from app import wol

MAC = "AA:BB:CC:DD:EE:FF"
MAC_BYTES = bytes.fromhex("AABBCCDDEEFF")


# --- the packet ------------------------------------------------------------------


def test_magic_packet_is_six_ff_then_the_mac_sixteen_times() -> None:
    packet = wol.magic_packet(MAC)

    assert len(packet) == 102
    assert packet[:6] == b"\xff" * 6
    assert packet[6:] == MAC_BYTES * 16


@pytest.mark.parametrize("mac", ["aa:bb:cc:dd:ee:ff", "AA-BB-CC-DD-EE-FF", " aa-bb-cc-dd-ee-ff "])
def test_both_mac_formats_make_the_same_packet(mac: str) -> None:
    assert wol.magic_packet(mac) == wol.magic_packet(MAC)


@pytest.mark.parametrize("mac", ["", "AA:BB:CC:DD:EE", "AA:BB-CC:DD:EE:FF", "ZZ:BB:CC:DD:EE:FF", "AABBCCDDEEFF"])
def test_no_packet_for_an_invalid_mac(mac: str) -> None:
    with pytest.raises(ValueError):
        wol.magic_packet(mac)


# --- sending ---------------------------------------------------------------------


def test_the_packet_is_broadcast_over_udp_to_port_9() -> None:
    with mock.patch.object(wol.socket, "socket") as make_socket:
        sock = make_socket.return_value.__enter__.return_value

        wol.send_magic_packet("aa-bb-cc-dd-ee-ff", "192.168.1.255")

    make_socket.assert_called_once_with(socket.AF_INET, socket.SOCK_DGRAM)
    sock.setsockopt.assert_called_once_with(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
    sock.sendto.assert_called_once_with(wol.magic_packet(MAC), ("192.168.1.255", 9))
    make_socket.return_value.__exit__.assert_called_once()  # the socket is closed


def test_the_default_broadcast_is_the_whole_network() -> None:
    with mock.patch.object(wol.socket, "socket") as make_socket:
        wol.send_magic_packet(MAC)

    sock = make_socket.return_value.__enter__.return_value
    sock.sendto.assert_called_once_with(wol.magic_packet(MAC), ("255.255.255.255", 9))


def test_a_real_packet_arrives() -> None:
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as receiver:
        receiver.bind(("127.0.0.1", 0))
        receiver.settimeout(2)

        wol.send_magic_packet(MAC, "127.0.0.1", receiver.getsockname()[1])
        data = receiver.recv(1024)

    assert data == wol.magic_packet(MAC)


def test_an_invalid_mac_sends_nothing() -> None:
    with mock.patch.object(wol.socket, "socket") as make_socket, pytest.raises(ValueError):
        wol.send_magic_packet("not a mac")

    make_socket.assert_not_called()


# --- the endpoint ----------------------------------------------------------------


@pytest.fixture
def sent() -> Any:
    """The packets the app sends, instead of putting them on the network."""
    with mock.patch.object(wol, "send_magic_packet") as send:
        yield send


def add(client: TestClient, **fields: Any) -> dict[str, Any]:
    response = client.post("/api/connections", json={"name": "GPU Server", "url": "http://gpu.lan:11434", **fields})
    assert response.status_code == 201, response.text
    return response.json()


def test_wake_sends_to_the_saved_mac(empty_client: TestClient, sent: mock.MagicMock) -> None:
    gpu = add(empty_client, mac_address="aa-bb-cc-dd-ee-ff")

    response = empty_client.post(f"/api/connections/{gpu['id']}/wake", json={})

    assert response.status_code == 200
    assert response.json() == {"status": "sent", "mac_address": MAC, "broadcast": "255.255.255.255", "port": 9}
    sent.assert_called_once_with(MAC, "255.255.255.255")


def test_wake_uses_the_saved_broadcast_address(empty_client: TestClient, sent: mock.MagicMock) -> None:
    gpu = add(empty_client, mac_address=MAC, wol_broadcast="192.168.1.255")

    response = empty_client.post(f"/api/connections/{gpu['id']}/wake", json={})

    assert response.json()["broadcast"] == "192.168.1.255"
    sent.assert_called_once_with(MAC, "192.168.1.255")


def test_wake_without_a_mac_is_400(empty_client: TestClient, sent: mock.MagicMock) -> None:
    gpu = add(empty_client)

    response = empty_client.post(f"/api/connections/{gpu['id']}/wake", json={})

    assert response.status_code == 400
    assert response.json() == {
        "detail": "GPU Server has no MAC address. Add one to its connection to use Wake-on-LAN.",
        "code": "wake_no_mac",
        "params": {"server": "GPU Server"},
    }
    sent.assert_not_called()


def test_wake_of_an_unknown_connection_is_404(empty_client: TestClient, sent: mock.MagicMock) -> None:
    response = empty_client.post("/api/connections/nope/wake", json={})

    assert response.status_code == 404
    sent.assert_not_called()


def test_a_send_failure_is_reported(empty_client: TestClient, sent: mock.MagicMock) -> None:
    gpu = add(empty_client, mac_address=MAC, wol_broadcast="192.168.1.255")
    sent.side_effect = PermissionError(13, "Permission denied")

    response = empty_client.post(f"/api/connections/{gpu['id']}/wake", json={})

    assert response.status_code == 500
    assert response.json() == {
        "detail": "Couldn't send the Wake-on-LAN packet to 192.168.1.255: Permission denied",
        "code": "wake_failed",
        "params": {"broadcast": "192.168.1.255", "detail": "Permission denied"},
    }


@pytest.mark.parametrize(
    "request_options",
    [
        {"content": "{}", "headers": {"content-type": "text/plain"}},
        {"data": {"x": "1"}},
        {},
    ],
)
def test_wake_needs_a_json_request(
    empty_client: TestClient, sent: mock.MagicMock, request_options: dict[str, Any]
) -> None:
    # A plain HTML form or a "simple" cross-site request can't send JSON, so it
    # can't make LlamaBarn send packets.
    gpu = add(empty_client, mac_address=MAC)

    response = empty_client.post(f"/api/connections/{gpu['id']}/wake", **request_options)

    assert response.status_code == 422
    sent.assert_not_called()
