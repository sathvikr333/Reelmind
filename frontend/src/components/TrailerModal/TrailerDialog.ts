import { lazyDialog } from '../../utils/lazy';

/** The trailer player; its code is downloaded when it is first needed. */
export const TrailerDialog = lazyDialog(
  () => import('./TrailerModal').then((m) => m.TrailerModal),
  (props) => props.movie !== null,
);
