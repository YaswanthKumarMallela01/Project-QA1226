import React from 'react';

interface RichTextProps {
  text: string | null | undefined;
  className?: string;
  inline?: boolean;
}

const INLINE_PATTERN_SOURCE =
  '(`[^`\\n]+`|\\*\\*[^*\\n](?:[\\s\\S]*?[^*\\n])?\\*\\*|\\*[^*\\n\\s](?:[^*\\n]*?[^*\\n\\s])?\\*)';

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
    if (match.index > lastIndex) out.push(input.slice(lastIndex, match.index));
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
    } else if (token.startsWith('**') && token.endsWith('**') && token.length >= 4) {
      out.push(
        <strong key={key} className="font-bold text-[#0F3D40] dark:text-white">
          {renderInline(token.slice(2, -2), `${key}-b`, depth + 1)}
        </strong>,
      );
    } else if (token.startsWith('*') && token.endsWith('*') && token.length >= 2) {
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
  if (lastIndex < input.length) out.push(input.slice(lastIndex));
  return out;
}

export function RichText({ text, className = '', inline = false }: RichTextProps) {
  const source = (text || '').replace(/\r\n/g, '\n');
  if (!source.trim()) return null;

  if (inline) {
    const compact = source
      .replace(/^\s*[-*•]\s+/gm, '• ')
      .replace(/\n+/g, ' ');
    return <span className={className}>{renderInline(compact, 'inl')}</span>;
  }

  const lines = source.split('\n');
  const blocks: React.ReactNode[] = [];
  let paraBuf: string[] = [];
  let ulItems: string[] = [];
  let keyCounter = 0;

  const flushPara = () => {
    if (!paraBuf.length) return;
    blocks.push(
      <p key={`p-${keyCounter++}`} className="leading-relaxed">
        {paraBuf.map((ln, i) => (
          <React.Fragment key={`pl-${i}`}>
            {i > 0 && <br />}
            {renderInline(ln, `p-${keyCounter}-${i}`)}
          </React.Fragment>
        ))}
      </p>,
    );
    paraBuf = [];
  };

  const flushUl = () => {
    if (!ulItems.length) return;
    blocks.push(
      <ul key={`ul-${keyCounter++}`} className="list-disc pl-5 space-y-1.5 marker:text-[#FF2E63]">
        {ulItems.map((it, idx) => (
          <li key={`li-${idx}`} className="leading-relaxed">
            {renderInline(it, `li-${keyCounter}-${idx}`)}
          </li>
        ))}
      </ul>,
    );
    ulItems = [];
  };

  for (const raw of lines) {
    const t = raw.trim();
    if (!t) {
      flushPara();
      flushUl();
      continue;
    }
    const ulMatch = /^(?:[-*•])\s+(.+)$/.exec(t);
    if (ulMatch) {
      flushPara();
      ulItems.push(ulMatch[1]);
      continue;
    }
    flushUl();
    paraBuf.push(raw);
  }
  flushPara();
  flushUl();

  return <div className={`space-y-2.5 ${className}`}>{blocks}</div>;
}
