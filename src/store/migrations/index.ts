/**
 * The ordered migration chain.
 *
 * One file per version (NNN-name.ts), integer versions — a linear chain, not
 * semver: DDL evolution has no patch/minor/major meaning, only "what has been
 * applied". The list here is explicit rather than filesystem-scanned so it is
 * deterministic and visible to tsc: a new migration file must be imported
 * below.
 */
import type { DatabaseSync } from 'node:sqlite';
import * as initialSchema from './001-initial-schema.js';
import * as decisionReasonCodes from './002-decision-reason-codes.js';
import * as decisionInsufficientEnergy from './003-decision-insufficient-energy.js';
import * as sessionTargetStop from './004-session-target-stop.js';
import * as sessionInitialTarget from './005-session-initial-target.js';
import * as sessionOwnership from './006-session-ownership.js';
import * as weatherHistory from './007-weather-history.js';
import * as notificationsPush from './008-notifications.js';
import * as seriesRollups from './009-series-rollups.js';

export interface Migration {
  /** Monotonic schema version; equals PRAGMA user_version after up() runs. */
  version: number;
  /** Applies this step's DDL. Called inside a transaction by migrate(). */
  up: (db: DatabaseSync) => void;
}

/** Explicit ordered list — append new migrations at the end. */
export const MIGRATIONS: readonly Migration[] = [
  initialSchema,
  decisionReasonCodes,
  decisionInsufficientEnergy,
  sessionTargetStop,
  sessionInitialTarget,
  sessionOwnership,
  weatherHistory,
  notificationsPush,
  seriesRollups,
];

/** The schema version this build writes and understands. */
export const CURRENT_SCHEMA_VERSION: number =
  MIGRATIONS[MIGRATIONS.length - 1].version;
