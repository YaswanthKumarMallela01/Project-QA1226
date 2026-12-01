from __future__ import annotations

DEFAULT_CHUNK_THRESHOLD = 2000
DEFAULT_CHUNK_SIZE = 1500
DEFAULT_CHUNK_OVERLAP = 250


def chunk_note_text(
    text: str,
    *,
    threshold: int = DEFAULT_CHUNK_THRESHOLD,
    chunk_size: int = DEFAULT_CHUNK_SIZE,
    overlap: int = DEFAULT_CHUNK_OVERLAP,
) -> list[str]:
    """Split notes longer than ~2,000 characters into overlapping chunks along natural boundaries."""
    cleaned = text.strip()
    if not cleaned:
        return [text]
    if len(cleaned) <= threshold:
        return [cleaned]

    chunks: list[str] = []
    start = 0
    n = len(cleaned)

    while start < n:
        end = min(n, start + chunk_size)
        if end < n:
            # Prefer breaking on paragraph, newline, sentence, or whitespace
            window = cleaned[start:end]
            split_pos = -1
            for sep in ("\n\n", "\n", ". ", "! ", "? ", "; ", " "):
                idx = window.rfind(sep)
                if idx > chunk_size // 2:
                    split_pos = idx + len(sep)
                    break
            if split_pos > 0:
                end = start + split_pos

        chunk = cleaned[start:end].strip()
        if chunk:
            chunks.append(chunk)

        if end >= n:
            break
        next_start = max(start + 1, end - overlap)
        start = next_start

    return chunks or [cleaned]
