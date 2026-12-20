from __future__ import annotations

import re
import socket
import threading
import time
from pathlib import Path

import pytest
import uvicorn
from playwright.sync_api import sync_playwright

from app.main import create_app
from app.services.gemini_client import set_gemini_provider_override
from tests.test_capture_recall_edit_digest import FakeGeminiProvider

PROJECT_ROOT = Path(__file__).resolve().parents[1]


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def test_playwright_e2e_smoke_journey(db_session, recording_mailer):
    dist_index = PROJECT_ROOT / "frontend" / "dist" / "index.html"
    assert dist_index.exists(), "Build frontend before running Playwright E2E tests."

    set_gemini_provider_override(FakeGeminiProvider(fail=False))
    app = create_app()
    port = _free_port()
    config = uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning")
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()

    base_url = f"http://127.0.0.1:{port}"
    # Wait until HTTP server accepts connections
    for _ in range(50):
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.5):
                break
        except OSError:
            time.sleep(0.1)

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            context = browser.new_context()
            page = context.new_page()
            console_errors: list[str] = []
            page.on("console", lambda m: console_errors.append(f"{m.type}: {m.text}") if m.type == "error" else None)
            page.on("pageerror", lambda err: console_errors.append(f"pageerror: {err}"))

            # 1. Signup
            page.goto(base_url, wait_until="networkidle")
            assert "Project -QA1226" in page.title()
            page.get_by_role("button", name="Create account").click()
            page.locator("#signup-email").fill("e2e@example.com")
            page.locator("#signup-password").fill("StrongE2EPass123!")
            page.locator("#signup-confirm").fill("StrongE2EPass123!")
            page.locator("form button[type='submit']").click()

            # 2. OTP verification (read OTP delivered to RecordingMailer)
            try:
                page.locator("#otp-code").wait_for(state="visible", timeout=5000)
            except Exception:
                alert = page.locator("[role='alert']").all_inner_texts()
                raise AssertionError(f"OTP input did not appear. alerts={alert}, console={console_errors}, html_snippet={page.content()[:600]}")
            assert len(recording_mailer.sent) >= 1
            m = re.search(r"\b(\d{6})\b", recording_mailer.sent[-1].text_body)
            assert m, "Expected 6-digit OTP in email"
            page.locator("#otp-code").fill(m.group(1))
            page.get_by_role("button", name="Verify & continue").click()

            # 3. Capture page: Enter inserts newline (does NOT submit); only button saves
            textarea = page.get_by_label("Write a thought, quote, or note")
            textarea.wait_for(state="visible", timeout=5000)
            textarea.fill("From James Clear's Atomic Habits:")
            textarea.press("Enter")
            textarea.type("You fall to the level of your systems.")
            note_text = textarea.input_value()
            assert "\n" in note_text

            draft_val = page.evaluate(
                "() => Object.keys(localStorage).filter(k => k.startsWith('qa1226_draft_')).map(k => localStorage.getItem(k))[0]"
            )
            assert draft_val == note_text

            page.get_by_role("button", name="Save memory").click()
            page.get_by_test_id("rag-pipeline").wait_for(state="visible", timeout=5000)
            page.get_by_test_id("rag-pipeline").get_by_text("100%", exact=True).wait_for(state="visible", timeout=10000)
            console = page.get_by_test_id("developer-console")
            console.wait_for(state="visible", timeout=5000)
            assert "[postgres]" in console.inner_text()
            assert "[vector]" in console.inner_text()
            card = page.get_by_test_id("memory-card")
            card.wait_for(state="visible", timeout=10000)
            assert "You fall to the level of your systems." in card.inner_text()

            # Verify localStorage draft cleared after server save confirmation
            draft_after = page.evaluate(
                "() => Object.keys(localStorage).filter(k => k.startsWith('qa1226_draft_')).length"
            )
            assert draft_after == 0

            # Capture a second note with manual details using the registered author suggestion
            page.get_by_role("button", name="+ Add details manually (optional)").click()
            page.locator("#manual-author").fill("James Clear")
            textarea.fill("Consistency compounds quietly over time.")
            page.get_by_role("button", name="Save memory").click()
            page.locator("blockquote", has_text="Consistency compounds quietly over time.").first.wait_for(
                state="visible", timeout=10000
            )

            # 4. Recall chat (fuzzy + Combined by author), then return to Capture and verify session state persists!
            page.get_by_role("link", name="Recall").click()
            page.get_by_placeholder("Search or ask about a thought, quote, or podcast...").fill(
                "levl of your systms"
            )
            page.get_by_role("button", name="Ask memory").click()
            page.get_by_test_id("recall-pipeline").wait_for(state="visible", timeout=5000)
            page.get_by_test_id("recall-pipeline").get_by_text("100%", exact=True).wait_for(state="visible", timeout=10000)
            page.get_by_test_id("recall-console").wait_for(state="visible", timeout=5000)
            page.locator("blockquote", has_text="You fall to the level of your systems.").first.wait_for(
                state="visible", timeout=10000
            )
            page.get_by_role("button", name="Combined by author").click()
            page.locator("#recall-author-select").select_option("James Clear")
            page.get_by_placeholder("Search or ask about a thought, quote, or podcast...").fill("systems and consistency")
            page.get_by_role("button", name="Ask memory").click()
            page.locator("blockquote", has_text="Consistency compounds quietly over time.").first.wait_for(
                state="visible", timeout=10000
            )

            # Return to Capture tab in same browser session -> cards & pipeline stay visible!
            page.get_by_role("link", name="Capture").click()
            page.get_by_text("Captured in this session (2)").wait_for(state="visible", timeout=5000)
            page.locator("blockquote", has_text="You fall to the level of your systems.").first.wait_for(
                state="visible", timeout=5000
            )

            # Return to Recall tab in same session -> active query, result, and Search History pane persist!
            page.get_by_role("link", name="Recall").click()
            history_pane = page.get_by_test_id("recall-history")
            history_pane.wait_for(state="visible", timeout=5000)
            history_pane.locator("li").first.wait_for(state="visible", timeout=5000)
            assert history_pane.locator("li").count() == 2
            assert "systems and consistency" in history_pane.inner_text()
            assert "levl of your systms" in history_pane.inner_text()
            page.locator("blockquote", has_text="Consistency compounds quietly over time.").first.wait_for(
                state="visible", timeout=5000
            )
            # Click earlier search in History pane -> restores its exact result!
            history_pane.locator("li", has_text="levl of your systms").locator("button").first.click()
            assert (
                page.get_by_placeholder("Search or ask about a thought, quote, or podcast...").input_value()
                == "levl of your systms"
            )
            page.locator("blockquote", has_text="You fall to the level of your systems.").first.wait_for(
                state="visible", timeout=5000
            )

            # Simulating closing the tab and reopening in a fresh tab (no sessionStorage):
            # Capture draft/session cards reset cleanly, while account Recall Search History persists from PostgreSQL!
            page2 = context.new_page()
            page2.goto(base_url, wait_until="networkidle")
            assert page2.get_by_text("Captured in this session").count() == 0
            page2.get_by_role("link", name="Recall").click()
            history_pane2 = page2.get_by_test_id("recall-history")
            history_pane2.wait_for(state="visible", timeout=5000)
            history_pane2.locator("li").first.wait_for(state="visible", timeout=5000)
            assert history_pane2.locator("li").count() == 2

            # Delete one persisted history entry and reload -> deletion persists in PostgreSQL
            page2.get_by_label('Remove query "levl of your systms" from history').click()
            page2.wait_for_function(
                "() => document.querySelectorAll('[data-testid=\"recall-history\"] li').length === 1",
                timeout=5000,
            )
            page2.reload(wait_until="networkidle")
            page2.get_by_test_id("recall-history").locator("li").first.wait_for(state="visible", timeout=5000)
            assert page2.get_by_test_id("recall-history").locator("li").count() == 1

            # Verify Dark Mode toggle updates <html>.dark, renders pitch black body bg, and persists across page reload
            page2.get_by_label("Toggle dark mode").click()
            assert "dark" in (page2.locator("html").get_attribute("class") or "")
            body_bg = page2.evaluate("() => getComputedStyle(document.body).backgroundColor")
            assert body_bg == "rgb(0, 0, 0)", f"Expected pitch-black body rgb(0, 0, 0), got {body_bg}"
            page2.reload(wait_until="networkidle")
            assert "dark" in (page2.locator("html").get_attribute("class") or "")
            assert page2.evaluate("() => getComputedStyle(document.body).backgroundColor") == "rgb(0, 0, 0)"
            page2.get_by_label("Toggle dark mode").click()
            assert "dark" not in (page2.locator("html").get_attribute("class") or "")
            page2.close()

            # 5. Memory Map (By Author default + stationary graph views) & Profile verification
            page.get_by_role("link", name="Memory Map").click()
            page.get_by_role("heading", name="Memory Map").wait_for(state="visible", timeout=5000)
            page.get_by_test_id("memory-map-authors-view").wait_for(state="visible", timeout=5000)
            page.get_by_test_id("author-group-card").first.wait_for(state="visible", timeout=5000)
            page.get_by_role("button", name="Smart Overview").click()
            for ctrl in ("By Author", "Smart Overview", "Topics Atlas", "Full Network", "Clean · 24"):
                page.get_by_role("button", name=ctrl).wait_for(state="visible", timeout=5000)
            page.get_by_test_id("toggle-topic-hubs").click()
            assert page.get_by_test_id("toggle-topic-hubs").get_attribute("aria-pressed") == "true"
            page.get_by_test_id("map-timeline-scrubber").wait_for(state="visible", timeout=5000)
            search_box = page.get_by_label("Search nodes on map")
            search_box.wait_for(state="visible", timeout=5000)
            search_box.fill("James Clear")
            search_box.press("Enter")
            page.get_by_role("heading", name="James Clear").wait_for(state="visible", timeout=5000)
            search_box.fill("")

            page.get_by_role("link", name="Profile").click()
            assert page.locator("#profile-email").get_attribute("readonly") is not None
            about_card = page.get_by_test_id("profile-about-card")
            about_card.wait_for(state="visible", timeout=5000)
            assert about_card.get_attribute("aria-readonly") == "true"
            assert page.locator("#profile-about textarea").count() == 0

            # AI persona pipeline & console visible; rebuild from all notes produces read-only portrait
            page.get_by_test_id("profile-pipeline").wait_for(state="visible", timeout=5000)
            page.get_by_test_id("profile-console").wait_for(state="visible", timeout=5000)
            rebuild_btn = page.get_by_role("button", name=re.compile(r"Rebuild from all notes|Generate from all notes"))
            rebuild_btn.click()
            page.get_by_test_id("profile-pipeline").get_by_text("100%", exact=True).wait_for(state="visible", timeout=10000)

            page.locator("#profile-name").fill("E2E Owner")
            page.get_by_role("button", name="Save").click()
            page.get_by_text("Profile saved.").wait_for(state="visible", timeout=5000)

            # Verify desktop navbar aligns on a single horizontal row with zero wrapping or right-edge clipping
            for vp in ({"width": 1280, "height": 720}, {"width": 1366, "height": 768}, {"width": 1024, "height": 768}):
                page.set_viewport_size(vp)
                nav_check = page.evaluate(
                    """() => {
                        const header = document.querySelector('header');
                        const hRect = header.getBoundingClientRect();
                        const links = Array.from(header.querySelectorAll('nav[aria-label="Primary navigation"] a'));
                        const tops = links.map(el => Math.round(el.getBoundingClientRect().top));
                        const logoutBtn = Array.from(header.querySelectorAll('button')).find(b => (b.textContent || '').includes('Log out') || (b.getAttribute('aria-label') || '').includes('Log out'));
                        const lRect = logoutBtn ? logoutBtn.getBoundingClientRect() : null;
                        return {
                            count: links.length,
                            tops,
                            headerRight: Math.round(hRect.right),
                            logoutRight: lRect ? Math.round(lRect.right) : 0,
                            scrollOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
                        };
                    }"""
                )
                assert nav_check["count"] == 6 and len(set(nav_check["tops"])) == 1, f"Navbar wrapped at {vp}: {nav_check}"
                assert nav_check["logoutRight"] <= nav_check["headerRight"], f"Logout clipped at {vp}: {nav_check}"
                assert nav_check["scrollOverflow"] <= 1, f"Horizontal overflow at {vp}: {nav_check}"
            page.set_viewport_size({"width": 1280, "height": 800})

            # 5a. Decision Maker tab smoke test (start -> clarifying Q&A -> advice)
            page.get_by_role("link", name="Decision Maker").click()
            page.get_by_role("heading", name="Decision Maker").wait_for(state="visible", timeout=5000)
            page.get_by_test_id("decision-situation-input").fill(
                "Someone took credit for my systems work. How would I react?"
            )
            page.get_by_test_id("decision-start-btn").click()
            page.get_by_test_id("decision-clarifying-section").wait_for(state="visible", timeout=10000)
            page.get_by_test_id("decision-answer-1").fill("A close coworker")
            page.get_by_test_id("decision-submit-answers-btn").click()
            page.get_by_test_id("decision-result-section").wait_for(state="visible", timeout=10000)
            page.get_by_test_id("decision-option-card").first.wait_for(state="visible", timeout=5000)

            # 5b. First-person ("I" / "i" / "my") auto-tags author as profile name + pink Done pill
            page.get_by_role("link", name="Capture").click()
            box = page.get_by_label("Write a thought, quote, or note")
            box.fill("i think daily walks boost my focus and creativity.")
            page.get_by_text("Auto-author", exact=False)
            page.locator("text=auto-tagging author as").wait_for(state="visible", timeout=5000)
            page.get_by_role("button", name="Save memory").click()
            page.get_by_test_id("rag-pipeline").get_by_text("100%", exact=True).wait_for(state="visible", timeout=10000)
            first_person_card = page.locator("article[data-testid='memory-card']", has_text="i think daily walks boost my focus")
            first_person_card.wait_for(state="visible", timeout=10000)
            assert "E2E Owner" in first_person_card.inner_text()
            page.get_by_test_id("persona-approval-bar").first.wait_for(state="visible", timeout=5000)
            page.get_by_test_id("persona-approval-bar").first.get_by_role("button", name="Update About Me").wait_for(
                state="visible", timeout=5000
            )
            page.get_by_test_id("persona-approval-bar").first.get_by_role("button", name="Skip").click()
            done_bg = page.evaluate(
                "() => { const badge = Array.from(document.querySelectorAll('[data-testid=\"rag-pipeline\"] span')).find(el => el.textContent && el.textContent.trim() === 'Done'); return badge ? getComputedStyle(badge).backgroundColor : ''; }"
            )
            assert done_bg == "rgb(255, 46, 99)", f"Expected pink Done badge rgb(255, 46, 99), got {done_bg}"

            # 6. Draft protection under transient save failure + automatic retry
            fail_once = {"failed": False}

            def intercept_notes(route):
                if route.request.method == "POST" and not fail_once["failed"]:
                    fail_once["failed"] = True
                    route.fulfill(status=503, content_type="application/json", body='{"detail":"Temporary outage"}')
                    return
                route.continue_()

            page.route("**/api/notes", intercept_notes)
            box.fill("Draft resilience note under temporary server failure.")
            page.get_by_role("button", name="Save memory").click()
            page.get_by_text("Not saved yet - retrying").wait_for(state="visible", timeout=5000)
            assert box.input_value() == "Draft resilience note under temporary server failure."
            # Wait for automatic retry (~2s) to succeed and clear box + localStorage
            page.locator("blockquote", has_text="Draft resilience note under temporary server failure.").first.wait_for(
                state="visible", timeout=10000
            )
            assert box.input_value() == ""
            page.unroute("**/api/notes")

            # 7. Notes page -> check Pending AI filter + Ollama status chip -> Edit -> Trash -> Restore
            page.get_by_test_id("ollama-status-chip").wait_for(state="visible", timeout=5000)
            page.get_by_role("link", name="Notes").click()
            page.get_by_role("button", name="Pending AI").click()
            page.get_by_text("No pending notes — all memories are enriched with local AI.").wait_for(
                state="visible", timeout=5000
            )
            page.get_by_role("button", name="Pending AI").click()
            page.locator("article", has_text="You fall to the level of your systems.").wait_for(
                state="visible", timeout=5000
            )
            page.locator("article", has_text="You fall to the level of your systems.").get_by_role("button", name="Edit / Add details").click()
            dialog = page.get_by_role("dialog")
            dialog.wait_for(state="visible", timeout=5000)
            dialog.get_by_role("button", name="Edit details").click()
            assert "James Clear" in dialog.get_by_label("Choose existing author").inner_text()
            dialog.get_by_role("button", name="Edit text").click()
            dialog.get_by_label("Note raw text").fill(
                "Edited memory: You fall to the level of your systems every day."
            )
            dialog.get_by_role("button", name="Save text").click()
            page.get_by_text("Note text saved").wait_for(state="visible", timeout=5000)
            dialog.get_by_role("button", name="Close").click()
            page.locator("blockquote", has_text="Edited memory: You fall to the level of your systems every day.").first.wait_for(
                state="visible", timeout=5000
            )

            # Move to Trash -> switch to Trash view -> Restore -> verify back in Active Notes
            edited_card = page.locator("div.space-y-2", has_text="Edited memory: You fall to the level of your systems every day.")
            edited_card.get_by_role("button", name="Move to Trash").click()
            page.locator("blockquote", has_text="Edited memory: You fall to the level of your systems every day.").wait_for(
                state="hidden", timeout=5000
            )
            page.get_by_role("button", name="Trash", exact=True).click()
            page.locator("blockquote", has_text="Edited memory: You fall to the level of your systems every day.").first.wait_for(
                state="visible", timeout=5000
            )
            page.get_by_role("button", name="Restore").first.click()
            page.get_by_text("Trash is empty.").wait_for(state="visible", timeout=5000)
            page.get_by_role("button", name="View Active Notes").click()
            page.locator("blockquote", has_text="Edited memory: You fall to the level of your systems every day.").first.wait_for(
                state="visible", timeout=5000
            )

            # 7b. Issue #3 Recall Intent Router controls + uncapped SQL counting summary UI
            page.get_by_role("link", name="Recall").click()
            for mode_label in ("Auto Router", "Focused Top-6", "Counting & SQL", "Deep Reflection (Map-Reduce)"):
                page.get_by_role("button", name=mode_label).wait_for(state="visible", timeout=5000)
            page.get_by_placeholder("Search or ask about a thought, quote, or podcast...").fill(
                "How many notes did I save this year?"
            )
            page.get_by_role("button", name="Ask memory").click()
            page.get_by_test_id("recall-pipeline").get_by_text("100%", exact=True).wait_for(
                state="visible", timeout=10000
            )
            page.get_by_text("SQL Analytics", exact=True).wait_for(state="visible", timeout=5000)
            analytics_box = page.get_by_test_id("recall-analytics-summary")
            analytics_box.wait_for(state="visible", timeout=5000)
            assert "4" in analytics_box.inner_text()
            answer_section = analytics_box.locator("..")
            assert "**" not in answer_section.inner_text()
            answer_section.locator("strong", has_text="4 memory notes").wait_for(state="visible", timeout=5000)
            analytics_box.get_by_test_id("analytics-item-card").first.wait_for(state="visible", timeout=5000)

            # Literal word counting query renders bold metrics & bulleted list items (zero raw **)
            page.get_by_placeholder("Search or ask about a thought, quote, or podcast...").fill(
                "How many times did I use the word systems in all my notes?"
            )
            page.get_by_role("button", name="Ask memory").click()
            analytics_box.get_by_text('occurrences of "systems"', exact=False).wait_for(state="visible", timeout=10000)
            assert "**" not in answer_section.inner_text()
            assert "**" not in page.get_by_test_id("recall-history").inner_text()
            answer_section.locator("ul li strong").first.wait_for(state="visible", timeout=5000)

            # 8. Logout
            page.get_by_role("button", name="Log out").click()
            page.locator("#login-email").wait_for(state="visible", timeout=5000)

            browser.close()
    finally:
        server.should_exit = True
        thread.join(timeout=5)
