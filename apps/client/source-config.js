// Build-time validation of the source-code offer settings (feature 006, research R2/R3).
// Dependency-free CommonJS, so both `app.config.js` (loaded by Expo) and Jest can require it.
// Reasons never echo the rejected value: a URL may carry credentials.

const DEFAULT_SOURCE_URL = 'https://github.com/HSoulat/Iris';

const PLACEHOLDER = '{revision}';
const REVISION_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

/** Failure of one setting; `variable` names the environment variable, `reason` omits the value. */
class SourceConfigError extends Error {
  constructor(variable, reason) {
    super(reason);
    this.name = 'SourceConfigError';
    this.variable = variable;
    this.reason = reason;
  }
}

function parseHttpsUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error('must be an absolute https:// URL');
  }
  if (url.protocol !== 'https:' || !url.hostname) {
    throw new Error('must be an absolute https:// URL');
  }
  if (url.username || url.password) throw new Error('must not contain credentials');
  return url;
}

/** Returns the location without a trailing slash, or throws with the reason. */
function validateSourceUrl(value) {
  const url = parseHttpsUrl(value);
  if (url.search || url.hash) throw new Error('must not contain a query or fragment');
  return value.replace(/\/+$/, '');
}

/** Returns the revision, or throws with the reason. */
function validateRevision(value) {
  if (!REVISION_PATTERN.test(value)) {
    throw new Error('must be 1 to 64 characters among letters, digits, ".", "_" and "-"');
  }
  return value;
}

/** Returns the pattern, or throws with the reason. */
function validateRevisionUrlPattern(value) {
  if (value.split(PLACEHOLDER).length !== 2) {
    throw new Error(`must contain ${PLACEHOLDER} exactly once`);
  }
  parseHttpsUrl(value.replace(PLACEHOLDER, 'revision'));
  return value;
}

function read(env, variable, validate) {
  const value = env[variable];
  if (value === undefined || value === '') return null;
  try {
    return validate(value);
  } catch (error) {
    throw new SourceConfigError(variable, error.message);
  }
}

/**
 * Validates the three EXPO_PUBLIC_IRIS_SOURCE_* variables of `env`. An empty string counts as
 * unset. Throws a SourceConfigError naming the first invalid variable.
 */
function readSourceSettings(env) {
  return {
    sourceUrl: read(env, 'EXPO_PUBLIC_IRIS_SOURCE_URL', validateSourceUrl) ?? DEFAULT_SOURCE_URL,
    revision: read(env, 'EXPO_PUBLIC_IRIS_SOURCE_REVISION', validateRevision),
    revisionUrlPattern: read(
      env,
      'EXPO_PUBLIC_IRIS_SOURCE_REVISION_URL_PATTERN',
      validateRevisionUrlPattern,
    ),
  };
}

module.exports = {
  DEFAULT_SOURCE_URL,
  SourceConfigError,
  validateSourceUrl,
  validateRevision,
  validateRevisionUrlPattern,
  readSourceSettings,
};
