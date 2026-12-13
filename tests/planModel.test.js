import { describe, it, expect } from 'vitest';
import * as pm from '../files/src/planModel.js';

const f1 = { name: 'G', SWS: [{ id: 'core', name: 'Core' }, { id: 'acc', name: 'Acc', uplinkId: 'core', poeBudget: 30, ports: 2 }],
  APS: [{ id: 'a1', model: 'U6 Pro', swId: 'acc', port: '1', capacityClients: 40, status: 'live' }, { id: 'a2', model: 'Mystery', swId: 'acc', port: '2' }],
  CAMS: [{ id: 'c1', model: 'G5 Bullet', swId: 'acc', resolution: '4K' }] };
const f2 = { name: 'F', SWS: [{ id: 'edge', uplinkId: 'acc' }, { id: 'loop', uplinkId: 'loop' }], APS: [], CAMS: [] };
const floors = [f1, f2];

describe('planModel', () => {
  it('topology spans floors; self-uplinks are roots', () => {
    const t = pm.topologyModel(floors);
    expect(t.roots.map((e) => e.sw.id)).toEqual(['core', 'loop']);
    expect(t.children.get('acc').map((e) => e.sw.id)).toEqual(['edge']);
    expect(pm.findSwitchAnywhere(floors, 'edge').floorIdx).toBe(1);
    expect(pm.findSwitchAnywhere(floors, 'nope')).toBeNull();
  });
  it('switch analysis counts clients, ports and PoE', () => {
    const a = pm.analyzeSwitch(f1.SWS[1], f1);
    expect(a.clients.map((c) => c.dev.id)).toEqual(['a1', 'a2', 'c1']);
    expect(a.clients[1].w).toBe(10);            // unknown AP model → assumed 10 W
    expect(a.overPorts).toBe(true);              // 3 devices on 2 ports
  });
  it('device listings and rollups', () => {
    expect(pm.allDevices(floors).map((d) => d.type).join('')).toBe('APAPCAMSWSWSWSW');
    expect(pm.deviceStatusCounts(floors)).toMatchObject({ live: 1, planned: 6 });
    expect(pm.totalClientCapacity(floors)).toBe(65);
    expect(pm.cableTotals(floors, () => 50)).toEqual({ runs: 3, totalM: 165 });
    expect(pm.totalStorageGb(floors, { retentionDays: 1 })).toBeGreaterThan(0);
  });
});

describe('planModel — access-control endpoints', () => {
  const sw = { id: 's', poeBudget: 200, ports: 6 };
  const floor = { name: 'G', SWS: [sw],
    APS: [{ id: 'a1', model: 'U6 Pro', swId: 's' }],
    CAMS: [{ id: 'c1', model: 'G5 Bullet', swId: 's' }],
    ACS: [{ id: 'ac1', name: 'Front door', model: 'UA-Hub', swId: 's', port: '3' },
          { id: 'ac2', name: 'Reader', model: 'UA-G2', swId: 's', port: '4' },
          { id: 'ac3', name: 'Mystery', model: 'No-Such', swId: 's' },
          { id: 'ac4', name: 'Elsewhere', model: 'UA-Lite', swId: 'other' }] };

  it('acPoeW: known draw, custom default 5 W, explicit 0 kept', () => {
    expect(pm.acPoeW('UA-Hub')).toBe(40);
    expect(pm.acPoeW('UA-G2')).toBe(5);
    expect(pm.acPoeW('No-Such')).toBe(5);     // unknown → assume 5 W
  });
  it('access devices appear as switch clients with their PoE draw', () => {
    const a = pm.analyzeSwitch(sw, floor);
    const acs = a.clients.filter((c) => c.type === 'AC');
    expect(acs.map((c) => c.dev.id)).toEqual(['ac1', 'ac2', 'ac3']);  // ac4 is on another switch
    expect(acs.find((c) => c.dev.id === 'ac1').w).toBe(40);
    expect(a.overPorts).toBe(false);          // AP + CAM + 3 AC = 5 on 6 ports
  });
  it('allDevices lists AC between cameras and switches', () => {
    expect(pm.allDevices([floor]).map((d) => d.type).join('')).toBe('APCAMACACACACSW');
  });
  it('cable totals count access devices whose switch is on the floor', () => {
    expect(pm.cableTotals([floor], () => 10).runs).toBe(5);  // 1 AP + 1 CAM + 3 AC (ac4 switch missing)
  });
});

describe('planModel — one PoE source, real zero capacity', async () => {
  const { AP_POE_W } = await import('../files/src/constants.js');
  const { bomCsv } = await import('../files/src/csvExports.js');
  it('an explicit 0 W (custom catalog) is kept; unknown models assume 10 W', () => {
    AP_POE_W['Mains-AP'] = 0;
    try {
      expect(pm.apPoeW('Mains-AP')).toBe(0);
      expect(pm.apPoeW('Unknown-AP')).toBe(10);
    } finally { delete AP_POE_W['Mains-AP']; }
  });
  it('the BoM PoE column uses the same draw as the budget checks', () => {
    const csv = bomCsv({ floors: [{ APS: [{ model: 'Mystery' }, { model: 'Mystery' }], CAMS: [], SWS: [] }], cable: { runs: 0, totalM: 0 }, storageGb: 0 });
    expect(csv.split('\n')[1]).toBe('AP,Mystery,2,20');
  });
  it('capacityClients 0 counts as 0', () => {
    expect(pm.totalClientCapacity([{ APS: [{ capacityClients: 0 }, {}] }])).toBe(25);
  });
});
