'use client';

import { useCallback, useEffect, useState } from 'react';
import { Bookmark, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cloudSetItem } from '@/lib/cloud-sync';
import { CLOUD_SYNC_EVENT } from '@/lib/cloud-sync-keys';

/**
 * Named presets for a Backtest tab's settings. Stored under `storageKey`
 * (which is in CLOUD_SYNCED_KEYS), so they follow the Deriv login to every
 * device. Picking a preset applies it straight away; Save overwrites the
 * picked preset with the current settings; Save as new asks for a name.
 */

interface Preset<T> {
  name: string;
  savedAt: number;
  settings: T;
}
type PresetMap<T> = Record<string, Preset<T>>;

function read<T>(key: string): PresetMap<T> {
  try {
    const raw = window.localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? (parsed as PresetMap<T>) : {};
  } catch {
    return {};
  }
}

export function BacktestPresetBar<T extends object>({
  storageKey,
  current,
  onApply,
  disabled,
  disabledReason,
}: {
  storageKey: string;
  current: T;
  onApply: (settings: T) => void;
  disabled?: boolean;
  disabledReason?: string;
}) {
  const [presets, setPresets] = useState<PresetMap<T>>({});
  const [selected, setSelected] = useState('');
  const [naming, setNaming] = useState(false);
  const [newName, setNewName] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [note, setNote] = useState('');

  const load = useCallback(() => setPresets(read<T>(storageKey)), [storageKey]);
  useEffect(() => {
    load();
    window.addEventListener(CLOUD_SYNC_EVENT, load);
    return () => window.removeEventListener(CLOUD_SYNC_EVENT, load);
  }, [load]);
  useEffect(() => {
    if (selected && !presets[selected]) setSelected('');
  }, [presets, selected]);

  const write = (next: PresetMap<T>) => {
    try {
      cloudSetItem(storageKey, JSON.stringify(next));
      setPresets(next);
      return true;
    } catch {
      setNote("Couldn't save. This browser's storage may be full.");
      return false;
    }
  };
  const flash = (msg: string) => {
    setNote(msg);
    setTimeout(() => setNote((n) => (n === msg ? '' : n)), 3000);
  };

  const apply = (name: string) => {
    const p = presets[name];
    if (!p) return;
    onApply(p.settings);
    flash(`Loaded "${name}"`);
  };
  const pick = (name: string) => {
    setSelected(name);
    setConfirmDelete(false);
    apply(name);
  };
  const save = () => {
    if (!selected) return startNaming();
    if (write({ ...presets, [selected]: { name: selected, savedAt: Date.now(), settings: current } })) flash(`Saved "${selected}"`);
  };
  const startNaming = () => {
    setNaming(true);
    setNewName('');
    setNote('');
  };
  const saveNew = () => {
    const name = newName.trim().slice(0, 40);
    if (!name) return setNote('Enter a name first.');
    if (write({ ...presets, [name]: { name, savedAt: Date.now(), settings: current } })) {
      setSelected(name);
      setNaming(false);
      flash(presets[name] ? `Replaced "${name}"` : `Saved "${name}"`);
    }
  };
  const remove = () => {
    if (!selected) return;
    if (!confirmDelete) return setConfirmDelete(true);
    const next = { ...presets };
    delete next[selected];
    if (write(next)) {
      flash(`Deleted "${selected}"`);
      setSelected('');
      setConfirmDelete(false);
    }
  };

  const names = Object.keys(presets).sort((a, b) => a.localeCompare(b));

  return (
    <div className="flex flex-col gap-2 rounded-xl border bg-card/40 p-3 backdrop-blur-md">
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
          <Bookmark className="h-4 w-4" /> Preset
        </span>
        <Select value={selected} onValueChange={pick} disabled={disabled || names.length === 0}>
          <SelectTrigger className="h-9 w-[200px]">
            <SelectValue placeholder={names.length ? 'Pick a preset' : 'No presets yet'} />
          </SelectTrigger>
          <SelectContent>
            {names.map((n) => (
              <SelectItem key={n} value={n}>
                {n}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button variant="outline" size="sm" onClick={() => apply(selected)} disabled={disabled || !selected}>
          Load
        </Button>
        <Button variant="outline" size="sm" onClick={save} disabled={disabled}>
          Save
        </Button>
        <Button variant="outline" size="sm" onClick={startNaming} disabled={disabled}>
          Save as new
        </Button>
        <Button
          variant={confirmDelete ? 'destructive' : 'ghost'}
          size="sm"
          onClick={remove}
          disabled={disabled || !selected}
          aria-label="Delete preset"
        >
          <Trash2 className="h-4 w-4" />
          {confirmDelete && <span className="ml-1">Delete &quot;{selected}&quot;?</span>}
        </Button>
        <span className="ml-auto text-xs text-muted-foreground">Saves this tab&apos;s settings · synced to your account</span>
      </div>
      {naming && (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            autoFocus
            value={newName}
            maxLength={40}
            placeholder="Vol 75-100, 7-9 streak"
            onChange={(e) => {
              setNewName(e.target.value);
              setNote('');
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') saveNew();
              if (e.key === 'Escape') setNaming(false);
            }}
            className="h-9 w-[240px]"
          />
          <Button size="sm" onClick={saveNew}>
            Save preset
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setNaming(false)}>
            Cancel
          </Button>
          {presets[newName.trim()] && <span className="text-xs text-amber-400">A preset with this name will be replaced.</span>}
        </div>
      )}
      {(note || (disabled && disabledReason)) && (
        <div className="text-xs text-muted-foreground">{disabled && disabledReason ? disabledReason : note}</div>
      )}
    </div>
  );
}
