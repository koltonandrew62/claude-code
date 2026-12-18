# Art direction: lighting, fog and grade per mission

Follows `game/docs/STYLE_GUIDE.md`: one dominant hue and one accent per mission,
motivated light only, grounded military realism. The numbers below are the presets in
`Scripts/bm_lighting.py` (keep both in sync). They are **starting points chosen on paper,
not values tuned in a running editor**; expect to adjust exposure and fog by eye.

## Shared setup (all maps)

- Project: Lumen GI + Lumen reflections, Virtual Shadow Maps, mesh distance fields, no
  static lighting, TSR (all in `Config/DefaultEngine.ini`). "Extend default luminance
  range in Auto Exposure settings" must be on: exposure values here are EV100.
- Rig: Directional Light (sun or moon, *Atmosphere Sun Light* on, movable) + Sky
  Atmosphere + Sky Light (real-time capture) + Exponential Height Fog (volumetric fog on
  where noted) + one unbound Post Process Volume. Overcast missions add a Volumetric Cloud.
- Physical units: sun in lux, practical lights in candela. Rough guide: noon sun
  75,000-110,000 lux; low dusk sun 2,000-10,000 lux; moonlight cheated up to 0.2-0.6 lux;
  a sodium streetlight 300-1,500 cd, a work lamp 100-400 cd, a monitor 20-60 cd.
- Exposure: Histogram, min/max EV100 within 1.5 stops so the player's eye adapts a little
  but a mission never drifts into another mission's look.
- Lumen: Scene Lighting Quality 1, Final Gather Quality 1 (2 for cinematics), Scene Detail 1.
  Night maps live on emissive surfaces and practicals: give every lamp a real light, not
  just an emissive material.
- Grade: Post Process Volume white balance, saturation, contrast, gain and shadow offset.
  For final grading, build a LUT per mission in a grading tool from a screenshot and
  assign it in the volume.
- Fog colour in the tables is the *on-screen* colour (0-1). The script converts it to fog
  luminance for the exposure (`L = c x 1.2 x 2^EV100`). Sky contribution is the RGB scale of
  Sky Atmosphere light inside the fog.
- Wetness: one Material Parameter Collection `MPC_Weather` (Wetness, Puddles, SnowCover,
  Dust) read by every master material. Rain/storm maps drive Wetness to 0.7-1.0.

## Palette summary

| map | dominant | accent |
|---|---|---|
| harbor (night) | deep teal | sodium orange |
| town (dusk / burning night) | bleached ochre / charcoal smoke | low warm sun / fire orange |
| refinery (desert) | bleached ochre | hard blue sky (clear) / none (sandstorm) |
| mountain | cold slate | white |
| city | wet asphalt | red and cyan signage |
| facility | dawn rose + concrete grey | warning amber / red |

Avoid purple and blue neon gradients (style guide). Cyan signage is an accent, never a fill.

## Per-mission setups

Sun: elevation above horizon / azimuth on the UE yaw circle (0 = +X, the direction the
player starts facing).

### M01 Silent Tide: harbor, night, clear (02:10)
| | value |
|---|---|
| Moon | elev 32, az 215, 0.6 lux, 9000 K, tint (0.75, 0.9, 1.0) |
| Sky light | 0.35 |
| Fog | density 0.035, falloff 0.35, colour (0.05, 0.12, 0.13) teal, volumetric, extinction 1.4, albedo (0.62, 0.74, 0.76) |
| Exposure | EV100 -1.5 to -0.5 |
| Grade | white temp 5900, sat 0.85, contrast 1.08, gain (0.97, 1.0, 1.02), shadow offset toward teal; bloom 0.6, vignette 0.45, grain 0.15, fringe 0.15 |
| Practicals | sodium 1900-2100 K on crane legs, gate and warehouse doors; a few cold 4000 K fluorescents in the control room; monitor glow on the intel laptop |
| Weather / VFX | low mist sheets over the water (Niagara cards or local fog volumes), rigging sway, slow waves with foam at pier pilings, wet dock decals and puddles under sodium lamps, distant ship lights on the horizon, gulls absent at night |

### M02 Ash Market: town, dusk, clear
| | value |
|---|---|
| Sun | elev 7, az 280, 4000 lux, 3300 K |
| Fog | density 0.02, falloff 0.18, colour (0.55, 0.38, 0.24), start 5 m, volumetric, albedo (0.92, 0.8, 0.66) |
| Exposure | EV100 8.5 to 10 |
| Grade | white temp 6800, sat 0.95, contrast 1.05, gain warm (1.02, 1.0, 0.96), cool shadow offset; bloom 0.7 |
| Practicals | market stall bulbs (2700 K), a few shop fluorescents, radio tower aviation light (red, blinking) |
| VFX | dust motes in sun shafts between buildings, cooking smoke columns, cloth awnings and laundry in a light wind, stray paper |

### M03 Glass Desert: refinery, day, sandstorm
| | value |
|---|---|
| Sun | elev 48, az 140, 45,000 lux (storm-dimmed), 5600 K, tint (1.0, 0.9, 0.75) |
| Fog | density 0.12, falloff 0.06, colour (0.72, 0.52, 0.30), volumetric, extinction 3.0, albedo (0.95, 0.78, 0.55); visibility 60-120 m |
| Exposure | EV100 12 to 13.5, bias +0.3 |
| Grade | white temp 6900, sat 0.8, contrast 0.95 (flat), gain (1.03, 1.0, 0.93); grain 0.2 |
| VFX | sand sheets blowing across the ground (Niagara ribbons + cards), gusts that briefly drop visibility, wind-driven cloth and flags, flare stack flame bent by the wind, sand accumulating on windward edges (vertex paint or a world-aligned mask), lens grit |
| Note | Kade has no overwatch this mission: keep long sight lines broken by the storm |

### M04 Sandglass: refinery, dusk, clear (same day)
| | value |
|---|---|
| Sun | elev 9, az 290, 8000 lux, 3600 K |
| Fog | density 0.012, falloff 0.2, colour (0.60, 0.42, 0.28), start 20 m, volumetric light |
| Exposure | EV100 9.5 to 11 |
| Grade | white temp 6900, sat 1.0, contrast 1.08, warm gain, cool shadows; bloom 0.7 |
| Practicals | the cracking tower still burning from M03 (large fire light, 1800 K, flicker), bunker lights, helipad edge lights, the red flare at the LZ |
| VFX | black smoke columns lit orange from below, heat shimmer above fires, settling dust after the storm |

### M05 White Static: mountain, day, snow
| | value |
|---|---|
| Sun | elev 22, az 160, 20,000 lux (overcast), 7000 K; soft shadows (raise light source angle to 2-4 for overcast) |
| Sky light | 1.6 |
| Fog | density 0.05, falloff 0.08, colour (0.74, 0.80, 0.86), volumetric, albedo near white |
| Exposure | EV100 11.5 to 13, bias +0.5 (snow reads white, not grey) |
| Grade | white temp 6200, sat 0.7, contrast 1.0, slight cool gain; bloom 0.4 |
| VFX | steady snowfall, blowing snow off ridge lines, breath vapour, frost creeping on scope glass, snow cover via `MPC_Weather.SnowCover` on upward-facing surfaces |

### M06 Iron Ladder: mountain, night, snow
| | value |
|---|---|
| Moon | elev 40, az 60, 0.25 lux, 9500 K, mostly hidden by cloud |
| Fog | density 0.06, falloff 0.12, colour (0.06, 0.07, 0.09) slate, volumetric |
| Exposure | EV100 -2 to -1 |
| Grade | white temp 5800, sat 0.65, contrast 1.1, cool gain; vignette 0.5 |
| Practicals | bunker floodlights (4000 K) with snow visibly falling through the beams, barracks windows, cable car station sodium lamps and the cable car's own lights |
| VFX | heavy snow in light cones (volumetric fog makes this work), steam from vents, the cable car swaying; Kade's last stand should be lit by one practical only |

### M07 Riptide: harbor, night, storm
| | value |
|---|---|
| Moon | elev 50, az 200, 0.15 lux, 8000 K (storm clouds) |
| Fog | density 0.06, falloff 0.25, colour (0.05, 0.09, 0.10), volumetric, extinction 2.0 |
| Exposure | EV100 -2 to -0.5 |
| Grade | white temp 5800, sat 0.75, contrast 1.12; grain 0.18 |
| Lightning | animate the directional light: 0.15 lux base, spikes to 20-40 lux for 80-150 ms, 2-3 flickers, every 8-25 s; thunder delayed by distance |
| VFX | rain sheets (GPU Niagara, camera-attached plus world volumes), splashes on every flat surface, ripples in puddles, sea spray over the pier edge, wet everything (`Wetness` 1.0), fuel depot fire after the charge |

### M08 Embers: town, night, clear, burning
| | value |
|---|---|
| Moon | elev 30, az 120, 0.3 lux, 8500 K |
| Fog | density 0.03, falloff 0.2, colour (0.12, 0.07, 0.04) smoke brown, volumetric, albedo (0.55, 0.5, 0.45) |
| Exposure | EV100 -1 to 0.5 |
| Grade | white temp 6800, sat 0.9, contrast 1.12, warm gain; bloom 0.8 |
| Practicals | fires are the key lights: 1700-1900 K point/rect lights with flicker, placed inside burning windows and vehicles; the hotel lobby is the only clean interior light |
| VFX | embers drifting up, smoke columns lit from below, heat distortion, ash falling like snow, charred decals |

### M09 Neon Rain: city, night, rain
| | value |
|---|---|
| Moon | elev 35, az 240, 0.2 lux, 8000 K (fully overcast) |
| Fog | density 0.04, falloff 0.15, colour (0.06, 0.07, 0.09), volumetric |
| Exposure | EV100 -1 to 0.5 |
| Grade | white temp 6300, sat 0.95, contrast 1.1; bloom 0.9, fringe 0.2 |
| Practicals | storefront signage in red and cyan (rect lights + emissive), sodium and LED streetlights mixed, car headlights, embassy floodlights |
| VFX | rain, puddle reflections (Lumen reflections; keep roughness low on wet asphalt), steam from manholes, drips from awnings, wipers on parked cars |

### M10 Glass Tower: city, dawn, rain
| | value |
|---|---|
| Sun | elev 4, az 95 (east), 2500 lux, 3400 K, low under the cloud deck |
| Fog | density 0.035, falloff 0.12, colour (0.42, 0.44, 0.48) |
| Exposure | EV100 8 to 9.5 |
| Grade | white temp 6200, sat 0.85, contrast 1.05 |
| VFX | lighter rain, the tower's glass reflecting a warm crack of sunrise, helicopter rotor wash spraying rain on the roof for Hale's escape |

### M11 Dawn Fence: facility, dawn, fog
| | value |
|---|---|
| Sun | elev 4, az 80, 3000 lux, 3000 K, tint (1.0, 0.86, 0.8) |
| Fog | density 0.09, falloff 0.15, colour (0.62, 0.47, 0.42) rose, volumetric, extinction 2.2 |
| Exposure | EV100 8.5 to 10, bias +0.2 |
| Grade | white temp 6600, tint +0.02, sat 0.85, contrast 1.0 |
| VFX | light shafts through ground fog and the perimeter fence, dew on metal, slow fog movement (local fog volumes), motor pool exhaust |

### M12 Black Meridian: facility, day, clear
| | value |
|---|---|
| Sun | elev 42, az 170, 90,000 lux, 5600 K |
| Fog | density 0.008, start 50 m, no volumetric fog (crisp air) |
| Exposure | EV100 13.5 to 15 |
| Grade | white temp 6500, sat 0.95, contrast 1.1; bloom 0.4 |
| Practicals | rotating amber beacons and red alarm strobes in launch control and the silo once the abort starts |
| VFX | silo steam venting, warning klaxon lights sweeping the silo walls, dust shaken from the ceiling by explosions, the final fight lit by the alarm cycle |

## Landmarks for navigation (silhouettes first)

harbor: gantry cranes, grain silo (Kade's perch). town: radio tower, minaret-style tower,
water tanks. refinery: cracking tower, flare stack, spherical tanks. mountain: radar dome,
comms array, cable car pylons. city: the glass tower, embassy dome. facility: hangar
roofline, launch gantry. Light each one so it reads against the sky in its mission.
