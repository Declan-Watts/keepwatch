import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { ApiError, apiClient, basePath, isLoginPath } from '../api/client';
import { Hoot } from '../components/Hoot';
import { Icon } from '../components/Icon';

export function LoginSurface({ children }: { children: ReactNode }) {
  // This surface sits outside the authenticated provider.
  useEffect(() => {
    try {
      document.documentElement.classList.toggle('dark', localStorage.getItem('keepwatch.dark') === 'true');
      document.documentElement.classList.toggle('rm', localStorage.getItem('keepwatch.reduced') === 'true');
    } catch {
      /* Appearance preferences are optional. */
    }
  }, []);
  return (
    <main className="gl orchard login-screen" data-kw-scope>
      {children}
    </main>
  );
}

function returnUrl() {
  const next = new URLSearchParams(window.location.search).get('next');
  const url = next?.startsWith('/') ? URL.parse(next, window.location.origin) : null;
  if (url && url.origin === window.location.origin && !isLoginPath(url.pathname)) return url.href;
  return basePath;
}

export function LoginPage() {
  const [password, setPassword] = useState('');
  const [state, setState] = useState<'ready' | 'waiting' | 'success' | 'incorrect'>('ready');
  const [error, setError] = useState('');
  const disabled = state === 'waiting' || state === 'success';

  useEffect(() => {
    if (state !== 'success') return;
    const delay =
      document.documentElement.classList.contains('rm') || window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 200
        : 1000;
    const timer = window.setTimeout(() => window.location.replace(returnUrl()), delay);
    return () => window.clearTimeout(timer);
  }, [state]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || !password) return;
    setState('waiting');
    setError('');
    try {
      await apiClient.login(password);
      setPassword('');
      setState('success');
    } catch (error) {
      const status = error instanceof ApiError ? error.status : undefined;
      setState(status === 401 ? 'incorrect' : 'ready');
      setError(
        status === 401
          ? 'Incorrect password.'
          : status === 429
            ? 'Too many attempts. Try again in a minute.'
            : 'Could not sign in. Try again.',
      );
    }
  }

  return (
    <LoginSurface>
      <form className="tile login-card" aria-label="Owner sign in" onSubmit={submit}>
        <Hoot
          size={84}
          mood={state === 'success' ? 'proud' : state === 'incorrect' ? 'concerned' : 'sleepy'}
          celebrate={state === 'success'}
        />
        <h1>Keepwatch</h1>
        <small>Home lab monitoring with daily security scans</small>
        <input
          id="owner-password"
          placeholder="Owner password"
          aria-label="Owner password"
          type="password"
          name="password"
          autoComplete="current-password"
          maxLength={1024}
          required
          disabled={disabled}
          aria-invalid={state === 'incorrect' || undefined}
          aria-describedby={error ? 'login-error' : undefined}
          value={password}
          onChange={(event) => {
            setPassword(event.target.value);
            if (state === 'incorrect') setState('ready');
            if (error) setError('');
          }}
        />
        {error && (
          <p id="login-error" className="login-error" role="alert">
            {error}
          </p>
        )}
        <button className="btn primary" type="submit" disabled={disabled}>
          <Icon name={state === 'success' ? 'check' : 'lock'} size={16} />
          {state === 'waiting' ? 'Signing in…' : state === 'success' ? 'Signed in' : 'Sign in'}
        </button>
      </form>
    </LoginSurface>
  );
}
