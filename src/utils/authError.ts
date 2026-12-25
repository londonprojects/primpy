/** Turn a Firebase Auth error into a friendly, user-facing message. */
export function authErrorMessage(err: unknown): string {
  const code = (err as { code?: string })?.code ?? '';
  switch (code) {
    case 'auth/invalid-email':
      return 'That email address doesn’t look right.';
    case 'auth/user-not-found':
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      return 'Email or password is incorrect.';
    case 'auth/email-already-in-use':
      return 'An account with this email already exists.';
    case 'auth/weak-password':
      return 'Password should be at least 6 characters.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please try again later.';
    case 'auth/network-request-failed':
      return 'Network error — check your connection.';
    default:
      return err instanceof Error ? err.message : 'Something went wrong. Please try again.';
  }
}

/**
 * Same, for the "enter your password" step. Firebase won't say whether an email has an account
 * (email enumeration protection), so a new user who lands there needs telling how to sign up.
 */
export function loginErrorMessage(err: unknown): string {
  const code = (err as { code?: string })?.code ?? '';
  const message = authErrorMessage(err);
  return ['auth/user-not-found', 'auth/wrong-password', 'auth/invalid-credential'].includes(code)
    ? `${message} New to Primpy? Choose “Create account” below.`
    : message;
}
