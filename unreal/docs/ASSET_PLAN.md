# Asset plan

What each map needs and where to get it. Categories only. Product names on Fab change
often, so search by the category terms and check the licence, the Unreal version, whether
it is Nanite-ready, and the texel density before buying.

## Sources

| source | use it for | notes |
|---|---|---|
| **Fab** (Epic's marketplace; hosts the Quixel Megascans library) | photoscanned surfaces, rocks, cliffs, debris, decals, foliage, 3D props, modular kits | Many Megascans assets are free or cheap for Unreal use; check the current licence terms on each listing |
| **Fab / marketplace modular kits** | building kits (industrial, Middle-Eastern town, modern city, military base, bunker), harbour and refinery kits | Look for consistent texel density and trim sheets; buy kits that share a scale (centimetres, metre grid) |
| **MetaHuman Creator** | squad, villains, allies for close-ups and cinematics | Free for use in Unreal; heavy on GPU, so use LODs and only for named characters |
| **Military character packs** (Fab) | enemy soldiers (PMC look: plate carriers, mixed camo, balaclavas), gameplay bodies | Needs a skeleton that retargets to Lyra's mannequin |
| **Weapon packs** (Fab) | rifle, SMG, shotgun, sniper, LMG, pistol with separate magazines/bolts | Prefer packs with first-person-ready meshes and attachment sockets |
| **Vehicle packs** | trucks (the CASSIUS TEL is a truck-mounted launcher), pickups, sedans, boats, helicopter | Wrecks can be made from intact vehicles with damage decals |
| **Sound libraries** | weapon layers, ambience beds, foley | Free and paid libraries exist on Fab and from sound-design vendors |
| **Your own kitbash** | the TEL launcher, Site Meridian silo, branded Meridian Group props | Build from kit parts in Unreal's modelling tools or a DCC |

## Shared (every map)

- Master materials: one opaque master with world-aligned options, trim-sheet support,
  wear/grime layers, `MPC_Weather` wetness/snow/dust inputs; decal master; glass;
  emissive with a light-matching intensity parameter.
- Cover set (cover every 6-10 m, per style guide): concrete jersey barriers (0.81 m), HESCO
  barriers, sandbags, crates (1.2 m), pallets, oil drums, explosive barrels (visually
  distinct red/hazard), generators, light towers, ISO containers (6.06 x 2.44 x 2.59 m).
- Clutter: cables, hoses, cardboard, plastic sheeting, tarps, debris piles, broken
  concrete, rebar, spent brass, litter, puddle decals, oil stains, tyre marks.
- Signage and decals in the in-world languages of each location; Meridian Group logo decals
  (original design).
- Interactables (DT_Interactables kinds): laptop/terminal (hack), breaching charge (plant),
  hostage pose and restraints (rescue), lever/ignition/valve/door panel (use).
- Pickups: ammo box, medical kit, armour plate, grenade pouch, weapon on the ground.

## Per map (route order from the contract)

### Harbor: Port Varna-Kel (M01, M07)
dock gate with guard hut and boom barrier; container yard (stacked containers in four
colours, straddle carrier, reach stacker); warehouse interior (racking, forklifts, pallets);
control room (consoles, monitors, wall maps); gantry crane (hero silhouette; climbable
ladder); fuel depot (tanks, pipes, bund walls); pier (bollards, fenders, tug or RIB boat);
grain silo (Kade's overwatch); sea plane and shoreline; sodium floodlight masts; rain-wet
concrete and asphalt materials for M07.

### Town: Qasr Ilan (M02, M08)
outskirts (low walls, olive trees, dusty road, burnt car); market (stalls with awnings,
crates of produce, hanging rugs, checkpoint with barriers); rooftops (water tanks, satellite
dishes, laundry lines, parapets for snipers); radio tower (lattice mast, equipment shed);
safehouse interior; hotel (lobby, stairs, office with the ledger); plaza (fountain,
monument); bridge (concrete span over a dry river bed, destructible version for M08). M08
needs burnt variants: charred walls, collapsed roofs, smoke-stained plaster, fire VFX.

### Refinery: Saba Fields (M03, M04)
checkpoint (gate, guard tower, HESCO); pipeline corridor (pipe racks at several heights,
valves, walkways); pump station (pumps, motors, valve wheel for `pump_valve`); cracking
tower (tall distillation column with platforms and ladders, destructible top for the
charge); control bunker (blast door, server racks); helipad (markings, windsock, edge
lights); spherical tanks, flare stack, sand dunes and drifts, sand-blasted metal.

### Mountain: Kharzan Pass (M05, M06)
ridge (rock cliffs, scree, snow drifts, pines); radar station (dome, generator sheds,
antenna); bunker entrance (concrete portal in rock, blast door); barracks interior (bunks,
lockers, heaters); comms array (dishes, masts, cable trays); cable car station and cabin
(hero piece for Kade's death), pylons along the valley. Snow-cover material layer on
everything.

### City: Novagrad (M09, M10)
metro exit (stairs, tiled tunnel, turnstiles); avenue (four-lane road, tram lines,
parked cars, bus shelters, storefronts with red/cyan signage); embassy (fence, gatehouse,
courtyard, server room); garage (multi-storey concrete, ramps, roller door); glass tower
lobby (marble, security desk, turnstiles, atrium). Wet asphalt and puddle decals, rain
gutters, steam vents.

### Facility: Site Meridian (M11, M12)
perimeter (double fence with razor wire, watchtowers, lights); motor pool (trucks, the
TEL, fuel bowser, maintenance pits); hangar (large span roof, helicopter, workbenches);
server core (raised floor, server aisles, cooling units); launch control (consoles, blast
glass, countdown displays); missile silo (circular shaft, gantry, the CASSIUS warhead
bay). Concrete, painted steel, warning stripes, amber beacons.

## Characters

| who | source | notes |
|---|---|---|
| Adair (player) | first-person arms from a weapon pack or Lyra; full body for cutscenes as a MetaHuman | the player is seen in third person only in cinematics |
| Okoro, Brennan, Nakamura, Kade, Rhee | MetaHumans with military outfits from a soldier pack | consistent WARDEN kit: plate carriers, radios, comtac-style headsets, unbranded multicam |
| Hale, Weiss | MetaHumans, civilian/government clothing | Hale mostly appears on screens and radio |
| Sault, Farouk | MetaHumans | Sault in plain field clothing; no theatrical villain costume |
| Meridian PMC enemies | soldier pack, 3-4 variants per enemy type (rifleman, smg, shotgunner, heavy with visor, sniper with ghillie hood, officer with cap) | mix gear pieces per spawn to avoid clones |
| Civilians | crowd pack or low-detail MetaHumans | Novagrad and Qasr Ilan only |

## Budgets (per map, starting targets)

Nanite for static meshes; keep skeletal meshes, foliage cards and translucent VFX within
budget. Texture streaming pool 3-4 GB on an 8 GB GPU. Aim for 60 fps at 1440p with TSR
on an RTX 3070-class GPU on High scalability, measured with `stat unit` and Unreal Insights.
