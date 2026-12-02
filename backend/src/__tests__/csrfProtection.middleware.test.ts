import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import {
  csrfProtection,
  getOrCreateCsrfToken,
} from '../middleware/csrfProtection';

/**
 * `validateCsrfToken` compares the submitted token with the stored one via
 * `crypto.timingSafeEqual`, which throws when the two Buffers have different
 * lengths. The token comes entirely from the request (`x-csrf-token`), so an
 * attacker controls that length. Before the length guard this turned a normal
 * invalid-token 403 into an uncaught RangeError / 500.
 *
 * The middleware is the only public entry to that comparison, so the test
 * drives it with a hand-built Express request and asserts the observable
 * contract: a wrong-length token is rejected with 403 and `next()` is never
 * reached — it must not throw.
 */
describe('csrfProtection middleware', () => {
  // The session id is a hash of ip+userAgent. Keep both fixed so a token
  // created by getOrCreateCsrfToken is stored under the same key the
  // middleware computes.
  const ip = '127.0.0.1';
  const userAgent = 'csrf-length-guard-test';
  // Mirror getSessionId's fallback hash so pre-seeding the store uses the same
  // key the middleware computes from the request.
  const sessionId = crypto
    .createHash('sha256')
    .update(`${ip}-${userAgent}`)
    .digest('hex');

  function makeReq(token: string | undefined): Request {
    return {
      method: 'POST',
      ip,
      headers: {
        'user-agent': userAgent,
        ...(token !== undefined ? { 'x-csrf-token': token } : {}),
      },
    } as unknown as Request;
  }

  function makeRes() {
    const res: Partial<Response> = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
      setHeader: jest.fn().mockReturnThis(),
    };
    return res as Response & {
      status: jest.Mock;
      json: jest.Mock;
    };
  }

  it('accepts the exact stored token of matching length', () => {
    const token = getOrCreateCsrfToken(sessionId);
    const req = makeReq(token);
    const res = makeRes();
    const next = jest.fn() as NextFunction;

    expect(() => csrfProtection(req, res, next)).not.toThrow();
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  it('returns 403 for a wrong-length token instead of throwing', () => {
    getOrCreateCsrfToken(sessionId); // stored token is 64 hex chars
    const req = makeReq('short'); // attacker-controlled, wrong length
    const res = makeRes();
    const next = jest.fn() as NextFunction;

    expect(() => csrfProtection(req, res, next)).not.toThrow();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'CSRF_TOKEN_INVALID' })
    );
    expect(next).not.toHaveBeenCalled();
  });

  it('returns 403 for a longer-than-expected token instead of throwing', () => {
    getOrCreateCsrfToken(sessionId);
    const req = makeReq('a'.repeat(128));
    const res = makeRes();
    const next = jest.fn() as NextFunction;

    expect(() => csrfProtection(req, res, next)).not.toThrow();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'CSRF_TOKEN_INVALID' })
    );
    expect(next).not.toHaveBeenCalled();
  });
});
