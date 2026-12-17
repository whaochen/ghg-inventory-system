import syncManifestJson from './vendor/sync_manifest.json' with { type: 'json' };
import clCitationsJson from './vendor/cl_citations.json' with { type: 'json' };
import clSearchAliasesJson from './vendor/cl_search_aliases.json' with { type: 'json' };
import sCitationsJson from './vendor/s_citations.json' with { type: 'json' };
import sElectricity114Json from './vendor/s_electricity_114.json' with { type: 'json' };
import sLhv114Json from './vendor/s_lhv_114.json' with { type: 'json' };
import fCitationsJson from './vendor/f_citations.json' with { type: 'json' };
import fGwpMasterJson from './vendor/f_gwp_master.json' with { type: 'json' };
import type { CitationCategory, SourceCitation } from './types.js';

export interface VendorGwpSlot {
  value: number | string | null;
  status?: string;
  value_kind?: string;
  availability_status?: string;
  calculation_eligible?: boolean;
  citation_id?: string;
  note?: string;
}

export interface VendorGwpBlendComponent {
  raw_name: string;
  substance_id: string;
  mass_pct: number;
  tw_ccra_included?: boolean;
}

export interface VendorGwpEntry {
  id: string;
  entity_type: 'substance' | 'blend' | 'code_item' | 'scenario';
  name_zh: string;
  name_en: string;
  aliases: string[];
  formula?: string;
  category: string;
  moenv_code: string | null;
  moenv_113?: VendorGwpSlot;
  ar6_wgi?: VendorGwpSlot;
  ar6_wgiii_t9?: VendorGwpSlot;
  ar6_errata_2025?: VendorGwpSlot;
  blend_info?: {
    composition_raw: string;
    mass_pct_sum: number;
    composition_valid: boolean;
    components: VendorGwpBlendComponent[];
  } | null;
}

export interface VendorElectricity114Item {
  id: 'elec114-industry' | 'elec114-overall' | 'elec114-residential' | (string & {});
  category: string;
  value: number;
  unit: string;
  applicable_to: string;
  is_primary_for_inventory: boolean;
  citation_id: string;
}

export interface VendorLhv114Item {
  id: string;
  fuel_zh: string;
  fuel_en: string;
  label: string;
  matched_fuels: string[];
  lhv: number;
  hhv: number | null;
  unit: string;
  note: string;
  citation_id: string;
}

export interface VendorAliasEntry {
  id: string;
  category: string;
  terms: string[];
  targets: Array<{ appendix: string; code: string }>;
  note?: string;
}

interface RawVendorCitation {
  citation_id: string;
  title?: string;
  publisher?: string;
  version_date?: string;
  locator?: string;
  official_url?: string;
}

function norm(s: string): string {
  return s.trim().toLowerCase().replace(/[\s_-]+/g, '');
}

function inferCategory(id: string): CitationCategory {
  if (id.includes('GWP') || id.includes('IPCC') || id.includes('ASHRAE')) return 'gwp';
  if (id.includes('CODE') || id.includes('DGBAS')) return 'codebook';
  if (id.includes('LHV')) return 'heating_value';
  if (id.includes('TEMPLATE') || id.includes('PLATFORM')) return 'template';
  if (id.includes('CCRA') || id.includes('ACT') || id.includes('LAW')) return 'regulation';
  if (id.includes('GLOSSARY') || id.includes('GHGP')) return 'guideline';
  return 'emission_factor';
}

export function buildVendorSourceCitations(): SourceCitation[] {
  const map = new Map<string, SourceCitation>();
  const all: RawVendorCitation[] = [
    ...(clCitationsJson as RawVendorCitation[]),
    ...(sCitationsJson as RawVendorCitation[]),
    ...(fCitationsJson as RawVendorCitation[]),
  ];
  for (const c of all) {
    if (!c.citation_id || map.has(c.citation_id)) continue;
    map.set(c.citation_id, {
      citation_id: c.citation_id,
      category: inferCategory(c.citation_id),
      issuer: c.publisher || '權威機構',
      document_title: c.title || c.citation_id,
      doc_no_or_section: c.locator || '—',
      version_or_date: c.version_date || '—',
      url: c.official_url || 'https://ghgregistry.moenv.gov.tw/',
    });
  }
  return Array.from(map.values());
}

/**
 * 同步自 Cl（code-lookup-web）、S（factor-lookup-web）、F（gwp-toolbox）
 * 三座權威工具箱之唯讀快照查詢層。
 */
export class VendorAuthorityStore {
  readonly syncManifest = syncManifestJson;
  readonly aliases: VendorAliasEntry[] = (clSearchAliasesJson as { aliases: VendorAliasEntry[] }).aliases;
  readonly electricity114 = sElectricity114Json as {
    citation_id: string;
    title: string;
    published_date: string;
    items: VendorElectricity114Item[];
  };
  readonly lhv114 = sLhv114Json as {
    citation_id: string;
    title: string;
    published_date: string;
    items: VendorLhv114Item[];
  };
  readonly gwpList: VendorGwpEntry[] = fGwpMasterJson as VendorGwpEntry[];

  private readonly gwpById = new Map<string, VendorGwpEntry>();
  private readonly gwpByMoenvCode = new Map<string, VendorGwpEntry>();
  private readonly gwpByNormKey = new Map<string, VendorGwpEntry>();

  constructor() {
    for (const g of this.gwpList) {
      this.gwpById.set(g.id, g);
      if (g.moenv_code) {
        const k = g.moenv_code.trim().toUpperCase();
        if (!this.gwpByMoenvCode.has(k)) this.gwpByMoenvCode.set(k, g);
      }
      const keys = [g.id, g.name_zh, g.name_en, ...(g.aliases || [])];
      if (g.formula) keys.push(g.formula);
      for (const key of keys) {
        const nk = norm(key);
        if (nk && !this.gwpByNormKey.has(nk)) {
          this.gwpByNormKey.set(nk, g);
        }
      }
    }
  }

  /** 依 Cl 別名表將白話俗名（如 R32、R410a、桶裝瓦斯）轉為官方附表代碼 */
  resolveAliasToCodes(query: string, appendix?: 'app7' | 'app8'): string[] {
    const qNorm = norm(query);
    if (!qNorm) return [];
    const out: string[] = [];
    for (const a of this.aliases) {
      if (a.terms.some((t) => norm(t) === qNorm)) {
        for (const tgt of a.targets) {
          if (!appendix || tgt.appendix === appendix) {
            out.push(tgt.code.toUpperCase());
          }
        }
      }
    }
    return Array.from(new Set(out));
  }

  /** 模糊搜尋 Cl 別名命中的代碼（供 /api/codebook/search 使用） */
  searchAliasCodes(query: string, appendix?: 'app7' | 'app8'): string[] {
    const qNorm = norm(query);
    if (!qNorm) return [];
    const out = new Set<string>();
    for (const a of this.aliases) {
      if (a.terms.some((t) => norm(t).includes(qNorm) || qNorm.includes(norm(t)))) {
        for (const tgt of a.targets) {
          if (!appendix || tgt.appendix === appendix) out.add(tgt.code.toUpperCase());
        }
      }
    }
    return Array.from(out);
  }

  /** 取得 114 年度電力排碳係數（預設產業電力 0.466 kg CO2e/度） */
  getElectricityEf(categoryId?: string): VendorElectricity114Item {
    if (categoryId) {
      const found = this.electricity114.items.find((i) => i.id === categoryId);
      if (found) return found;
    }
    const primary = this.electricity114.items.find((i) => i.is_primary_for_inventory);
    if (!primary) throw new Error('同步底座 electricity_114.json 缺少主要盤查電力排碳係數');
    return primary;
  }

  findLhv114ByFuel(fuelNameZh: string): VendorLhv114Item[] {
    return this.lhv114.items.filter(
      (it) => it.matched_fuels.includes(fuelNameZh) || it.fuel_zh === fuelNameZh
    );
  }

  getGwpById(id: string): VendorGwpEntry | undefined {
    return this.gwpById.get(id);
  }

  /** 透過 F id、Cl 代碼（如 GG1839）、Cl 別名（如 R32）或氣體名稱查詢 GWP 條目 */
  findGwp(idOrCodeOrAlias: string): { entry?: VendorGwpEntry; resolvedMaterialCode?: string; viaAlias?: string } {
    const q = idOrCodeOrAlias.trim();
    if (!q) return {};

    const byId = this.gwpById.get(q);
    if (byId) return { entry: byId, resolvedMaterialCode: byId.moenv_code ?? undefined };

    const upper = q.toUpperCase();
    const byCode = this.gwpByMoenvCode.get(upper);
    if (byCode) return { entry: byCode, resolvedMaterialCode: byCode.moenv_code ?? upper };

    // 經 Cl 別名表解析
    const aliasCodes = this.resolveAliasToCodes(q, 'app8');
    for (const code of aliasCodes) {
      const hit = this.gwpByMoenvCode.get(code);
      if (hit) return { entry: hit, resolvedMaterialCode: code, viaAlias: q };
    }

    const byNorm = this.gwpByNormKey.get(norm(q));
    if (byNorm) return { entry: byNorm, resolvedMaterialCode: byNorm.moenv_code ?? undefined };

    return {};
  }
}

export const defaultVendorAuthorityStore = new VendorAuthorityStore();
