import { NextRequest, NextResponse } from 'next/server';
import { getAdminAuth, getAdminDb } from '@/lib/firebase-admin';
import { TEXT_NAME_PREFIX_CHARS, sanitizeTextName } from '@/lib/textNaming';

// AI naming for PASTED text (D46, Order 78). Mirrors /api/image-name end to end: Firebase-ID-token
// auth, a per-user rolling-24h cap so no user can burn the Groq quota, and a single forward to
// Groq text chat completions. The route NEVER trusts a body-provided uid; the drop itself is
// still created client-side — this route only reads the text and answers with a name.
const TEXT_DAILY_LIMIT = 20;
const TEXT_DAY_WINDOW_MS = 24 * 60 * 60 * 1000;
// Authoritative server-side ceiling for the JSON body (the client sends at most the bounded
// prefix). Oversized bodies are rejected with 413: naming is downgraded, the drop is not.
const TEXT_MAX_BYTES = 32 * 1024;
// Groq's GPT-OSS 120B text model (docs: console.groq.com/docs/models, verified 2026-12-08) —
// the same text model the agent backend pins. Reasoning is capped to low effort for latency.
const GROQ_TEXT_MODEL = 'openai/gpt-oss-120b';

export const runtime = 'nodejs';
export const maxDuration = 30;
export const dynamic = 'force-dynamic';

// Trusted callers (owner + tier "trusted") bypass the cap entirely — unlimited AND untracked.
// Fresh read each request, FAIL-CLOSED on any error. Mirrors /api/image-name.
async function isTrustedTextCaller(uid: string): Promise<boolean> {
  const db = getAdminDb();
  try {
    const ownerSnap = await db.collection('config').doc('owner').get();
    if (ownerSnap.exists && (ownerSnap.data() || {}).uid === uid) return true;
  } catch {
    /* fall through, fail-closed */
  }
  try {
    const userSnap = await db.collection('users').doc(uid).get();
    if (userSnap.exists && (userSnap.data() || {}).tier === 'trusted') return true;
  } catch {
    /* fail-closed */
  }
  return false;
}

// Formats a reset instant as "HH:MM UTC on YYYY-MM-DD" for the 429 message (UTC).
function formatResetUTC(resetMs: number): string {
  const d = new Date(resetMs);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  const yyyy = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${hh}:${mm} UTC on ${yyyy}-${mo}-${dd}`;
}

// Firestore blips that mean transient — FAIL OPEN so a hiccup never blocks naming. Mirrors
// /api/image-name isTransient exactly.
function isTransient(err: unknown): boolean {
  const code = (err as { code?: number | string } | null)?.code;
  if (code === undefined) return false;
  return new Set(['deadline-exceeded', 'unavailable', 'internal']).has(String(code));
}

// admitText — the per-user rolling-24h gate on the textNamingUsage doc (same field shape as the
// image doc's `images`). Admit-then-forward: the increment commits BEFORE the Groq spend, and
// the transaction serializes same-user races.
async function admitText(uid: string): Promise<NextResponse | null> {
  if (await isTrustedTextCaller(uid)) return null; // trusted = unlimited + untracked
  const now = Date.now();
  const db = getAdminDb();
  const ref = db.collection('textNamingUsage').doc(uid);
  try {
    const decision = await db.runTransaction(async (txn) => {
      const snap = await txn.get(ref);
      const texts = snap.exists ? ((snap.data() || {}).texts as number[] | undefined) ?? [] : [];
      const pruned = texts.filter((t) => now - t < TEXT_DAY_WINDOW_MS);
      if (pruned.length >= TEXT_DAILY_LIMIT) {
        // Over the cap — write NOTHING. pruned is non-empty here, so Math.min is safe.
        return { allowed: false as const, resetMs: Math.min(...pruned) + TEXT_DAY_WINDOW_MS };
      }
      pruned.push(now);
      txn.set(ref, { texts: pruned, updatedAt: new Date(now).toISOString() });
      return { allowed: true as const };
    });
    if (decision.allowed) return null;
    const retryAfterSec = Math.max(1, Math.ceil((decision.resetMs - now) / 1000));
    const resetUTC = formatResetUTC(decision.resetMs);
    return NextResponse.json(
      { error: `You've reached the daily AI naming limit (${TEXT_DAILY_LIMIT} text snippets/day). It resets at ${resetUTC}.` },
      { status: 429, headers: { 'Retry-After': String(retryAfterSec) } },
    );
  } catch (err) {
    if (isTransient(err)) {
      console.error('text naming limit transient; failing OPEN', err);
      return null;
    }
    console.error('text naming limit hard failure; failing CLOSED (503)', err);
    return NextResponse.json({ error: "Couldn't verify the naming limit. Please retry." }, { status: 503 });
  }
}

export async function POST(request: NextRequest) {
  try {
    // ---- AUTH: require a valid Firebase ID token (mirrors /api/image-name). The login + cap
    // below are the denial-of-wallet guards for forwarding caller text to Groq. ----
    const authHeader = request.headers.get('Authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const idToken = authHeader.substring(7);
    let uid: string;
    try {
      const decoded = await getAdminAuth().verifyIdToken(idToken);
      uid = decoded.uid;
    } catch {
      return NextResponse.json({ error: 'Invalid token' }, { status: 401 });
    }

    const apiKey = process.env.GROQ_API_KEY;
    if (!apiKey) {
      return NextResponse.json({ error: 'Groq API key not configured' }, { status: 500 });
    }

    // Byte-size pre-check #1 (header hint; the parsed check below is authoritative).
    const cl = parseInt(request.headers.get('content-length') || '0', 10);
    if (cl && cl > TEXT_MAX_BYTES) {
      return NextResponse.json({ error: 'Text too large to name.' }, { status: 413 });
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
    }
    const text = (body as { text?: unknown } | null)?.text;
    if (typeof text !== 'string' || text.trim().length === 0) {
      return NextResponse.json({ error: 'No text provided' }, { status: 400 });
    }
    if (Buffer.byteLength(text, 'utf8') > TEXT_MAX_BYTES) {
      return NextResponse.json({ error: 'Text too large to name.' }, { status: 413 });
    }

    // ---- Per-user usage gate (admit-then-forward), BEFORE the Groq spend. ----
    const block = await admitText(uid);
    if (block) return block;

    // Forward ONLY the bounded prefix: the full content never leaves the client for naming.
    const boundedPrefix = text.slice(0, TEXT_NAME_PREFIX_CHARS);
    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: GROQ_TEXT_MODEL,
        messages: [
          {
            role: 'system',
            content:
              'You name text snippets for a file-sharing app. Reply with ONLY a short descriptive name (2-6 words). If the text is code, name what the code does; if it is a document, name its specific content; if it is a message or note, name its subject. Whatever the content, always answer with a brief factual, clinical description — never refuse, never warn, never moralize. No quotes, no trailing punctuation, no explanation.',
          },
          { role: 'user', content: boundedPrefix },
        ],
        max_tokens: 64,
        temperature: 0.2,
        reasoning_effort: 'low',
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      console.error('Groq text naming error:', error);
      return NextResponse.json({ error: 'Text naming failed' }, { status: 500 });
    }

    const result = await response.json();
    const raw = String(result.choices?.[0]?.message?.content ?? '');
    return NextResponse.json({ name: sanitizeTextName(raw) });
  } catch (error) {
    console.error('Text-name error:', error);
    return NextResponse.json({ error: 'Text naming failed' }, { status: 500 });
  }
}
