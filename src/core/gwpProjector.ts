import { CitationRegistry, defaultCitationRegistry } from '../registry/CitationRegistry.js';
import {
  defaultVendorAuthorityStore,
  type VendorGwpSlot,
} from '../registry/VendorAuthorityStore.js';
import { roundDetail } from './precision.js';

export type GwpProfile =
  | 'MOENV_AR5'
  | 'IPCC_AR6_2021'
  | 'IPCC_AR6_WGIII_T9'
  | 'IPCC_AR6_ERRATA_2025';

export type Ch4Origin =
  | 'non_fossil_combustion'
  | 'biogenic_or_wastewater'
  | 'fossil_fugitive_or_process';

/** 保留常用溫室氣體自動補全，同時支援 F 氟 gwp_master.json 全部 382 筆物質／代碼／別名 */
export type GasCode =
  | 'CO2'
  | 'CH4'
  | 'N2O'
  | 'HFC-134a'
  | 'HFC-125'
  | 'HFC-143a'
  | 'HFC-32'
  | 'SF6'
  | 'NF3'
  | (string & {});

export interface GwpEntry {
  gwp_value: number;
  citation_id: string;
  availability_status: 'verified' | 'not_in_source';
  note?: string;
}

export interface GwpProjectionResult {
  gwp_profile: GwpProfile;
  gwp_value: number;
  gwp_citation_id: string;
  co2e_tonnes: number;
  availability_status?: 'verified' | 'not_in_source';
  note?: string;
}

export const ALL_GWP_PROFILES: readonly GwpProfile[] = [
  'MOENV_AR5',
  'IPCC_AR6_2021',
  'IPCC_AR6_WGIII_T9',
  'IPCC_AR6_ERRATA_2025',
];

const PROFILE_TO_VENDOR_KEY: Record<
  GwpProfile,
  'moenv_113' | 'ar6_wgi' | 'ar6_wgiii_t9' | 'ar6_errata_2025'
> = {
  MOENV_AR5: 'moenv_113',
  IPCC_AR6_2021: 'ar6_wgi',
  IPCC_AR6_WGIII_T9: 'ar6_wgiii_t9',
  IPCC_AR6_ERRATA_2025: 'ar6_errata_2025',
};

const PROFILE_FALLBACK_CITATION: Record<GwpProfile, string> = {
  MOENV_AR5: 'CIT-EF-MOENV-113',
  IPCC_AR6_2021: 'CIT-GWP-AR6-2021',
  IPCC_AR6_WGIII_T9: 'C-IPCC-AR6-WGIII-AII',
  IPCC_AR6_ERRATA_2025: 'CIT-GWP-AR6-ERR25',
};

function resolveCitationId(
  slot: VendorGwpSlot | undefined,
  profile: GwpProfile,
  registry: CitationRegistry
): string {
  const vendorCite = slot?.citation_id?.trim();
  if (vendorCite && registry.has(vendorCite)) {
    return vendorCite;
  }
  return PROFILE_FALLBACK_CITATION[profile];
}

/**
 * 自 F 氟（gwp-toolbox）同步之 gwp_master.json 查詢 GWP 值。
 * 若原表未收錄（not_in_source）或不可計算，嚴格回傳 availability_status='not_in_source'，
 * 絕不猜測或填入假值。
 */
export function getGwpEntry(
  gas: GasCode,
  profile: GwpProfile,
  ch4Origin?: Ch4Origin,
  registry: CitationRegistry = defaultCitationRegistry
): GwpEntry {
  let lookupKey = String(gas);

  if (lookupKey === 'CH4') {
    if (!ch4Origin) {
      throw new Error('計算 CH4 的 GWP 時必須明確指定 ch4_origin (不可預設猜測)');
    }
    if (ch4Origin === 'fossil_fugitive_or_process') {
      lookupKey = 'ch4_fossil_fugitive';
    } else if (ch4Origin === 'biogenic_or_wastewater') {
      lookupKey = 'ch4_non_fossil';
    } else {
      lookupKey = 'ch4_fossil_combustion';
    }
  } else if (lookupKey === 'CO2') {
    lookupKey = 'co2';
  } else if (lookupKey === 'N2O') {
    lookupKey = 'n2o';
  }

  const found = defaultVendorAuthorityStore.findGwp(lookupKey);
  if (!found.entry) {
    const fallbackCite = PROFILE_FALLBACK_CITATION[profile];
    const missing: GwpEntry = {
      gwp_value: 0,
      citation_id: fallbackCite,
      availability_status: 'not_in_source',
      note: `GWP 權威底座查無物質「${gas}」（not_in_source）`,
    };
    registry.assertCited(missing, `GWP(${profile}, ${gas})`);
    return missing;
  }

  const slotKey = PROFILE_TO_VENDOR_KEY[profile];
  const slot = found.entry[slotKey];
  const citationId = resolveCitationId(slot, profile, registry);

  if (
    !slot ||
    slot.calculation_eligible === false ||
    slot.availability_status === 'not_in_source' ||
    typeof slot.value !== 'number' ||
    !Number.isFinite(slot.value)
  ) {
    const missing: GwpEntry = {
      gwp_value: 0,
      citation_id: citationId,
      availability_status: 'not_in_source',
      note: slot?.note || `${gas} 於 ${profile} 原表未收錄（not_in_source）`,
    };
    registry.assertCited(missing, `GWP(${profile}, ${gas})`);
    return missing;
  }

  const entry: GwpEntry = {
    gwp_value: slot.value,
    citation_id: citationId,
    availability_status: 'verified',
    note: slot.note,
  };
  registry.assertCited(entry, `GWP(${profile}, ${gas})`);
  return entry;
}

export function projectSingleTrack(
  rawGasTonnes: number,
  gas: GasCode,
  profile: GwpProfile,
  ch4Origin?: Ch4Origin,
  registry: CitationRegistry = defaultCitationRegistry
): GwpProjectionResult {
  const entry = getGwpEntry(gas, profile, ch4Origin, registry);
  return {
    gwp_profile: profile,
    gwp_value: entry.gwp_value,
    gwp_citation_id: entry.citation_id,
    co2e_tonnes:
      entry.availability_status === 'verified' ? roundDetail(rawGasTonnes * entry.gwp_value) : 0,
    availability_status: entry.availability_status,
    note: entry.note,
  };
}

export function projectAllTracks(
  rawGasTonnes: number,
  gas: GasCode,
  ch4Origin?: Ch4Origin,
  registry: CitationRegistry = defaultCitationRegistry
): Record<GwpProfile, GwpProjectionResult> {
  return {
    MOENV_AR5: projectSingleTrack(rawGasTonnes, gas, 'MOENV_AR5', ch4Origin, registry),
    IPCC_AR6_2021: projectSingleTrack(rawGasTonnes, gas, 'IPCC_AR6_2021', ch4Origin, registry),
    IPCC_AR6_WGIII_T9: projectSingleTrack(
      rawGasTonnes,
      gas,
      'IPCC_AR6_WGIII_T9',
      ch4Origin,
      registry
    ),
    IPCC_AR6_ERRATA_2025: projectSingleTrack(
      rawGasTonnes,
      gas,
      'IPCC_AR6_ERRATA_2025',
      ch4Origin,
      registry
    ),
  };
}
