import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, KeyRound, Loader2, Lock, Store } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import PasswordInput from '../components/PasswordInput';

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await login(email, password);
      navigate('/dashboard');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthShell
      badge="OWNER STUDIO ACCESS"
      title="Welcome back to the counter."
      subtitle="Sign in to inspect incoming customer print queues, generate QR posters, and manage ephemeral privacy controls."
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div className="p-3 bg-[#F04438] text-white ink-border text-sm font-medium">{error}</div>
        )}
        <div>
          <label className="block text-xs font-mono-code font-bold uppercase mb-1.5">
            Owner Email
          </label>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="owner@printshop.com"
            className="w-full px-3.5 py-2.5 bg-white ink-border focus:outline-none focus:ring-2 focus:ring-[#FF5A1F]"
          />
        </div>
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label className="block text-xs font-mono-code font-bold uppercase">Password</label>
            <Link to="/forgot-password" className="text-xs font-bold text-[#2457FF] hover:underline">
              Forgot password?
            </Link>
          </div>
          <PasswordInput
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
            className="px-3.5 py-2.5 bg-white ink-border focus:outline-none focus:ring-2 focus:ring-[#FF5A1F]"
          />
        </div>
        <button
          type="submit"
          disabled={submitting}
          className="w-full ink-btn bg-[#FF5A1F] text-[#FFF5E6] py-3 font-display font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
        >
          {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Lock className="w-4 h-4" />}
          {submitting ? 'Signing in...' : 'Open Owner Dashboard'}
        </button>
      </form>
      <p className="mt-6 text-sm text-center">
        New printing shop?{' '}
        <Link to="/register" className="font-bold text-[#2457FF] underline">
          Create your shop & QR code
        </Link>
      </p>
    </AuthShell>
  );
}

export function RegisterPage() {
  const { register } = useAuth();
  const navigate = useNavigate();
  const [form, setForm] = useState({
    shopName: '',
    ownerName: '',
    email: '',
    phone: '',
    password: '',
    address: '',
  });
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const passwordsMismatch = confirmPassword.length > 0 && form.password !== confirmPassword;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (form.password !== confirmPassword) {
      setError('Passwords do not match. Please enter the same password twice.');
      return;
    }
    setSubmitting(true);
    try {
      await register(form);
      navigate('/dashboard');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Registration failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AuthShell
      badge="NEW SHOP ONBOARDING"
      title="Generate your shop QR in 30 seconds."
      subtitle="Every shop receives an isolated tenant workspace, unique customer upload link, printable QR poster, and encrypted ephemeral file vault."
    >
      <form onSubmit={handleSubmit} className="space-y-3.5">
        {error && (
          <div className="p-3 bg-[#F04438] text-white ink-border text-sm font-medium">{error}</div>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label className="block text-xs font-mono-code font-bold uppercase mb-1">
              Shop Name *
            </label>
            <input
              type="text"
              required
              value={form.shopName}
              onChange={(e) => setForm({ ...form, shopName: e.target.value })}
              placeholder="Apex Print Studio"
              className="w-full px-3 py-2 bg-white ink-border focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-mono-code font-bold uppercase mb-1">
              Owner Name *
            </label>
            <input
              type="text"
              required
              value={form.ownerName}
              onChange={(e) => setForm({ ...form, ownerName: e.target.value })}
              placeholder="Riya Sharma"
              className="w-full px-3 py-2 bg-white ink-border focus:outline-none"
            />
          </div>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label className="block text-xs font-mono-code font-bold uppercase mb-1">
              Email *
            </label>
            <input
              type="email"
              required
              value={form.email}
              onChange={(e) => setForm({ ...form, email: e.target.value })}
              placeholder="riya@apexprint.in"
              className="w-full px-3 py-2 bg-white ink-border focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-mono-code font-bold uppercase mb-1">
              Phone *
            </label>
            <input
              type="tel"
              required
              value={form.phone}
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
              placeholder="+91 98765 43210"
              className="w-full px-3 py-2 bg-white ink-border focus:outline-none"
            />
          </div>
        </div>
        <div>
          <label className="block text-xs font-mono-code font-bold uppercase mb-1">
            Shop Address (Optional)
          </label>
          <input
            type="text"
            value={form.address}
            onChange={(e) => setForm({ ...form, address: e.target.value })}
            placeholder="Shop 12, Market Road"
            className="w-full px-3 py-2 bg-white ink-border focus:outline-none"
          />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div>
            <label className="block text-xs font-mono-code font-bold uppercase mb-1">
              Password (min 8 chars) *
            </label>
            <PasswordInput
              required
              minLength={8}
              value={form.password}
              onChange={(e) => setForm({ ...form, password: e.target.value })}
              placeholder="Strong passphrase"
              className="px-3 py-2 bg-white ink-border focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-mono-code font-bold uppercase mb-1">
              Confirm Password *
            </label>
            <PasswordInput
              required
              minLength={8}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Re-enter password"
              className={`px-3 py-2 bg-white ink-border focus:outline-none ${
                passwordsMismatch ? 'border-[#F04438]' : ''
              }`}
            />
            {passwordsMismatch && (
              <p className="text-[11px] font-bold text-[#F04438] mt-1">Passwords do not match</p>
            )}
          </div>
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="w-full ink-btn bg-[#2457FF] text-[#FFF5E6] py-3 font-display font-bold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
        >
          {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Store className="w-4 h-4" />}
          {submitting ? 'Creating Shop & QR...' : 'Register Shop & Generate QR'}
        </button>
      </form>
      <p className="mt-5 text-sm text-center">
        Already registered?{' '}
        <Link to="/login" className="font-bold text-[#FF5A1F] underline">
          Sign in here
        </Link>
      </p>
    </AuthShell>
  );
}

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [token, setToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [stage, setStage] = useState<'request' | 'reset' | 'done'>('request');
  const [msg, setMsg] = useState('');
  const [devToken, setDevToken] = useState('');
  const [error, setError] = useState('');

  const handleRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const res = await apiFetch<{ message: string; devResetToken?: string }>(
        '/api/auth/forgot-password',
        { method: 'POST', body: JSON.stringify({ email }) }
      );
      setMsg(res.message);
      if (res.devResetToken) {
        setDevToken(res.devResetToken);
        setToken(res.devResetToken);
      }
      setStage('reset');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed');
    }
  };

  const handleReset = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    try {
      const res = await apiFetch<{ message: string }>('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({ token, newPassword }),
      });
      setMsg(res.message);
      setStage('done');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Reset failed');
    }
  };

  return (
    <AuthShell
      badge="PASSWORD RECOVERY"
      title="Reset your owner credentials."
      subtitle="Enter your registered shop email to generate a time-limited reset token."
    >
      {error && (
        <div className="p-3 bg-[#F04438] text-white ink-border text-sm font-medium mb-4">{error}</div>
      )}
      {msg && (
        <div className="p-3 bg-[#A9E5C4] text-[#171717] ink-border text-sm font-medium mb-4">
          {msg}
          {devToken && (
            <p className="mt-1 font-mono-code text-xs break-all">
              Dev preview token: {devToken}
            </p>
          )}
        </div>
      )}

      {stage === 'request' && (
        <form onSubmit={handleRequest} className="space-y-4">
          <div>
            <label className="block text-xs font-mono-code font-bold uppercase mb-1">
              Registered Email
            </label>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="w-full px-3 py-2.5 bg-white ink-border"
            />
          </div>
          <button
            type="submit"
            className="w-full ink-btn bg-[#171717] text-[#FFF5E6] py-3 font-display font-bold flex items-center justify-center gap-2 cursor-pointer"
          >
            <KeyRound className="w-4 h-4" /> Send Reset Token
          </button>
        </form>
      )}

      {stage === 'reset' && (
        <form onSubmit={handleReset} className="space-y-4">
          <div>
            <label className="block text-xs font-mono-code font-bold uppercase mb-1">
              Reset Token
            </label>
            <input
              type="text"
              required
              value={token}
              onChange={(e) => setToken(e.target.value)}
              className="w-full px-3 py-2.5 bg-white ink-border font-mono-code text-xs"
            />
          </div>
          <div>
            <label className="block text-xs font-mono-code font-bold uppercase mb-1">
              New Password (min 8 chars)
            </label>
            <PasswordInput
              required
              minLength={8}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="px-3 py-2.5 bg-white ink-border"
            />
          </div>
          <button
            type="submit"
            className="w-full ink-btn bg-[#FF5A1F] text-[#FFF5E6] py-3 font-display font-bold cursor-pointer"
          >
            Update Password
          </button>
        </form>
      )}

      {stage === 'done' && (
        <Link
          to="/login"
          className="w-full ink-btn bg-[#2457FF] text-[#FFF5E6] py-3 font-display font-bold flex items-center justify-center"
        >
          Return to Login
        </Link>
      )}
    </AuthShell>
  );
}

function AuthShell({
  badge,
  title,
  subtitle,
  children,
}: {
  badge: string;
  title: string;
  subtitle: string;
  children: React.ReactNode;
}) {
  return (
    <div className="min-h-screen bg-[#FFF5E6] grid grid-cols-1 lg:grid-cols-12">
      <div className="lg:col-span-5 bg-[#171717] text-[#FFF5E6] p-8 sm:p-12 flex flex-col justify-between border-b-2 lg:border-b-0 lg:border-r-2 border-[#171717]">
        <div>
          <Link to="/" className="inline-flex items-center gap-2 text-xs font-mono-code text-[#FFD84D] hover:underline mb-10">
            <ArrowLeft className="w-4 h-4" /> BACK TO PRINTQ HOME
          </Link>
          <div className="inline-block px-3 py-1 bg-[#FF5A1F] text-[#FFF5E6] font-mono-code text-xs font-bold mb-5">
            {badge}
          </div>
          <h1 className="font-display font-bold text-3xl sm:text-5xl leading-tight mb-4">
            {title}
          </h1>
          <p className="text-[#FFF5E6]/75 text-base leading-relaxed">{subtitle}</p>
        </div>

        <div className="mt-10 pt-6 border-t border-[#FFF5E6]/20 text-xs font-mono-code text-[#A9E5C4]">
          SCAN. UPLOAD. PRINT. GONE. // ISOLATED TENANT WORKSPACE
        </div>
      </div>

      <div className="lg:col-span-7 flex items-center justify-center p-6 sm:p-12">
        <div className="w-full max-w-lg bg-[#FFF5E6] ink-border ink-shadow-lg p-6 sm:p-10">
          {children}
        </div>
      </div>
    </div>
  );
}
