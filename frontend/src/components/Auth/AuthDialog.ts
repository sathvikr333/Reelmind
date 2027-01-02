import { lazyDialog } from '../../utils/lazy';

/** The sign-in dialog; its code is downloaded when it is first needed. */
export const AuthDialog = lazyDialog<{ open: boolean; onClose: () => void }>(
  () => import('./AuthModal').then((m) => m.AuthModal),
  (props) => props.open,
);
