"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { FormEvent, ReactNode } from "react";
import { signInUrl, signOut } from "@/lib/api";
import { FEATURES } from "@/lib/features";
import { forgetKeys } from "@/lib/forgetKey";
import { isSiteOwner, makingKnown, type MeState } from "@/lib/me";
import { usePoll } from "@/lib/hooks";
import { useOperatorHints } from "@/lib/operator";
import { ACCOUNT, handleChangeAgain, offlineSentence, signInWords } from "@/lib/words";
import { BinIcon, Button, RetryIcon, SignOutIcon, cx } from "@/components/ui";
import { DeleteAccountDialog } from "@/components/account/DeleteAccountDialog";
import { anotherModalOpen } from "@/components/account/deleteAccount";
import { GoogleButton } from "@/components/account/GoogleButton";
import { cleanHandle, formatHandleDate, handleFieldFollows, handleProblem } from "@/components/account/handle";
import { isUnauthorized, saveError, saveMe } from "@/components/account/saveError";
import { afterSave } from "./saveRace";
import { nextForSignIn } from "@/components/account/signin";
import { usePresence } from "@/components/account/presence";
import type { MeUser } from "@/lib/api";
import { Saved } from "./Saved";
import styles from "./settings.module.css";

/** Nobody can say who is signed in (the server did not answer): the offline line and Try again. It also asks again by itself, as the other pages do. */
function UnknownAccount({ refresh }: { refresh: () => Promise<void> }) {
  const sentence = offlineSentence(useOperatorHints());
  usePoll(refresh, 4000, true);
  return (
    <>
      <p role="status">{sentence}</p>
      <div className={styles.off}>
        <Button variant="secondary" size="sm" iconStart={<RetryIcon size={20} />} onClick={() => void refresh()}>
          Try again
        </Button>
      </div>
    </>
  );
}

/** A guest: the Google button where sign-in is set up and open to this person. Nothing at all while we do not know who this is. */
function GuestAccount({ me }: { me: MeState }) {
  // Where to come back to: the page as it is in the browser (the server cannot know it), `/settings` until the page has loaded.
  const [next, setNext] = useState("/settings");
  useEffect(() => setNext(nextForSignIn(window.location.pathname, window.location.search)), []);
  if (!me.google) return <p>{ACCOUNT.notSetUp}</p>;
  const words = signInWords(makingKnown(me), FEATURES);
  return (
    <>
      {me.signup === "owner" ? (
        <p>{ACCOUNT.ownerOnly}</p>
      ) : (
        <p>
          {words.body}
          {words.free ? (
            <>
              {" "}
              <b>{words.free}</b>
            </>
          ) : null}
        </p>
      )}
      <GoogleButton href={signInUrl(next)} />
    </>
  );
}

/** A text field with its label and, when there is one, the sentence that says what went wrong (never colour alone: a thick edge and words). */
function Field({
  label,
  id,
  value,
  onChange,
  error,
  prefix,
  disabled,
  onBlur,
  status,
  autoComplete = "off",
  identifier = false,
}: {
  label: string;
  id: string;
  value: string;
  onChange: (v: string) => void;
  error: string | null;
  prefix?: string;
  disabled?: boolean;
  onBlur?: () => void;
  /** The saved line (a live region), shown at the end of the label's row so the fields keep their spacing. */
  status?: ReactNode;
  autoComplete?: string;
  /** A handle-like value: no capital letter or spelling help from the phone's keyboard. */
  identifier?: boolean;
}) {
  const errorId = `${id}-error`;
  return (
    <div className={styles.field}>
      <div className={styles.labelRow}>
        <label htmlFor={id} className={styles.fieldLabel}>
          {label}
        </label>
        {status}
      </div>
      <div className={styles.inputWrap}>
        {prefix ? (
          <span aria-hidden="true" className={styles.at}>
            {prefix}
          </span>
        ) : null}
        <input
          id={id}
          className={prefix ? `${styles.inp} ${styles.inpPrefixed}` : styles.inp}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          onBlur={onBlur}
          autoComplete={autoComplete}
          autoCapitalize={identifier ? "none" : undefined}
          autoCorrect={identifier ? "off" : undefined}
          spellCheck={identifier ? false : undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
        />
      </div>
      {error ? (
        <p id={errorId} className={styles.problem} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function DisplayName({ user, refresh }: { user: MeUser; refresh: () => Promise<void> }) {
  const id = useId();
  const [value, setValue] = useState(user.name);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const known = useRef(user.name); // the name the server has, as far as this field knows
  const typed = useRef(value); // what the field holds right now, for a save that is still running
  typed.current = value;
  const busy = useRef(false);

  /** Saves the trimmed name when it differs from the server's. Typing during a save is kept and saved right after (never overwritten). */
  async function save(e?: FormEvent) {
    e?.preventDefault();
    if (busy.current) return; // the running save looks at the field again when it ends
    busy.current = true;
    try {
      for (;;) {
        const name = typed.current.trim();
        if (name === known.current) return;
        setSaved(false);
        setError(null);
        let fresh: MeUser;
        try {
          fresh = await saveMe({ name });
        } catch (err) {
          if (isUnauthorized(err)) void refresh(); // nobody is signed in any more: the chapter turns into the guest view
          setError(saveError(err));
          return;
        }
        known.current = fresh.name;
        const out = afterSave(typed.current.trim() === name, typed.current.trim() !== fresh.name);
        if (out.adopt) {
          typed.current = fresh.name;
          setValue(fresh.name);
        }
        setSaved(out.saved);
        await refresh();
        if (!out.again) return;
      }
    } finally {
      busy.current = false;
    }
  }

  return (
    <form onSubmit={save} noValidate className={styles.fieldGroup}>
      <Field
        label={ACCOUNT.displayName}
        id={id}
        value={value}
        onChange={(v) => {
          setValue(v);
          setSaved(false);
          setError(null);
        }}
        onBlur={() => void save()}
        error={error}
        status={<Saved text={saved ? ACCOUNT.saved : ""} />}
        autoComplete="name"
      />
    </form>
  );
}

function HandleField({ user, refresh }: { user: MeUser; refresh: () => Promise<void> }) {
  const id = useId();
  const [value, setValue] = useState(user.handle);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const typed = useRef(value); // what the field holds right now, for a save that is still running
  typed.current = value;
  // The server sends a date only while it is still ahead.
  const again = formatHandleDate(user.handle_can_change_on);
  // The handle the server gave last. When it changes under the field (the first-sign-in dialog saved one) and the person has typed nothing
  // of their own, the field shows the new one; when the 30-day wait begins it never keeps unsaved text. A `key` would remount and lose "Saved.".
  const known = useRef(user.handle);
  useEffect(() => {
    const next = handleFieldFollows({ typed: typed.current, known: known.current, server: user.handle, locked: again !== null });
    known.current = user.handle;
    if (next === null) return;
    typed.current = next;
    setValue(next);
    setError(null);
  }, [user.handle, again]);

  async function save(e?: FormEvent) {
    e?.preventDefault();
    if (again || busy) return;
    const handle = cleanHandle(value);
    const problem = handleProblem(handle);
    if (problem) {
      setError(problem);
      setSaved(false);
      return;
    }
    setBusy(true);
    setSaved(false);
    setError(null);
    try {
      const fresh = await saveMe({ handle });
      // Newer typing is not overwritten, and not said to be saved. A handle is never sent again by itself (it has a 30-day wait).
      const out = afterSave(cleanHandle(typed.current) === handle, false);
      if (out.adopt) setValue(fresh.handle);
      setSaved(out.saved);
      await refresh();
    } catch (err) {
      if (isUnauthorized(err)) void refresh();
      setError(saveError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} noValidate className={styles.fieldGroup}>
      <Field
        label={ACCOUNT.handle}
        id={id}
        value={value}
        prefix="@"
        identifier
        disabled={again !== null}
        onChange={(v) => {
          setValue(v);
          setSaved(false);
          setError(null);
        }}
        error={error}
        status={<Saved text={saved ? ACCOUNT.saved : ""} />}
      />
      <div className={styles.off}>
        <Button variant="secondary" size="sm" type="submit" disabled={again !== null || busy} why={again ? handleChangeAgain(again) : undefined}>
          {ACCOUNT.saveHandle}
        </Button>
      </div>
    </form>
  );
}

/**
 * "Delete account…" and its dialog. Only where the server says the account may be deleted (`canDelete`): where it may not (the owner account, or a member
 * who holds the site's sample book) the button is not there, and a line says which. The dialog is the page's only one: it is never opened over another.
 */
function DeleteAccount({ user, canDelete, refresh }: { user: MeUser; canDelete: boolean; refresh: () => Promise<void> }) {
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  // each opening is a new dialog: one opened again during its exit has an empty field and no old error
  const [opening, setOpening] = useState(0);
  // the other dialogs' exit: it stays mounted, taking no input, while it leaves
  const { mounted, closing } = usePresence(open);
  if (!canDelete) return <p className={styles.hint}>{isSiteOwner({ user }) ? ACCOUNT.ownerCantDelete : ACCOUNT.sampleCantDelete}</p>;
  return (
    <div className={styles.deleteRow}>
      <Button
        variant="quiet"
        size="md"
        iconStart={<BinIcon size={20} />}
        onClick={(e) => {
          if (anotherModalOpen(document)) return;
          setOpener(e.currentTarget);
          setOpening((n) => n + 1);
          setOpen(true);
        }}
      >
        {ACCOUNT.deleteButton}
      </Button>
      {mounted ? createPortal(<DeleteAccountDialog key={opening} handle={user.handle} refresh={refresh} onClose={() => setOpen(false)} returnFocusTo={opener} closing={closing} />, document.body) : null}
    </div>
  );
}

/** The Sign out button and the place of its problem. The place is always there (one line high on a phone), so a failure does not push the page down; the key makes the problem a new element, so a screen reader hears it. */
export function SignOutRow({ busy, error, onSignOut }: { busy: boolean; error: string | null; onSignOut: () => void }) {
  return (
    <div className={styles.signOutRow}>
      <Button variant="secondary" size="md" iconStart={<SignOutIcon size={20} />} disabled={busy} onClick={onSignOut} className={styles.signOutButton}>
        {ACCOUNT.signOut}
      </Button>
      <p key={error ? "problem" : "empty"} data-slot="sign-out-problem" className={cx(styles.problem, styles.signOutProblem)} role={error ? "alert" : undefined}>
        {error}
      </p>
    </div>
  );
}

function SignedIn({ user, canDelete, refresh }: { user: MeUser; canDelete: boolean; refresh: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function out() {
    if (busy) return;
    setBusy(true);
    setError(null);
    // the person's own model key goes first; what goes wrong with it does not keep anybody signed in
    await forgetKeys().catch(() => undefined);
    try {
      await signOut();
      // Load the page again so nothing of the person stays in memory.
      window.location.reload();
    } catch {
      setError(ACCOUNT.signOutFailed);
      setBusy(false);
    }
  }

  return (
    <>
      {/* The photo row ("Change photo") of the frame comes later. */}
      <DisplayName user={user} refresh={refresh} />
      <HandleField user={user} refresh={refresh} />
      <div className={styles.field}>
        <p className={styles.fieldLabel}>{ACCOUNT.email}</p>
        <p className={styles.readonly}>{user.email}</p>
      </div>
      <div className={styles.field}>
        <p className={styles.fieldLabel}>{ACCOUNT.signInMethod}</p>
        <p className={styles.method}>
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 48 48" style={{ flex: "none" }}>
            <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
            <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
            <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
            <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
          </svg>
          {ACCOUNT.google}
        </p>
      </div>
      <SignOutRow busy={busy} error={error} onSignOut={() => void out()} />
      <DeleteAccount user={user} canDelete={canDelete} refresh={refresh} />
    </>
  );
}

/**
 * The Account chapter. Signed in: name, handle, email, how the person signs in, Sign out, Delete account… (not for the owner account). A guest: the way in (also the phone's only way in,
 * since the rail is not there). While we ask who this is: nothing but the chapter title. When the server did not answer: the line that says so and Try again.
 */
export function AccountPanel({ me }: { me: MeState }) {
  if (me.status === "offline") return <UnknownAccount refresh={me.refresh} />;
  if (me.status !== "ready") return null;
  if (me.user) return <SignedIn key={me.user.id} user={me.user} canDelete={me.canDelete === true} refresh={me.refresh} />;
  return <GuestAccount me={me} />;
}
