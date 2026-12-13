const {createHmac, randomBytes} = require('node:crypto');

function createLoginGuard(options = {}) {
  const windowMs = options.windowMs ?? 15 * 60 * 1000;
  const accountLimit = options.accountLimit ?? 8;
  const ipLimit = options.ipLimit ?? 40;
  const now = options.now || (() => Date.now());
  const capacity = options.capacity ?? 10_000;
  const reserveSize = options.reserveSize ?? 1024;
  const secret = randomBytes(32);
  const sweepInterval = Math.min(windowMs, 60_000);

  function counters(limit) {
    const main = new Map();
    const reserve = new Array(reserveSize);
    let nextSweep = now() + sweepInterval;
    let firstExpiry = Infinity;

    // Fixed-size keys also keep the reserve mapping private to this process.
    function digest(value) {
      return createHmac('sha256', secret).update(value, 'utf16le').digest('hex');
    }

    function clean(time) {
      // Main windows are fixed, so insertion order is also expiry order.
      if (time >= firstExpiry) {
        firstExpiry = Infinity;
        for (const [key, row] of main) {
          if (row.until > time) {
            firstExpiry = row.until;
            break;
          }
          main.delete(key);
        }
      }
      if (time >= nextSweep) {
        for (let i = 0; i < reserve.length; i++) {
          if (reserve[i]?.until <= time) reserve[i] = undefined;
        }
        nextSweep = time + sweepInterval;
      }
    }

    function check(value, time, failed) {
      clean(time);
      const key = digest(value);
      let row = main.get(key);
      if (row && row.until <= time) {
        main.delete(key);
        row = undefined;
      }
      if (!row) {
        // Keep using a live reserve slot even when main has space again.
        const index = parseInt(key.slice(0, 8), 16) % reserveSize;
        row = reserve[index];
        if (row && row.until <= time) {
          reserve[index] = undefined;
          row = undefined;
        }
        if (!row) {
          if (!failed) return 0;
          row = {n: 0, until: time + windowMs, owner: key};
          if (main.size < capacity) {
            main.set(key, row);
            firstExpiry = Math.min(firstExpiry, row.until);
          } else {
            reserve[index] = row;
          }
        }
      }
      if (failed && row.n < limit) {
        row.n++;
        if (row.owner !== key) {
          // A late collision must not lose recent failures at the first key's deadline.
          row.owner = null;
          row.until = time + windowMs;
        }
      }
      return row.n >= limit ? row.until - time : 0;
    }

    return {check, clear: value => main.delete(digest(value))};
  }

  const accounts = counters(accountLimit);
  const ips = counters(ipLimit);
  const loginKey = login => String(login || '').trim().toLowerCase();

  function evaluate(ip, login, failed) {
    const time = now();
    const retryMs = Math.max(
      accounts.check(loginKey(login), time, failed),
      ips.check(ip || 'unknown', time, failed),
    );
    return retryMs > 0 ? {locked: true, retryMs} : {locked: false};
  }

  function success(login) {
    accounts.clear(loginKey(login));
  }

  return {
    status: (ip, login) => evaluate(ip, login, false),
    fail: (ip, login) => evaluate(ip, login, true),
    success,
  };
}

const LOCK_MESSAGE = 'Слишком много неверных попыток. Подождите 15 минут и попробуйте снова.';

module.exports = {createLoginGuard, LOCK_MESSAGE};
