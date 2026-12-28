import { getAdminAuth, getAdminDb } from '@/lib/firebase-admin';
import { activityTarget, recordDropActivity } from '@/lib/dropActivity';

export const runtime = 'nodejs';
export const maxDuration = 10;

export async function POST(request: Request) {
  const token = request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
  if (!token) return new Response(null, { status: 401 });
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/json' ||
      Number(request.headers.get('content-length')) > 1024) {
    return new Response(null, { status: 400 });
  }
  const target = activityTarget(await request.json().catch(() => null));
  if (!target) return new Response(null, { status: 400 });

  let uid: string;
  try {
    ({ uid } = await getAdminAuth().verifyIdToken(token));
  } catch {
    return new Response(null, { status: 401 });
  }
  try {
    await recordDropActivity(getAdminDb(), uid, target);
    // Do not reveal membership, document existence or whether the timestamp changed.
    return new Response(null, { status: 204 });
  } catch {
    return new Response(null, { status: 503 });
  }
}
