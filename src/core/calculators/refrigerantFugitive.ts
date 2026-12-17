import { CitationRegistry, defaultCitationRegistry } from '../../registry/CitationRegistry.js';
import {
  defaultVendorAuthorityStore,
  type VendorGwpEntry,
} from '../../registry/VendorAuthorityStore.js';
import { GasCode, projectAllTracks } from '../gwpProjector.js';
import { roundDetail } from '../precision.js';
import { lookupUnitConversion } from '../unitConverter.js';
import type { CalculationOutput, GasEmissionDetail } from './types.js';

export interface RefrigerantComponent {
  /** 成分氣體代碼（如 HFC-134a, HFC-125）或受管制名稱（如 HCFC-22） */
  component_name: string;
  /** 若屬六大/七大溫室氣體則填對應 GasCode */
  gas_code?: GasCode;
  /** 佔比 (0..1]，例如 60% = 0.60 */
  mass_fraction: number;
  /** 是否受《蒙特婁議定書》管制之 HCFC/CFC 成分（若是則強制排除不計入） */
  is_montreal_controlled: boolean;
  /** 是否屬於京都議定書/氣候法納管溫室氣體（例如丙烷/異丁烷非屬七大溫室氣體亦排除） */
  is_kyoto_ghg: boolean;
}

export interface RefrigerantBlendProfile {
  material_code: string;
  blend_name: string;
  components: RefrigerantComponent[];
  citation_id: string;
}

export interface RefrigerantFugitiveInput {
  /** 支援官方代碼（如 GG1839、GG1814）、Cl 白話別名（如 R32、R410a）或 F gwp_master id */
  material_code: string;
  equipment_code?: string;
  charge_kg: number;
  alloc_ratio: number;
  /** 年逸散率百分比數值，例如 8.5 表示 8.5%/年 */
  leak_rate_pct: number;
  leak_rate_citation_id: string;
  /** 若未指定自訂成分，則自動自 Cl/F 同步底座解析（支援 316 單一物質 + 55 混合冷媒） */
  custom_blend?: RefrigerantBlendProfile;
}

function isMontrealControlledName(rawName: string): boolean {
  const u = rawName.toUpperCase();
  return u.startsWith('CFC') || u.startsWith('HCFC') || u.startsWith('HALON');
}

function canonicalGasCode(rawName: string, entry?: VendorGwpEntry): GasCode {
  if (entry?.aliases) {
    const hfc = entry.aliases.find((a) => /^(HFC|PFC|SF6|NF3|CO2|CH4|N2O|HFO)/i.test(a));
    if (hfc) return hfc;
  }
  return rawName;
}

function buildProfileFromVendor(
  entry: VendorGwpEntry,
  resolvedCode: string,
  registry: CitationRegistry
): RefrigerantBlendProfile {
  const slotCite = entry.moenv_113?.citation_id;
  const citationId = slotCite && registry.has(slotCite) ? slotCite : 'CIT-EF-MOENV-113';

  if (entry.entity_type === 'blend' && entry.blend_info?.components?.length) {
    const components: RefrigerantComponent[] = entry.blend_info.components.map((comp) => {
      const subEntry = comp.substance_id
        ? defaultVendorAuthorityStore.getGwpById(comp.substance_id)
        : defaultVendorAuthorityStore.findGwp(comp.raw_name).entry;
      const montreal =
        isMontrealControlledName(comp.raw_name) ||
        Boolean(subEntry?.category?.includes('CFC') || subEntry?.category?.includes('HCFC'));
      const included = comp.tw_ccra_included !== undefined ? comp.tw_ccra_included : !montreal;
      return {
        component_name: comp.raw_name,
        gas_code: included && !montreal ? canonicalGasCode(comp.raw_name, subEntry) : undefined,
        mass_fraction: comp.mass_pct / 100,
        is_montreal_controlled: montreal,
        is_kyoto_ghg: included && !montreal,
      };
    });
    return {
      material_code: resolvedCode,
      blend_name: entry.name_zh || entry.name_en,
      components,
      citation_id: citationId,
    };
  }

  // 單一物質（如 GG1839 HFC-32、GG1835 HFC-134a）
  const montreal =
    isMontrealControlledName(entry.name_en || '') ||
    Boolean(entry.category?.includes('CFC') || entry.category?.includes('HCFC'));
  return {
    material_code: resolvedCode,
    blend_name: entry.name_zh || entry.name_en,
    citation_id: citationId,
    components: [
      {
        component_name: entry.name_zh || entry.name_en,
        gas_code: montreal ? undefined : canonicalGasCode(entry.name_en || entry.id, entry),
        mass_fraction: 1.0,
        is_montreal_controlled: montreal,
        is_kyoto_ghg: !montreal,
      },
    ],
  };
}

export function calculateRefrigerantFugitive(
  input: RefrigerantFugitiveInput,
  registry: CitationRegistry = defaultCitationRegistry
): CalculationOutput {
  registry.assertCited({ citation_id: input.leak_rate_citation_id }, '冷媒年逸散率');

  const unitRule = lookupUnitConversion(
    {
      activity_unit: '公斤/年',
      ncv_unit: null,
      heat_conversion_unit: null,
      ef_unit: '%/年',
    },
    registry
  );

  const notices: string[] = [];
  const citationIds = new Set<string>([input.leak_rate_citation_id, unitRule.citation_id]);

  let blend = input.custom_blend;
  let resolvedMaterialCode = input.material_code;

  if (!blend) {
    const found = defaultVendorAuthorityStore.findGwp(input.material_code);
    if (!found.entry) {
      throw new Error(`未驗證：冷媒代碼或別名 "${input.material_code}" 於 Cl/F 權威底座查無資料`);
    }
    resolvedMaterialCode = found.resolvedMaterialCode ?? input.material_code;
    if (found.viaAlias) {
      notices.push(`已依 Cl 別名表將「${found.viaAlias}」解析為官方代碼 ${resolvedMaterialCode}`);
      if (registry.has('C-MOENV-CODES-V2')) citationIds.add('C-MOENV-CODES-V2');
    }
    blend = buildProfileFromVendor(found.entry, resolvedMaterialCode, registry);
  }

  registry.assertCited(blend, `冷媒成分表(${resolvedMaterialCode})`);
  citationIds.add(blend.citation_id);

  const gasDetails: GasEmissionDetail[] = [];

  for (const comp of blend.components) {
    if (comp.is_montreal_controlled) {
      notices.push(
        `已依《蒙特婁議定書》管制規則排除 ${blend.blend_name} 成分 ${comp.component_name} (${(comp.mass_fraction * 100).toFixed(1).replace(/\.0$/, '')}%)`
      );
      continue;
    }
    if (!comp.is_kyoto_ghg || !comp.gas_code) {
      notices.push(
        `已排除非納管溫室氣體成分 ${comp.component_name} (${(comp.mass_fraction * 100).toFixed(1).replace(/\.0$/, '')}%)`
      );
      continue;
    }

    const rawTonnes = roundDetail(
      input.charge_kg *
        input.alloc_ratio *
        input.leak_rate_pct *
        unitRule.unit_factor *
        comp.mass_fraction
    );
    const projections = projectAllTracks(rawTonnes, comp.gas_code, undefined, registry);
    Object.values(projections).forEach((p) => {
      citationIds.add(p.gwp_citation_id);
      if (p.availability_status === 'not_in_source') {
        notices.push(`${comp.gas_code} 於 ${p.gwp_profile} 為 not_in_source（${p.note || '原表未收錄'}）`);
      }
    });

    gasDetails.push({
      gas_code: comp.gas_code,
      raw_gas_tonnes: rawTonnes,
      is_biogenic_co2: false,
      projections,
    });
  }

  return {
    source_category: 'GF_REFRIGERANT',
    material_code: resolvedMaterialCode,
    gas_details: gasDetails,
    citation_ids: Array.from(citationIds),
    notices,
  };
}
