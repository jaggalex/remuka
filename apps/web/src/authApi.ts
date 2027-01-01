/**
 * The two halves of sign-in (`spec/totp.md` §5, ADR-260).
 *
 * A password may open a session or, when the account has a factor, only a challenge;
 * the second call spends that challenge. Kept beside `api.ts` so the surface there stays
 * one list of product calls and this pair carries the union type a caller must narrow.
 */
import { forgetRooms } from "./roomReturn";
import { call } from "./apiCall";
import type { SessionUser } from "./sessionUser";

export type LoginResult =
  | { user: SessionUser; mfaRequired?: false }
  | { user?: undefined; mfaRequired: true; challenge: string; issuer?: string; expiresAt?: string };

export const authApi = {
  changePassword: (body: { currentPassword: string; newPassword: string }) =>
    call<{ ok: true }>("/auth/password", { method: "POST", body }).then((result) => {
      // The screen goes on to the sign-in, like after any other way out.
      forgetRooms();
      return result;
    }),
  login: (body: { email: string; password: string }) =>
    call<LoginResult>("/auth/login", { method: "POST", body }),
  /** The second step: a TOTP code or one recovery code, never both. */
  loginMfa: (body: { challenge: string; code?: string; recoveryCode?: string }) =>
    call<{ user: SessionUser; recoveryLeft?: number }>("/auth/login/mfa", {
      method: "POST",
      body,
    }),
};
