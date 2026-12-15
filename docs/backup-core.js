/* Run backup formats, inspection and comparison. No storage writes and no automatic choice of a version. */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.BackupCore = api;
})(typeof window === 'object' ? window : null, function () {
  'use strict';

  const FORMAT = 'buzztree-timesheet-run';
  const VERSION = 1;
  const OWN = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
  const BLOCKED_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
  const WRAPPER_KEYS = new Set(['state', 'period', 'device', 'cloud', 'format', 'version', 'source', 'roster', 'exportedAt', 'scope']);
  const FILE_STATE_KEYS = new Set(['_period', '_export']);
  const DAY_CODES = new Set(['W', 'A', 'S', 'L', 'F', 'R', 'NW', 'PW', 'SUN', 'PH', 'PHW']);
  const LOCKED_DEFAULTS = new Set(['PW', 'R', 'NW', 'SUN']);
  const EXCLUDED = ['uploaded documents and signature images', 'permanent employee records', 'loan and fuel ledger', 'other payroll runs'];

  function object(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const proto = Object.getPrototypeOf(value);
    return proto === null || Object.getPrototypeOf(proto) === null;
  }

  /* Copy only JSON data, rejecting prototype keys at every depth before assigning any keys. */
  function copyJSON(value, path, seen, depth) {
    path = path || 'Backup'; seen = seen || new Set(); depth = depth || 0;
    if (depth > 80) throw new Error(path + ' is nested too deeply.');
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value !== 'object' || !value) throw new Error(path + ' must contain JSON values only.');
    if (!Array.isArray(value) && !object(value)) throw new Error(path + ' must be an ordinary JSON object.');
    if (seen.has(value)) throw new Error(path + ' contains a circular reference.');
    seen.add(value);
    const out = Array.isArray(value) ? [] : {};
    for (const key of Object.keys(value)) {
      if (BLOCKED_KEYS.has(key)) throw new Error(path + ' contains an unsafe key: ' + key + '.');
      out[key] = copyJSON(value[key], path + '.' + key, seen, depth + 1);
    }
    seen.delete(value);
    return out;
  }

  function timestamp(value) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8640000000000000 ? value : null;
  }

  function normalizeState(input) {
    if (!object(input)) throw new Error('The backup entries must be an object keyed by employee code, not a list.');
    const state = copyJSON(input, 'Entries');
    for (const key of Object.keys(state)) {
      if (FILE_STATE_KEYS.has(key)) { delete state[key]; continue; }
      if (WRAPPER_KEYS.has(key)) throw new Error('Entries contain another backup wrapper (' + key + '), not employee records.');
      if (!key.trim()) throw new Error('An employee record has an empty code.');
      if (key[0] !== '_') {
        const record = state[key];
        if (!object(record)) throw new Error('Employee ' + key + ' must contain an entry object.');
        // Older note-only records may omit the day map. An empty map records no attendance.
        if (!OWN(record, 'd')) record.d = {};
        for (const field of ['d', 'h', 'o15', 'o2']) {
          if (OWN(record, field) && !object(record[field])) throw new Error('Employee ' + key + ': ' + field + ' must be a date map.');
        }
        if (record.d) for (const day of Object.keys(record.d)) {
          if (!isoDate(day) || typeof record.d[day] !== 'string' || !DAY_CODES.has(record.d[day])) {
            throw new Error('Employee ' + key + ' has an invalid attendance entry for ' + day + '.');
          }
        }
        for (const field of ['h', 'o15', 'o2']) if (record[field]) {
          for (const day of Object.keys(record[field])) {
            const value = record[field][day];
            if (!isoDate(day) || (typeof value !== 'number' && typeof value !== 'string') ||
                (value !== '' && (!Number.isFinite(Number(value)) || Number(value) < 0))) {
              throw new Error('Employee ' + key + ' has an invalid hours entry for ' + day + '.');
            }
          }
        }
        if (OWN(record, 'done') && typeof record.done !== 'boolean') throw new Error('Employee ' + key + ' has an invalid review flag.');
      }
    }
    if (OWN(state, '_ts') && timestamp(state._ts) === null) throw new Error('The entries have an invalid saved timestamp.');
    for (const key of ['_ov', '_emp', '_sig', '_ded', '_sb', '_hold', '_employmentReview']) {
      if (OWN(state, key) && !object(state[key])) throw new Error(key + ' must be a record map.');
    }
    for (const key of ['_ov', '_emp', '_sig', '_ded', '_sb', '_employmentReview']) {
      if (state[key] && Object.values(state[key]).some(record => !object(record))) throw new Error(key + ' contains an invalid record.');
    }
    if (state._emp) for (const record of Object.values(state._emp)) {
      for (const field of ['hide', 'added', 'fx', 'np']) {
        if (OWN(record, field) && typeof record[field] !== 'boolean') throw new Error('Crew edit ' + field + ' must be true or false.');
      }
      for (const field of ['n', 't', 'why']) {
        if (OWN(record, field) && typeof record[field] !== 'string') throw new Error('Crew edit ' + field + ' must be text.');
      }
    }
    if (state._hold && Object.values(state._hold).some(reason => typeof reason !== 'string')) throw new Error('Payroll hold reasons must be text.');
    if (OWN(state, '_log') && !Array.isArray(state._log)) throw new Error('The audit log must be a list.');
    if (state._log && state._log.some(entry => !object(entry))) throw new Error('The audit log contains an invalid entry.');
    return state;
  }

  function isoDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const parsed = new Date(value + 'T00:00:00.000Z');
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  }

  function periodErrors(period) {
    if (!object(period)) return ['This file has no payroll-period identity. It can be inspected but cannot replace a run.'];
    const errors = [];
    if (typeof period.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(period.id)) errors.push('The payroll run ID is missing or invalid.');
    for (const field of ['start', 'end', 'payday']) if (!isoDate(period[field])) errors.push('The period ' + field + ' date is missing or invalid.');
    if (isoDate(period.start) && isoDate(period.end) && period.start > period.end) errors.push('The period ends before it starts.');
    if (!Array.isArray(period.days) || !period.days.length) {
      errors.push('The backup has no complete day grid to match against this run.');
      return errors;
    }
    if (period.days.length > 400) errors.push('The day grid is longer than a supported payroll period.');
    let previous = null;
    period.days.forEach((day, index) => {
      if (!object(day) || !isoDate(day.d) || !DAY_CODES.has(day.def)) {
        errors.push('The day grid has an invalid date or definition at row ' + (index + 1) + '.'); previous = null; return;
      }
      if (OWN(day, 'lock') && typeof day.lock !== 'boolean') errors.push('The day lock for ' + day.d + ' is invalid.');
      if (OWN(day, 'why') && typeof day.why !== 'string') errors.push('The day reason for ' + day.d + ' is invalid.');
      if (previous !== null && Date.parse(day.d + 'T00:00:00.000Z') - Date.parse(previous + 'T00:00:00.000Z') !== 86400000) {
        errors.push('The day grid has a gap, duplicate or out-of-order date at ' + day.d + '.');
      }
      previous = day.d;
    });
    if (period.days[0]?.d !== period.start || period.days[period.days.length - 1]?.d !== period.end) errors.push('The day grid does not cover the period start and end exactly.');
    return errors;
  }

  function periodCopy(value) {
    if (value === undefined || value === null) return null;
    if (!object(value)) throw new Error('Payroll period metadata must be an object.');
    return copyJSON(value, 'Period');
  }

  function summarize(input, fallbackTimestamp) {
    const state = normalizeState(input), codes = Object.keys(state).filter(key => key[0] !== '_');
    const stateTimestamp = timestamp(state._ts) ?? timestamp(fallbackTimestamp);
    const mapCount = key => object(state[key]) ? Object.keys(state[key]).length : 0;
    return {
      employeeRecords: codes.length,
      attendanceEntries: codes.reduce((n, key) => n + Object.keys(state[key].d || {}).length, 0),
      partialHoursEntries: codes.reduce((n, key) => n + Object.values(state[key].h || {}).filter(value => value !== '').length, 0),
      reviewedEmployees: codes.filter(key => state[key].done === true).length,
      signatures: mapCount('_sig'), deductions: mapCount('_ded'), standby: mapCount('_sb'),
      auditEntries: Array.isArray(state._log) ? state._log.length : 0,
      savedAt: stateTimestamp === null ? null : new Date(stateTimestamp).toISOString(),
      stateTimestamp
    };
  }

  function rosterCopy(value) {
    if (value === undefined || value === null) return null;
    const roster = copyJSON(value, 'Roster');
    if (!object(roster) || !Array.isArray(roster.emps) || (OWN(roster, 'standby') && !Array.isArray(roster.standby))) {
      throw new Error('The reference roster must contain an emps list and an optional standby list.');
    }
    if (roster.emps.some(person => !object(person) || typeof person.c !== 'string' || !person.c.trim())) throw new Error('The reference roster has an invalid employee code.');
    return roster;
  }

  function sourceCopy(value) {
    if (value === undefined || value === null) return {};
    if (!object(value)) throw new Error('Backup source metadata must be an object.');
    return copyJSON(value, 'Source');
  }

  function choice(id, label, period, input, source, roster, fallbackTimestamp) {
    const state = normalizeState(input), p = periodCopy(period), warnings = [];
    if (!p) warnings.push('No saved payroll period; inspection only.');
    if (roster) warnings.push('The crew list is reference material. Restoring entries does not replace the current crew list.');
    const topStamp = timestamp(fallbackTimestamp), ownStamp = timestamp(state._ts);
    if (topStamp !== null && ownStamp !== null && topStamp !== ownStamp) warnings.push('The file and entry timestamps differ. Timestamps do not establish which records are correct.');
    return {id, label, period: p, state, source: sourceCopy(source), roster: rosterCopy(roster), summary: summarize(state, fallbackTimestamp), warnings};
  }

  function inspect(input) {
    let value = input;
    if (typeof value === 'string') {
      try { value = JSON.parse(value.replace(/^\uFEFF/, '')); }
      catch (_) { throw new Error('This file is not valid JSON.'); }
    }
    if (!object(value)) throw new Error('A payroll backup must be a JSON object, not a list.');
    value = copyJSON(value);
    const warnings = ['Compare the entries with source records. A newer timestamp does not prove a version is correct.',
      'This run snapshot does not include uploaded documents, signature images, permanent employee records or the ledger.'];
    if (OWN(value, 'device') || OWN(value, 'cloud')) {
      if (!OWN(value, 'device') || !OWN(value, 'cloud') || !object(value.cloud) || !OWN(value.cloud, 'state')) throw new Error('This sync-recovery file is incomplete. Both device and cloud entries are required.');
      if (OWN(value, 'state') || OWN(value, '_period') || OWN(value, 'format')) throw new Error('This file mixes different backup formats.');
      if (Object.keys(value).some(key => !['period', 'device', 'cloud'].includes(key))) throw new Error('This sync-recovery file contains unexpected top-level fields.');
      const cloudSource = {kind: 'cloud-recovery'};
      if (OWN(value.cloud, 'by')) cloudSource.by = value.cloud.by;
      if (OWN(value.cloud, 'at')) cloudSource.at = value.cloud.at;
      return {kind: 'sync-recovery', requiresChoice: true, warnings, choices: [
        choice('device', 'Device recovery copy', value.period, value.device, {kind: 'device-recovery'}, null),
        choice('cloud', 'Cloud recovery copy', value.period, value.cloud.state, cloudSource, null, value.cloud._ts)
      ]};
    }
    if (OWN(value, 'format')) {
      if (value.format !== FORMAT || value.version !== VERSION) throw new Error('This backup format or version is not supported.');
      if (!OWN(value, 'state') || !OWN(value, 'period') || OWN(value, '_period')) throw new Error('This versioned backup is missing its entries or period, or mixes backup formats.');
      if (Object.keys(value).some(key => !['format', 'version', 'exportedAt', 'period', 'state', 'source', 'roster', 'scope', '_ts'].includes(key))) throw new Error('This versioned backup contains unexpected top-level fields.');
      if (typeof value.exportedAt !== 'string' || !Number.isFinite(Date.parse(value.exportedAt))) throw new Error('The backup export timestamp is missing or invalid.');
      const entry = choice('backup', 'Run backup', value.period, value.state, value.source, value.roster, value._ts);
      entry.exportedAt = value.exportedAt;
      return {kind: 'versioned', requiresChoice: false, warnings, choices: [entry]};
    }
    if (OWN(value, 'state') || OWN(value, 'period')) {
      if (!OWN(value, 'state') || !OWN(value, 'period') || OWN(value, '_period')) throw new Error('This autosave file is missing its entries or period, or mixes backup formats.');
      const unexpected = Object.keys(value).filter(key => !['_ts', 'period', 'state', 'by', 'at', 'source', 'roster'].includes(key));
      if (unexpected.length) throw new Error('This autosave file contains unexpected top-level fields: ' + unexpected.join(', ') + '.');
      const source = value.source || {kind: 'linked-autosave'};
      return {kind: 'autosave', requiresChoice: false, warnings, choices: [choice('backup', 'Linked autosave copy', value.period, value.state, source, value.roster, value._ts)]};
    }
    const period = value._period;
    return {kind: 'legacy', requiresChoice: false, warnings, choices: [choice('backup', 'Downloaded backup', period, value, {kind: 'legacy-download'}, null)]};
  }

  function dayIdentity(day) {
    return [day.d, day.def, OWN(day, 'lock') ? day.lock : LOCKED_DEFAULTS.has(day.def), day.why || ''];
  }

  function assessRestore(candidate, currentPeriod) {
    const errors = [], warnings = [];
    if (!candidate || !object(candidate)) return {ok: false, errors: ['Select a backup copy to inspect first.'], warnings};
    try { normalizeState(candidate.state); } catch (error) { errors.push(error.message); }
    const incomingErrors = periodErrors(candidate.period), currentErrors = periodErrors(currentPeriod);
    errors.push(...incomingErrors.map(message => 'Backup: ' + message));
    errors.push(...currentErrors.map(message => 'Current run: ' + message));
    if (!incomingErrors.length && !currentErrors.length) {
      const p = candidate.period;
      if (p.id !== currentPeriod.id) errors.push('This backup belongs to ' + p.id + '. Open that run to restore it; it cannot replace ' + currentPeriod.id + '.');
      for (const field of ['start', 'end', 'payday']) {
        if (p[field] !== currentPeriod[field]) errors.push('The backup ' + field + ' date (' + p[field] + ') differs from this run (' + currentPeriod[field] + ').');
      }
      if (JSON.stringify(p.days.map(dayIdentity)) !== JSON.stringify(currentPeriod.days.map(dayIdentity))) errors.push('The backup day grid or day definitions differ from this run. Reconcile the calendar before restoring entries.');
      const daySet = new Set(currentPeriod.days.map(day => day.d));
      if (object(candidate.state)) {
        for (const code of Object.keys(candidate.state).filter(key => key[0] !== '_')) {
          const record = candidate.state[code];
          if (!object(record)) continue;
          for (const field of ['d', 'h', 'o15', 'o2']) if (object(record[field])) {
            for (const day of Object.keys(record[field])) if (!daySet.has(day)) errors.push('Employee ' + code + ' has a ' + field + ' entry outside this run: ' + day + '.');
          }
        }
      }
    }
    if (candidate.roster) warnings.push('The reference crew list will not replace the current run roster.');
    warnings.push('A matching period identifies the run; it does not verify attendance, pay or which version is correct.');
    return {ok: errors.length === 0, errors: [...new Set(errors)], warnings};
  }

  function canonical(value) {
    if (value === undefined) return 'undefined';
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    if (object(value)) return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
    return JSON.stringify(value);
  }

  function changedFields(before, after, prefix) {
    const fields = [], keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    for (const key of keys) {
      if (canonical(before[key]) === canonical(after[key])) continue;
      const path = prefix ? prefix + '.' + key : key;
      if (object(before[key]) && object(after[key])) fields.push(...changedFields(before[key], after[key], path));
      else fields.push(path);
    }
    return fields;
  }

  function compareStates(current, incoming) {
    const beforeState = normalizeState(current), afterState = normalizeState(incoming);
    const beforeCodes = Object.keys(beforeState).filter(key => key[0] !== '_').sort();
    const afterCodes = Object.keys(afterState).filter(key => key[0] !== '_').sort();
    const addedCodes = afterCodes.filter(code => !OWN(beforeState, code)), removedCodes = beforeCodes.filter(code => !OWN(afterState, code));
    const changedEmployees = afterCodes.filter(code => OWN(beforeState, code)).map(code => ({code, fields: changedFields(beforeState[code], afterState[code])})).filter(item => item.fields.length);
    const metadataKeys = [...new Set([...Object.keys(beforeState), ...Object.keys(afterState)])].filter(key => key[0] === '_' && key !== '_ts').sort();
    const metadataChanges = metadataKeys.filter(key => canonical(beforeState[key]) !== canonical(afterState[key]));
    const timestampChanged = canonical(beforeState._ts) !== canonical(afterState._ts);
    const sameContent = !addedCodes.length && !removedCodes.length && !changedEmployees.length && !metadataChanges.length;
    return {before: summarize(beforeState), after: summarize(afterState), addedCodes, removedCodes, changedEmployees, metadataChanges, timestampChanged, sameContent, equal: sameContent && !timestampChanged};
  }

  function exportTime(value) {
    const at = value === undefined ? new Date() : new Date(value);
    if (!Number.isFinite(at.getTime())) throw new Error('Choose a valid backup export time.');
    return at.toISOString();
  }

  function makeBackup(options) {
    if (!object(options)) throw new Error('Backup options are required.');
    const period = periodCopy(options.period), errors = periodErrors(period);
    if (errors.length) throw new Error('Cannot create this run backup: ' + errors.join(' '));
    const state = normalizeState(options.state), roster = rosterCopy(options.roster);
    const result = {
      format: FORMAT, version: VERSION, exportedAt: exportTime(options.exportedAt),
      period, state, source: sourceCopy(options.source),
      scope: {kind: 'payroll-run-snapshot', completeApplicationBackup: false,
        includes: ['payroll period and day grid', 'run entries and audit log', 'receipt references'],
        excludes: EXCLUDED.slice(), rosterUse: 'reference only; restoring entries does not replace the crew list'}
    };
    if (roster) { result.roster = roster; result.scope.includes.push('crew and standby lists for reference'); }
    return result;
  }

  function filename(period, exportedAt, kind) {
    const safe = value => String(value || '').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80);
    const label = safe(period && (period.label || period.id)) || 'Payroll_run';
    const suffix = safe(kind || 'backup') || 'backup';
    return label + '_' + suffix + '_' + exportTime(exportedAt).replace(/[:.]/g, '-') + '.json';
  }

  return Object.freeze({FORMAT, VERSION, inspect, assessRestore, compareStates, makeBackup, filename, summarize, normalizeState, periodErrors});
});
