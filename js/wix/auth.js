// Declarations of auth.ts: what this file exports, their arguments and what they return.
// import { type Tokens } from "./client.js";
// import { type LoginResult, type LoginState } from "./auth-core.js";
// export type { LoginResult, LoginState };
// export interface LoginOptions {
//     returnTo?: string;
// }
// export declare const PROFILE_ON_SIGNUP = true;
// export declare function loggedInHint(): boolean;
// export declare function loginMember(email: string, password: string, _options?: LoginOptions): Promise<LoginResult>;
// export declare function registerMember(email: string, password: string, profile?: {
//     firstName?: string;
//     lastName?: string;
// }, _options?: LoginOptions): Promise<LoginResult>;
// export declare function verifyMemberEmail(verificationCode: string, stateToken?: string | null): Promise<LoginResult>;
// export declare function logoutUrl(returnTo: string): Promise<string>;
// export declare function logoutMember(returnTo?: string): Promise<void>;
// export declare function memberTokensForSession(sessionToken: string): Promise<Tokens>;
// Member authentication over REST — the twin of app/wix/members/auth.ts. Same exports, same
// LoginResult; the state and error-code rules come from auth-core (the SAME file the SDK transport
// uses). The custom credential flow, as the docs order it: login/register with the VISITOR token →
// a one-shot sessionToken (5-minute life) → a redirect session that authorizes it (PKCE,
// web_message) → an authorization code → POST /oauth2/token grantType authorization_code → MEMBER
// tokens, adopted by ./client.js so every later call (the current-member read, a member's own
// records) runs as the member and the refresh keeps the member. All from a page with the public
// client id; nothing elevated. Porting: keep the paths and bodies; the exchange is three calls.
// docs: https://dev.wix.com/docs/go-headless/authentication/members/custom-login-page/build-a-custom-login-page-rest.md
// docs: https://dev.wix.com/docs/api-reference/business-management/headless/redirects/create-redirect-session.md
import { WIX_CLIENT_ID } from "./config.js";
import { WixApiError, clearTokens, loadTokens, mintTokens, setTokens, wixRequest } from "./client.js";
import { NO_SESSION_ERROR, authOutcome, failure, loginErrorCode, registerErrorCode, toLoginResult, } from "./auth-core.js";
/** register() carries first/last name on this transport. */
export const PROFILE_ON_SIGNUP = true;
const REDIRECT_SESSION = "/headless/v1/redirect-session";
/**
 * The stateToken of a login/registration that stopped at email verification — verifyMemberEmail
 * continues it. Kept only in a browser, where this module serves one visitor. On a server one
 * process serves every visitor, so nothing is kept here: the caller takes `stateToken` from the
 * LoginResult, keeps it with the visitor (a cookie), and passes it to verifyMemberEmail.
 */
let pendingStateToken = null;
const ONE_VISITOR = typeof document !== "undefined";
/** True when the persisted token set is a member's (no network) — the store skips the profile read when false. */
export function loggedInHint() {
    return loadTokens()?.role === "member";
}
// A SUCCESS carries the one-shot session token: exchange it for member tokens and adopt them. Other
// states pass through; a verification state keeps its stateToken for verifyMemberEmail.
async function finish(raw) {
    const outcome = authOutcome(raw);
    if (outcome.state === "SUCCESS") {
        pendingStateToken = null;
        if (!outcome.sessionToken)
            return failure(NO_SESSION_ERROR);
        setTokens(await memberTokensForSession(outcome.sessionToken));
        return { state: "SUCCESS" };
    }
    if (outcome.stateToken && ONE_VISITOR)
        pendingStateToken = outcome.stateToken;
    return toLoginResult(outcome);
}
const message = (e) => (e instanceof Error ? e.message : String(e));
/**
 * Sign in with email + password. A wrong password or unknown email is a FAILURE result (errorCode
 * invalidPassword / invalidEmail, Wix's message in `error`), never a throw.
 * POST /_api/iam/authentication/v2/login  { loginId: { email }, password }  → { state, sessionToken?, stateToken? }
 */
export async function loginMember(email, password, captchaToken, _options = {}) {
    let raw;
    try {
        raw = await wixRequest("/_api/iam/authentication/v2/login", { body: { loginId: { email }, password, ...(captchaToken ? { captcha_tokens: [{ InvisibleRecaptcha: captchaToken }] } : {}) } });
    }
    catch (e) {
        return failure(message(e), e instanceof WixApiError ? loginErrorCode(e.code) : undefined);
    }
    return finish(raw);
}
/**
 * Sign up with email + password (+ first/last name). An email already registered is a FAILURE with
 * errorCode emailAlreadyExists. Whether the result is SUCCESS, EMAIL_VERIFICATION_REQUIRED, or
 * OWNER_APPROVAL_REQUIRED is the site's signup policy (dashboard), not the caller's.
 * POST /_api/iam/authentication/v2/register  { loginId: { email }, password, profile?: { firstName, lastName } }
 */
export async function registerMember(email, password, profile, captchaToken, _options = {}) {
    let raw;
    try {
        raw = await wixRequest("/_api/iam/authentication/v2/register", {
            body: { loginId: { email }, password, ...(profile ? { profile } : {}), ...(captchaToken ? { captcha_tokens: [{ InvisibleRecaptcha: captchaToken }] } : {}) },
        });
    }
    catch (e) {
        return failure(message(e), e instanceof WixApiError ? registerErrorCode(e.code, e.details) : undefined);
    }
    return finish(raw);
}
/**
 * Continue an EMAIL_VERIFICATION_REQUIRED flow with the code from the email. In a browser the state
 * token of the last login/registration is kept here; on a server pass the `stateToken` the
 * LoginResult carried. A FAILURE when nothing is waiting or the code is wrong.
 * POST /_api/iam/verification/v1/auth/verify  { code, stateToken }  → { state, sessionToken?, stateToken? }
 */
export async function verifyMemberEmail(verificationCode, stateToken = pendingStateToken) {
    if (!stateToken)
        return failure("No sign-in is waiting for a verification code.");
    let raw;
    try {
        raw = await wixRequest("/_api/iam/verification/v1/auth/verify", { body: { code: verificationCode, stateToken } });
    }
    catch (e) {
        return failure(message(e));
    }
    return finish(raw);
}
/**
 * The Wix logout URL for the current member — navigating the document there ends the Wix session
 * and lands on `returnTo` (an absolute URL). Called with the MEMBER token.
 * POST /headless/v1/redirect-session  { logout: { clientId }, callbacks: { postFlowUrl } }  → { redirectSession: { fullUrl } }
 */
export async function logoutUrl(returnTo) {
    const res = await wixRequest(REDIRECT_SESSION, { body: { logout: { clientId: WIX_CLIENT_ID }, callbacks: { postFlowUrl: returnTo } } });
    const url = res?.redirectSession?.fullUrl;
    if (!url)
        throw new Error("Logout couldn't start: no redirect URL returned.");
    return url;
}
/** Log out: drop the member tokens (the next call is a fresh visitor) and navigate to Wix's logout, which returns to `returnTo`. */
export async function logoutMember(returnTo = "/") {
    const target = typeof window !== "undefined" ? new URL(returnTo, window.location.origin).href : returnTo;
    const url = await logoutUrl(target);
    clearTokens();
    if (typeof window !== "undefined")
        window.location.assign(url);
}
/**
 * sessionToken → member tokens. Three calls, as the docs order them:
 *  1. POST /headless/v1/redirect-session
 *       { auth: { authRequest: { clientId, codeChallenge, codeChallengeMethod: "S256", responseMode: "web_message",
 *                                responseType: "code", scope: "offline_access", state, sessionToken }, prompt: "none" } }
 *       → { redirectSession: { fullUrl } }   (with the visitor token)
 *  2. fullUrl is a page whose script posts { code, state, error } to its parent — a hidden iframe in a
 *     browser (its origin must be one of the OAuth app's allowed domains, or the message is dropped
 *     and this times out); without a DOM (a server-side port, a Node check) the same page is fetched
 *     and read.
 *  3. POST /oauth2/token { clientId, grantType: "authorization_code", code, codeVerifier }
 *       → member access + refresh tokens (role "member"); the code is single-use.
 */
export async function memberTokensForSession(sessionToken) {
    const { verifier, challenge } = await pkce();
    const state = randomString();
    const res = await wixRequest(REDIRECT_SESSION, {
        body: {
            auth: {
                authRequest: {
                    clientId: WIX_CLIENT_ID,
                    codeChallenge: challenge,
                    codeChallengeMethod: "S256",
                    responseMode: "web_message",
                    responseType: "code",
                    scope: "offline_access",
                    state,
                    sessionToken,
                },
                prompt: "none",
            },
        },
    });
    const url = res?.redirectSession?.fullUrl;
    if (!url)
        throw new Error("Login couldn't finish: no authorization URL returned.");
    const code = await authorizationCode(url, state);
    return mintTokens({ grantType: "authorization_code", code, codeVerifier: verifier }, "member");
}
// The authorize page posts { code, state, error }. Browser: a hidden iframe and a message listener
// keyed on our state (the SDK's own mechanism). No DOM: fetch the page and read the same three values.
async function authorizationCode(url, state) {
    if (typeof document === "undefined") {
        const html = await (await fetch(url)).text();
        const field = (name) => html.match(new RegExp(`'${name}':\\s*'([^']*)'`))?.[1];
        const error = field("error");
        if (error)
            throw new Error(`Login was refused: ${error}`);
        const code = field("code");
        if (!code || field("state") !== state)
            throw new Error("Login couldn't finish: no authorization code.");
        return code;
    }
    return new Promise((resolve, reject) => {
        const frame = document.createElement("iframe");
        frame.style.display = "none";
        const done = () => {
            window.removeEventListener("message", onMessage);
            clearTimeout(timer);
            frame.remove();
        };
        const onMessage = (e) => {
            const data = e.data;
            if (!data || data.state !== state)
                return; // a message not meant for us
            done();
            if (data.error)
                reject(new Error(`Login was refused: ${data.error}`));
            else if (data.code)
                resolve(data.code);
            else
                reject(new Error("Login couldn't finish: no authorization code."));
        };
        const timer = setTimeout(() => {
            done();
            reject(new Error("Login timed out. Is this page's origin on the OAuth app's allowed domains?"));
        }, 120_000);
        window.addEventListener("message", onMessage);
        frame.src = url;
        document.body.appendChild(frame);
    });
}

const HOSTED_LOGIN_REDIRECT_URI = "https://www.swaprus.co.uk/login.html";
const HOSTED_LOGIN_STORAGE_KEY = "swaprus_hosted_login";
function safeReturnPath(value) {
    return typeof value === "string" && value.startsWith("/") && !value.startsWith("//") ? value : "/profile.html";
}
export async function startHostedLogin(returnTo = "/profile.html") {
    const { verifier, challenge } = await pkce();
    const state = randomString();
    const redirectUri = HOSTED_LOGIN_REDIRECT_URI;
    localStorage.setItem(HOSTED_LOGIN_STORAGE_KEY, JSON.stringify({
        verifier,
        state,
        redirectUri,
        returnTo: safeReturnPath(returnTo),
    }));
    const result = await wixRequest(REDIRECT_SESSION, {
        body: {
            auth: {
                authRequest: {
                    clientId: WIX_CLIENT_ID,
                    redirectUri,
                    codeChallenge: challenge,
                    codeChallengeMethod: "S256",
                    responseMode: "fragment",
                    responseType: "code",
                    scope: "offline_access",
                    state,
                },
            },
        },
    });
    const url = result?.redirectSession?.fullUrl;
    if (!url) throw new Error("Wix did not return a secure login link. Please try again.");
    return url;
}
export async function completeHostedLogin() {
    const fragment = new URLSearchParams(location.hash.slice(1));
    const code = fragment.get("code");
    const returnedState = fragment.get("state");
    const error = fragment.get("error_description") || fragment.get("error");
    if (!code && !error) return null;
    const raw = localStorage.getItem(HOSTED_LOGIN_STORAGE_KEY);
    localStorage.removeItem(HOSTED_LOGIN_STORAGE_KEY);
    history.replaceState(null, "", location.pathname + location.search);
    if (error) throw new Error("Wix sign-in was not completed: " + error);
    if (!raw) throw new Error("Your sign-in session expired. Please start again.");
    const saved = JSON.parse(raw);
    if (!returnedState || returnedState !== saved.state) throw new Error("The sign-in security check did not match. Please try again.");
    const tokens = await mintTokens({
        grantType: "authorization_code",
        code,
        codeVerifier: saved.verifier,
        redirectUri: saved.redirectUri,
    }, "member");
    setTokens(tokens);
    return safeReturnPath(saved.returnTo);
}

// PKCE: a 43-char base64url verifier, its SHA-256 as the S256 challenge. Web Crypto (browser + Node).
function base64url(bytes) {
    let s = "";
    for (const b of bytes)
        s += String.fromCharCode(b);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function randomString() {
    return base64url(crypto.getRandomValues(new Uint8Array(32)));
}
async function pkce() {
    const verifier = randomString();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    return { verifier, challenge: base64url(new Uint8Array(digest)) };
}
