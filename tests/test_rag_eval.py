from __future__ import annotations

from copy import deepcopy

from app.services.rag_eval import format_eval_markdown, run_rag_evaluation


def test_offline_rag_evaluation_benchmark_and_diff_report(db_session):
    report = run_rag_evaluation(db_session, provider_mode="mock", retrieval_only=False)
    summary = report["summary"]

    assert summary["total_cases"] == 42
    assert summary["recall_at_3"] >= 0.80, f"Low Recall@3: {report}"
    assert summary["recall_at_6"] >= 0.90, f"Low Recall@6: {report}"
    assert summary["mrr"] >= 0.70, f"Low MRR: {report}"
    assert summary["citation_faithfulness"] == 1.0, f"Faithfulness violation: {report}"
    assert summary["analytics_accuracy"] == 1.0, f"Analytics failed: {report}"
    assert summary["hallucination_guard_rate"] == 1.0, f"Hallucination trap failed: {report}"

    # Verify baseline diff table renders improvements/regressions accurately
    baseline = deepcopy(report)
    baseline["summary"]["recall_at_6"] = round(summary["recall_at_6"] - 0.05, 4)
    baseline["summary"]["latency_p50_ms"] = summary["latency_p50_ms"] + 15.0

    md = format_eval_markdown(report, baseline=baseline)
    assert "RAG Evaluation Benchmark Report" in md
    assert "Recall@6" in md
    assert "better" in md
    assert "hallucination_trap" in md
