import crypto from 'node:crypto';
import { db, hashPassword } from './db.mjs';
import { parseCookies, SESSION_SECRET_VALUE, signCustomToken, verifyCustomToken } from './auth.mjs';
import { getSettings, logAudit, uid } from './workflow.mjs';

export const SSO_TX_COOKIE = 'meetgov_sso_tx';

const discoveryCache = new Map(); // issuer -> { doc, fetchedAt }
const jwksCache = new Map(); // jwksUri -> { keys, fetchedAt }
const CACHE_TTL_MS = 60 * 60 * 1000;

function base64UrlSha256(str) {
  return crypto.createHash('sha256').update(str).digest('base64url');
}

function getBaseUrl(req, settings) {
  const configured = (settings.public_app_url || '').trim().replace(/\/+$/, '');
  if (configured) return configured;
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  return `${proto}://${req.get('host')}`;
}

export function getSsoProviderConfig(provider) {
  const s = getSettings();
  if (provider === 'microsoft') {
    const tenantId = (process.env.MICROSOFT_TENANT_ID || s.microsoft_tenant_id || 'common').trim() || 'common';
    const clientId = (process.env.MICROSOFT_CLIENT_ID || s.microsoft_client_id || '').trim();
    const clientSecret = (process.env.MICROSOFT_CLIENT_SECRET || s.microsoft_client_secret || '').trim();
    const allowedDomain = (process.env.MICROSOFT_ALLOWED_DOMAIN || process.env.SSO_ALLOWED_DOMAIN || s.microsoft_allowed_domain || '')
      .trim()
      .toLowerCase();
    const enabled = Boolean(
      (Number(s.microsoft_enabled) === 1 || (process.env.MICROSOFT_CLIENT_ID && process.env.MICROSOFT_CLIENT_SECRET)) &&
        clientId &&
        clientSecret
    );
    return {
      provider: 'microsoft',
      label: 'Microsoft',
      issuer: `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/v2.0`,
      tenantId,
      clientId,
      clientSecret,
      allowedDomain,
      scope: 'openid profile email',
      enabled,
    };
  }

  if (provider === 'oidc') {
    const issuer = (process.env.OIDC_ISSUER || s.oidc_issuer || '').trim().replace(/\/+$/, '');
    const clientId = (process.env.OIDC_CLIENT_ID || s.oidc_client_id || '').trim();
    const clientSecret = (process.env.OIDC_CLIENT_SECRET || s.oidc_client_secret || '').trim();
    const label = (process.env.OIDC_LABEL || s.oidc_label || 'Company SSO').trim() || 'Company SSO';
    const allowedDomain = (process.env.OIDC_ALLOWED_DOMAIN || process.env.SSO_ALLOWED_DOMAIN || s.oidc_allowed_domain || '')
      .trim()
      .toLowerCase();
    const enabled = Boolean(
      (Number(s.oidc_enabled) === 1 || (process.env.OIDC_ISSUER && process.env.OIDC_CLIENT_ID && process.env.OIDC_CLIENT_SECRET)) &&
        issuer &&
        clientId &&
        clientSecret
    );
    return {
      provider: 'oidc',
      label,
      issuer,
      clientId,
      clientSecret,
      allowedDomain,
      scope: 'openid profile email',
      enabled,
    };
  }

  return null;
}

async function fetchDiscovery(issuer) {
  const cached = discoveryCache.get(issuer);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.doc;
  }
  const url = `${issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!resp.ok) {
    throw new Error(`Could not load OIDC discovery metadata (${resp.status}).`);
  }
  const doc = await resp.json();
  if (!doc.authorization_endpoint || !doc.token_endpoint || !doc.jwks_uri) {
    throw new Error('OIDC discovery metadata is missing required endpoints.');
  }
  discoveryCache.set(issuer, { doc, fetchedAt: Date.now() });
  return doc;
}

async function fetchJwks(jwksUri, forceRefresh = false) {
  const cached = jwksCache.get(jwksUri);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.keys;
  }
  const resp = await fetch(jwksUri, { signal: AbortSignal.timeout(8000) });
  if (!resp.ok) {
    throw new Error(`Could not fetch SSO signing keys (${resp.status}).`);
  }
  const data = await resp.json();
  const keys = Array.isArray(data.keys) ? data.keys : [];
  jwksCache.set(jwksUri, { keys, fetchedAt: Date.now() });
  return keys;
}

function decodeJwtParts(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('Malformed ID token.');
  const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  const signature = Buffer.from(parts[2], 'base64url');
  const signingInput = `${parts[0]}.${parts[1]}`;
  return { header, payload, signature, signingInput };
}

async function verifyIdToken(idToken, { jwksUri, clientId, expectedIssuer, expectedNonce, provider }) {
  const { header, payload, signature, signingInput } = decodeJwtParts(idToken);
  const algMap = {
    RS256: 'RSA-SHA256',
    RS384: 'RSA-SHA384',
    RS512: 'RSA-SHA512',
    ES256: 'SHA256',
    ES384: 'SHA384',
  };
  const nodeAlg = algMap[header.alg];
  if (!nodeAlg) {
    throw new Error(`Unsupported ID token algorithm: ${header.alg}`);
  }

  let keys = await fetchJwks(jwksUri, false);
  let jwk = keys.find((k) => k.kid === header.kid && (!k.use || k.use === 'sig'));
  if (!jwk) {
    keys = await fetchJwks(jwksUri, true);
    jwk = keys.find((k) => k.kid === header.kid && (!k.use || k.use === 'sig'));
  }
  if (!jwk) {
    throw new Error('Could not find matching signing key for ID token.');
  }

  const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const verifier = crypto.createVerify(nodeAlg);
  verifier.update(signingInput);
  verifier.end();
  const isSigValid = verifier.verify(
    header.alg.startsWith('ES') ? { key: publicKey, dsaEncoding: 'ieee-p1363' } : publicKey,
    signature
  );
  if (!isSigValid) {
    throw new Error('ID token signature verification failed.');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || nowSec >= payload.exp + 60) {
    throw new Error('SSO ID token has expired.');
  }

  const audMatches = Array.isArray(payload.aud) ? payload.aud.includes(clientId) : payload.aud === clientId;
  if (!audMatches) {
    throw new Error('SSO ID token audience does not match Client ID.');
  }

  if (expectedNonce && payload.nonce !== expectedNonce) {
    throw new Error('SSO nonce mismatch (possible replay attack).');
  }

  // Microsoft multi-tenant "common" / "organizations" / "consumers" issuers contain the user's real {tid}
  if (provider === 'microsoft') {
    const iss = String(payload.iss || '');
    const validMsIss =
      iss.startsWith('https://login.microsoftonline.com/') && iss.endsWith('/v2.0');
    if (!validMsIss) {
      throw new Error('Invalid Microsoft token issuer.');
    }
  } else if (expectedIssuer) {
    const cleanIss = String(payload.iss || '').replace(/\/+$/, '');
    if (cleanIss !== expectedIssuer.replace(/\/+$/, '')) {
      throw new Error('SSO token issuer does not match configured Issuer URL.');
    }
  }

  return payload;
}

export function setSsoTxCookie(res, txData) {
  const token = signCustomToken(txData, 10 * 60 * 1000);
  const isProd = process.env.NODE_ENV === 'production';
  const attrs = [
    `${SSO_TX_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=600',
    ...(isProd ? ['Secure'] : []),
  ];
  res.append('Set-Cookie', attrs.join('; '));
}

export function clearSsoTxCookie(res) {
  const isProd = process.env.NODE_ENV === 'production';
  const attrs = [
    `${SSO_TX_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
    ...(isProd ? ['Secure'] : []),
  ];
  res.append('Set-Cookie', attrs.join('; '));
}

export async function beginSsoRedirect(req, res, provider) {
  const cfg = getSsoProviderConfig(provider);
  if (!cfg || !cfg.enabled) {
    return res.redirect(`/?sso_error=${encodeURIComponent(`${provider.toUpperCase()} SSO is not configured yet.`)}`);
  }

  try {
    const settings = getSettings();
    const doc = await fetchDiscovery(cfg.issuer);
    const baseUrl = getBaseUrl(req, settings);
    const redirectUri = `${baseUrl}/api/auth/sso/${provider}/callback`;

    const state = crypto.randomBytes(16).toString('base64url');
    const nonce = crypto.randomBytes(16).toString('base64url');
    const codeVerifier = crypto.randomBytes(32).toString('base64url');
    const codeChallenge = base64UrlSha256(codeVerifier);

    setSsoTxCookie(res, { state, nonce, codeVerifier, provider, redirectUri });

    const params = new URLSearchParams({
      response_type: 'code',
      client_id: cfg.clientId,
      redirect_uri: redirectUri,
      scope: cfg.scope,
      state,
      nonce,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    });

    if (provider === 'microsoft' && cfg.allowedDomain) {
      params.set('domain_hint', cfg.allowedDomain);
    }

    return res.redirect(`${doc.authorization_endpoint}?${params.toString()}`);
  } catch (err) {
    return res.redirect(`/?sso_error=${encodeURIComponent(err?.message || 'Failed to start SSO sign-in.')}`);
  }
}

export function provisionOrFindSsoUser({ email, name, picture, allowedDomain, provider }) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    throw new Error('SSO provider did not return a valid email address.');
  }

  if (allowedDomain) {
    const domain = cleanEmail.split('@')[1] || '';
    if (domain !== allowedDomain.toLowerCase()) {
      throw new Error(`Only @${allowedDomain} accounts are allowed in this workspace.`);
    }
  }

  let user = db.prepare('SELECT * FROM users WHERE LOWER(email) = LOWER(?)').get(cleanEmail);
  if (!user) {
    const totalUsers = db.prepare('SELECT COUNT(*) AS cnt FROM users').get().cnt;
    let defaultDept = db.prepare("SELECT id, hod_user_id FROM departments WHERE code != 'MANAGE' ORDER BY name ASC LIMIT 1").get()
      || db.prepare('SELECT id, hod_user_id FROM departments LIMIT 1').get();
    if (!defaultDept) {
      const deptId = uid('dept');
      db.prepare("INSERT INTO departments (id, name, code, hod_user_id) VALUES (?, 'Management', 'MGMT', NULL)").run(deptId);
      defaultDept = { id: deptId, hod_user_id: null };
    }
    const newUserId = uid('u');
    const role = totalUsers === 0 ? 'GM' : 'Member';
    const title = totalUsers === 0 ? 'General Manager (Superadmin)' : 'Team Member';
    const displayName = String(name || cleanEmail.split('@')[0]).trim();
    db.prepare(`
      INSERT INTO users (id, name, email, password_hash, title, org_role, department_id, manager_id, avatar_color, avatar_url)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, '#0E72ED', ?)
    `).run(
      newUserId,
      displayName,
      cleanEmail,
      hashPassword(uid('sso')),
      title,
      role,
      defaultDept.id,
      totalUsers === 0 ? null : defaultDept.hod_user_id || null,
      picture || null
    );
    if (totalUsers === 0) {
      db.prepare('UPDATE departments SET hod_user_id = ? WHERE id = ?').run(newUserId, defaultDept.id);
    }
    user = db.prepare('SELECT * FROM users WHERE id = ?').get(newUserId);
  } else if (picture && user.avatar_url !== picture) {
    db.prepare('UPDATE users SET avatar_url = ? WHERE id = ?').run(picture, user.id);
    user.avatar_url = picture;
  }

  logAudit('user', user.id, user.id, 'sso_login', { provider });
  return user;
}

export async function handleSsoCallback(req, res, provider, setSessionCookieFn) {
  const { code, state, error, error_description } = req.query || {};
  clearSsoTxCookie(res);

  if (error) {
    return res.redirect(`/?sso_error=${encodeURIComponent(String(error_description || error))}`);
  }
  const cookies = parseCookies(req.headers.cookie || '');
  const tx = verifyCustomToken(cookies[SSO_TX_COOKIE]);
  if (!tx || tx.provider !== provider || !state || tx.state !== state) {
    return res.redirect(`/?sso_error=${encodeURIComponent('Invalid or expired SSO session. Please try signing in again.')}`);
  }
  if (!code) {
    return res.redirect(`/?sso_error=${encodeURIComponent('Missing authorization code from SSO provider.')}`);
  }

  const cfg = getSsoProviderConfig(provider);
  if (!cfg || !cfg.enabled) {
    return res.redirect(`/?sso_error=${encodeURIComponent('SSO provider is no longer enabled.')}`);
  }

  try {
    const doc = await fetchDiscovery(cfg.issuer);
    const tokenResp = await fetch(doc.token_endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: String(code),
        redirect_uri: tx.redirectUri,
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        code_verifier: tx.codeVerifier,
      }),
      signal: AbortSignal.timeout(10000),
    });
    const tokenData = await tokenResp.json();
    if (!tokenResp.ok || !tokenData.id_token) {
      throw new Error(tokenData.error_description || tokenData.error || 'Token exchange failed.');
    }

    const claims = await verifyIdToken(tokenData.id_token, {
      jwksUri: doc.jwks_uri,
      clientId: cfg.clientId,
      expectedIssuer: doc.issuer || cfg.issuer,
      expectedNonce: tx.nonce,
      provider,
    });

    if (claims.email_verified === false) {
      throw new Error('Your SSO account email is not verified.');
    }

    const email = claims.email || claims.preferred_username || claims.upn;
    const name = claims.name || [claims.given_name, claims.family_name].filter(Boolean).join(' ') || undefined;
    const picture = claims.picture || null;

    const user = provisionOrFindSsoUser({
      email,
      name,
      picture,
      allowedDomain: cfg.allowedDomain,
      provider,
    });

    setSessionCookieFn(res, user.id);
    return res.redirect('/');
  } catch (err) {
    return res.redirect(`/?sso_error=${encodeURIComponent(err?.message || 'SSO sign-in failed.')}`);
  }
}

export { SESSION_SECRET_VALUE };
