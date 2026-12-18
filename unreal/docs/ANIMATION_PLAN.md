# Animation plan

Animation is the part of "AAA" players notice first and the hardest to fake. The plan:
use Lyra's animation system as the base, retarget everything onto one skeleton, and add
mission-specific motion from mocap libraries.

## 1. Base: Lyra's animation set

Lyra ships a full locomotion and weapon set on the UE5 Mannequin (Manny/Quinn) skeleton:

- Locomotion: idle, start/stop, cycles (walk, jog), pivots, turn in place, crouch, jumps
  and falls, using distance matching and stride warping so feet do not slide.
- Weapon layers: per-weapon *linked anim layers* (rifle, pistol, shotgun) for idle, aim
  offsets, fire, reload, equip/unequip, hit reactions, death.
- Architecture: a main Animation Blueprint, linked layers per weapon, thread-safe update
  functions, and gameplay tags driving states. Read it before adding anything: new weapons
  are a new linked layer, not edits to the main graph.

What it does not cover for BLACK MERIDIAN: SMG/LMG/sniper-specific handling, bolt cycling,
first-person viewmodel polish, leaning, mantling/vaulting, prone, NPC cover behaviour,
interactions (hack, plant, rescue, use), squad gestures and cinematics.

## 2. Retargeting

- Pick one skeleton: the UE5 Mannequin used by Lyra. MetaHumans and most purchased
  character packs retarget to it.
- Create IK Rigs for each source skeleton and IK Retargeters to the Mannequin; batch
  retarget animation packs. MetaHumans have a ready-made retarget path to the Mannequin in
  recent engine versions.
- Check: foot plants, hand positions on the weapon (use hand IK to the weapon's grip
  sockets), spine twist when aiming.

## 3. First person

Two common approaches:

1. **True first person**: the full body renders, the camera sits at the head, arms are
   the same mesh. Most believable shadows and reflections; needs careful camera
   stabilisation.
2. **Arms-only viewmodel** (what the web build does): a separate arms mesh with its own
   FOV, plus a shadow-only full body. Easiest to make look polished.

For either, add procedural layers: weapon sway from look input, movement bob (respect the
head-bob accessibility setting), recoil as a spring on the weapon transform, ADS blend,
inertia on stop. The web build's `viewmodel` timings (reload, equip, ADS times from
DT_Weapons) are the reference for clip lengths.

## 4. Motion matching (optional upgrade)

UE 5.4+ includes a production-ready **Motion Matching** system (Pose Search plugin), and
Epic's free **Game Animation Sample** project shows a full motion-matched character with a
large mocap set (locomotion, traversal, vaulting). Options:

- Keep Lyra's state-machine locomotion for the player (responsive, proven for shooters)
  and use motion matching for NPCs, where natural movement matters more than input latency.
- Or migrate the player to motion matching using the Game Animation Sample's database and
  chooser setup, then layer Lyra's upper-body weapon layers on top.
- Traversal (vault, mantle, climb ladders on the crane and cracking tower) is a good place
  to borrow from the Game Animation Sample.

## 5. NPC animation needs

| need | source |
|---|---|
| combat locomotion while aiming, strafing, backpedal | Lyra set + mocap packs |
| cover: enter/exit, peek, blind fire, reload in cover | military mocap packs on Fab |
| hit reactions by direction, staggers, deaths (varied) | Lyra set + mocap packs; physical animation / ragdoll blending for deaths |
| suppression flinches, grenade avoidance | mocap packs |
| sniper prone and ghillie idle | mocap packs |
| hostage (bound, kneeling, being freed), ambassador escort | custom capture or packs, then edit |
| radio idles, hand signals, patrol idles (smoking, stretching, looking) | mocap packs; vary per enemy |

## 6. Cinematics and briefings

- Face: MetaHuman facial animation. For dialogue, MetaHuman Animator can turn a phone or
  head-mounted camera recording into facial animation; record the lines yourself for timing
  even if you re-voice later.
- Body: Sequencer with mocap clips edited in Control Rig. Key beats: Kade on the cable car
  platform (M06), Hale on the helicopter (M10), Sault on the silo floor (M12), the epilogue.
- Keep it restrained (style guide): no villain monologues, short shots, let details land.

## 7. Mocap sources (generic)

- Free and low-cost mocap libraries available online (research datasets and community
  libraries in BVH/FBX), useful for locomotion and idle variety; check each licence for
  commercial use.
- Paid military/tactical mocap packs on Fab with shooter-specific motion (cover,
  CQB movement, reloads, hand signals).
- Markerless capture from video using consumer AI mocap tools, or an inertial suit if you
  need specific performances (hostage rescue, Kade's death).
- Epic's sample projects (Lyra, Game Animation Sample) as the reference for how clips should
  be cut and authored for blending.

## 8. Order of work

1. Retarget pipeline working with one character pack and Lyra's rifle layer.
2. Player first-person feel: rifle and pistol end to end (fire, reload, ADS, sprint, slide).
3. Enemy rifleman: locomotion, cover, hits, deaths. Then the other five enemy types as
   variations.
4. Remaining weapons (SMG, shotgun, sniper, LMG).
5. Interactions (hack, plant, rescue, use) with hold-progress timing from DT_Interactables.
6. Cinematics last, once the levels are art-complete.
