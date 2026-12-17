// Temporary generator used by stub maps until the level agents replace them.
// Lays zones out along -Z so every required marker/spawn/interactable exists.
export function stubLevel({ id, name, timeOfDay, zones, spawns, interactables }) {
  const m = (x, z, yaw = 0, y = 0) => ({ x, y, z, yaw });
  const markers = { player_start: m(0, 0, 0) };
  zones.forEach((zname, i) => { markers[zname] = m(i % 2 ? 14 : -14, -30 * (i + 1)); });
  for (const [group, [zone, count]] of Object.entries(spawns)) {
    const base = markers[zone];
    for (let i = 1; i <= count; i++) markers[`sp_${group}_${i}`] = m(base.x + (i - (count + 1) / 2) * 3, base.z - 10, 0);
  }
  const blocks = [];
  zones.forEach((zname, i) => {
    const z = markers[zname];
    blocks.push({ min: [z.x - 18, 0, z.z - 6], max: [z.x - 12, 5 + (i % 3) * 2, z.z + 4], mat: i % 2 ? 'brick' : 'concrete' });
    blocks.push({ min: [z.x + 6, 0, z.z - 16], max: [z.x + 8, 1.1, z.z - 13], mat: 'sandbag' });
  });
  return {
    id, name, timeOfDay,
    bounds: { min: { x: -90, y: -10, z: -30 * zones.length - 60 }, max: { x: 90, y: 80, z: 30 } },
    ground: { material: 'asphalt' },
    markers, blocks,
    props: [{ kind: 'crate', pos: { x: 5, y: 0, z: -12 }, yaw: 0.3 }, { kind: 'barrel_explosive', pos: { x: -6, y: 0, z: -20 }, yaw: 0 }],
    interactables: interactables.map(([iid, marker, kind, duration, prompt]) => ({ id: iid, marker, kind, duration, prompt })),
    pickups: zones.slice(0, -1).map((zname, i) => ({ kind: i % 2 ? 'health' : 'ammo', marker: zname, offset: { x: 3, y: 0, z: 3 } })),
  };
}
