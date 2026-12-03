import { useEffect, useState } from 'react';
import { Moon, Sparkles, Sun } from 'lucide-react';
import { ApiError, api } from '../api';
import { useTheme } from '../theme';
import type { UserInfo } from '../types';

type AuthMode = 'login' | 'signup' | 'verify-otp' | 'forgot' | 'reset';

interface AuthPageProps {
  onAuthenticated: (user: UserInfo) => void;
}

export function AuthPage({ onAuthenticated }: AuthPageProps) {
  const { isDark, toggleTheme } = useTheme();
  const [mode, setMode] = useState<AuthMode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [otp, setOtp] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [canResendFromLogin, setCanResendFromLogin] = useState(false);
  const [cooldownSec, setCooldownSec] = useState(0);
  const [submitting, setSubmitting] = useState(false);

  const detectedTz = (() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
      return 'UTC';
    }
  })();

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const t = window.setInterval(() => setCooldownSec((s) => Math.max(0, s - 1)), 1000);
    return () => window.clearInterval(t);
  }, [cooldownSec]);

  const switchMode = (next: AuthMode) => {
    setMode(next);
    setError(null);
    setInfo(null);
    setCanResendFromLogin(false);
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setCanResendFromLogin(false);
    setSubmitting(true);
    try {
      const res = await api.login({ email, password });
      onAuthenticated(res.user);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
        if (err.canResend) {
          setCanResendFromLogin(true);
        }
      } else {
        setError('Unable to sign in right now.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleSignup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    if (!email.includes('@')) {
      setError('Please enter a valid email address.');
      return;
    }
    if (password.length < 8) {
      setError('Password must be at least 8 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.signup({
        email,
        password,
        confirm_password: confirmPassword,
        timezone: detectedTz,
      });
      setInfo(res.message);
      setCooldownSec(60);
      setMode('verify-otp');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to sign up.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setSubmitting(true);
    try {
      const res = await api.verifyOtp({ email, otp: otp.trim() });
      onAuthenticated(res.user);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Verification failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResend = async () => {
    setError(null);
    setInfo(null);
    try {
      const res = await api.resendOtp(email);
      setInfo(res.message);
      setCooldownSec(60);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not resend code.');
    }
  };

  const handleForgot = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    setSubmitting(true);
    try {
      const res = await api.forgotPassword(email);
      setInfo(res.message);
      setMode('reset');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to process request.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setInfo(null);
    if (password.length < 8) {
      setError('New password must be at least 8 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setSubmitting(true);
    try {
      const res = await api.resetPassword({
        email,
        otp: otp.trim(),
        new_password: password,
        confirm_password: confirmPassword,
      });
      setPassword('');
      setConfirmPassword('');
      setOtp('');
      setMode('login');
      setInfo(res.message);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to reset password.');
    } finally {
      setSubmitting(false);
    }
  };

  const inputClass =
    'h-10 w-full rounded-xl border border-[#A6E3E9] bg-white px-4 text-sm text-[#0F3D40] focus:border-[#FF2E63] focus:outline-none focus:ring-4 focus:ring-[#FF2E63]/10 dark:border-[#1E535A] dark:bg-[#081F23] dark:text-[#E3FDFD] dark:placeholder:text-[#A6E3E9]/45';

  return (
    <div className="relative min-h-screen flex flex-col items-center justify-center px-4 py-10 text-[#0F3D40] dark:text-[#E3FDFD]">
      <button
        type="button"
        onClick={toggleTheme}
        aria-label="Toggle dark mode"
        title={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
        className="absolute right-5 top-5 inline-flex h-9 w-9 items-center justify-center rounded-xl border border-[#A6E3E9] bg-white/85 text-[#0F3D40] shadow-xs hover:border-[#FF2E63]/50 hover:text-[#FF2E63] dark:border-[#1E535A] dark:bg-[#0C262B] dark:text-[#E3FDFD] transition"
      >
        {isDark ? <Sun className="h-4 w-4 text-[#FF2E63]" /> : <Moon className="h-4 w-4" />}
      </button>

      <div className="surface-card w-full max-w-md overflow-hidden rounded-3xl border border-[#A6E3E9] dark:border-[#1D4F56] shadow-[0_20px_48px_-16px_rgba(15,61,64,0.22)]">
        <div className="h-1.5 w-full bg-gradient-to-r from-[#71C9CE] via-[#FF2E63] to-[#71C9CE]" />
        <div className="p-8">
          <div className="text-center mb-6">
            <div className="mx-auto mb-3 inline-flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-[#FF2E63] to-[#ff5480] text-white shadow-sm shadow-[#FF2E63]/30">
              <Sparkles className="h-5 w-5" />
            </div>
            <h1 className="text-2xl font-extrabold tracking-tight text-[#0F3D40] dark:text-[#E3FDFD]">
              Project -QA1226
            </h1>
            <p className="mt-1 text-sm text-[#0F3D40]/75 dark:text-[#A6E3E9]/75">
              A calm, local-first personal memory space.
            </p>
          </div>

          <div className="mb-6 flex rounded-2xl border border-[#A6E3E9] bg-[#CBF1F5]/75 dark:border-[#1E535A] dark:bg-[#081F23] p-1 text-sm font-bold">
            <button
              type="button"
              onClick={() => switchMode('login')}
              className={`flex-1 rounded-xl py-2 transition ${
                mode === 'login'
                  ? 'bg-white text-[#0F3D40] shadow-2xs ring-1 ring-[#FF2E63]/35 dark:bg-[#143D44] dark:text-[#E3FDFD] dark:ring-[#FF2E63]/55'
                  : 'text-[#0F3D40]/70 hover:text-[#0F3D40] dark:text-[#A6E3E9]/70 dark:hover:text-[#E3FDFD]'
              }`}
            >
              Sign in
            </button>
            <button
              type="button"
              onClick={() => switchMode('signup')}
              className={`flex-1 rounded-xl py-2 transition ${
                mode === 'signup' || mode === 'verify-otp'
                  ? 'bg-white text-[#0F3D40] shadow-2xs ring-1 ring-[#FF2E63]/35 dark:bg-[#143D44] dark:text-[#E3FDFD] dark:ring-[#FF2E63]/55'
                  : 'text-[#0F3D40]/70 hover:text-[#0F3D40] dark:text-[#A6E3E9]/70 dark:hover:text-[#E3FDFD]'
              }`}
            >
              Create account
            </button>
          </div>

          {info && (
            <div className="mb-4 rounded-xl border border-[#71C9CE] bg-[#E3FDFD] dark:border-[#1E535A] dark:bg-[#0D2B30] px-4 py-3 text-sm font-medium text-[#0F3D40] dark:text-[#E3FDFD]">
              {info}
            </div>
          )}
          {error && (
            <div
              role="alert"
              className="mb-4 rounded-xl border border-[#FF2E63]/40 bg-white dark:bg-[#1A1320] px-4 py-3 text-sm font-medium text-[#0F3D40] dark:text-[#FFE3EA]"
            >
              <p>{error}</p>
              {canResendFromLogin && (
                <button
                  type="button"
                  onClick={() => {
                    setMode('verify-otp');
                    void handleResend();
                  }}
                  className="mt-2 inline-block rounded-lg bg-[#FF2E63] px-3 py-1 text-xs font-bold text-white"
                >
                  Verify email & resend code
                </button>
              )}
            </div>
          )}

          {mode === 'login' && (
            <form onSubmit={handleLogin} className="space-y-4">
              <div>
                <label className="block text-xs font-bold mb-1" htmlFor="login-email">
                  Email
                </label>
                <input
                  id="login-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className={inputClass}
                  placeholder="you@example.com"
                />
              </div>
              <div>
                <label className="block text-xs font-bold mb-1" htmlFor="login-password">
                  Password
                </label>
                <input
                  id="login-password"
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className={inputClass}
                />
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="h-10 w-full rounded-xl bg-[#FF2E63] font-bold text-white shadow-[0_6px_16px_-4px_rgba(255,46,99,0.5)] hover:bg-[#e02454] transition disabled:opacity-60"
              >
                {submitting ? 'Signing in...' : 'Sign in'}
              </button>
              <div className="text-center">
                <button
                  type="button"
                  onClick={() => switchMode('forgot')}
                  className="text-xs font-semibold underline decoration-[#FF2E63]/60 text-[#0F3D40]/80 hover:text-[#FF2E63] dark:text-[#A6E3E9]/80"
                >
                  Forgot password?
                </button>
              </div>
            </form>
          )}

          {mode === 'signup' && (
            <form onSubmit={handleSignup} className="space-y-4">
              <div>
                <label className="block text-xs font-bold mb-1" htmlFor="signup-email">
                  Email
                </label>
                <input
                  id="signup-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className={inputClass}
                />
              </div>
              <div>
                <label className="block text-xs font-bold mb-1" htmlFor="signup-password">
                  Password (min 8 characters)
                </label>
                <input
                  id="signup-password"
                  type="password"
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className={inputClass}
                />
              </div>
              <div>
                <label className="block text-xs font-bold mb-1" htmlFor="signup-confirm">
                  Confirm password
                </label>
                <input
                  id="signup-confirm"
                  type="password"
                  required
                  minLength={8}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className={inputClass}
                />
              </div>
              <p className="text-xs text-[#0F3D40]/75 dark:text-[#A6E3E9]/75">
                Timezone detected for daily morning digests: <span className="font-bold">{detectedTz}</span>
              </p>
              <button
                type="submit"
                disabled={submitting}
                className="h-10 w-full rounded-xl bg-[#FF2E63] font-bold text-white shadow-[0_6px_16px_-4px_rgba(255,46,99,0.5)] hover:bg-[#e02454] transition disabled:opacity-60"
              >
                {submitting ? 'Creating account...' : 'Create account'}
              </button>
            </form>
          )}

          {mode === 'verify-otp' && (
            <form onSubmit={handleVerifyOtp} className="space-y-4">
              <p className="text-sm text-[#0F3D40]/85 dark:text-[#CBEFF2]">
                Enter the 6-digit verification code sent to <span className="font-bold">{email}</span>. Expires in 10 minutes (check spam if missing).
              </p>
              <div>
                <label className="block text-xs font-bold mb-1" htmlFor="otp-code">
                  6-digit code
                </label>
                <input
                  id="otp-code"
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  value={otp}
                  onChange={(e) => setOtp(e.target.value)}
                  className="h-11 w-full rounded-xl border border-[#A6E3E9] bg-white px-4 text-center text-xl font-bold tracking-widest text-[#0F3D40] focus:border-[#FF2E63] focus:outline-none focus:ring-4 focus:ring-[#FF2E63]/10 dark:border-[#1E535A] dark:bg-[#081F23] dark:text-[#E3FDFD]"
                  placeholder="000000"
                />
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="h-10 w-full rounded-xl bg-[#FF2E63] font-bold text-white shadow-[0_6px_16px_-4px_rgba(255,46,99,0.5)] hover:bg-[#e02454] transition disabled:opacity-60"
              >
                {submitting ? 'Verifying...' : 'Verify & continue'}
              </button>
              <div className="flex items-center justify-between text-xs">
                <button
                  type="button"
                  onClick={handleResend}
                  disabled={cooldownSec > 0}
                  className="font-semibold underline decoration-[#FF2E63]/60 disabled:opacity-50"
                >
                  {cooldownSec > 0 ? `Resend code in ${cooldownSec}s` : 'Resend code'}
                </button>
                <button type="button" onClick={() => switchMode('login')} className="font-semibold">
                  Back to sign in
                </button>
              </div>
            </form>
          )}

          {mode === 'forgot' && (
            <form onSubmit={handleForgot} className="space-y-4">
              <p className="text-sm text-[#0F3D40]/85 dark:text-[#CBEFF2]">
                Enter your email to receive a 6-digit password reset code.
              </p>
              <div>
                <label className="block text-xs font-bold mb-1" htmlFor="forgot-email">
                  Email
                </label>
                <input
                  id="forgot-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className={inputClass}
                />
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="h-10 w-full rounded-xl bg-[#FF2E63] font-bold text-white shadow-[0_6px_16px_-4px_rgba(255,46,99,0.5)] hover:bg-[#e02454] transition disabled:opacity-60"
              >
                {submitting ? 'Sending...' : 'Send reset code'}
              </button>
              <div className="text-center">
                <button type="button" onClick={() => switchMode('login')} className="text-xs font-semibold">
                  Back to sign in
                </button>
              </div>
            </form>
          )}

          {mode === 'reset' && (
            <form onSubmit={handleReset} className="space-y-4">
              <div>
                <label className="block text-xs font-bold mb-1" htmlFor="reset-otp">
                  6-digit reset code
                </label>
                <input
                  id="reset-otp"
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  value={otp}
                  onChange={(e) => setOtp(e.target.value)}
                  className="h-10 w-full rounded-xl border border-[#A6E3E9] bg-white px-4 text-center text-lg font-bold tracking-widest text-[#0F3D40] dark:border-[#1E535A] dark:bg-[#081F23] dark:text-[#E3FDFD]"
                />
              </div>
              <div>
                <label className="block text-xs font-bold mb-1" htmlFor="reset-password">
                  New password (min 8 characters)
                </label>
                <input
                  id="reset-password"
                  type="password"
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className={inputClass}
                />
              </div>
              <div>
                <label className="block text-xs font-bold mb-1" htmlFor="reset-confirm">
                  Confirm new password
                </label>
                <input
                  id="reset-confirm"
                  type="password"
                  required
                  minLength={8}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className={inputClass}
                />
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="h-10 w-full rounded-xl bg-[#FF2E63] font-bold text-white shadow-[0_6px_16px_-4px_rgba(255,46,99,0.5)] hover:bg-[#e02454] transition"
              >
                {submitting ? 'Updating...' : 'Reset password'}
              </button>
            </form>
          )}
        </div>
      </div>

      <p className="mt-6 max-w-md text-center text-xs text-[#0F3D40]/75 dark:text-[#A6E3E9]/75">
        100% private local-first vault · AI runs locally via Ollama (Gemma 4) with zero external cloud calls.
      </p>
    </div>
  );
}
