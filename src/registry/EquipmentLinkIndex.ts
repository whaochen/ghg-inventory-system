import clLinksJson from './vendor/cl_equipment_material_links.json' with { type: 'json' };
import type { VendorAuthorityStore } from './VendorAuthorityStore.js';

export interface EquipmentGroupDef {
  id: string;
  label: string;
  short: string;
}

interface MaterialPoolDef {
  label: string;
  codes: string[];
  include_app8_refrigerant_series?: boolean;
}

interface LinkRuleDef {
  id: string;
  group: string;
  priority?: number;
  exact_codes: string[];
  exclude_codes?: string[];
  name_keywords: string[];
  negative_keywords?: string[];
  primary_pools: string[];
  secondary_pools: string[];
  reason?: string;
}

interface EquipmentLinksDoc {
  meta: {
    is_official: boolean;
    schema_version: string;
    disclaimer: string;
    related_citation_id: string;
  };
  equipment_groups: EquipmentGroupDef[];
  material_pools: Record<string, MaterialPoolDef>;
  rules: LinkRuleDef[];
}

export interface SimpleCodeItem {
  code: string;
  name: string;
}

export interface LinkedMaterialOption {
  code: string;
  name: string;
  pool_label?: string;
  aliases: string[];
  gwp_moenv_113: number | null;
  gwp_entity_type: string | null;
  lhv_hint: string | null;
  inferred_scope: 'scope_1' | 'scope_2';
  inferred_emission_type: 'stationary' | 'mobile' | 'fugitive' | 'purchased_electricity' | 'process';
  is_biomass: boolean;
  recommended_units: string[];
}

export interface EquipmentMaterialRecommendation {
  equipment_code: string;
  equipment_name: string;
  group: string;
  group_label: string;
  rule_id: string | null;
  reason: string | null;
  disclaimer: string;
  primary: LinkedMaterialOption[];
  secondary: LinkedMaterialOption[];
}

// 沿用 code-lookup-web/src/links.ts：僅納入 HFC / HFO / R-4xx / R-5xx 冷媒系列
const REFRIGERANT_SERIES_RE = /\b(?:HFC-\d|HFO-\d|R-?[45]\d{2}[A-Za-z]?)\b/i;

const MASS_BALANCE_CODES = new Set(['180014', '180191', 'GG1802', '180267']);
const ELECTRICITY_CODES = new Set(['GG3500', '350099', 'GG3502']);
const GAS_FUEL_CODES = new Set(['050002', '050004', '350007', '180486', '350016', '350013', '350014', '350015', '350017', '350018']);
const LPG_CODES = new Set(['350008']);
const LIQUID_FUEL_CODES = new Set(['170001', '170006', '170007', '170031', '170032', '170033', '170040', '170030', '170099', '170008', '170018', '170019', '170005', '050001', '170038']);
const SOLID_FUEL_CODES = new Set(['070005', '070003', '070004', '070002', '170028', '170029', '170044', '140017', 'GG3510']);
const BIOMASS_CODES = new Set(['170007', '180486', '140017', '020012']);

const doc = clLinksJson as EquipmentLinksDoc;

interface IndexedProfile {
  code: string;
  name: string;
  group: string;
  rule: LinkRuleDef | null;
  primaryCodes: Array<{ code: string; poolLabel: string }>;
  secondaryCodes: Array<{ code: string; poolLabel: string }>;
}

/**
 * 直接複用 code-lookup-web/src/data/equipment_material_links.json 與 links.ts 邏輯，
 * 讓盤查系統與 Cl 工具箱使用完全一致的「9 族群 × 358 台設備 ↔ 附表八原燃物料」連動。
 */
export class EquipmentLinkIndex {
  readonly meta = doc.meta;
  readonly groups: EquipmentGroupDef[] = doc.equipment_groups;
  private readonly groupLabelMap = new Map<string, string>();
  private readonly profileByCode = new Map<string, IndexedProfile>();
  private readonly materialNameByCode = new Map<string, string>();
  private readonly aliasesByCode = new Map<string, string[]>();
  private readonly orderedEquipment: Array<{ code: string; name: string; group: string }> = [];

  constructor(
    app7: readonly SimpleCodeItem[],
    app8: readonly SimpleCodeItem[],
    private readonly vendor: VendorAuthorityStore
  ) {
    for (const g of doc.equipment_groups) {
      this.groupLabelMap.set(g.id, g.label);
    }

    for (const m of app8) {
      const c = m.code.trim().toUpperCase();
      if (!this.materialNameByCode.has(c)) this.materialNameByCode.set(c, m.name);
    }

    for (const a of vendor.aliases) {
      for (const tgt of a.targets) {
        if (tgt.appendix !== 'app8') continue;
        const c = tgt.code.trim().toUpperCase();
        const list = this.aliasesByCode.get(c) ?? [];
        for (const t of a.terms) {
          if (!list.includes(t)) list.push(t);
        }
        this.aliasesByCode.set(c, list);
      }
    }

    // 找出附表八中所有冷媒系列（且在 F 氟 gwp_master 有收錄者）
    const refrigerantSeriesCodes: string[] = [];
    for (const m of app8) {
      const c = m.code.trim().toUpperCase();
      if (REFRIGERANT_SERIES_RE.test(m.name) && vendor.findGwp(c).entry) {
        refrigerantSeriesCodes.push(c);
      }
    }

    const poolCodesMap = new Map<string, { label: string; codes: string[] }>();
    for (const [poolId, pool] of Object.entries(doc.material_pools)) {
      const seen = new Set<string>();
      const codes: string[] = [];
      for (const raw of pool.codes) {
        const c = raw.trim().toUpperCase();
        if (!seen.has(c)) {
          seen.add(c);
          codes.push(c);
        }
      }
      if (pool.include_app8_refrigerant_series) {
        for (const c of refrigerantSeriesCodes) {
          if (!seen.has(c)) {
            seen.add(c);
            codes.push(c);
          }
        }
      }
      poolCodesMap.set(poolId, { label: pool.label, codes });
    }

    const sortedRules = [...doc.rules].sort((a, b) => (b.priority ?? 50) - (a.priority ?? 50));

    const matchRule = (eq: SimpleCodeItem): LinkRuleDef | null => {
      for (const rule of sortedRules) {
        if (rule.exact_codes.includes(eq.code)) return rule;
      }
      for (const rule of sortedRules) {
        if (rule.exclude_codes?.includes(eq.code)) continue;
        if (rule.negative_keywords?.some((nk) => eq.name.includes(nk))) continue;
        if (rule.name_keywords.some((kw) => eq.name.includes(kw))) return rule;
      }
      return null;
    };

    for (const eq of app7) {
      const code = eq.code.trim().toUpperCase();
      const rule = matchRule({ code, name: eq.name });
      if (!rule) {
        this.profileByCode.set(code, {
          code,
          name: eq.name,
          group: 'other_process',
          rule: null,
          primaryCodes: [],
          secondaryCodes: [],
        });
        this.orderedEquipment.push({ code, name: eq.name, group: 'other_process' });
        continue;
      }

      const primarySeen = new Set<string>();
      const primaryCodes: Array<{ code: string; poolLabel: string }> = [];
      for (const pid of rule.primary_pools) {
        const pool = poolCodesMap.get(pid);
        if (!pool) continue;
        for (const c of pool.codes) {
          if (!primarySeen.has(c)) {
            primarySeen.add(c);
            primaryCodes.push({ code: c, poolLabel: pool.label });
          }
        }
      }

      const secondarySeen = new Set<string>(primarySeen);
      const secondaryCodes: Array<{ code: string; poolLabel: string }> = [];
      for (const pid of rule.secondary_pools) {
        const pool = poolCodesMap.get(pid);
        if (!pool) continue;
        for (const c of pool.codes) {
          if (!secondarySeen.has(c)) {
            secondarySeen.add(c);
            secondaryCodes.push({ code: c, poolLabel: pool.label });
          }
        }
      }

      this.profileByCode.set(code, {
        code,
        name: eq.name,
        group: rule.group,
        rule,
        primaryCodes,
        secondaryCodes,
      });
      this.orderedEquipment.push({ code, name: eq.name, group: rule.group });
    }
  }

  getCatalog() {
    const counts: Record<string, number> = { all: this.orderedEquipment.length };
    for (const eq of this.orderedEquipment) {
      counts[eq.group] = (counts[eq.group] ?? 0) + 1;
    }
    return {
      disclaimer: this.meta.disclaimer,
      related_citation_id: this.meta.related_citation_id,
      groups: this.groups.map((g) => ({ ...g, count: counts[g.id] ?? 0 })),
      equipment: this.orderedEquipment,
    };
  }

  private enrichMaterial(
    code: string,
    group: string,
    equipmentCode: string,
    poolLabel?: string
  ): LinkedMaterialOption {
    const upper = code.trim().toUpperCase();
    const name = this.materialNameByCode.get(upper) ?? upper;
    const aliases = this.aliasesByCode.get(upper) ?? [];
    const gwpHit = this.vendor.findGwp(upper).entry;
    const gwpMoenv =
      gwpHit && typeof gwpHit.moenv_113?.value === 'number' ? gwpHit.moenv_113.value : null;

    let lhvHint: string | null = null;
    if (upper === '170001') lhvHint = '114熱值 7,586 kcal/L';
    else if (upper === '170006') lhvHint = '114熱值 8,636 kcal/L';
    else if (upper === '350008') lhvHint = '114熱值 10,972 kcal/kg (5,993 kcal/L)';
    else if (upper === '050002') lhvHint = '114熱值 NG1 8,067 / NG2 8,728 kcal/m³';
    else if (upper === 'GG3500') lhvHint = '114電力係數 0.466/0.467/0.471 kg CO₂e/度';

    let inferredScope: 'scope_1' | 'scope_2' = 'scope_1';
    let inferredType: LinkedMaterialOption['inferred_emission_type'] = 'stationary';
    let units = ['公斤', '公噸'];

    if (ELECTRICITY_CODES.has(upper)) {
      inferredScope = 'scope_2';
      inferredType = 'purchased_electricity';
      units = ['度', '千度'];
    } else if (equipmentCode === '9795' || group === 'septic_bio') {
      inferredType = 'fugitive';
      units = ['人天', '公噸(BOD)'];
    } else if (MASS_BALANCE_CODES.has(upper)) {
      inferredType = 'fugitive';
      units = upper === '180267' ? ['公升', '公斤'] : ['公斤', '公噸'];
    } else if (group === 'cooling' && gwpHit) {
      inferredType = 'fugitive';
      units = ['公斤/年'];
    } else if (group === 'vehicle_mobile' && (LIQUID_FUEL_CODES.has(upper) || LPG_CODES.has(upper))) {
      inferredType = 'mobile';
      units = LPG_CODES.has(upper) ? ['公升', '公斤'] : ['公升', '公秉'];
    } else if (GAS_FUEL_CODES.has(upper)) {
      inferredType = 'stationary';
      units = ['立方公尺', '千立方公尺'];
    } else if (LPG_CODES.has(upper)) {
      inferredType = 'stationary';
      units = ['公斤', '公升', '公噸'];
    } else if (LIQUID_FUEL_CODES.has(upper)) {
      inferredType = 'stationary';
      units = ['公升', '公秉'];
    } else if (SOLID_FUEL_CODES.has(upper)) {
      inferredType = 'stationary';
      units = ['公噸', '公斤'];
    } else if (group === 'power_gis' && (upper === '180122' || gwpHit)) {
      inferredType = 'fugitive';
      units = ['公斤/年', '公斤'];
    } else if (group === 'other_process') {
      inferredType = 'process';
      units = ['公噸', '公斤', '公升'];
    }

    return {
      code: upper,
      name,
      pool_label: poolLabel,
      aliases,
      gwp_moenv_113: gwpMoenv,
      gwp_entity_type: gwpHit?.entity_type ?? null,
      lhv_hint: lhvHint,
      inferred_scope: inferredScope,
      inferred_emission_type: inferredType,
      is_biomass: BIOMASS_CODES.has(upper),
      recommended_units: units,
    };
  }

  getMaterialsForEquipment(equipmentCode: string): EquipmentMaterialRecommendation {
    const upper = equipmentCode.trim().toUpperCase();
    const prof = this.profileByCode.get(upper);
    const group = prof?.group ?? 'other_process';

    const primary = (prof?.primaryCodes ?? []).map((p) =>
      this.enrichMaterial(p.code, group, upper, p.poolLabel)
    );
    const secondary = (prof?.secondaryCodes ?? []).map((p) =>
      this.enrichMaterial(p.code, group, upper, p.poolLabel)
    );

    // 化糞池 9795 補充環境部清冊常用活動碼（360006 人天 / GG3805 BOD）
    if (upper === '9795') {
      const septicDefaults = [
        { code: '360006', label: '生活污水（人天法）', units: ['人天'] },
        { code: 'GG3805', label: 'BOD 總量法', units: ['公噸(BOD)'] },
      ];
      for (const sd of septicDefaults.reverse()) {
        if (!primary.some((p) => p.code === sd.code)) {
          const item = this.enrichMaterial(sd.code, group, upper, sd.label);
          item.recommended_units = sd.units;
          primary.unshift(item);
        }
      }
    }

    return {
      equipment_code: upper,
      equipment_name: prof?.name ?? upper,
      group,
      group_label: this.groupLabelMap.get(group) ?? group,
      rule_id: prof?.rule?.id ?? null,
      reason: prof?.rule?.reason ?? null,
      disclaimer: this.meta.disclaimer,
      primary,
      secondary,
    };
  }
}
