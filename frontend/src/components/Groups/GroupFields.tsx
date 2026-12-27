import { useId, useRef, useState } from 'react';
import { GROUP_DESCRIPTION_MAX, GROUP_NAME_MAX, type GroupFields as Fields } from '../../api/groups';
import { backdropUrl, posterUrl } from '../../api/images';
import type { Movie } from '../../types/movie';
import type { GroupVisibility } from '../../types/social';
import { FilmPicker } from '../FilmPicker/FilmPicker';

interface GroupFieldsProps {
  value: Fields;
  onChange: (value: Fields) => void;
  /** false = only the owner may change public/private. */
  canChangeVisibility?: boolean;
  /** The cover picture the group has now. */
  coverPath?: string | null;
  /** Why the name was refused; shown until something is typed. */
  nameError?: string;
}

const CHOICES: { value: GroupVisibility; label: string; hint: string }[] = [
  {
    value: 'private',
    label: 'Private',
    hint: 'Only members and people you invite can see it. It doesn’t appear in Discover.',
  },
  {
    value: 'public',
    label: 'Public',
    hint: 'Anyone signed in can find it and join. Films and activity are still for members only.',
  },
];

/* The inputs shared by "Create a group" and the group's settings. */
export function GroupFields({ value, onChange, canChangeVisibility = true, coverPath, nameError }: GroupFieldsProps) {
  const [picked, setPicked] = useState<Movie | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const id = useId();
  const invalid = nameError && !value.name.trim() ? nameError : '';
  const set = (change: Partial<Fields>) => onChange({ ...value, ...change });
  const preview =
    picked && value.coverMovieId === picked.id
      ? (backdropUrl(picked.backdropPath, 'w300') ?? posterUrl(picked.posterPath, 'w185'))
      : value.coverMovieId !== null
        ? backdropUrl(coverPath ?? null, 'w300')
        : undefined;

  return (
    <>
      <label className="field">
        <span id={`${id}-label`}>Name</span>
        <input
          type="text"
          required
          maxLength={GROUP_NAME_MAX}
          value={value.name}
          onChange={(e) => set({ name: e.target.value })}
          aria-labelledby={`${id}-label`}
          aria-invalid={invalid ? true : undefined}
          aria-describedby={invalid ? `${id}-error` : undefined}
        />
        {invalid && (
          <em id={`${id}-error`} role="alert">
            {invalid}
          </em>
        )}
      </label>
      <label className="field">
        <span>Description (optional)</span>
        <textarea
          rows={3}
          maxLength={GROUP_DESCRIPTION_MAX}
          value={value.description}
          onChange={(e) => set({ description: e.target.value })}
        />
      </label>
      {canChangeVisibility ? (
        <fieldset className="group-choices">
          <legend>Who can find it</legend>
          {CHOICES.map((choice) => (
            <label key={choice.value} className="group-choices__option">
              <input
                type="radio"
                name="visibility"
                checked={value.visibility === choice.value}
                onChange={() => set({ visibility: choice.value })}
              />
              <span>
                <strong>{choice.label}</strong>
                <small>{choice.hint}</small>
              </span>
            </label>
          ))}
        </fieldset>
      ) : (
        <p className="note">
          This group is {value.visibility}. Only the owner can change that.
        </p>
      )}
      <div className="group-cover-field">
        {value.coverMovieId !== null && (
          <div className="group-cover-field__current">
            {preview && <img src={preview} alt="" />}
            <span>{picked && value.coverMovieId === picked.id ? `Cover: ${picked.title}` : 'Cover film chosen'}</span>
            <button type="button" className="btn btn--ghost btn--small" onClick={() => {
                set({ coverMovieId: null });
                search.current?.focus(); // this button is about to go
              }}
            >
              Remove cover
            </button>
          </div>
        )}
        <FilmPicker
          label="Cover film (optional)"
          inputRef={search}
          onPick={(movie) => {
            setPicked(movie);
            set({ coverMovieId: movie.id });
          }}
        />
      </div>
    </>
  );
}
