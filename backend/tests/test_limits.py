"""Who is calling, and may they: caller identity behind proxies, the sliding
windows, the daily budget, and the outage breaker."""

import pytest
from starlette.requests import Request

from app import config
from app.limits import Limits, callers


def _request(forwarded: list[str] | None = None, peer: str | None = "10.0.0.9") -> Request:
    headers = [(b"x-forwarded-for", value.encode()) for value in forwarded or []]
    scope = {"type": "http", "headers": headers, "client": (peer, 1234) if peer else None}
    return Request(scope)


class Clock:
    """Time that moves only when a test says so. Starts mid-morning UTC."""

    def __init__(self, start: float = 1_800_000_000 + 10 * 3600):
        self.now = start - (start % 86400) + 10 * 3600

    def __call__(self) -> float:
        return self.now

    def tick(self, seconds: float) -> None:
        self.now += seconds


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def limits(clock) -> Limits:
    return Limits(clock=clock)


# --- who is calling -----------------------------------------------------------

def test_a_direct_caller_is_known_by_its_own_address():
    assert callers(_request(peer="203.0.113.7")) == ("203.0.113.7",) * 3


def test_behind_proxies_the_visitor_is_leftmost_and_the_network_rightmost():
    request = _request(["198.51.100.4, 76.76.21.9"])
    assert callers(request)[:2] == ("198.51.100.4", "76.76.21.9")


def test_the_proxy_on_the_other_end_of_the_socket_is_reported_too():
    """Whatever the forwarded header claims, the peer is who actually connected."""
    assert callers(_request(["198.51.100.4, 76.76.21.9"], peer="10.0.0.9"))[2] == "10.0.0.9"


def test_repeated_forwarded_headers_read_as_one_list():
    request = _request(["198.51.100.4", "76.76.21.9, 172.70.1.1"])
    assert callers(request)[:2] == ("198.51.100.4", "172.70.1.1")


def test_entries_that_are_not_addresses_are_skipped():
    request = _request(["unknown, nonsense, 198.51.100.4, 76.76.21.9, _hidden"])
    assert callers(request)[:2] == ("198.51.100.4", "76.76.21.9")


def test_a_forwarded_header_with_no_address_falls_back_to_the_peer():
    assert callers(_request(["unknown"], peer="203.0.113.7")) == ("203.0.113.7",) * 3


def test_a_port_on_the_address_is_ignored():
    request = _request(["198.51.100.4:51234, [2001:db8:1:2::9]:443"])
    assert callers(request)[:2] == ("198.51.100.4", "2001:db8:1:2::/64")


def test_ipv6_callers_are_grouped_by_their_slash_64():
    one = callers(_request(["2001:db8:1:2:aaaa::1"]))[0]
    other = callers(_request(["2001:db8:1:2:bbbb::2"]))[0]
    neighbour = callers(_request(["2001:db8:1:3::1"]))[0]
    assert one == other == "2001:db8:1:2::/64"
    assert neighbour != one


def test_an_ipv4_address_written_as_ipv6_is_the_same_caller():
    assert callers(_request(["::ffff:198.51.100.4"]))[0] == "198.51.100.4"


def test_no_address_at_all_is_one_shared_caller():
    assert callers(_request(peer=None)) == ("unknown",) * 3


# --- sliding windows ----------------------------------------------------------

def test_requests_under_the_burst_limit_are_admitted(limits):
    assert [limits.admit("a", "n") for _ in range(config.BURST_LIMIT)] == [0] * config.BURST_LIMIT


def test_the_burst_limit_names_how_long_to_wait(limits, clock):
    for _ in range(config.BURST_LIMIT):
        limits.admit("a", "n")
        clock.tick(1)
    wait = limits.admit("a", "n")
    assert 0 < wait <= config.BURST_WINDOW
    clock.tick(wait)
    assert limits.admit("a", "n") == 0


def test_a_refused_request_is_not_held_against_the_caller(limits, clock):
    for _ in range(config.BURST_LIMIT):
        limits.admit("a", "n")
    for _ in range(50):
        assert limits.admit("a", "n") > 0
    clock.tick(config.BURST_WINDOW)
    assert limits.admit("a", "n") == 0


def test_the_sustained_limit_outlasts_the_burst_window(limits, clock):
    for _ in range(config.RATE_LIMIT):
        assert limits.admit("a", "n") == 0
        clock.tick(config.BURST_WINDOW)  # never trips the burst window
    wait = limits.admit("a", "n")
    assert config.BURST_WINDOW < wait <= config.RATE_WINDOW


def test_one_visitor_does_not_use_up_another_visitors_allowance(limits):
    for _ in range(config.BURST_LIMIT):
        limits.admit("a", "n")
    assert limits.admit("a", "n") > 0
    assert limits.admit("b", "n") == 0


def test_a_network_is_slowed_once_it_spends_several_visitors_worth(limits):
    ceiling = config.BURST_LIMIT * config.NETWORK_FACTOR
    admitted = [limits.admit(f"forged-{i}", "one-network") for i in range(ceiling)]
    assert admitted == [0] * ceiling
    assert limits.admit("forged-again", "one-network") > 0
    assert limits.admit("someone-else", "another-network") == 0


def test_a_caller_who_forges_every_forwarded_address_is_still_slowed_by_the_peer(limits):
    """If the host passed a forged header through untouched, visitor and network
    would both be whatever the caller wrote. The socket's peer is not theirs to write."""
    ceiling = config.BURST_LIMIT * config.NETWORK_FACTOR
    admitted = [limits.admit(f"forged-{i}", f"forged-net-{i}", "one-peer") for i in range(ceiling)]
    assert admitted == [0] * ceiling
    assert limits.admit("forged-again", "forged-net-again", "one-peer") > 0


def test_refused_strangers_are_not_remembered(limits):
    """Each refused request from a new forged address must not cost memory."""
    ceiling = config.BURST_LIMIT * config.NETWORK_FACTOR
    for i in range(ceiling):
        limits.admit(f"visitor-{i}", "one-network")
    before = limits.tracked()
    for i in range(500):
        assert limits.admit(f"stranger-{i}", "one-network") > 0
    assert limits.tracked() == before


def test_a_request_the_network_refuses_costs_the_visitor_nothing(limits, clock):
    ceiling = config.BURST_LIMIT * config.NETWORK_FACTOR
    for i in range(ceiling):
        limits.admit(f"forged-{i}", "one-network")
    assert limits.admit("patient", "one-network") > 0
    clock.tick(config.BURST_WINDOW)
    assert [limits.admit("patient", "one-network") for _ in range(config.BURST_LIMIT)] == [0] * config.BURST_LIMIT


def test_callers_who_went_quiet_are_forgotten(limits, clock):
    for i in range(300):
        limits.admit(f"visitor-{i}", f"network-{i}")
    clock.tick(config.RATE_WINDOW + 1)
    for i in range(300):
        limits.admit("regular", "regular-network")
        clock.tick(config.RATE_WINDOW)  # stays under every limit
    assert limits.tracked() <= 4


# --- daily budget -------------------------------------------------------------

def test_the_budget_is_open_until_it_is_spent(limits, monkeypatch):
    monkeypatch.setattr(config, "DAILY_BUDGET", 2)
    assert limits.budget_wait() == 0
    limits.spend()
    assert limits.budget_wait() == 0
    limits.spend()
    assert limits.budget_wait() > 0


def test_a_spent_budget_reopens_at_the_next_utc_midnight(limits, clock, monkeypatch):
    monkeypatch.setattr(config, "DAILY_BUDGET", 1)
    limits.spend()
    wait = limits.budget_wait()
    assert wait == 14 * 3600  # the clock starts at 10:00 UTC
    clock.tick(wait)
    assert limits.budget_wait() == 0


def test_a_refund_gives_the_call_back(limits, monkeypatch):
    monkeypatch.setattr(config, "DAILY_BUDGET", 1)
    limits.spend()
    limits.refund()
    assert limits.budget_wait() == 0
    limits.refund()  # never below zero
    limits.spend()
    assert limits.budget_wait() > 0


# --- outage breaker -----------------------------------------------------------

def test_the_breaker_is_closed_by_default(limits):
    assert limits.down_for() == 0


def test_a_tripped_breaker_stays_open_for_its_cooldown(limits, clock):
    limits.trip(600)
    assert limits.down_for() == 600
    clock.tick(599)
    assert limits.down_for() == 1
    clock.tick(1)
    assert limits.down_for() == 0


def test_reset_clears_everything(limits, monkeypatch):
    monkeypatch.setattr(config, "DAILY_BUDGET", 1)
    for _ in range(config.BURST_LIMIT):
        limits.admit("a", "n")
    limits.spend()
    limits.trip(600)
    limits.reset()
    assert limits.admit("a", "n") == 0
    assert limits.budget_wait() == 0
    assert limits.down_for() == 0
