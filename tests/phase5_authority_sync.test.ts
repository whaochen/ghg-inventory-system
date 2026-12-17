import { describe, expect, it } from 'vitest';
import {
  calculatePurchasedElectricity,
  calculateRefrigerantFugitive,
} from '../src/core/calculators/index.js';
import { ALL_GWP_PROFILES, getGwpEntry } from '../src/core/gwpProjector.js';
import { defaultCitationRegistry } from '../src/registry/CitationRegistry.js';
import { defaultMoenvDataStore } from '../src/registry/MoenvDataStore.js';
import { defaultVendorAuthorityStore } from '../src/registry/VendorAuthorityStore.js';

describe('Phase 5: Cl / S / F 三座權威底座同步與引擎升級驗證', () => {
  it('sync_manifest.json 應完整紀錄 10 份快照（含 Cl 設備原料對應表）且三座 citations 已註冊', () => {
    expect(defaultVendorAuthorityStore.syncManifest.files).toHaveLength(10);
    expect(defaultVendorAuthorityStore.gwpList.length).toBeGreaterThanOrEqual(380);
    expect(
      defaultVendorAuthorityStore.gwpList.filter((g) => g.entity_type === 'blend').length
    ).toBe(55);
    expect(defaultCitationRegistry.has('C-MOENV-ELEC-114')).toBe(true);
    expect(defaultCitationRegistry.has('C-MOENV-LHV-114')).toBe(true);
    expect(defaultCitationRegistry.has('C-IPCC-AR6-WGIII-AII')).toBe(true);
  });

  it('冷媒別名 R32 → GG1839 完整支援 4 軌 GWP（含修正後 AR6-Errata 2025 = 743）', () => {
    expect(ALL_GWP_PROFILES).toEqual([
      'MOENV_AR5',
      'IPCC_AR6_2021',
      'IPCC_AR6_WGIII_T9',
      'IPCC_AR6_ERRATA_2025',
    ]);

    const res = calculateRefrigerantFugitive({
      material_code: 'R32',
      equipment_code: '4091',
      charge_kg: 1000, // 1 公噸 × 100% = 1 t 方便直接核對 GWP 值
      alloc_ratio: 1.0,
      leak_rate_pct: 100,
      leak_rate_citation_id: 'CIT-EF-MOENV-113',
    });

    expect(res.material_code).toBe('GG1839');
    expect(res.notices.some((n) => n.includes('R32') && n.includes('GG1839'))).toBe(true);
    const gas = res.gas_details[0]!;
    expect(gas.raw_gas_tonnes).toBe(1);
    expect(gas.projections.MOENV_AR5.co2e_tonnes).toBe(677);
    expect(gas.projections.IPCC_AR6_2021.co2e_tonnes).toBe(771);
    expect(gas.projections.IPCC_AR6_WGIII_T9.co2e_tonnes).toBe(770);
    expect(gas.projections.IPCC_AR6_ERRATA_2025.co2e_tonnes).toBe(743);
  });

  it('混合冷媒 R-410A / R-407C / R-404A 皆可由 F 氟底座動態展開計算', () => {
    const r410a = calculateRefrigerantFugitive({
      material_code: 'R410a',
      charge_kg: 1000,
      alloc_ratio: 1.0,
      leak_rate_pct: 100,
      leak_rate_citation_id: 'CIT-EF-MOENV-113',
    });
    expect(r410a.material_code).toBe('GG1814');
    expect(r410a.gas_details).toHaveLength(2);
    const ar5Sum = r410a.gas_details.reduce((s, g) => s + g.projections.MOENV_AR5.co2e_tonnes, 0);
    expect(ar5Sum).toBe(1923.5);

    const r407c = calculateRefrigerantFugitive({
      material_code: 'R407c',
      charge_kg: 100,
      alloc_ratio: 1.0,
      leak_rate_pct: 10,
      leak_rate_citation_id: 'CIT-EF-MOENV-113',
    });
    expect(r407c.material_code).toBe('GG1816');
    expect(r407c.gas_details.length).toBeGreaterThanOrEqual(3);
  });

  it('外購電力預設採用 S 硫 114 年度係數（產業 0.466 / 平均 0.467 / 住宅 0.471）', () => {
    const ind = calculatePurchasedElectricity({
      material_code: 'GG3500',
      activity_qty: 10000,
      activity_unit: '度',
      alloc_ratio: 1.0,
    });
    expect(ind.gas_details[0]!.raw_gas_tonnes).toBe(4.66);
    expect(ind.citation_ids).toContain('C-MOENV-ELEC-114');

    const res = calculatePurchasedElectricity({
      material_code: 'GG3500',
      activity_qty: 10000,
      activity_unit: '度',
      alloc_ratio: 1.0,
      electricity_category_id: 'elec114-residential',
    });
    expect(res.gas_details[0]!.raw_gas_tonnes).toBe(4.71);
  });

  it('AR6-Errata 2025 下燃燒 CH4 嚴格標記為 not_in_source，非化石／化糞池為 25.3', () => {
    const comb = getGwpEntry('CH4', 'IPCC_AR6_ERRATA_2025', 'non_fossil_combustion');
    expect(comb.availability_status).toBe('not_in_source');
    expect(comb.gwp_value).toBe(0);

    const bio = getGwpEntry('CH4', 'IPCC_AR6_ERRATA_2025', 'biogenic_or_wastewater');
    expect(bio.availability_status).toBe('verified');
    expect(bio.gwp_value).toBe(25.3);
  });

  it('複用 Cl equipment_material_links.json：9 族群 358 台設備且選 4091 空調可連動冷媒下拉', () => {
    const catalog = defaultMoenvDataStore.equipmentLinks.getCatalog();
    expect(catalog.groups.length).toBe(10); // all + 9 互斥族群
    expect(catalog.equipment.length).toBe(358);

    const rec4091 = defaultMoenvDataStore.equipmentLinks.getMaterialsForEquipment('4091');
    expect(rec4091.group).toBe('cooling');
    expect(rec4091.primary.some((m) => m.code === 'GG1839')).toBe(true); // R-32
    expect(rec4091.primary.some((m) => m.code === 'GG1814')).toBe(true); // R-410A
    expect(rec4091.secondary.length).toBeGreaterThan(20); // 其餘 HFC/HFO/R-系列冷媒
    expect(rec4091.reason).toContain('非冷媒');

    const rec0298 = defaultMoenvDataStore.equipmentLinks.getMaterialsForEquipment('0298');
    expect(rec0298.primary.length + rec0298.secondary.length).toBeGreaterThan(0);
  });
});
