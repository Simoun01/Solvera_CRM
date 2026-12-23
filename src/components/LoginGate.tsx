import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { UNAUTHORIZED_EVENT } from '../utils/api';
import { SolveraEmblem } from './SolveraLogo';

type GateState = 'loading' | 'signed-in' | 'signed-out' | 'not-configured' | 'unreachable';

export function LoginGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<GateState>('loading');
  // Once opened, the app stays mounted so an expired session cannot lose a recording
  const [hasOpened, setHasOpened] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const checkSession = useCallback(async () => {
    setState('loading');
    try {
      const res = await fetch('/api/auth/session');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { authenticated: boolean; configured: boolean };
      if (data.authenticated) setHasOpened(true);
      setState(
        data.authenticated ? 'signed-in' : data.configured ? 'signed-out' : 'not-configured',
      );
    } catch {
      setState('unreachable');
    }
  }, []);

  useEffect(() => {
    void checkSession();
    const onUnauthorized = () => setState('signed-out');
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, [checkSession]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError('');
    try {
      const res = await fetch('/api/auth/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      if (res.ok) {
        setPassword('');
        setHasOpened(true);
        setState('signed-in');
      } else {
        setError(
          res.status === 401 ? 'Incorrect password.' : 'Could not sign in. Please try again.',
        );
      }
    } catch {
      setError('Could not reach the server. Check your connection and try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const locked = state !== 'signed-in';

  return (
    <>
      {hasOpened ? <div inert={locked}>{children}</div> : null}
      {locked ? (
        <div className="fixed inset-0 z-[2000] flex items-center justify-center bg-[#FBF8F1] text-[#26363D] p-4">
          {state === 'loading' ? (
            <p role="status" className="text-sm text-[#5F6F76]">
              Loading...
            </p>
          ) : (
            <div className="w-full max-w-sm bg-[#FFFFFF] border border-[#E8DED0] rounded-xl p-6 space-y-5">
              <div className="flex items-center gap-2.5">
                <SolveraEmblem />
                <span className="font-display text-xl font-semibold text-[#0C2E3E]">Solvera</span>
              </div>
              {state === 'signed-out' ? (
                <form onSubmit={handleSubmit} className="space-y-4">
                  <h1 className="text-xl font-semibold text-[#0C2E3E]">Sign in</h1>
                  <div>
                    <label
                      htmlFor="app-password"
                      className="block text-xs font-medium text-[#0C2E3E] mb-1"
                    >
                      Team password
                    </label>
                    <input
                      id="app-password"
                      type="password"
                      autoComplete="current-password"
                      autoFocus
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full px-3 py-2 text-sm bg-[#FBF8F1] border border-[#E8DED0] rounded-lg focus:outline-none focus:border-[#0C2E3E]"
                    />
                  </div>
                  {error ? (
                    <p role="alert" className="text-sm text-[#8C3B32]">
                      {error}
                    </p>
                  ) : null}
                  <button
                    type="submit"
                    disabled={submitting}
                    className="solvera-primary-btn w-full px-4 py-2 text-sm rounded-lg"
                  >
                    {submitting ? 'Signing in...' : 'Sign in'}
                  </button>
                </form>
              ) : (
                <div role="alert" className="space-y-4">
                  <p className="text-sm">
                    {state === 'not-configured'
                      ? 'This site has no password yet. Add APP_PASSWORD to the environment variables, then redeploy.'
                      : 'Could not reach the server.'}
                  </p>
                  <button
                    type="button"
                    onClick={() => void checkSession()}
                    className="solvera-secondary-btn px-4 py-2 text-sm rounded-lg"
                  >
                    Try again
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      ) : null}
    </>
  );
}
