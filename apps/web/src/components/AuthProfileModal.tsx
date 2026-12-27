"use client";

import { useEffect, useState } from "react";
import { X, KeyRound, UserCheck, LogOut, Sparkles } from "lucide-react";
import {
  ALLERGEN_OPTIONS,
  CITIES,
  DIET_OPTIONS,
  type DietLevel,
  type UserProfile,
} from "../lib/types";

interface AuthProfileModalProps {
  open: boolean;
  onClose: () => void;
  token: string;
  apiUrl: string;
  profile: UserProfile;
  onSaveAuth: (token: string, apiUrl: string) => void;
  onSaveProfile: (profile: UserProfile) => Promise<void>;
  onGenerateEvalToken: (params: {
    diet: DietLevel;
    allergens: string[];
    city: string;
    budget: number;
  }) => Promise<void>;
  onSignOut: () => Promise<void>;
}

export function AuthProfileModal({
  open,
  onClose,
  token,
  apiUrl,
  profile,
  onSaveAuth,
  onSaveProfile,
  onGenerateEvalToken,
  onSignOut,
}: AuthProfileModalProps) {
  const [localToken, setLocalToken] = useState(token);
  const [localApiUrl, setLocalApiUrl] = useState(apiUrl);
  const [draft, setDraft] = useState<UserProfile>(profile);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setLocalToken(token);
      setLocalApiUrl(apiUrl);
      setDraft(profile);
      setStatusMsg(null);
    }
  }, [open, token, apiUrl, profile]);

  if (!open) return null;

  const toggleAllergen = (allergen: string) => {
    setDraft((prev) => ({
      ...prev,
      allergens: prev.allergens.includes(allergen)
        ? prev.allergens.filter((a) => a !== allergen)
        : [...prev.allergens, allergen],
    }));
  };

  const handleSave = async () => {
    setBusy(true);
    setStatusMsg(null);
    try {
      onSaveAuth(localToken.trim(), localApiUrl.trim());
      await onSaveProfile(draft);
      setStatusMsg("Profile & connection saved.");
    } catch (err) {
      setStatusMsg(
        err instanceof Error ? err.message : "Failed to save profile."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleEvalToken = async () => {
    setBusy(true);
    setStatusMsg(null);
    try {
      onSaveAuth(localToken.trim(), localApiUrl.trim());
      await onGenerateEvalToken({
        diet: draft.diet,
        allergens: draft.allergens,
        city: draft.city,
        budget: draft.budget,
      });
      setStatusMsg("Generated isolated eval user & Bearer token.");
    } catch (err) {
      setStatusMsg(
        err instanceof Error
          ? err.message
          : "Could not reach /api/eval/token."
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
      <div className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <div className="flex items-center gap-2">
            <UserCheck className="h-5 w-5 text-brand-600" />
            <h2 className="text-base font-semibold text-slate-900">
              Auth & Guardrail Profile
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-5 p-5 text-xs">
          {/* API & Token */}
          <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 font-semibold text-slate-800">
                <KeyRound className="h-3.5 w-3.5 text-brand-600" />
                Backend & Bearer Token
              </span>
              <button
                type="button"
                onClick={handleEvalToken}
                disabled={busy}
                className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                <Sparkles className="h-3 w-3" />
                Create Eval Token
              </button>
            </div>

            <div>
              <label className="block font-medium text-slate-600 mb-1">
                API Base URL
              </label>
              <input
                type="url"
                value={localApiUrl}
                onChange={(e) => setLocalApiUrl(e.target.value)}
                placeholder="http://localhost:3001"
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs focus:border-brand-500 focus:outline-none"
              />
            </div>

            <div>
              <label className="block font-medium text-slate-600 mb-1">
                Bearer Token
              </label>
              <input
                type="password"
                value={localToken}
                onChange={(e) => setLocalToken(e.target.value)}
                placeholder="tg_eval_..."
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 font-mono text-xs focus:border-brand-500 focus:outline-none"
              />
            </div>
          </div>

          {/* Profile Fields */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Name
              </label>
              <input
                type="text"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs focus:border-brand-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">
                City
              </label>
              <select
                value={draft.city}
                onChange={(e) => setDraft({ ...draft, city: e.target.value })}
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs focus:border-brand-500 focus:outline-none"
              >
                {CITIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Delivery Address
              </label>
              <input
                type="text"
                value={draft.address}
                onChange={(e) =>
                  setDraft({ ...draft, address: e.target.value })
                }
                placeholder="Koregaon Park, Lane 5"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs focus:border-brand-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Default Budget (₹)
              </label>
              <input
                type="number"
                min={100}
                step={50}
                value={draft.budget}
                onChange={(e) =>
                  setDraft({ ...draft, budget: Number(e.target.value) || 500 })
                }
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs focus:border-brand-500 focus:outline-none"
              />
            </div>
          </div>

          {/* Diet */}
          <div>
            <label className="block font-medium text-slate-700 mb-1.5">
              Diet Preference (Strict Hierarchy)
            </label>
            <div className="grid grid-cols-2 gap-2">
              {DIET_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setDraft({ ...draft, diet: opt.value })}
                  className={`rounded-lg border p-2.5 text-left transition-colors ${
                    draft.diet === opt.value
                      ? "border-brand-500 bg-brand-50 text-brand-900"
                      : "border-slate-200 hover:bg-slate-50"
                  }`}
                >
                  <div className="font-semibold">{opt.label}</div>
                  <div className="text-[11px] text-slate-500">
                    {opt.description}
                  </div>
                </button>
              ))}
            </div>
          </div>

          {/* Allergens */}
          <div>
            <label className="block font-medium text-slate-700 mb-1.5">
              Allergens (Never Added to Cart)
            </label>
            <div className="flex flex-wrap gap-1.5">
              {ALLERGEN_OPTIONS.map((allergen) => {
                const active = draft.allergens.includes(allergen);
                return (
                  <button
                    key={allergen}
                    type="button"
                    onClick={() => toggleAllergen(allergen)}
                    className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      active
                        ? "border-rose-300 bg-rose-50 text-rose-700"
                        : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                    }`}
                  >
                    {allergen}
                  </button>
                );
              })}
            </div>
          </div>

          {statusMsg && (
            <div className="rounded-lg bg-slate-100 px-3 py-2 text-slate-700">
              {statusMsg}
            </div>
          )}

          <div className="flex items-center justify-between pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onSignOut}
              disabled={busy || !token}
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-40"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign Out
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Close
              </button>
              <button
                type="button"
                onClick={handleSave}
                disabled={busy}
                className="rounded-lg bg-brand-600 px-4 py-2 text-xs font-semibold text-white hover:bg-brand-700 disabled:opacity-50"
              >
                {busy ? "Saving..." : "Save Profile"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
