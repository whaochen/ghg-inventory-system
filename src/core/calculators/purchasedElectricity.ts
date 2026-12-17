import { CitationRegistry, defaultCitationRegistry } from '../../registry/CitationRegistry.js';
import { defaultVendorAuthorityStore } from '../../registry/VendorAuthorityStore.js';
import { projectAllTracks } from '../gwpProjector.js';
import { roundDetail } from '../precision.js';
import { lookupUnitConversion } from '../unitConverter.js';
import type { CalculationOutput } from './types.js';

export interface PurchasedElectricityInput {
  material_code: string;
  activity_qty: number;
  activity_unit: '千度' | '度';
  alloc_ratio: number;
  /** 若未指定，自動採用 S 硫同步之 114 年度電力排碳係數（預設產業 0.466 kg CO2e/度） */
  grid_ef_kg_per_kwh?: number;
  ef_citation_id?: string;
  /** S 硫 electricity_114.json 類別 ID（elec114-industry | elec114-overall | elec114-residential） */
  electricity_category_id?: 'elec114-industry' | 'elec114-overall' | 'elec114-residential' | string;
}

export function calculatePurchasedElectricity(
  input: PurchasedElectricityInput,
  registry: CitationRegistry = defaultCitationRegistry
): CalculationOutput {
  let gridEf = input.grid_ef_kg_per_kwh;
  let efCitationId = input.ef_citation_id;
  const notices: string[] = [];

  if (gridEf === undefined) {
    const efItem = defaultVendorAuthorityStore.getElectricityEf(input.electricity_category_id);
    gridEf = efItem.value;
    efCitationId = efItem.citation_id;
    notices.push(`採用 S 硫同步 114 年度「${efItem.category}」：${efItem.value} ${efItem.unit}`);
  } else if (!efCitationId) {
    efCitationId = 'CIT-EF-MOENV-113';
  }

  registry.assertCited({ citation_id: efCitationId }, '外購電力排碳係數');

  const unitRule = lookupUnitConversion(
    {
      activity_unit: input.activity_unit,
      ncv_unit: null,
      heat_conversion_unit: null,
      ef_unit: '公斤CO2/度',
    },
    registry
  );

  const rawTonnes = roundDetail(
    input.activity_qty * input.alloc_ratio * gridEf * unitRule.unit_factor
  );
  const projections = projectAllTracks(rawTonnes, 'CO2', undefined, registry);
  const citationIds = new Set<string>([efCitationId, unitRule.citation_id]);
  Object.values(projections).forEach((p) => citationIds.add(p.gwp_citation_id));

  return {
    source_category: 'GP',
    material_code: input.material_code,
    gas_details: [
      {
        gas_code: 'CO2',
        raw_gas_tonnes: rawTonnes,
        is_biogenic_co2: false,
        projections,
      },
    ],
    citation_ids: Array.from(citationIds),
    notices,
  };
}
