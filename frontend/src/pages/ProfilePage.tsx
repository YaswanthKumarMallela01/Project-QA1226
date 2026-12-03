import { useEffect, useState } from 'react';
import { CheckCircle2, Plus, Trash2, User as UserIcon } from 'lucide-react';
import { ApiError, api } from '../api';
import type { SocialLink } from '../types';

interface ProfilePageProps {
  onProfileUpdated: (name: string) => void;
}

export function ProfilePage({ onProfileUpdated }: ProfilePageProps) {
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [aboutMe, setAboutMe] = useState('');
  const [socialLinks, setSocialLinks] = useState<SocialLink[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .getProfile()
      .then((res) => {
        setEmail(res.email);
        setName(res.name);
        setAboutMe(res.about_me);
        setSocialLinks(res.social_links || []);
      })
      .finally(() => setLoading(false));
  }, []);

  const addLink = () => {
    setSocialLinks((prev) => [...prev, { label: '', url: 'https://' }]);
  };

  const updateLink = (idx: number, field: 'label' | 'url', val: string) => {
    setSocialLinks((prev) => prev.map((item, i) => (i === idx ? { ...item, [field]: val } : item)));
  };

  const removeLink = (idx: number) => {
    setSocialLinks((prev) => prev.filter((_, i) => i !== idx));
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const cleanedLinks = socialLinks.filter((l) => l.label.trim() && l.url.trim());
      const res = await api.updateProfile({
        name,
        about_me: aboutMe,
        social_links: cleanedLinks,
      });
      setName(res.name);
      setAboutMe(res.about_me);
      setSocialLinks(res.social_links);
      onProfileUpdated(res.name);
      setMessage('Profile saved.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to save profile.');
    } finally {
      setSaving(false);
    }
  };

  const initials = (name || email || '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() || '')
    .join('');

  if (loading) {
    return <p className="py-10 text-center text-sm font-medium">Loading profile...</p>;
  }

  return (
    <div className="mx-auto max-w-3xl">
      <form
        onSubmit={handleSave}
        className="surface-card rounded-3xl border border-[#A6E3E9] dark:border-[#1D4F56] p-6 sm:p-8 shadow-[0_14px_34px_-16px_rgba(15,61,64,0.18)] space-y-5"
      >
        <div className="flex items-center gap-4 pb-4 border-b border-[#A6E3E9]/60 dark:border-[#1D4F56]">
          <div className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-[#FF2E63] to-[#ff5480] text-white font-extrabold text-base shadow-sm shadow-[#FF2E63]/30">
            {initials || <UserIcon className="h-5 w-5" />}
          </div>
          <div>
            <h1 className="text-lg font-extrabold tracking-tight text-[#0F3D40] dark:text-[#E3FDFD]">Profile</h1>
            <p className="text-xs text-[#0F3D40]/75 dark:text-[#A6E3E9]/75">
              Your display name is also used automatically whenever you write first-person notes (&ldquo;I / my&rdquo;).
            </p>
          </div>
        </div>

        {message && (
          <div className="flex items-center gap-2 rounded-xl border border-[#FF2E63]/35 bg-[#FF2E63]/5 dark:bg-[#FF2E63]/15 px-4 py-2.5 text-sm font-bold text-[#0F3D40] dark:text-[#E3FDFD]">
            <CheckCircle2 className="h-4 w-4 text-[#FF2E63]" />
            <span>{message}</span>
          </div>
        )}
        {error && (
          <div role="alert" className="rounded-xl border border-[#FF2E63]/40 bg-white dark:bg-[#081F23] px-4 py-2.5 text-sm font-semibold text-[#FF2E63]">
            {error}
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label className="block text-xs font-bold mb-1" htmlFor="profile-name">
              Name
            </label>
            <input
              id="profile-name"
              type="text"
              maxLength={120}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Your name"
              className="h-10 w-full rounded-xl border border-[#A6E3E9] dark:border-[#1D4F56] bg-white dark:bg-[#081F23] px-3.5 text-sm text-[#0F3D40] dark:text-[#E3FDFD] placeholder:text-[#0F3D40]/45 dark:placeholder:text-[#A6E3E9]/45 focus:border-[#FF2E63] focus:outline-none focus:ring-4 focus:ring-[#FF2E63]/10"
            />
          </div>

          <div>
            <label className="block text-xs font-bold mb-1" htmlFor="profile-email">
              Email (read-only)
            </label>
            <input
              id="profile-email"
              type="email"
              readOnly
              value={email}
              className="h-10 w-full rounded-xl border border-[#A6E3E9] dark:border-[#1D4F56] bg-[#CBF1F5]/50 dark:bg-[#143D44]/60 px-3.5 text-sm text-[#0F3D40]/70 dark:text-[#A6E3E9]/70 cursor-not-allowed"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-bold mb-1" htmlFor="profile-about">
            About me
          </label>
          <textarea
            id="profile-about"
            rows={4}
            maxLength={2000}
            value={aboutMe}
            onChange={(e) => setAboutMe(e.target.value)}
            placeholder="A short note about what you're reading, learning, or thinking about..."
            className="w-full rounded-2xl border border-[#A6E3E9] dark:border-[#1D4F56] bg-white dark:bg-[#081F23] p-3.5 text-sm text-[#0F3D40] dark:text-[#E3FDFD] placeholder:text-[#0F3D40]/45 dark:placeholder:text-[#A6E3E9]/45 focus:border-[#FF2E63] focus:outline-none focus:ring-4 focus:ring-[#FF2E63]/10"
          />
        </div>

        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold">Social links</span>
            <button
              type="button"
              onClick={addLink}
              className="inline-flex h-8 items-center gap-1 rounded-xl border border-[#A6E3E9] dark:border-[#1D4F56] bg-white dark:bg-[#081F23] px-3 text-xs font-bold hover:border-[#FF2E63]/50 hover:text-[#FF2E63] transition"
            >
              <Plus className="h-3.5 w-3.5" />
              Add link
            </button>
          </div>
          {socialLinks.map((link, idx) => (
            <div key={idx} className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <input
                type="text"
                placeholder="Label (e.g. Website)"
                value={link.label}
                onChange={(e) => updateLink(idx, 'label', e.target.value)}
                className="h-9 sm:w-1/3 rounded-xl border border-[#A6E3E9] dark:border-[#1D4F56] bg-white dark:bg-[#081F23] px-3 text-sm text-[#0F3D40] dark:text-[#E3FDFD] focus:border-[#FF2E63] focus:outline-none"
              />
              <input
                type="url"
                placeholder="https://..."
                value={link.url}
                onChange={(e) => updateLink(idx, 'url', e.target.value)}
                className="h-9 flex-1 rounded-xl border border-[#A6E3E9] dark:border-[#1D4F56] bg-white dark:bg-[#081F23] px-3 text-sm text-[#0F3D40] dark:text-[#E3FDFD] focus:border-[#FF2E63] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => removeLink(idx)}
                className="inline-flex h-9 items-center justify-center gap-1 rounded-xl border border-[#A6E3E9] dark:border-[#1D4F56] bg-white dark:bg-[#081F23] px-3 text-xs font-bold hover:border-[#FF2E63]/50 hover:text-[#FF2E63] transition"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Remove
              </button>
            </div>
          ))}
        </div>

        <div className="flex justify-end pt-2 border-t border-[#A6E3E9]/60 dark:border-[#1D4F56]">
          <button
            type="submit"
            disabled={saving}
            className="h-10 rounded-xl bg-[#FF2E63] px-7 text-sm font-bold text-white shadow-[0_6px_16px_-4px_rgba(255,46,99,0.5)] hover:bg-[#e02454] transition disabled:opacity-60"
          >
            {saving ? 'Saving...' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
}
