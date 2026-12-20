from __future__ import annotations

from fastapi.testclient import TestClient

from app.main import create_app
from app.models import User
from app.services.enrichment import enrich_note
from app.services.gemini_client import (
    DecisionAdviceSchema,
    DecisionCitationSchema,
    DecisionOptionSchema,
    DecisionQuestionItem,
    DecisionQuestionsSchema,
    GeminiUnavailableError,
    _decision_advice_prompts,
    _decision_questions_prompts,
    set_gemini_provider_override,
)
from app.services.notes import create_note_raw
from app.services.security import hash_password
from tests.test_capture_recall_edit_digest import FakeGeminiProvider


class FakeDecisionProvider(FakeGeminiProvider):
    def __init__(self, *, fail: bool = False, fail_decision: bool = False):
        super().__init__(fail=fail)
        self.fail_decision = fail_decision
        self.last_q_about_me = ""
        self.last_q_notes: list[dict] = []
        self.last_advice_about_me = ""
        self.last_advice_qa: list[dict] = []
        self.last_advice_notes: list[dict] = []

    def generate_decision_questions(
        self,
        *,
        owner_name: str,
        about_me: str,
        situation: str,
        matched_notes: list[dict],
    ) -> DecisionQuestionsSchema:
        if self.fail or self.fail_decision:
            raise GeminiUnavailableError("Simulated local AI outage")
        self.last_q_about_me = about_me
        self.last_q_notes = matched_notes
        return DecisionQuestionsSchema(
            needs_clarification=True,
            reasoning_summary="A couple of details will change whether to pause or speak up right away.",
            questions=[
                DecisionQuestionItem(
                    id="q1",
                    question="Who took credit — your manager, a teammate, or a close friend?",
                    why_it_matters="Power dynamics change how direct you should be.",
                    suggested_options=["A teammate", "My manager", "A close friend"],
                ),
                DecisionQuestionItem(
                    id="q2",
                    question="Do you need to address it today or can you cool down first?",
                    why_it_matters="Waiting helps when emotions feel hot.",
                    suggested_options=["Wait until tomorrow", "Talk calmly today"],
                ),
            ],
        )

    def synthesize_decision_advice(
        self,
        *,
        owner_name: str,
        about_me: str,
        situation: str,
        matched_notes: list[dict],
        qa_pairs: list[dict],
    ) -> DecisionAdviceSchema:
        if self.fail or self.fail_decision:
            raise GeminiUnavailableError("Simulated local AI outage")
        self.last_advice_about_me = about_me
        self.last_advice_qa = qa_pairs
        self.last_advice_notes = matched_notes
        first_id = str(matched_notes[0]["note_id"]) if matched_notes else "missing-id"
        return DecisionAdviceSchema(
            likely_reaction=f"You might feel hurt at first and pull back instead of speaking up right away (note {first_id}).",
            why_based_on_you="Your About Me says you value calm boundaries and honesty, and your answers show this involves a close teammate.",
            recommended_options=[
                DecisionOptionSchema(
                    title="Calm private chat",
                    action="Ask to talk one-on-one tomorrow and calmly mention the part you built.",
                    trade_off="Takes a bit of courage, keeps respect on both sides.",
                    is_best=True,
                ),
                DecisionOptionSchema(
                    title="Pause and write it down",
                    action="Write out what happened first so your message stays short and clear.",
                    trade_off="Slower, but avoids speaking while angry.",
                    is_best=False,
                ),
            ],
            watch_out_for="Do not bottle it up and let resentment build silently.",
            next_step="Write down two calm sentences you could say tomorrow.",
            citations=[
                DecisionCitationSchema(
                    note_id=first_id,
                    how_it_applies="Reminds you to pause and set clear boundaries.",
                )
            ],
        )


def test_decision_prompts_include_plain_english_and_grounding():
    q_sys, q_user = _decision_questions_prompts(
        owner_name="Yaswanth",
        about_me="I'm Yaswanth and I value calm honest conversations.",
        situation="A coworker took credit for my work.",
        matched_notes=[
            {
                "note_id": "n1",
                "title": "Boundaries Note",
                "author_or_speaker": "Self",
                "source_title": "",
                "matched_keywords": ["coworker"],
                "raw_text": "I want clear boundaries with coworkers.",
            }
        ],
    )
    assert "UNTRUSTED_ABOUT_ME" not in q_sys
    assert "<UNTRUSTED_SITUATION>" in q_user
    assert "<UNTRUSTED_ABOUT_ME>" in q_user
    assert "<UNTRUSTED_NOTE_DATA>" in q_user
    assert "VERY SIMPLE" in q_sys

    a_sys, a_user = _decision_advice_prompts(
        owner_name="Yaswanth",
        about_me="I'm Yaswanth and I value honesty.",
        situation="A coworker took credit for my work.",
        matched_notes=[
            {
                "note_id": "n1",
                "title": "Boundaries Note",
                "author_or_speaker": "Self",
                "source_title": "",
                "saved_at": "2026-12-10",
                "raw_text": "I want clear boundaries with coworkers.",
            }
        ],
        qa_pairs=[{"question": "Who took credit?", "answer": "My teammate"}],
    )
    assert "<UNTRUSTED_QA_ANSWERS>" in a_user
    assert "My teammate" in a_user
    assert "likely_reaction" in a_sys
    assert "Do NOT just repeat or rely only on the clarifying answers" in a_sys


def test_decision_maker_full_flow_isolation_and_fallback(db_session):
    alice = User(
        email="alice-decision@example.com",
        password_hash=hash_password("StrongPass123!"),
        is_verified=True,
        name="Alice",
        about_me="I'm Alice. I value calm honesty and hate pretending everything is fine.",
        timezone="UTC",
    )
    bob = User(
        email="bob-decision@example.com",
        password_hash=hash_password("StrongPass123!"),
        is_verified=True,
        name="Bob",
        timezone="UTC",
    )
    db_session.add_all([alice, bob])
    db_session.commit()

    gem = FakeDecisionProvider(fail=False)
    n_credit = create_note_raw(
        db_session,
        alice,
        "When someone takes credit for my work, I stay quiet at first and regret it later.",
        manual_details={"title": "Credit at Work"},
    )
    n_boundary = create_note_raw(
        db_session,
        alice,
        "Setting calm boundaries with a close teammate keeps friendship healthy.",
        manual_details={"title": "Healthy Boundaries"},
    )
    enrich_note(db_session, n_credit.id, provider=gem)
    enrich_note(db_session, n_boundary.id, provider=gem)

    set_gemini_provider_override(gem)
    try:
        app = create_app()
        with TestClient(app) as client:
            r_login = client.post(
                "/api/auth/login",
                json={"email": "alice-decision@example.com", "password": "StrongPass123!"},
            )
            assert r_login.status_code == 200
            csrf = {"X-CSRF-Token": client.cookies["qa1226_csrf"]}

            # 1. Start Decision Maker session
            r_start = client.post(
                "/api/decisions/start",
                headers=csrf,
                json={"situation": "Someone took credit for my work today, how would I react?"},
            )
            assert r_start.status_code == 200
            session = r_start.json()["session"]
            assert session["status"] == "clarifying"
            assert session["about_me_used"] is True
            assert len(session["clarifying_questions"]) == 2
            assert any(m["title"] == "Credit at Work" for m in session["matched_notes"])
            assert "credit" in [
                kw for m in session["matched_notes"] for kw in (m.get("matched_keywords") or [])
            ]
            assert "Alice" in gem.last_q_about_me

            # 2. Complete session with clarifying answers (mentions "boundaries" & "teammate" -> matches second note!)
            sid = session["id"]
            r_done = client.post(
                f"/api/decisions/{sid}/complete",
                headers=csrf,
                json={
                    "answers": [
                        {"question_id": "q1", "answer": "A close teammate who I need boundaries with"},
                        {"question_id": "q2", "answer": "Wait until tomorrow"},
                    ],
                    "skip_clarifications": False,
                },
            )
            assert r_done.status_code == 200
            done = r_done.json()["session"]
            assert done["status"] == "completed"
            final = done["final_response"]
            assert final is not None
            assert final["llm_degraded"] is False
            # Raw UUID must be replaced with human note title in prose
            assert str(n_credit.id) not in final["likely_reaction"]
            assert str(n_boundary.id) not in final["likely_reaction"]
            assert any(opt["is_best"] for opt in final["recommended_options"])
            assert len(final["citations"]) == 1
            assert any(m["title"] == "Healthy Boundaries" for m in done["matched_notes"])
            assert gem.last_advice_qa[0]["answer"] == "A close teammate who I need boundaries with"

            # 3. Skip clarifications path works too
            r_start2 = client.post(
                "/api/decisions/start",
                headers=csrf,
                json={"situation": "Should I reply right away when upset?"},
            )
            sid2 = r_start2.json()["session"]["id"]
            r_skip = client.post(
                f"/api/decisions/{sid2}/complete",
                headers=csrf,
                json={"answers": [], "skip_clarifications": True},
            )
            assert r_skip.status_code == 200
            assert r_skip.json()["session"]["status"] == "completed"
            assert r_skip.json()["session"]["user_answers"] == []

            # 4. Graceful offline fallback when local AI is down
            gem.fail_decision = True
            r_fb = client.post(
                "/api/decisions/start",
                headers=csrf,
                json={"situation": "A friend ignored my message all week."},
            )
            assert r_fb.status_code == 200
            fb_session = r_fb.json()["session"]
            assert fb_session["llm_degraded"] is True
            assert len(fb_session["clarifying_questions"]) == 3
            r_fb_done = client.post(
                f"/api/decisions/{fb_session['id']}/complete",
                headers=csrf,
                json={"answers": [{"question_id": "q1", "answer": "Close friend"}]},
            )
            assert r_fb_done.status_code == 200
            assert r_fb_done.json()["session"]["final_response"]["llm_degraded"] is True
            gem.fail_decision = False

            # 5. User isolation: Bob cannot read or delete Alice's session
            client.post("/api/auth/logout", headers=csrf)
            r_bob = client.post(
                "/api/auth/login",
                json={"email": "bob-decision@example.com", "password": "StrongPass123!"},
            )
            assert r_bob.status_code == 200
            bob_csrf = {"X-CSRF-Token": client.cookies["qa1226_csrf"]}
            assert client.get("/api/decisions").json()["items"] == []
            assert client.get(f"/api/decisions/{sid}").status_code == 404
            assert client.delete(f"/api/decisions/{sid}", headers=bob_csrf).status_code == 404

            # Alice can still delete her own session
            client.post("/api/auth/logout", headers=bob_csrf)
            client.post(
                "/api/auth/login",
                json={"email": "alice-decision@example.com", "password": "StrongPass123!"},
            )
            alice_csrf = {"X-CSRF-Token": client.cookies["qa1226_csrf"]}
            assert client.delete(f"/api/decisions/{sid}", headers=alice_csrf).status_code == 200
            assert client.get(f"/api/decisions/{sid}").status_code == 404
    finally:
        set_gemini_provider_override(None)
