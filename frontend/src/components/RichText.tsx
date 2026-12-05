import React from 'react';

interface RichTextProps {
  text: string | null | undefined;
  className?: string;
  inline?: boolean;
}

const INLINE_PATTERN_SOURCE =
  '(`[^`\\n]+`|\\*\\*[^*\\n](?:[\\s\\S]*?[^*\\n])?\\*\\*|__[^_\\n](?:[\\s\\S]*?[^_\\n])?__|\\*[^*\\n\\s](?:[^*\\n]*?[^*\\n\\s])?\\*|(?:^|(?<=[^\\w]))_[^_\\n\\s](?:[^_\\n]*?[^_\\n\\s])?_(?=[^\\w]|$))';

function renderInline(input: string, keyPrefix = 'in', depth = 0): React.ReactNode[] {
  if (!input || depth > 4) return input ? [input] : [];
  const out: React.ReactNode[] = [];
  let lastIndex = 0;
  let idx = 0;

  const regex = new RegExp(INLINE_PATTERN_SOURCE, 'g');
  let match: RegExpExecArray | null;
  while ((match = regex.exec(input)) !== null) {
    if (match[0].length === 0) {
      regex.lastIndex += 1;
      continue;
    }
    if (match.index > lastIndex) {
      out.push(input.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-${idx++}`;
    if (token.startsWith('`') && token.endsWith('`') && token.length >= 2) {
      out.push(
        <code
          key={key}
          className="rounded bg-[#CBF1F5]/75 px-1.5 py-0.5 font-mono text-[0.88em] text-[#0F3D40] dark:bg-[#18181D] dark:text-zinc-200"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (
      (token.startsWith('**') && token.endsWith('**') && token.length >= 4) ||
      (token.startsWith('__') && token.endsWith('__') && token.length >= 4)
    ) {
      out.push(
        <strong key={key} className="font-bold text-[#0F3D40] dark:text-white">
          {renderInline(token.slice(2, -2), `${key}-b`, depth + 1)}
        </strong>,
      );
    } else if (
      (token.startsWith('*') && token.endsWith('*') && token.length >= 2) ||
      (token.startsWith('_') && token.endsWith('_') && token.length >= 2)
    ) {
      out.push(
        <em key={key} className="italic">
          {renderInline(token.slice(1, -1), `${key}-i`, depth + 1)}
        </em>,
      );
    } else {
      out.push(token);
    }
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < input.length) {
    out.push(input.slice(lastIndex));
  }
  return out;
}

export function RichText({ text, className = '', inline = false }: RichTextProps) {
  const source = (text || '').replace(/\r\n/g, '\n');
  if (!source.trim()) return null;

  if (inline) {
    const compact = source
      .replace(/^\s*#{1,6}\s+/gm, '')
      .replace(/^\s*[-*•]\s+/gm, '• ')
      .replace(/\n+/g, ' ');
    return <span className={className}>{renderInline(compact, 'inl')}</span>;
  }

  const lines = source.split('\n');
  const blocks: React.ReactNode[] = [];
  let paraBuf: string[] = [];
  let ulItems: string[] = [];
  let olItems: string[] = [];
  let blockKey = 0;

  const flushParagraph = () => {
    if (paraBuf.length === 0) return;
    const joined = paraBuf.map((l, i) => (
      <React.Fragment key={`pl-${i}`}>
        {i > 0 && <br />}
        {renderInline(l, `p-${blockKey}-${i}`)}
      </React.Fragment>
    ));
    blocks.push(
      <p key={`blk-${blockKey++}`} className="leading-relaxed">
        {joined}
      </p>,
    );
    paraBuf = [];
  };

  const flushUl = () => {
    if (ulItems.length === 0) return;
    blocks.push(
      <ul
        key={`blk-${blockKey++}`}
        className="list-disc pl-5 space-y-1.5 marker:text-[#FF2E63]"
      >
        {ulItems.map((item, idx) => (
          <li key={`ul-${idx}`} className="leading-relaxed">
            {renderInline(item, `ul-${blockKey}-${idx}`)}
          </li>
        ))}
      </ul>,
    );
    ulItems = [];
  };

  const flushOl = () => {
    if (olItems.length === 0) return;
    blocks.push(
      <ol
        key={`blk-${blockKey++}`}
        className="list-decimal pl-5 space-y-1.5 marker:text-[#FF2E63] marker:font-bold"
      >
        {olItems.map((item, idx) => (
          <li key={`ol-${idx}`} className="leading-relaxed">
            {renderInline(item, `ol-${blockKey}-${idx}`)}
          </li>
        ))}
      </ol>,
    );
    olItems = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushParagraph();
      flushUl();
      flushOl();
      continue;
    }

    const headingMatch = /^#{1,3}\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      flushParagraph();
      flushUl();
      flushOl();
      blocks.push(
        <h3
          key={`blk-${blockKey++}`}
          className="text-sm font-extrabold tracking-tight text-[#0F3D40] dark:text-white pt-1"
        >
          {renderInline(headingMatch[1], `h-${blockKey}`)}
        </h3>,
      );
      continue;
    }

    const ulMatch = /^(?:[-*•])\s+(.+)$/.exec(trimmed);
    if (ulMatch) {
      flushParagraph();
      flushOl();
      ulItems.push(ulMatch[1]);
      continue;
    }

    const olMatch = /^\d+[.)]\s+(.+)$/.exec(trimmed);
    if (olMatch) {
      flushParagraph();
      flushUl();
      olItems.push(olMatch[1]);
      continue;
    }

    flushUl();
    flushOl();
    paraBuf.push(rawLine);
  }

  flushParagraph();
  flushUl();
  flushOl();

  return <div className={`space-y-2.5 ${className}`}>{blocks}</div>;
}
