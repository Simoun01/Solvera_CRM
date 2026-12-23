export const UNAUTHORIZED_EVENT = 'solvera:unauthorized';

/** fetch for our own API; asks LoginGate to show the sign-in screen on a 401. */
export async function apiFetch(input: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(input, init);
  if (res.status === 401) window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
  return res;
}
