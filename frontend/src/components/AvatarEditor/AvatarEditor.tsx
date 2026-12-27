import { useEffect, useRef, useState, type DragEvent } from 'react';
import { ApiError } from '../../api/client';
import { AVATAR_MAX_BYTES, AVATAR_TYPES, getFeatures, removeAvatar, uploadAvatar } from '../../api/settings';
import { useAuth } from '../../context/authContext';
import { useAsync } from '../../hooks/useAsync';
import { Avatar } from '../Avatar/Avatar';
import { ConfirmDialog } from '../ConfirmDialog/ConfirmDialog';
import { ErrorState } from '../ErrorState/ErrorState';
import { Modal } from '../Modal/Modal';
import { CropDialog } from './CropDialog';
import './AvatarEditor.css';

/** What's wrong with this file, or '' if we can try it. The server checks again. */
function fileProblem(file: File): string {
  if (!AVATAR_TYPES.includes(file.type)) return 'Choose a JPEG, PNG or WebP picture.';
  if (file.size > AVATAR_MAX_BYTES) return 'That picture is over 5 MB. Choose a smaller one.';
  return '';
}

export function AvatarEditor() {
  const { user, updateUser } = useAuth();
  const features = useAsync(getFeatures, []);
  const [image, setImage] = useState<ImageBitmap | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [over, setOver] = useState(false);
  const [removing, setRemoving] = useState(false);
  const chosen = useRef(0); // a slow decode must not replace a newer choice
  const fileInput = useRef<HTMLInputElement>(null);
  const removed = useRef(false);

  // "Remove photo" disappears with the photo: move focus somewhere sensible.
  useEffect(() => {
    if (removing || !removed.current) return;
    removed.current = false;
    fileInput.current?.focus();
  }, [removing]);

  // Frees the decoded photo when it is replaced or the page is left.
  useEffect(() => () => image?.close(), [image]);

  if (!user) return null;
  const uploads = features.status === 'success' && features.data.avatars;

  async function choose(file: File | undefined) {
    if (!file) return;
    const mine = ++chosen.current;
    setMessage('');
    setError(fileProblem(file));
    if (fileProblem(file)) return;
    try {
      // "from-image" applies the camera's rotation, so portraits stay upright.
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      if (mine === chosen.current) setImage(bitmap);
      else bitmap.close();
    } catch {
      if (mine === chosen.current) setError('That file couldn’t be opened as a picture.');
    }
  }

  async function save(picture: () => Promise<Blob>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      updateUser(await uploadAvatar(await picture()));
      setImage(null);
      setMessage('Photo updated.');
    } catch (e) {
      setError(e instanceof ApiError && typeof e.detail === 'string' ? e.detail : 'Couldn’t upload it. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  function drop(event: DragEvent) {
    event.preventDefault();
    setOver(false);
    if (uploads) void choose(event.dataTransfer.files[0]);
  }

  function cancel() {
    if (busy) return;
    setImage(null);
    setError('');
  }

  return (
    <section
      className={`card-panel avatar-editor${over ? ' avatar-editor--over' : ''}`}
      aria-labelledby="photo-title"
      onDragOver={(e) => {
        e.preventDefault();
        setOver(uploads);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={drop}
    >
      <Avatar name={user.displayName || user.name} src={user.avatarUrl} size={96} className="avatar-editor__picture" />
      <div className="avatar-editor__main">
        <h2 id="photo-title" className="avatar-editor__title">
          Profile photo
        </h2>
        <p className="avatar-editor__hint">
          {uploads ? 'JPEG, PNG or WebP, up to 5 MB. You can also drop a file here.' : 'Shown on your profile and reviews.'}
        </p>
        {features.status === 'loading' && <p className="avatar-editor__hint">Checking photo uploads…</p>}
        {features.status === 'error' && (
          <ErrorState message="Couldn’t check whether photo uploads are available." onRetry={features.reload} />
        )}
        {features.status === 'success' && !features.data.avatars && (
          <p className="avatar-editor__hint">Photo uploads aren’t set up on this server.</p>
        )}
        <div className="avatar-editor__actions">
          {uploads && (
            <label className="btn btn--ghost avatar-editor__file">
              {user.avatarUrl ? 'Change photo' : 'Choose a photo'}
              <input
                ref={fileInput}
                type="file"
                className="visually-hidden"
                accept={AVATAR_TYPES.join(',')}
                onChange={(e) => {
                  void choose(e.target.files?.[0]);
                  e.target.value = ''; // so the same file can be picked again
                }}
              />
            </label>
          )}
          {user.avatarUrl && (
            <button type="button" className="btn btn--link" onClick={() => setRemoving(true)}>
              Remove photo
            </button>
          )}
        </div>
        {error && !image && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <p className="avatar-editor__ok" role="status">
          {message}
        </p>
      </div>

      <Modal open={image !== null} onClose={cancel} label="Position your photo" size="narrow">
        {image && <CropDialog image={image} busy={busy} error={error} onSave={save} onCancel={cancel} />}
      </Modal>
      <ConfirmDialog
        open={removing}
        title="Remove your photo?"
        confirmLabel="Remove photo"
        onClose={() => setRemoving(false)}
        onConfirm={async () => {
          updateUser(await removeAvatar());
          removed.current = true;
          setMessage('Photo removed.');
        }}
      >
        <p>Your initials will be shown instead.</p>
      </ConfirmDialog>
    </section>
  );
}
