// A date adapter for the Chart.js time scale, with IANA timezone support and
// no dependencies.
//
// Like hydrate.js, installDateAdapter runs both in Node and in the browser
// (html.js inlines it via toString()), so a chart's time labels come out the
// same in a PNG and in the interactive page. It must stay self-contained.
//
// Timestamps are absolute (milliseconds since 1970 UTC). The timezone only
// decides how they are shown and where day/month boundaries fall. It comes
// from the scale's `adapters.date.timeZone` option and defaults to UTC.

export function installDateAdapter(adapters) {
  var SECOND = 1000;
  var MINUTE = 60 * SECOND;
  var HOUR = 60 * MINUTE;
  var DAY = 24 * HOUR;
  var FIXED = { millisecond: 1, second: SECOND, minute: MINUTE, hour: HOUR };
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  var WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var zones = {};

  function zoneFormatter(tz) {
    if (!zones[tz]) {
      zones[tz] = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        hourCycle: 'h23',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: 'numeric',
        minute: 'numeric',
        second: 'numeric',
      });
    }
    return zones[tz];
  }

  // Milliseconds to add to an absolute time to get the wall-clock time in tz.
  function offsetAt(t, tz) {
    if (!tz || tz === 'UTC') return 0;
    var parts = zoneFormatter(tz).formatToParts(new Date(t));
    var v = {};
    for (var i = 0; i < parts.length; i++) v[parts[i].type] = parts[i].value;
    var asUtc = Date.UTC(+v.year, +v.month - 1, +v.day, +v.hour % 24, +v.minute, +v.second);
    var whole = t - (((t % 1000) + 1000) % 1000);
    return asUtc - whole;
  }

  // Wall-clock time in tz, held in a number read with the UTC getters.
  function toWall(t, tz) {
    return t + offsetAt(t, tz);
  }

  function fromWall(w, tz) {
    if (!tz || tz === 'UTC') return w;
    var guess = w - offsetAt(w, tz);
    return w - offsetAt(guess, tz);
  }

  var ISO = /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?(?:[T ](\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d{1,9}))?)?)?\s*(Z|UTC|[+-]\d{2}(?::?\d{2})?)?$/i;

  // ISO 8601 strings ("2026-12-11", "2026-12-11 14:30", "2026-12-11T14:30:05Z",
  // "...+02:00"), Date objects and millisecond numbers. A string without an
  // offset is a wall-clock time in tz. Anything else gives null.
  function parseTime(value, tz) {
    if (value === null || value === undefined) return null;
    if (typeof value === 'number') return isFinite(value) ? value : null;
    if (value instanceof Date) return isNaN(value.getTime()) ? null : value.getTime();
    if (typeof value !== 'string') return null;
    var m = ISO.exec(value.trim());
    if (!m) return null;
    var month = +m[2];
    var day = m[3] ? +m[3] : 1;
    var hour = m[4] ? +m[4] : 0;
    var minute = m[5] ? +m[5] : 0;
    var second = m[6] ? +m[6] : 0;
    var ms = m[7] ? Math.round(+('0.' + m[7]) * 1000) : 0;
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 24 || minute > 59 || second > 60) return null;
    var wall = Date.UTC(+m[1], month - 1, day, hour, minute, second, ms);
    var check = new Date(Date.UTC(+m[1], month - 1, day));
    if (check.getUTCMonth() !== month - 1) return null; // e.g. Feb 30
    var zone = m[8];
    if (!zone) return fromWall(wall, tz);
    if (/^(Z|UTC)$/i.test(zone)) return wall;
    var sign = zone[0] === '-' ? -1 : 1;
    var digits = zone.slice(1).replace(':', '');
    var offset = (+digits.slice(0, 2) * 60 + (digits.length > 2 ? +digits.slice(2, 4) : 0)) * MINUTE;
    return wall - sign * offset;
  }

  function pad(n, width) {
    var s = String(Math.abs(n));
    while (s.length < width) s = '0' + s;
    return s;
  }

  // Tokens: yyyy yy MMMM MMM MM M dd d EEE HH H hh h mm ss SSS a q, and
  // 'quoted text' copied as is.
  var TOKENS = /'[^']*'|yyyy|yy|MMMM|MMM|MM|M|EEE|dd|d|HH|H|hh|h|mm|ss|SSS|a|q/g;

  function formatTime(t, pattern, tz) {
    var d = new Date(toWall(t, tz));
    return pattern.replace(TOKENS, function (token) {
      switch (token) {
        case 'yyyy': return String(d.getUTCFullYear());
        case 'yy': return pad(d.getUTCFullYear() % 100, 2);
        case 'MMMM': return MONTHS[d.getUTCMonth()];
        case 'MMM': return MONTHS[d.getUTCMonth()].slice(0, 3);
        case 'MM': return pad(d.getUTCMonth() + 1, 2);
        case 'M': return String(d.getUTCMonth() + 1);
        case 'EEE': return WEEKDAYS[d.getUTCDay()];
        case 'dd': return pad(d.getUTCDate(), 2);
        case 'd': return String(d.getUTCDate());
        case 'HH': return pad(d.getUTCHours(), 2);
        case 'H': return String(d.getUTCHours());
        case 'hh': return pad(d.getUTCHours() % 12 || 12, 2);
        case 'h': return String(d.getUTCHours() % 12 || 12);
        case 'mm': return pad(d.getUTCMinutes(), 2);
        case 'ss': return pad(d.getUTCSeconds(), 2);
        case 'SSS': return pad(d.getUTCMilliseconds(), 3);
        case 'a': return d.getUTCHours() < 12 ? 'AM' : 'PM';
        case 'q': return String(Math.floor(d.getUTCMonth() / 3) + 1);
        default: return token.slice(1, -1);
      }
    });
  }

  // Calendar arithmetic is done on wall-clock time so that "one day later"
  // and "start of the month" respect the timezone, including DST changes.
  function addTime(t, amount, unit, tz) {
    if (FIXED[unit]) return t + amount * FIXED[unit];
    var d = new Date(toWall(t, tz));
    if (unit === 'day') d.setUTCDate(d.getUTCDate() + amount);
    else if (unit === 'week' || unit === 'isoWeek') d.setUTCDate(d.getUTCDate() + amount * 7);
    else if (unit === 'month' || unit === 'quarter' || unit === 'year') {
      var months = unit === 'month' ? amount : unit === 'quarter' ? amount * 3 : amount * 12;
      var day = d.getUTCDate();
      d.setUTCDate(1);
      d.setUTCMonth(d.getUTCMonth() + months);
      var last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
      d.setUTCDate(Math.min(day, last));
    } else return t;
    return fromWall(d.getTime(), tz);
  }

  function startOfTime(t, unit, weekday, tz) {
    if (unit === 'millisecond') return t;
    if (unit === 'second') return t - (((t % SECOND) + SECOND) % SECOND);
    var d = new Date(toWall(t, tz));
    switch (unit) {
      case 'minute': d.setUTCSeconds(0, 0); break;
      case 'hour': d.setUTCMinutes(0, 0, 0); break;
      case 'day': d.setUTCHours(0, 0, 0, 0); break;
      case 'week':
      case 'isoWeek': {
        var first = unit === 'isoWeek' && typeof weekday === 'number' ? weekday % 7 : 0;
        d.setUTCHours(0, 0, 0, 0);
        d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() - first + 7) % 7));
        break;
      }
      case 'month': d.setUTCHours(0, 0, 0, 0); d.setUTCDate(1); break;
      case 'quarter': d.setUTCHours(0, 0, 0, 0); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - (d.getUTCMonth() % 3)); break;
      case 'year': d.setUTCHours(0, 0, 0, 0); d.setUTCMonth(0, 1); break;
      default: return t;
    }
    return fromWall(d.getTime(), tz);
  }

  function diffTime(max, min, unit, tz) {
    if (FIXED[unit]) return Math.trunc((max - min) / FIXED[unit]);
    var a = new Date(toWall(max, tz));
    var b = new Date(toWall(min, tz));
    if (unit === 'day') return Math.trunc((a - b) / DAY);
    if (unit === 'week' || unit === 'isoWeek') return Math.trunc((a - b) / (7 * DAY));
    var months = (a.getUTCFullYear() - b.getUTCFullYear()) * 12 + (a.getUTCMonth() - b.getUTCMonth());
    var restA = a - Date.UTC(a.getUTCFullYear(), a.getUTCMonth(), 1);
    var restB = b - Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), 1);
    if (months > 0 && restA < restB) months--;
    else if (months < 0 && restA > restB) months++;
    if (unit === 'month') return months;
    if (unit === 'quarter') return Math.trunc(months / 3);
    if (unit === 'year') return Math.trunc(months / 12);
    return 0;
  }

  var api = { parse: parseTime, format: formatTime, toWall: toWall, fromWall: fromWall };

  if (adapters && adapters._date) {
    adapters._date.override({
      _id: 'graph-mcp',
      formats: function () {
        return {
          datetime: 'MMM d, yyyy, HH:mm:ss',
          millisecond: 'HH:mm:ss.SSS',
          second: 'HH:mm:ss',
          minute: 'HH:mm',
          hour: 'HH:mm',
          day: 'MMM d',
          week: 'MMM d',
          month: 'MMM yyyy',
          quarter: "'Q'q yyyy",
          year: 'yyyy',
        };
      },
      parse: function (value) {
        return parseTime(value, this.options.timeZone);
      },
      format: function (time, pattern) {
        return formatTime(time, pattern, this.options.timeZone);
      },
      add: function (time, amount, unit) {
        return addTime(time, amount, unit, this.options.timeZone);
      },
      diff: function (max, min, unit) {
        return diffTime(max, min, unit, this.options.timeZone);
      },
      startOf: function (time, unit, weekday) {
        return startOfTime(time, unit, weekday, this.options.timeZone);
      },
      endOf: function (time, unit) {
        return addTime(startOfTime(time, unit, 1, this.options.timeZone), 1, unit, this.options.timeZone) - 1;
      },
    });
  }
  return api;
}

// The same functions for server-side use (validating input, choosing formats).
export const timeApi = installDateAdapter(null);

export function isTimeZone(name) {
  if (typeof name !== 'string' || name.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name });
    return true;
  } catch {
    return false;
  }
}
