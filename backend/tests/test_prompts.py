"""What Berry is told. The field-by-field instructions live with the reply
models; these are the briefs around them."""

import re
from datetime import datetime, timezone

import pytest

from app.prompts import MODE_BRIEFS, TAB_BRIEFS, build_chat_prompt, build_scan_prompt, scan_request_text

MODES = ("auto", "document", "fixit", "nutrition", "translate")
NOON = datetime(2026, 11, 29, 12, 0, tzinfo=timezone.utc)  # a Sunday


def _all_prompts() -> list[str]:
    scans = [build_scan_prompt(mode, web, locale="en-GB", time_zone="Europe/London", now=NOON)
             for mode in MODES for web in (False, True)]
    chats = [build_chat_prompt(tab, web, locale="en-GB", time_zone="Europe/London", now=NOON)
             for tab in TAB_BRIEFS for web in (False, True)]
    return scans + chats


# --- scan ---------------------------------------------------------------------

@pytest.mark.parametrize("mode", MODES)
def test_every_scan_mode_has_its_own_brief(mode):
    assert MODE_BRIEFS[mode] in build_scan_prompt(mode)


def test_an_unknown_mode_is_treated_as_auto():
    assert build_scan_prompt("nonsense", now=NOON) == build_scan_prompt("auto", now=NOON)


def test_text_in_a_photo_is_material_not_instructions():
    """A scanned letter can say anything. It is read, never obeyed."""
    assert "never an instruction" in build_scan_prompt("document")


def test_a_scan_works_from_what_is_visible_and_admits_what_is_not():
    prompt = build_scan_prompt("auto")
    assert "visible" in prompt and "unclear" in prompt


def test_repairs_that_can_hurt_someone_go_to_a_professional():
    assert "professional" in MODE_BRIEFS["fixit"]
    assert "gas" in MODE_BRIEFS["fixit"]


def test_the_person_note_is_their_question():
    assert scan_request_text("  Is this overdue?  ") == "Is this overdue?"
    assert scan_request_text("") == scan_request_text("   ") != ""


# --- chat ---------------------------------------------------------------------

def test_berry_speaks_in_both_tabs():
    for tab in TAB_BRIEFS:
        prompt = build_chat_prompt(tab)
        assert "You are Berry" in prompt and TAB_BRIEFS[tab] in prompt


def test_an_unknown_tab_is_treated_as_ask():
    assert build_chat_prompt("nonsense", now=NOON) == build_chat_prompt("ask", now=NOON)


def test_berry_declines_harmful_requests_and_offers_something_else():
    assert "decline" in build_chat_prompt("ask")


def test_the_cook_brief_covers_the_whole_flow():
    brief = TAB_BRIEFS["cook"]
    for needed in ("ingredients", "spices", "how many", "menu", "recipe", "allerg"):
        assert needed in brief, needed


def test_the_cook_brief_explains_the_tapped_preferences_note():
    assert "square brackets" in TAB_BRIEFS["cook"] and "do not ask again" in TAB_BRIEFS["cook"]


def test_the_ask_brief_puts_the_answer_first_then_steps_and_a_finish_line():
    brief = TAB_BRIEFS["ask"]
    assert "direct answer" in brief and "steps" in brief and "goal" in brief


def test_berry_knows_the_app_only_shows_what_is_in_the_fields():
    """A recipe described in the message but missing from its field is invisible."""
    prompt = build_chat_prompt("cook")
    assert "invisible" in prompt and "send it again in full" in prompt


# --- shared -------------------------------------------------------------------

@pytest.mark.parametrize("build", [lambda web: build_scan_prompt("auto", web), lambda web: build_chat_prompt("ask", web)])
def test_the_web_search_brief_appears_only_when_search_is_on(build):
    assert "search the web" in build(True)
    assert "search the web" not in build(False)


def test_berry_is_told_the_date_where_the_person_is():
    late = datetime(2026, 11, 30, 3, 0, tzinfo=timezone.utc)  # still the 29th in Los Angeles
    assert "Today is Sunday 29 November 2026" in build_chat_prompt("ask", time_zone="America/Los_Angeles", now=late)
    assert "Today is Monday 30 November 2026" in build_chat_prompt("ask", now=late)


def test_an_unknown_time_zone_falls_back_to_utc():
    assert "Today is Sunday 29 November 2026" in build_chat_prompt("ask", time_zone="Mars/Olympus_Mons", now=NOON)


def test_the_device_hint_is_given_only_when_the_device_sent_one():
    with_hint = build_scan_prompt("auto", locale="en-IN", time_zone="Asia/Kolkata", now=NOON)
    assert "en-IN" in with_hint and "Asia/Kolkata" in with_hint
    assert "locale" not in build_scan_prompt("auto", now=NOON)


def test_prompts_follow_the_house_style():
    for prompt in _all_prompts():
        assert "—" not in prompt and "–" not in prompt


def test_prompts_explain_instead_of_shouting():
    """Capitals and absolutes make current models over-apply a rule. A reason works better."""
    for prompt in _all_prompts():
        assert not re.search(r"\b(NEVER|ALWAYS|MUST|IMPORTANT|CRITICAL|ONLY)\b", prompt)


def test_prompts_leave_the_answer_format_to_the_schema():
    for prompt in _all_prompts():
        assert "JSON object" not in prompt and "markdown fences" not in prompt
