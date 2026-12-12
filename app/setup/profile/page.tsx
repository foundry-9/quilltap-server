'use client';

import { useState } from 'react';
import { ARCHETYPES, DEFAULT_ARCHETYPE_ID, createUserProfile } from '@/components/setup-wizard/user-profile';
import { FirstRunStep } from '@/components/setup-wizard/FirstRunStep';

export default function ProfileSetupPage() {
  const [name, setName] = useState('');
  const [selectedArchetype, setSelectedArchetype] = useState<string>(DEFAULT_ARCHETYPE_ID);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async () => {
    if (!name.trim()) {
      setError('Please enter a name.');
      return;
    }

    const archetype = ARCHETYPES.find((a) => a.id === selectedArchetype);
    if (!archetype) {
      setError('Please select an archetype.');
      return;
    }

    setError('');
    setLoading(true);

    try {
      await createUserProfile(name.trim(), archetype);

      // Continue to provider setup wizard. Full page load, not router.push:
      // the character records just created must be visible to a freshly
      // initialized session provider rather than a stale client cache.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- full page load wanted so a fresh session provider sees the characters just created, not a stale client cache
      window.location.href = '/setup/providers';
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="qt-auth-page flex items-center justify-center min-h-screen p-4">
      <div className="qt-card max-w-lg w-full p-6 space-y-6">
        <div>
          <FirstRunStep step={2} />
          <h1 className="qt-heading-2">Set Up Your Profile</h1>
          <p className="qt-text-muted mt-1">
            Tell us a bit about yourself so your characters know who they&apos;re talking to.
          </p>
        </div>

        <p className="qt-alert qt-alert-info text-sm">
          Train to catch?{' '}
          <a href="/setup/quick" className="underline font-medium">
            Take the Express Route
          </a>
          : a name, a key and a model on a single page, and the house sees to the rest.
        </p>

        {/* Name input */}
        <div>
          <label htmlFor="profile-name" className="qt-text-label block mb-1">
            What should we call you?
          </label>
          <input
            id="profile-name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Enter your name"
            className="qt-input w-full p-2"
            disabled={loading}
            onKeyDown={(e) => e.key === 'Enter' && handleSubmit()}
            autoFocus
          />
        </div>

        {/* Archetype selection */}
        <div>
          <p id="setup-role-heading" className="qt-text-label block mb-2">How would you describe your role?</p>
          <div className="space-y-2" role="group" aria-labelledby="setup-role-heading">
            {ARCHETYPES.map((archetype) => (
              <button
                key={archetype.id}
                type="button"
                onClick={() => setSelectedArchetype(archetype.id)}
                aria-pressed={selectedArchetype === archetype.id}
                disabled={loading}
                className={`w-full p-4 text-left rounded-lg transition-all ${
                  selectedArchetype === archetype.id
                    ? 'qt-option-selected'
                    : 'qt-option-unselected'
                }`}
              >
                <div className="font-medium">{archetype.label}</div>
                <p className="qt-text-muted qt-text-small mt-1">{archetype.description}</p>
              </button>
            ))}
          </div>
        </div>

        {error && <p role="alert" className="qt-alert qt-alert-error text-sm">{error}</p>}

        <button
          onClick={handleSubmit}
          disabled={loading || !name.trim()}
          className="qt-button qt-button-primary w-full py-2"
        >
          {loading ? 'Setting up...' : 'Continue'}
        </button>

        <p className="qt-text-xs qt-text-muted text-center">
          You can change your name, avatar, and details anytime from Aurora.
        </p>
      </div>
    </div>
  );
}
