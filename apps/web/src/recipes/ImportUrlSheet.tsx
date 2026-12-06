import type { RecipeImportResponse } from '@trolley/core';
import { ClipboardPaste, Loader2 } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { ApiError, importRecipeFromUrl } from '../api';
import { BottomSheet } from '../components/BottomSheet';
import { Button } from '../components/Button';
import { TextField } from '../components/TextField';
import { SheetHeader } from '../lists/ListSheets';

/** What the editor needs to open prefilled (router state; lost on reload, which is fine). */
export interface ImportDraftState {
  importDraft: { recipe: NonNullable<RecipeImportResponse['recipe']>; imageUrl: string | null };
}

/** A pasted address as a full http(s) URL, or null. "example.com/x" gets https://. */
export function normaliseWebAddress(raw: string): string | null {
  const t = raw.trim();
  if (!t || /\s/.test(t)) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`;
  try {
    const u = new URL(withScheme);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (!u.hostname.includes('.') && !u.hostname.includes(':')) return null;
    return u.toString();
  } catch {
    return null;
  }
}

export function describeImportError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'IMPORT_FAILED' || err.status === 400 || err.status === 429) {
      return err.message;
    }
    if (err.status === 504) return 'That website took too long to answer. Try again in a moment.';
    if (err.status === 409) return err.message;
  }
  return "Couldn't reach Trolley. Check your connection and try again.";
}

const canPaste = () =>
  typeof navigator !== 'undefined' && typeof navigator.clipboard?.readText === 'function';

type Phase =
  | { kind: 'input' }
  | { kind: 'loading' }
  | { kind: 'duplicate'; result: RecipeImportResponse; url: string };

/**
 * Meals > Recipes > + > From a website (D-133): paste a link, read the page on the server,
 * then open the normal recipe editor prefilled (an unsaved draft). A recipe already saved
 * from the same address is offered first ("Open existing" or "Import anyway").
 */
export function ImportUrlSheet({ onClose }: { onClose: () => void }) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  const navigate = useNavigate();
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'input' });

  useEffect(() => () => abort.current?.abort(), []);

  const openEditor = (result: RecipeImportResponse) => {
    if (!result.recipe) return;
    const state: ImportDraftState = {
      importDraft: { recipe: result.recipe, imageUrl: result.imageUrl },
    };
    onClose();
    navigate('/recipes/new', { state });
  };

  const run = async (url: string, force: boolean) => {
    const ctl = new AbortController();
    abort.current = ctl;
    setError(null);
    setPhase({ kind: 'loading' });
    try {
      const result = await importRecipeFromUrl(force ? { url, force: true } : { url }, ctl.signal);
      if (result.duplicate && !force) {
        setPhase({ kind: 'duplicate', result, url });
        return;
      }
      if (!result.recipe) throw new ApiError(500, null, 'Empty import', result);
      openEditor(result);
    } catch (err) {
      if (ctl.signal.aborted) return;
      setError(describeImportError(err));
      setPhase({ kind: 'input' });
      requestAnimationFrame(() => input.current?.focus());
    } finally {
      if (abort.current === ctl) abort.current = null;
    }
  };

  const submit = () => {
    const url = normaliseWebAddress(value);
    if (!url) {
      setError('Enter the web address of a recipe, like https://example.com/chicken-curry');
      input.current?.focus();
      return;
    }
    void run(url, false);
  };

  const paste = async () => {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (text) {
        setValue(text);
        setError(null);
      }
    } catch {
      // Permission refused: the person can paste into the box themselves.
    }
    input.current?.focus();
  };

  const cancelLoading = () => {
    abort.current?.abort();
    setPhase({ kind: 'input' });
  };

  const loading = phase.kind === 'loading';
  const close = loading ? cancelLoading : onClose;
  let body: React.ReactNode;
  let footer: React.ReactNode;
  let title = 'Add from a website';

  if (phase.kind === 'duplicate') {
    const dup = phase.result.duplicate;
    title = 'Already in Trolley';
    body = (
      <p className="text-lg">
        You already saved <span className="font-semibold">{dup?.title}</span> from this website.
      </p>
    );
    footer = (
      <>
        <Button
          onClick={() => {
            onClose();
            if (dup) navigate(`/recipes/${dup.id}`);
          }}
        >
          Open existing
        </Button>
        <Button
          variant="secondary"
          onClick={() => {
            if (phase.result.recipe) openEditor(phase.result);
            else void run(phase.url, true);
          }}
        >
          Import anyway
        </Button>
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
      </>
    );
  } else if (loading) {
    body = (
      <div aria-busy="true" className="flex flex-col items-center gap-3 py-8">
        <Loader2 aria-hidden className="h-8 w-8 animate-spin text-accent" />
        <p role="status" className="text-lg">
          Reading the recipe...
        </p>
      </div>
    );
    footer = (
      <Button variant="secondary" onClick={cancelLoading}>
        Cancel
      </Button>
    );
  } else {
    body = (
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <TextField
          ref={input}
          label="Recipe web address"
          type="url"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="go"
          placeholder="https://"
          value={value}
          error={error}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
          hint={
            <p className="mt-1 text-sm text-muted">
              Trolley reads the recipe and photo, then you check it before saving.
            </p>
          }
        />
        {canPaste() && (
          <Button type="button" variant="secondary" className="mt-3" onClick={() => void paste()}>
            <ClipboardPaste aria-hidden className="h-5 w-5" />
            Paste
          </Button>
        )}
      </form>
    );
    footer = (
      <>
        <Button disabled={!value.trim()} onClick={submit}>
          Import
        </Button>
        <Button variant="secondary" onClick={onClose}>
          Cancel
        </Button>
      </>
    );
  }

  return (
    <BottomSheet
      labelledBy={headingId}
      {...(phase.kind === 'input' ? { initialFocusRef: input } : { initialFocusRef: heading })}
      busy={false}
      onClose={close}
      header={<SheetHeader id={headingId} title={title} headingRef={heading} onClose={close} />}
      footer={footer}
    >
      {body}
    </BottomSheet>
  );
}
