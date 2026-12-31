/**
 * Battery-related types and interfaces for solar battery systems.
 */

export interface BatteryStats {
  soc: number; // State of charge percentage (0-100)
  power: number; // Current power in watts (positive = charging, negative = discharging)
  energyCapacity?: number; // Total energy capacity in kWh
  availableEnergy?: number; // Currently available energy in kWh
}

export interface BatteryCurrentStats {
  /** Power in W at the store boundary; the franklinwh wire format is kW (converted in BatterySampler). */
  solarProduction: number;
  generatorProduction: number;
  generatorEnabled: boolean;
  /** Gateway `battery_use`: positive = discharging, negative = charging. */
  batteryUse: number;
  gridUse: number;
  homeLoad: number;
  batterySoc: number;
  switch1Load: number;
  switch2Load: number;
  v2lUse: number;
  gridStatus: string;
}

export interface BatteryTotals {
  batteryCharge: number;
  batteryDischarge: number;
  gridImport: number;
  gridExport: number;
  solar: number;
  generator: number;
  homeUse: number;
  switch1Use: number;
  switch2Use: number;
  v2lExport: number;
  v2lImport: number;
}

export interface BatteryFullStats {
  current: BatteryCurrentStats;
  totals: BatteryTotals;
}

export interface BatteryCredentials {
  username: string;
  password: string;
  gatewayId: string;
}

/**
 * One day of vendor-neutral home-side energy history — the DTO behind the
 * HistoryBackfill task and the deep tail of the 1-year chart. All values are
 * kWh for the day; `dayStartTsMs` is the local midnight starting the day.
 * Only the six integrate series metrics (energy), never SoC: SoC lines start
 * at our own sampling ("if available" per the requirement).
 */
export interface DailyEnergyRow {
  dayStartTsMs: number;
  solar: number;
  gridImport: number;
  gridExport: number;
  batteryCharge: number;
  batteryDischarge: number;
  homeLoad: number;
}

export interface BatteryService {
  /**
   * Initialize the battery service with credentials.
   */
  initialize(credentials: BatteryCredentials): Promise<void>;

  /**
   * Get the current battery state of charge.
   */
  getStateOfCharge(): Promise<number>;

  /**
   * Get full battery statistics.
   */
  getStats(): Promise<BatteryFullStats>;

  /**
   * Check if the service is authenticated.
   */
  isAuthenticated(): boolean;

  /**
   * Get the service name/type.
   */
  getName(): string;

  /**
   * Optional cloud-history seam: day-grained energy history for
   * [fromDate, toDate] (YYYY-MM-DD, inclusive). Date-range shaped on
   * purpose — no vendor wire quirk (parameter names, chunk boundaries)
   * leaks upward, so the backfill task consumes this seam, not a vendor.
   * A service without cloud history simply doesn't implement it.
   */
  getDailyEnergyHistory?(fromDate: string, toDate: string): Promise<DailyEnergyRow[]>;

  /**
   * Disconnect and cleanup.
   */
  disconnect(): Promise<void>;
}
