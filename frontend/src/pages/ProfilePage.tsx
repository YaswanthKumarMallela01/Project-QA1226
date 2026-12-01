import { useEffect, useState } from 'react';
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

  if (loading) {
    return <p className="py-10 text-center text-sm">Loading profile...</p>;
  }

  return (
    <div className="mx-auto max-w-2xl">
      <form
        onSubmit={handleSave}
        className="rounded-3xl border border-[#A6E3E9] bg-[#CBF1F5] p-6 sm:p-8 shadow-sm space-y-5"
      >
        <h1 className="text-xl font-bold">Profile</h1>

        {message && (
          <div className="rounded-xl border border-[#71C9CE] bg-[#E3FDFD] px-4 py-2.5 text-sm font-medium">
            {message}
          </div>
        )}
        {error && (
          <div role="alert" className="rounded-xl border border-[#0F3D40]/30 bg-[#E3FDFD] px-4 py-2.5 text-sm font-semibold">
            {error}
          </div>
        )}

        <div>
          <label className="block text-sm font-semibold mb-1" htmlFor="profile-email">
            Email (read-only)
          </label>
          <input
            id="profile-email"
            type="email"
            readOnly
            value={email}
            className="w-full rounded-xl border border-[#A6E3E9] bg-[#E3FDFD]/60 px-4 py-2.5 text-sm text-[#0F3D40]/75 cursor-not-allowed"
          />
        </div>

        <div>
          <label className="block text-sm font-semibold mb-1" htmlFor="profile-name">
            Name
          </label>
          <input
            id="profile-name"
            type="text"
            maxLength={120}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Your name"
            className="w-full rounded-xl border border-[#A6E3E9] bg-[#E3FDFD] px-4 py-2.5 text-sm text-[#0F3D40]"
          />
        </div>

        <div>
          <label className="block text-sm font-semibold mb-1" htmlFor="profile-about">
            About me
          </label>
          <textarea
            id="profile-about"
            rows={4}
            maxLength={2000}
            value={aboutMe}
            onChange={(e) => setAboutMe(e.target.value)}
            placeholder="A short note about what you're reading, learning, or thinking about..."
            className="w-full rounded-xl border border-[#A6E3E9] bg-[#E3FDFD] px-4 py-2.5 text-sm text-[#0F3D40]"
          />
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-sm font-semibold">Social links</span>
            <button
              type="button"
              onClick={addLink}
              className="rounded-lg border border-[#A6E3E9] bg-[#E3FDFD] px-3 py-1 text-xs font-bold hover:bg-[#A6E3E9]"
            >
              Add link
            </button>
          </div>
          {socialLinks.map((link, idx) => (
            <div key={idx} className="flex flex-col gap-2 sm:flex-row">
              <input
                type="text"
                placeholder="Label (e.g. Website)"
                value={link.label}
                onChange={(e) => updateLink(idx, 'label', e.target.value)}
                className="sm:w-1/3 rounded-xl border border-[#A6E3E9] bg-[#E3FDFD] px-3 py-2 text-sm"
              />
              <input
                type="url"
                placeholder="https://..."
                value={link.url}
                onChange={(e) => updateLink(idx, 'url', e.target.value)}
                className="flex-1 rounded-xl border border-[#A6E3E9] bg-[#E3FDFD] px-3 py-2 text-sm"
              />
              <button
                type="button"
                onClick={() => removeLink(idx)}
                className="rounded-xl border border-[#A6E3E9] bg-[#E3FDFD] px-3 py-2 text-xs font-semibold hover:bg-[#A6E3E9]"
              >
                Remove
              </button>
            </div>
          ))}
        </div>

        <div className="pt-2">
          <button
            type="submit"
            disabled={saving}
            className="rounded-xl bg-[#FF2E63] px-6 py-2.5 font-bold text-white shadow-[0_6px_16px_-4px_rgba(255,46,99,0.45)] hover:bg-[#e02454] transition disabled:opacity-60"
          >
            {saving ? 'Saving...' : 'Save'}
          </button>
        </div>
      </form>
    </div>
  );
}
