import { ExecutionContext, HttpException } from '@nestjs/common';
import { LoginRateLimitGuard } from './login-rate-limit.guard';

describe('LoginRateLimitGuard', () => {
  let guard: LoginRateLimitGuard;
  let setHeader: jest.Mock;
  let now: number;

  function attempt(body: unknown, ip = '192.0.2.1') {
    return guard.canActivate({
      switchToHttp: () => ({
        getRequest: () => ({ body, ip }),
        getResponse: () => ({ setHeader }),
      }),
    } as unknown as ExecutionContext);
  }

  function expectRateLimited(request: () => boolean) {
    try {
      request();
      throw new Error('Expected the login attempt to be rate limited');
    } catch (error) {
      expect(error).toBeInstanceOf(HttpException);
      expect((error as HttpException).getStatus()).toBe(429);
    }
  }

  beforeEach(() => {
    guard = new LoginRateLimitGuard();
    setHeader = jest.fn();
    now = 0;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('shares the limit across IPs, username casing, and the account email alias', () => {
    for (let attemptNumber = 1; attemptNumber <= 8; attemptNumber += 1) {
      const email =
        attemptNumber % 2 ? ' DHTPHU ' : 'dhtphu@itbestseller.invalid';
      expect(attempt({ email }, `192.0.2.${attemptNumber}`)).toBe(true);
    }

    now = 1_001;
    expectRateLimited(() =>
      attempt({ email: `${' '.repeat(180)}dhtphu` }, '192.0.2.9'),
    );
    expect(setHeader).toHaveBeenCalledWith('Retry-After', '59');
    expect(attempt({ email: 'ntbtram' }, '192.0.2.9')).toBe(true);
  });

  it('shares the IP limit across different identifiers and malformed requests', () => {
    for (let attemptNumber = 1; attemptNumber <= 148; attemptNumber += 1) {
      expect(attempt({ email: `staff${attemptNumber}` })).toBe(true);
    }

    expect(attempt(null)).toBe(true);
    expect(attempt({ email: ['staff149'] })).toBe(true);
    expectRateLimited(() => attempt({ email: 'unseen' }));
    expect(attempt({ email: 'unseen' }, '192.0.2.2')).toBe(true);
  });

  it('allows new attempts after the window expires', () => {
    for (let attemptNumber = 1; attemptNumber <= 8; attemptNumber += 1) {
      expect(attempt({ email: 'dhtphu' })).toBe(true);
    }

    now = 59_999;
    expectRateLimited(() => attempt({ email: 'dhtphu' }));
    expect(setHeader).toHaveBeenCalledWith('Retry-After', '1');

    now = 60_000;
    expect(attempt({ email: 'dhtphu' })).toBe(true);
  });

  it('caps tracked keys and admits new keys after expired entries are removed', () => {
    for (let index = 0; index < 5_000; index += 1) {
      attempt({ email: `staff${index}` }, `2001:db8::${index.toString(16)}`);
    }

    expectRateLimited(() => attempt({ email: 'dhtphu' }));
    expect(setHeader).toHaveBeenCalledWith('Retry-After', '60');

    now = 60_000;
    expect(attempt({ email: 'dhtphu' })).toBe(true);
  });
});
