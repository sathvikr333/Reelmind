import { AnimatePresence, motion } from 'motion/react';
import { useAuth, type AuthMode } from '../../context/authContext';
import { Logo } from '../Logo/Logo';
import { Modal } from '../Modal/Modal';
import { LoginForm, SignupForm } from './AuthForms';
import './Auth.css';

const TABS: { mode: AuthMode; label: string }[] = [
  { mode: 'login', label: 'Log in' },
  { mode: 'signup', label: 'Sign up' },
];

/*
  The login / sign-up dialog. Switching tabs slides the old form out and the
  new one in; `layoutId` makes the red pill glide between the two tabs.
  UI only: see api/auth.ts.
*/
export function AuthModal() {
  const { mode, closeAuth, setMode, signIn } = useAuth();

  return (
    <Modal open={mode !== null} onClose={closeAuth} label={mode === 'signup' ? 'Create account' : 'Log in'} size="narrow">
      <div className="auth">
        <Logo />
        <h2 className="auth__title">{mode === 'signup' ? 'Join the reel' : 'Welcome back'}</h2>
        <p className="auth__sub">
          {mode === 'signup' ? 'Log films, rate them, keep a diary.' : 'Pick up where you left off.'}
        </p>

        <div className="auth__tabs" role="tablist" aria-label="Account">
          {TABS.map((tab) => (
            <button
              key={tab.mode}
              type="button"
              role="tab"
              aria-selected={mode === tab.mode}
              className="auth__tab"
              onClick={() => setMode(tab.mode)}
            >
              {mode === tab.mode && <motion.span layoutId="auth-pill" className="auth__pill" transition={{ type: 'spring', stiffness: 400, damping: 34 }} />}
              <span>{tab.label}</span>
            </button>
          ))}
        </div>

        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={mode}
            initial={{ opacity: 0, x: mode === 'signup' ? 32 : -32, filter: 'blur(6px)' }}
            animate={{ opacity: 1, x: 0, filter: 'blur(0px)' }}
            exit={{ opacity: 0, x: mode === 'signup' ? -32 : 32, filter: 'blur(6px)' }}
            transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
          >
            {mode === 'signup' ? <SignupForm onSuccess={signIn} /> : mode === 'login' ? <LoginForm onSuccess={signIn} /> : null}
          </motion.div>
        </AnimatePresence>
      </div>
    </Modal>
  );
}
