// node --test src/utils/authError.test.mjs   (Node 22.18+ strips the types)
import test from 'node:test'
import assert from 'node:assert/strict'
import { authErrorMessage, loginErrorMessage } from './authError.ts'

test('a failed log in tells people without an account how to create one', () => {
  for (const code of ['auth/invalid-credential', 'auth/user-not-found', 'auth/wrong-password']) {
    assert.match(loginErrorMessage({ code }), /^Email or password is incorrect\. .*Create account/)
  }
})

test('other log in errors, and every sign-up error, are unchanged', () => {
  for (const code of ['auth/too-many-requests', 'auth/network-request-failed']) {
    assert.equal(loginErrorMessage({ code }), authErrorMessage({ code }))
  }
  assert.equal(authErrorMessage({ code: 'auth/email-already-in-use' }), 'An account with this email already exists.')
  assert.doesNotMatch(authErrorMessage({ code: 'auth/invalid-credential' }), /Create account/)
})
