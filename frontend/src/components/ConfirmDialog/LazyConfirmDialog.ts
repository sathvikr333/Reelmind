import { lazyDialog } from '../../utils/lazy';

/** For places that are on every page: most visits never open it. */
export const LazyConfirmDialog = lazyDialog(
  () => import('./ConfirmDialog').then((m) => m.ConfirmDialog),
  (props) => props.open,
);
