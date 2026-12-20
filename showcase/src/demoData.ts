export const PROJECT_LINKS = {
  linkedin: 'https://www.linkedin.com/in/yaswanthkumarmallela01/',
  githubProfile: 'https://github.com/yaswanthkumarmallela01',
  repo: 'https://github.com/YaswanthKumarMallela01/Project-QA1226',
  issues: 'https://github.com/YaswanthKumarMallela01/Project-QA1226/issues',
  downloadZip: 'https://github.com/YaswanthKumarMallela01/Project-QA1226/archive/refs/heads/main.zip',
  driveView: 'https://drive.google.com/file/d/1hvhEcJrl6Gd1HMrfEYLuhGuuD-9vtgS_/view?usp=sharing',
  drivePreview: 'https://drive.google.com/file/d/1hvhEcJrl6Gd1HMrfEYLuhGuuD-9vtgS_/preview',
  ollama: 'https://ollama.com/download',
};

export interface DemoNote {
  id: string;
  title: string;
  rawText: string;
  summary: string;
  noteType: 'thought' | 'quote' | 'insight';
  author: string;
  sourceTitle: string | null;
  sourceType: 'movie' | 'book' | 'reflection' | null;
  watchlist?: boolean;
  topics: string[];
  importance: number;
  pinned?: boolean;
  savedAt: string;
}

export const INITIAL_DEMO_NOTES: DemoNote[] = [
  {
    id: 'n-1',
    title: 'Interstellar IMAX Docking Scene',
    rawText:
      "Watched Interstellar tonight in an empty theatre. That docking scene with Hans Zimmer's pipe organ still makes my chest tighten—time slipping away while chasing something bigger hits hard.",
    summary: 'Emotional reflection on time, ambition, and sound design while watching Interstellar in theatre.',
    noteType: 'thought',
    author: 'Rohan Kulkarni',
    sourceTitle: 'Interstellar',
    sourceType: 'movie',
    topics: ['Cinema', 'Sci-Fi'],
    importance: 5,
    pinned: true,
    savedAt: '2026-12-08 21:15 IST',
  },
  {
    id: 'n-2',
    title: 'Interstellar Rewatch Reflection',
    rawText:
      "Rewatched Interstellar at home with headphones. Realized it isn't really a space movie; it's a quiet grief story dressed up in relativity and calm patience.",
    summary: 'Second viewing revealed Interstellar is fundamentally a character story about grief and patience.',
    noteType: 'insight',
    author: 'Rohan Kulkarni',
    sourceTitle: 'Interstellar',
    sourceType: 'movie',
    topics: ['Cinema', 'Sci-Fi'],
    importance: 4,
    savedAt: '2026-12-08 23:05 IST',
  },
  {
    id: 'n-3',
    title: 'Inception & Memory Perception',
    rawText:
      "Watched Inception again this weekend. Even on the fifth rewatch, the rotating hallway fight and Mal's spinning top make you question how memory bends reality.",
    summary: 'Revisited Inception and noted how practical choreography deepens unreliable-memory themes.',
    noteType: 'thought',
    author: 'Rohan Kulkarni',
    sourceTitle: 'Inception',
    sourceType: 'movie',
    topics: ['Cinema', 'Sci-Fi'],
    importance: 4,
    savedAt: '2026-12-07 22:10 IST',
  },
  {
    id: 'n-4',
    title: 'Dune Part Two Brutalist Scale',
    rawText:
      'Watched Dune Part Two on a rainy Sunday. Massive brutalist scale, hypnotic sound design, and zero wasted dialogue.',
    summary: 'Appreciated atmospheric minimalism and visual scale in Dune Part Two.',
    noteType: 'thought',
    author: 'Rohan Kulkarni',
    sourceTitle: 'Dune Part Two',
    sourceType: 'movie',
    topics: ['Cinema', 'Sci-Fi'],
    importance: 3,
    savedAt: '2026-12-06 18:40 IST',
  },
  {
    id: 'n-5',
    title: 'Arrival — Time & Linguistics',
    rawText:
      "Watched Arrival late at night. Denis Villeneuve turned linguistics and non-linear time into the most calm, deeply human sci-fi film I've ever seen.",
    summary: 'Highlighted Arrival as deeply emotional sci-fi rooted in language and acceptance.',
    noteType: 'insight',
    author: 'Rohan Kulkarni',
    sourceTitle: 'Arrival',
    sourceType: 'movie',
    topics: ['Cinema', 'Philosophy'],
    importance: 5,
    savedAt: '2026-12-05 23:20 IST',
  },
  {
    id: 'n-6',
    title: 'Parasite Tonal Shift',
    rawText:
      "Watched Parasite tonight. The tonal shift halfway through when the basement door opens is terrifying because every character's motive feels painfully real.",
    summary: 'Analyzed how Parasite builds tension from grounded economic realism rather than cheap shocks.',
    noteType: 'thought',
    author: 'Rohan Kulkarni',
    sourceTitle: 'Parasite',
    sourceType: 'movie',
    topics: ['Cinema', 'Storytelling'],
    importance: 4,
    savedAt: '2026-12-04 21:55 IST',
  },
  {
    id: 'n-7',
    title: 'Past Lives & Outgrowing Versions',
    rawText:
      'Watched Past Lives in the theatre this evening and just sat through the credits. Sometimes two people outgrow the version of themselves that could have worked.',
    summary: 'Quiet emotional resonance of Past Lives around timing and personal growth.',
    noteType: 'thought',
    author: 'Rohan Kulkarni',
    sourceTitle: 'Past Lives',
    sourceType: 'movie',
    topics: ['Cinema', 'Human Nature'],
    importance: 4,
    savedAt: '2026-12-03 20:30 IST',
  },
  {
    id: 'n-8',
    title: 'Watchlist: Oppenheimer 70mm IMAX',
    rawText:
      'I really want to watch Oppenheimer on a true 70mm IMAX screen next month when the re-run opens.',
    summary: 'Future watchlist intention for seeing Oppenheimer in 70mm IMAX.',
    noteType: 'thought',
    author: 'Rohan Kulkarni',
    sourceTitle: 'Oppenheimer',
    sourceType: 'movie',
    watchlist: true,
    topics: ['Cinema'],
    importance: 2,
    savedAt: '2026-12-02 15:10 IST',
  },
  {
    id: 'n-9',
    title: 'Honest Opinion on Modern Cinema',
    rawText:
      'My honest opinion on movies lately: I have zero patience left for loud, weightless superhero CGI explosions. Give me slow, character-driven stories with calm tension and emotional honesty over pure spectacle every single time.',
    summary: 'Rejects loud CGI spectacle in favor of slow, character-driven, emotionally honest cinema.',
    noteType: 'insight',
    author: 'Rohan Kulkarni',
    sourceTitle: null,
    sourceType: 'reflection',
    topics: ['Cinema', 'Philosophy'],
    importance: 5,
    pinned: true,
    savedAt: '2026-12-09 19:45 IST',
  },
  {
    id: 'n-10',
    title: 'Systems Over Goals',
    rawText:
      'From Atomic Habits by James Clear: You do not rise to the level of your goals. You fall to the level of your systems.',
    summary: 'Core systems-design principle from Atomic Habits emphasizing repeatable daily habits.',
    noteType: 'quote',
    author: 'James Clear',
    sourceTitle: 'Atomic Habits',
    sourceType: 'book',
    topics: ['Habits', 'Deep Work'],
    importance: 5,
    savedAt: '2026-12-01 09:10 IST',
  },
  {
    id: 'n-11',
    title: 'Protect Unbroken Focus Blocks',
    rawText:
      'From Deep Work by Cal Newport: Clarify what matters, cut shallow distractions, and protect unbroken blocks of quiet focus.',
    summary: 'Practical rule for protecting deep cognitive bandwidth from shallow distractions.',
    noteType: 'quote',
    author: 'Cal Newport',
    sourceTitle: 'Deep Work',
    sourceType: 'book',
    topics: ['Deep Work', 'Habits'],
    importance: 4,
    savedAt: '2026-12-01 11:05 IST',
  },
  {
    id: 'n-12',
    title: 'Silent 5km Morning Run',
    rawText:
      'I noticed after a slow 5km morning run without music that my brain settles into a rare calm rhythm. No podcast, no notifications—just steady breathing and clear priorities for the day.',
    summary: 'Screen-free morning running induces mental calm and sharper daily prioritization.',
    noteType: 'thought',
    author: 'Rohan Kulkarni',
    sourceTitle: null,
    sourceType: 'reflection',
    topics: ['Habits', 'Philosophy'],
    importance: 4,
    savedAt: '2026-12-09 07:35 IST',
  },
  {
    id: 'n-13',
    title: 'Why Personal AI Must Stay Local',
    rawText:
      'Why I refuse to put personal journals on cloud AI SaaS wrappers: real self-reflection only works when you are 100% honest, and honesty requires knowing your raw thoughts stay strictly on your own laptop.',
    summary: 'Links authentic self-reflection directly to privacy guarantees of local-first AI models.',
    noteType: 'insight',
    author: 'Rohan Kulkarni',
    sourceTitle: null,
    sourceType: 'reflection',
    topics: ['Local AI Privacy', 'Philosophy'],
    importance: 5,
    pinned: true,
    savedAt: '2026-12-09 22:00 IST',
  },
];

export const INITIAL_ABOUT_ME = `I'm **Rohan Kulkarni**. Most days I care about keeping things simple, honest, and focused instead of chasing noise.

Quiet, thoughtful stories draw me in most — movies like *Interstellar*, *Arrival*, and *Past Lives* stick with me because they focus on real feelings, time, and patience rather than loud explosions. Alongside films, I keep coming back to books like *Atomic Habits* and *Deep Work* for practical habits that last.

Protecting my attention matters a lot to me. Silent morning runs and distraction-free work help keep my mind steady, and I want my personal thoughts to stay completely private on my own laptop rather than living on someone else's cloud server.`;

export interface SandboxDecisionPreset {
  id: string;
  situation: string;
  questions: { id: string; q: string; options: string[] }[];
  likelyReaction: string;
  whyPattern: string;
  options: { title: string; action: string; tradeOff: string; best?: boolean }[];
  watchOut: string;
  nextStep: string;
  citations: string[];
}

export const SANDBOX_DECISIONS: SandboxDecisionPreset[] = [
  {
    id: 'd-1',
    situation: 'A friend keeps making excuses and ignoring my messages. How would I react, and how should I react?',
    questions: [
      { id: 'q1', q: 'How close is this friend to you?', options: ['Very close friend', 'Casual friend', 'Work friend'] },
      { id: 'q2', q: 'How are you feeling right now?', options: ['Hurt and tired', 'Angry', 'Mostly calm'] },
    ],
    likelyReaction:
      'At first, you would probably pull back quietly and act like it does not bother you, protecting your peace instead of starting a fight.\n\nUnderneath, though, you notice inconsistency fast — if effort feels one-sided, frustration builds silently until you distance yourself completely.',
    whyPattern:
      'Your About Me highlights that you value honesty, calm depth, and real effort over noise. Your saved note *Past Lives & Outgrowing Versions* reflects the idea that people sometimes grow apart silently, and *Protect Unbroken Focus Blocks* shows you guard your mental space carefully.\n\nEven when your answers are short, that combination points toward stepping back quietly instead of chasing endless small talk.',
    options: [
      {
        title: 'One calm, honest check-in',
        action:
          'Send one short message with zero guilt: "Hey, feels like we have been out of sync lately. I value our friendship — let me know when you actually have space to catch up." Then leave the ball in their court.',
        tradeOff: 'Clear and respectful; removes guessing while protecting your self-respect.',
        best: true,
      },
      {
        title: 'Give quiet space first',
        action:
          'Pause texting for two weeks and focus on your own routine, runs, and deep work. Watch whether they make effort when you stop initiating.',
        tradeOff: 'Easy on your energy, though it leaves things unsaid longer.',
      },
      {
        title: 'Let the friendship adjust naturally',
        action:
          'Accept that they may belong in a lighter chapter of your life right now without forcing closeness or holding resentment.',
        tradeOff: 'Protects your peace, though it can feel bittersweet.',
      },
    ],
    watchOut:
      'Avoid swinging straight from silence to cutting someone off without checking once. A single calm sentence gives clarity without wasting energy.',
    nextStep: 'Put your phone away for 15 minutes and draft one short, neutral message before deciding whether to send it.',
    citations: ['Past Lives & Outgrowing Versions', 'Protect Unbroken Focus Blocks', 'Silent 5km Morning Run'],
  },
  {
    id: 'd-2',
    situation: 'Someone pushed a noisy last-minute meeting into my quiet deep-work block. What should I do?',
    questions: [
      { id: 'q1', q: 'Is the request truly urgent today?', options: ['No, it can wait', 'Maybe urgent', 'Yes, real deadline'] },
      { id: 'q2', q: 'Who asked for the meeting?', options: ['Teammate', 'Manager', 'External client'] },
    ],
    likelyReaction:
      'Inside, you would feel instant irritation at losing quiet focus time you planned carefully. On the outside, you might agree politely just to keep things moving, then feel drained all afternoon.',
    whyPattern:
      'Your notes repeatedly connect calm attention with doing meaningful work — *Protect Unbroken Focus Blocks* and *Systems Over Goals* both emphasize guarding habits over reacting to noise. Saying yes automatically breaks the exact system that keeps you steady.',
    options: [
      {
        title: 'Offer a clear later slot',
        action:
          'Reply warmly: "I am heads-down finishing a deliverable right now — can we handle this async, or grab 20 minutes at 3 PM?"',
        tradeOff: 'Protects your deep block while still showing you are reliable.',
        best: true,
      },
      {
        title: 'Ask for the goal async first',
        action:
          'Request a 3-line summary before accepting. Half of urgent meetings solve themselves cleanly in writing.',
        tradeOff: 'Saves time and sharpens clarity, though some people prefer quick voice chats.',
      },
      {
        title: 'Take it only if truly critical',
        action:
          'If a real blocker exists, cap it strictly at 15 minutes and shift your deep work block instead of dropping it.',
        tradeOff: 'Keeps teamwork smooth without abandoning your system.',
      },
    ],
    watchOut:
      'Do not say yes out of habit and then resent the interruption. Clear timing boundaries earn more respect than silent frustration.',
    nextStep: 'Send one polite message proposing an async note or an afternoon time slot.',
    citations: ['Protect Unbroken Focus Blocks', 'Systems Over Goals'],
  },
];

export type SandboxRecallMode = 'auto' | 'focused' | 'analytics' | 'deep';

export interface SandboxRecallResult {
  route: 'analytics' | 'focused' | 'deep';
  routeLabel: string;
  message: string;
  analytics?: {
    metricLabel: string;
    primaryCount: number;
    matchingNotes: number;
    thirdBoxLabel: string;
    thirdBoxValue: string;
    chips: { title: string; count: number }[];
  };
  matches: {
    note: DemoNote;
    reason: string;
    signals: { vec?: number; fts?: number; trgm?: number; rerank?: number; exact?: number };
  }[];
  traces: string[];
}

function trigramSet(str: string): Set<string> {
  const clean = `  ${str.toLowerCase().replace(/[^a-z0-9\s]/g, ' ')}  `;
  const s = new Set<string>();
  for (let i = 0; i <= clean.length - 3; i++) s.add(clean.slice(i, i + 3));
  return s;
}

function trigramSim(a: string, b: string): number {
  const sa = trigramSet(a);
  const sb = trigramSet(b);
  let inter = 0;
  sa.forEach((g) => {
    if (sb.has(g)) inter++;
  });
  return inter / Math.max(1, sa.size + sb.size - inter);
}

const SANDBOX_STOP = new Set([
  'how', 'many', 'times', 'what', 'which', 'did', 'have', 'had', 'do', 'does', 'the', 'a', 'an', 'in', 'on',
  'of', 'for', 'to', 'by', 'with', 'about', 'my', 'me', 'i', 'this', 'year', 'all', 'every', 'notes', 'note',
  'used', 'use', 'word', 'phrase', 'mentioned', 'mention', 'is', 'are', 'was', 'were',
]);

export function classifySandboxMode(query: string, mode: SandboxRecallMode): 'analytics' | 'focused' | 'deep' {
  if (mode !== 'auto') return mode;
  const q = query.toLowerCase();
  if (/\b(how many|how often|count|total number|number of|list all)\b/.test(q)) return 'analytics';
  if (/\b(summarize all|across all|overall opinion|evolved|over time|all my thoughts)\b/.test(q)) return 'deep';
  return 'focused';
}

export function extractSandboxLiteralTerm(query: string): string | null {
  const q = query.trim();
  const patterns = [
    /\b(?:used?|wrote|mention(?:ed)?|said|talk(?:ed)?\s+about)\s+(?:the\s+)?(?:words?|phrases?|terms?)\s+["']?([a-z0-9][a-z0-9\s'-]{0,36}?)["']?(?=\s+(?:in|across|this)\b|[?.!]|$)/i,
    /\bhow\s+(?:many\s+times|often)\s+(?:(?:did|have)\s+)?(?:i|we)(?:\s+(?:have|did))?\s+(?:used?|wrote|mention(?:ed)?|said)\s+(?:(?:the\s+)?(?:words?|phrases?|terms?)\s+)?["']?([a-z0-9][a-z0-9\s'-]{0,36}?)["']?(?=\s+(?:in|across|this)\b|[?.!]|$)/i,
  ];
  for (const p of patterns) {
    const m = p.exec(q);
    if (m && m[1]) {
      const cleaned = m[1].replace(/\s+(?:in|across)\s+(?:all\s+)?(?:my\s+)?notes.*$/i, '').trim();
      if (cleaned.length >= 2 && !SANDBOX_STOP.has(cleaned.toLowerCase())) return cleaned;
    }
  }
  return null;
}

export function runSandboxRecall(
  query: string,
  notes: DemoNote[],
  aboutMe: string,
  forcedMode: SandboxRecallMode,
): SandboxRecallResult {
  const route = classifySandboxMode(query, forcedMode);
  const qLow = query.toLowerCase();

  if (route === 'analytics') {
    const literalTerm = extractSandboxLiteralTerm(query);
    if (literalTerm) {
      const re = new RegExp(`(?<!\\w)${literalTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\w)`, 'gi');
      let totalOcc = 0;
      const hits: { note: DemoNote; occ: number; snippets: string[] }[] = [];
      for (const n of notes) {
        const matches = [...n.rawText.matchAll(re)];
        if (matches.length > 0) {
          totalOcc += matches.length;
          const snips = matches.slice(0, 2).map((m) => {
            const pos = m.index ?? 0;
            const s = Math.max(0, pos - 38);
            const e = Math.min(n.rawText.length, pos + literalTerm.length + 38);
            return `${s > 0 ? '...' : ''}${n.rawText.slice(s, e).trim()}${e < n.rawText.length ? '...' : ''}`;
          });
          hits.push({ note: n, occ: matches.length, snippets: snips });
        }
      }
      hits.sort((a, b) => b.occ - a.occ);
      const bulletLines = hits
        .map((h) => `- **${h.note.title}** (${h.occ} time${h.occ > 1 ? 's' : ''}): "${h.snippets.join('" / "')}"`)
        .join('\n');
      return {
        route: 'analytics',
        routeLabel: 'SQL Analytics',
        message:
          hits.length === 0
            ? `You did not use **"${literalTerm}"** in any saved note.`
            : `You used **"${literalTerm}"** **${totalOcc} time(s)** across **${hits.length} matching note(s)**.\n\n${bulletLines}`,
        analytics: {
          metricLabel: `occurrences of "${literalTerm}"`,
          primaryCount: totalOcc,
          matchingNotes: hits.length,
          thirdBoxLabel: 'Match precision',
          thirdBoxValue: 'Exact word scan · full note text',
          chips: hits.map((h) => ({ title: h.note.title, count: h.occ })),
        },
        matches: hits.map((h) => ({
          note: h.note,
          reason: `Matched ${h.occ} exact occurrence(s) of '${literalTerm}'.`,
          signals: { exact: h.occ },
        })),
        traces: [
          `[router] Selected SQL Analytics exact-word path (${query.length} chars)`,
          `[postgres] Scanned all ${notes.length} notes without Top-6 truncation`,
          `[analytics] Exact regex counter matched ${totalOcc} occurrences across ${hits.length} note(s) in 4ms`,
        ],
      };
    }

    // Movie / Media / General note counting
    const wantsMovies = /\b(movie|movies|film|films|watched)\b/.test(qLow);
    const wantsBooks = /\b(book|books|read)\b/.test(qLow);
    const targetType = wantsMovies ? 'movie' : wantsBooks ? 'book' : null;
    const scoped = targetType ? notes.filter((n) => n.sourceType === targetType) : notes;
    const watchlistCount = scoped.filter((n) => n.watchlist).length;
    const confirmed = scoped.filter((n) => !n.watchlist);

    const uniqueMap = new Map<string, { title: string; count: number }>();
    for (const n of confirmed) {
      const keyTitle = (targetType ? n.sourceTitle : n.title) || n.title;
      const key = keyTitle.toLowerCase();
      const prev = uniqueMap.get(key);
      if (prev) prev.count++;
      else uniqueMap.set(key, { title: keyTitle, count: 1 });
    }
    const chips = [...uniqueMap.values()];
    const noun = wantsMovies ? 'movies' : wantsBooks ? 'books' : 'notes';

    return {
      route: 'analytics',
      routeLabel: 'SQL Analytics',
      message: targetType
        ? `Across **${confirmed.length} matching note(s)** in this year, you have **${chips.length} distinct titled ${noun}**.${
            watchlistCount > 0 ? ` (${watchlistCount} watchlist/planned note(s) were excluded from your completed count.)` : ''
          }\n\nIdentified titles: ${chips.map((c) => (c.count > 1 ? `${c.title} (${c.count} notes)` : c.title)).join(', ')}.`
        : `You saved **${confirmed.length} memory note(s)** in this vault.`,
      analytics: {
        metricLabel: targetType ? `unique ${noun}` : 'notes',
        primaryCount: chips.length,
        matchingNotes: confirmed.length,
        thirdBoxLabel: 'Untitled / Excluded',
        thirdBoxValue: `0 untitled · ${watchlistCount} watchlist`,
        chips,
      },
      matches: confirmed.map((n) => ({
        note: n,
        reason: targetType ? `Verified metadata source_type='${targetType}' (watchlist excluded).` : 'Matched scope in SQL scan.',
        signals: { vec: 0.72 },
      })),
      traces: [
        `[router] Selected SQL Analytics path (${query.length} chars, all_memories)`,
        `[postgres] Uncapped SQL + entity scan returned ${scoped.length} candidate(s) in 6ms (no Top-6 limit)`,
        `[analytics] Deduplicated ${confirmed.length} confirmed notes -> ${chips.length} distinct titles; excluded ${watchlistCount} watchlist`,
      ],
    };
  }

  // Focused / Deep scoring simulation
  const qTerms = qLow
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !SANDBOX_STOP.has(w));

  const scored = notes
    .map((n) => {
      const hay = `${n.title} ${n.rawText} ${n.author} ${n.sourceTitle || ''} ${n.topics.join(' ')}`.toLowerCase();
      const termHits = qTerms.filter((t) => hay.includes(t)).length;
      const fts = qTerms.length ? termHits / qTerms.length : 0.2;
      const trgm = Math.max(
        trigramSim(query, n.title),
        ...qTerms.map((t) => Math.max(...hay.split(/\s+/).map((w) => trigramSim(t, w)))),
        0,
      );
      const vec = Math.min(
        0.94,
        0.24 + fts * 0.42 + (n.topics.some((tp) => qLow.includes(tp.toLowerCase())) ? 0.25 : 0) + (qLow.includes('movie') && n.sourceType === 'movie' ? 0.22 : 0),
      );
      const rerank = Number((0.45 * vec + 0.35 * fts + 0.2 * trgm + (n.pinned ? 0.05 : 0)).toFixed(2));
      return { note: n, vec: Number(vec.toFixed(2)), fts: Number(fts.toFixed(2)), trgm: Number(trgm.toFixed(2)), rerank };
    })
    .filter((s) => s.rerank > 0.22)
    .sort((a, b) => b.rerank - a.rerank);

  const topK = scored.slice(0, route === 'deep' ? 9 : 6);
  const personaHint = aboutMe.includes('slow') ? 'Aligned with your About Me portrait' : 'Persona-grounded';

  let answer = '';
  if (qLow.includes('movie') || qLow.includes('cinema') || qLow.includes('film')) {
    answer =
      `Based on your **Honest Opinion on Modern Cinema** and reflections on *Interstellar*, *Arrival*, and *Past Lives*, you strongly prefer **slow, character-driven stories with calm tension and emotional honesty** over loud CGI spectacles.\n\n` +
      `${personaHint}, you value films that linger on grief, memory, and human connection—and avoid weightless action blockbusters even while keeping *Oppenheimer* (70mm IMAX) on your watchlist.`;
  } else if (route === 'deep') {
    answer =
      `Across **${topK.length} mapped memories** (processed via 2 Map-Reduce batches), two durable themes stand out: **protecting quiet focus** (*Deep Work*, screen-free morning runs) and **investing in repeatable daily systems** (*Atomic Habits*).\n\n` +
      `Your notes consistently treat calm attention and local privacy as prerequisites for genuine creative clarity.`;
  } else {
    answer =
      topK.length > 0
        ? `Synthesized across **${topK.length} reranked memories** (e.g., **"${topK[0].note.title}"**${topK[1] ? ` and **"${topK[1].note.title}"**` : ''}). Grounded strictly in your saved text and living \`About Me\` persona—zero external hallucination.`
        : `No strong matches found across your saved notes for "${query}".`;
  }

  return {
    route,
    routeLabel: route === 'deep' ? 'Deep Map-Reduce' : 'Reranked Top-6',
    message: answer,
    matches: topK.map((x) => ({
      note: x.note,
      reason: `Stage-2 reranked match (score ${x.rerank}) grounded from saved text & metadata.`,
      signals: { vec: x.vec, fts: x.fts, trgm: x.trgm, rerank: x.rerank },
    })),
    traces: [
      `[router] Selected ${route === 'deep' ? 'Deep Reflection Map-Reduce' : 'Focused Stage-2 Reranked'} path`,
      `[vector] Encoded query -> 768d nomic-embed-text + tsvector + pg_trgm RRF pool (${notes.length} -> Top-25)`,
      `[rerank] Multi-signal reranker promoted ${topK.length} highest-evidence notes (best=${topK[0]?.rerank ?? 0})`,
      `[persona] Loaded read-only About Me character portrait (${aboutMe.length} chars) for anti-bias synthesis`,
    ],
  };
}
