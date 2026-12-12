'use client';

import { useCallback, useEffect, useState } from 'react';
import { Bookmark, Check, ChevronDown, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { cloudSetItem } from '@/lib/cloud-sync';
import { CLOUD_SYNC_EVENT } from '@/lib/cloud-sync-keys';

/**
 * Named presets for a Backtest tab's settings. Stored under `storageKey`
 * (which is in CLOUD_SYNCED_KEYS), so they follow the Deriv login to every
 * device.
 *
 * - Picking a preset from the list always loads it, even the one already
 *   picked (a plain Select ignores re-picking the current item, which left
 *   edited values on screen).
 * - "Loaded: <name>" shows which preset was last loaded or saved on this tab.
 *   It's remembered in this browser (not synced) under `${storageKey}:loaded`.
 * - Every write re-reads the stored list first and changes only the one
 *   preset, so an older copy of the page can't undo another save.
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
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as PresetMap<T>) : {};
  } catch {
    return {};
  }
}

function readLoaded(key: string): string {
  try {
    return window.localStorage.getItem(`${key}:loaded`) ?? '';
  } catch {
    return '';
  }
}

function writeLoaded(key: string, name: string) {
  try {
    if (name) window.localStorage.setItem(`${key}:loaded`, name);
    else window.localStorage.removeItem(`${key}:loaded`);
  } catch {
    // Not important enough to report.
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
  const [loaded, setLoadedState] = useState('');
  const [listOpen, setListOpen] = useState(false);
  const [naming, setNaming] = useState(false);
  const [newName, setNewName] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [note, setNote] = useState('');

  const setLoaded = useCallback(
    (name: string) => {
      setLoadedState(name);
      writeLoaded(storageKey, name);
    },
    [storageKey]
  );

  const reload = useCallback(() => setPresets(read<T>(storageKey)), [storageKey]);
  useEffect(() => {
    reload();
    setLoadedState(readLoaded(storageKey));
    window.addEventListener(CLOUD_SYNC_EVENT, reload);
    return () => window.removeEventListener(CLOUD_SYNC_EVENT, reload);
  }, [reload, storageKey]);
  // A preset deleted on another device: stop showing it as loaded.
  useEffect(() => {
    if (loaded && Object.keys(presets).length > 0 && !presets[loaded]) setLoaded('');
  }, [presets, loaded, setLoaded]);

  const flash = (msg: string) => {
    setNote(msg);
    setTimeout(() => setNote((n) => (n === msg ? '' : n)), 3000);
  };

  /** Change one preset (or delete it with null) on top of the latest stored list. */
  const writeOne = (name: string, preset: Preset<T> | null): boolean => {
    const next = read<T>(storageKey);
    if (preset) next[name] = preset;
    else delete next[name];
    try {
      cloudSetItem(storageKey, JSON.stringify(next));
      setPresets(next);
      return true;
    } catch {
      setNote("Couldn't save. This browser's storage may be full.");
      return false;
    }
  };

  const load = (name: string) => {
    const p = read<T>(storageKey)[name] ?? presets[name];
    if (!p) return;
    onApply(p.settings);
    setLoaded(name);
    setConfirmDelete(false);
    setListOpen(false);
    flash(`Loaded "${name}"`);
  };

  const save = () => {
    if (!loaded) return startNaming();
    if (writeOne(loaded, { name: loaded, savedAt: Date.now(), settings: current })) flash(`Saved "${loaded}"`);
  };

  const startNaming = () => {
    setNaming(true);
    setNewName('');
    setNote('');
  };

  const saveNew = () => {
    const name = newName.trim().slice(0, 40);
    if (!name) return setNote('Enter a name first.');
    const existed = !!read<T>(storageKey)[name];
    if (writeOne(name, { name, savedAt: Date.now(), settings: current })) {
      setLoaded(name);
      setNaming(false);
      flash(existed ? `Replaced "${name}"` : `Saved "${name}"`);
    }
  };

  const remove = () => {
    if (!loaded) return;
    if (!confirmDelete) return setConfirmDelete(true);
    const name = loaded;
    if (writeOne(name, null)) {
      setLoaded('');
      setConfirmDelete(false);
      flash(`Deleted "${name}"`);
    }
  };

  const names = Object.keys(presets).sort((a, b) => a.localeCompare(b));

  return (
    <div className="flex flex-col gap-2 rounded-xl border bg-card/40 p-3 backdrop-blur-md">
      <div className="flex flex-wrap items-center gap-2">
        <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
          <Bookmark className="h-4 w-4" /> Preset
        </span>
        <Popover open={listOpen} onOpenChange={setListOpen}>
          <PopoverTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              className="h-9 w-[200px] justify-between font-normal"
              disabled={disabled || names.length === 0}
            >
              <span className="truncate">{names.length ? 'Pick a preset' : 'No presets yet'}</span>
              <ChevronDown className="h-4 w-4 opacity-60" />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-[220px] p-1">
            <div role="listbox" className="max-h-64 overflow-y-auto">
              {names.map((n) => (
                <button
                  key={n}
                  type="button"
                  role="option"
                  aria-selected={n === loaded}
                  onClick={() => load(n)}
                  className="flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground"
                >
                  <span className="truncate">{n}</span>
                  {n === loaded && <Check className="h-4 w-4 shrink-0 opacity-70" />}
                </button>
              ))}
            </div>
          </PopoverContent>
        </Popover>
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
          disabled={disabled || !loaded}
          aria-label="Delete preset"
        >
          <Trash2 className="h-4 w-4" />
          {confirmDelete && <span className="ml-1">Delete &quot;{loaded}&quot;?</span>}
        </Button>
        <span className="ml-auto text-xs text-muted-foreground">Saves this tab&apos;s settings · synced to your account</span>
      </div>
      <div className={cn('text-sm', loaded ? 'text-foreground' : 'text-muted-foreground')}>
        {loaded ? (
          <>
            Loaded: <span className="font-semibold text-primary">{loaded}</span>
          </>
        ) : (
          'No preset loaded'
        )}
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
